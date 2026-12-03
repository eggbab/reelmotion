// 편집기의 받아쓰기 앞 절반: 영상에서 소리를 꺼내 받아쓰기 서버로 보내는 데까지(src/speech/audio.ts · stream.ts · timeline.ts).
// 받아쓰기 서버의 답은 흉내 낸다 — 시험 영상에는 말소리가 없고(크기가 말처럼 오르내리는 낮은 음), 받아쓰기 정확도는 이 시험이 재지 않는다.
//  1. 소리를 흘려 읽는다: 파일을 통째로 풀지 않고(브라우저의 decodeAudioData 를 부르지 않는다),
//     보낸 소리는 16kHz · 한 채널 · 16비트 WAV 이며 길이가 영상과 같고 영상의 음(220Hz)이 그대로다
//  2. 소리가 영상보다 0.5초 늦게 시작하는 영상: 보낸 소리의 앞 0.5초가 조용하다 — 낱말 시각이 영상과 맞게
//  3. 흘려 풀지 못하는 브라우저(WebCodecs 없음)는 예전 방식(통째로 풀기)으로 물러난다 — 같은 길이의 소리를 보내고, 그랬다는 쓰임 숫자를 센다
//  4. 받아 적은 글이 화면에 들어오고, 영상 처리 묶음(media)은 한 번만 받는다
//  5. 받아쓰기 서버가 바쁘다고 할 때(503): 바로 그만두지 않고 「차례를 기다리는 중」을 보이며 3초 뒤 다시 보내 글을 받는다
//  6. 기다리는 동안 「그만두기」를 누르면 처음 안내로 돌아가고 더 보내지 않는다 — 다시 누르면 받아쓰기가 된다
//  7. 5분을 기다려도 자리가 없으면 그만두고 바쁘다고 알린다(시계를 앞으로 돌려 본다) — 운영자가 보는 쓰임 숫자 transcribe_busy 를 센다
//  8. 말이 없는 영상(소리 크기가 내내 고른 음): 서버로 보내지 않고 바로 「말소리를 찾지 못했다」고 알린다 — 실패가 아니라 transcribe_empty 로 센다
//  9. 서버가 「지금은 자리가 없다」고 알려 주는 동안(상태 주소의 room=false)에는 소리를 한 번도 올리지 않고 기다린다 — 자리가 나면 한 번만 올린다
// 10. 올리던 연결이 끊기고(줄이 찬 서버가 큰 소리를 다 받지 않고 끊을 때 브라우저가 보는 모습) 서버에 자리가 없으면: 고장으로 알리지 않고 기다렸다 다시 올린다
const { chromium } = require('playwright')
const { BASE, VIDEO, LATE, HUM, needMedia } = require('../env.cjs')
needMedia(VIDEO, LATE, HUM)

const HEALTH = { ready: true, engine: 'qwen3-asr', model: 'test', device: 'cpu', maxSeconds: 600, error: null }
const ANSWER = {
  language: 'en',
  text: 'Hello there. This is a test.',
  tokens: [
    { text: 'Hello', start: 0.6, end: 0.9 },
    { text: 'there', start: 0.9, end: 1.3 },
    { text: 'This', start: 1.8, end: 2.0 },
    { text: 'is', start: 2.0, end: 2.1 },
    { text: 'a', start: 2.1, end: 2.2 },
    { text: 'test', start: 2.2, end: 2.6 },
  ],
}

/** 받은 WAV 를 읽는다: 형식과 표본(−1~1) */
function readWav(buffer) {
  const riff = buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WAVE'
  const format = { tag: buffer.readUInt16LE(20), channels: buffer.readUInt16LE(22), rate: buffer.readUInt32LE(24), bits: buffer.readUInt16LE(34) }
  const dataAt = buffer.indexOf('data', 12, 'latin1') + 8
  const samples = new Float32Array(Math.floor((buffer.length - dataAt) / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = buffer.readInt16LE(dataAt + i * 2) / 32768
  return { riff, format, samples }
}
const rms = (samples, from, to) => {
  let sum = 0
  for (let i = Math.round(from * 16000); i < Math.round(to * 16000); i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / Math.round((to - from) * 16000))
}
/** 그 구간의 음높이(Hz): 0을 위로 지나는 횟수 */
const pitch = (samples, from, to) => {
  let crossings = 0
  for (let i = Math.round(from * 16000) + 1; i < Math.round(to * 16000); i++) if (samples[i - 1] < 0 && samples[i] >= 0) crossings++
  return crossings / (to - from)
}

;(async () => {
  const browser = await chromium.launch()
  const results = []
  const errors = []
  const ok = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)

  /** 편집기에 영상을 넣고 「받아쓰기」를 눌러, 서버로 간 소리와 화면의 글을 돌려준다 */
  const listen = async (video, tag, { withoutWebCodecs = false } = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', serviceWorkers: 'block' })
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(`${tag} pageerror ${String(e).slice(0, 160)}`))
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(`${tag} console ${m.text().slice(0, 160)}`))
    await page.addInitScript((withoutWebCodecs) => {
      window.__wholeDecodes = 0
      const original = AudioContext.prototype.decodeAudioData
      AudioContext.prototype.decodeAudioData = function (...args) {
        window.__wholeDecodes++
        return original.apply(this, args)
      }
      if (withoutWebCodecs) {
        delete window.AudioDecoder
        delete window.AudioData
      }
    }, withoutWebCodecs)
    const sent = []
    const mediaFiles = []
    page.on('request', (request) => /\/assets\/media-[\w-]+\.js$/.test(request.url()) && mediaFiles.push(request.url()))
    const pulses = []
    page.on('request', (request) => {
      if (!request.url().endsWith('/api/pulse')) return
      try {
        pulses.push(JSON.parse(request.postData() ?? '{}').event)
      } catch {}
    })
    await page.route('**/api/asr/health', (route) => route.fulfill({ json: HEALTH }))
    await page.route('**/api/asr/transcribe**', async (route) => {
      sent.push({ type: await route.request().headerValue('content-type'), body: route.request().postDataBuffer() })
      await route.fulfill({ json: ANSWER })
    })
    await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' })
    await page.locator('.drop input[type=file]').setInputFiles(video)
    await page.waitForSelector('.transcript-panel textarea')
    await page.waitForFunction(() => document.querySelectorAll('.transcript-panel select')[1]?.value === 'server', null, { timeout: 20000 })
    await page.locator('.transcript-panel .btn-outline').first().click()
    await page.waitForFunction(() => document.querySelector('.transcript-panel textarea').value.trim().length > 10, null, { timeout: 120000 })
    const out = {
      text: (await page.locator('.transcript-panel textarea').inputValue()).replace(/\s+/g, ' ').trim(),
      wholeDecodes: await page.evaluate(() => window.__wholeDecodes),
      duration: await page.evaluate(() => document.querySelector('video')?.duration ?? 0),
      sent,
      mediaFiles,
      pulses,
    }
    await context.close()
    return out
  }

  // ── 1·4. 소리가 0초에서 시작하는 영상 ──
  const plain = await listen(VIDEO, 'plain')
  const wav = plain.sent[0] ? readWav(plain.sent[0].body) : null
  ok('1 one request, sent as audio/wav', plain.sent.length === 1 && plain.sent[0].type === 'audio/wav', `${plain.sent.length} ${plain.sent[0]?.type}`)
  ok('1 the file is read as a stream — the browser is not asked to decode the whole file', plain.wholeDecodes === 0, `decodeAudioData calls: ${plain.wholeDecodes}`)
  ok('1 nothing is reported to the operator about a whole-file decode', !plain.pulses.includes('audio_whole_file') && plain.pulses.includes('transcribe_ok'), plain.pulses.join(' '))
  ok('1 16 kHz · one channel · 16-bit PCM', Boolean(wav) && wav.riff && wav.format.tag === 1 && wav.format.channels === 1 && wav.format.rate === 16000 && wav.format.bits === 16, JSON.stringify(wav?.format))
  const seconds = wav ? wav.samples.length / 16000 : 0
  ok('1 as long as the video', Math.abs(seconds - plain.duration) < 0.15, `${seconds.toFixed(2)}s of sound · video ${plain.duration.toFixed(2)}s`)
  ok('1 the sound starts at once and keeps its pitch (220 Hz)', Boolean(wav) && rms(wav.samples, 0.05, 0.45) > 0.002 && Math.abs(pitch(wav.samples, 5, 6) - 220) <= 2, wav ? `start ${rms(wav.samples, 0.05, 0.45).toFixed(4)} · ${pitch(wav.samples, 5, 6)}Hz` : '')
  ok('4 the words come into the transcript', plain.text === 'Hello there. This is a test.', plain.text)
  ok('4 the video-library bundle is fetched once (export and sound share one file)', plain.mediaFiles.length === 1, plain.mediaFiles.map((url) => url.split('/').pop()).join(' '))

  // ── 2. 소리가 0.5초 늦게 시작하는 영상 ──
  const late = await listen(LATE, 'late')
  const lateWav = late.sent[0] ? readWav(late.sent[0].body) : null
  ok('2 read as a stream too', late.wholeDecodes === 0, `decodeAudioData calls: ${late.wholeDecodes}`)
  ok(
    '2 the first 0.5 s is silence, then the sound — word times match the video',
    Boolean(lateWav) && rms(lateWav.samples, 0.02, 0.45) < 0.0002 && rms(lateWav.samples, 0.6, 1) > 0.002,
    lateWav ? `0–0.45s ${rms(lateWav.samples, 0.02, 0.45).toFixed(5)} · 0.6–1s ${rms(lateWav.samples, 0.6, 1).toFixed(4)}` : '',
  )
  ok('2 as long as the video', Boolean(lateWav) && Math.abs(lateWav.samples.length / 16000 - late.duration) < 0.15, lateWav ? `${(lateWav.samples.length / 16000).toFixed(2)}s · video ${late.duration.toFixed(2)}s` : '')

  // ── 3. WebCodecs 가 없는 브라우저 ──
  const old = await listen(VIDEO, 'no-webcodecs', { withoutWebCodecs: true })
  const oldWav = old.sent[0] ? readWav(old.sent[0].body) : null
  ok('3 without WebCodecs the whole-file way is used once', old.wholeDecodes === 1, `decodeAudioData calls: ${old.wholeDecodes}`)
  ok('3 the operator can see how often this happens (usage count audio_whole_file)', old.pulses.filter((event) => event === 'audio_whole_file').length === 1, old.pulses.join(' '))
  ok('3 same length and pitch', Boolean(oldWav) && Math.abs(oldWav.samples.length / 16000 - seconds) < 0.1 && Math.abs(pitch(oldWav.samples, 5, 6) - 220) <= 2, oldWav ? `${(oldWav.samples.length / 16000).toFixed(2)}s · ${pitch(oldWav.samples, 5, 6)}Hz` : '')
  ok('3 the words still come in', old.text === 'Hello there. This is a test.', old.text)

  // ── 5·6·7. 받아쓰기 서버가 바쁠 때 ──
  const WAITING = 'The speech server is busy. Waiting for a turn…'
  const IDLE = 'Only the sound is sent to the ReelMotion speech server to be written down, and it is not kept. Your video stays here.'
  const GAVE_UP = 'The speech server stayed busy. Try again in a moment, or transcribe in this browser.'
  const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  /**
   * 편집기에 영상을 넣는다. 받아쓰기 서버는 free() 가 참일 때만 받아 적고 아니면 바쁘다고(503) 답한다 — 'drop' 이면 답 없이 연결을 끊는다.
   * room 을 주면 상태 주소가 「자리가 있는지」(room)를 알려 준다(주지 않으면 알려 주지 않는 옛 서버처럼 답한다).
   */
  const openBusy = async (tag, free, { fakeClock = false, video = VIDEO, room = null } = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', serviceWorkers: 'block' })
    const page = await context.newPage()
    page.on('pageerror', (e) => errors.push(`${tag} pageerror ${String(e).slice(0, 160)}`))
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(`${tag} console ${m.text().slice(0, 160)}`))
    if (fakeClock) await page.clock.install()
    const calls = []
    const asks = []
    const pulses = []
    page.on('request', (request) => {
      if (!request.url().endsWith('/api/pulse')) return
      try {
        pulses.push(JSON.parse(request.postData() ?? '{}').event)
      } catch {}
    })
    await page.route('**/api/asr/health', (route) => {
      asks.push(Date.now())
      return route.fulfill({ json: room ? { ...HEALTH, room: Boolean(room()) } : HEALTH })
    })
    await page.route('**/api/asr/transcribe**', async (route) => {
      calls.push(Date.now())
      const answer = free(calls.length - 1)
      if (answer === 'drop') await route.abort('connectionreset')
      else if (answer) await route.fulfill({ json: ANSWER })
      else await route.fulfill({ status: 503, json: { error: 'busy' } })
    })
    await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' })
    await page.locator('.drop input[type=file]').setInputFiles(video)
    await page.waitForSelector('.transcript-panel textarea')
    await page.waitForFunction(() => document.querySelectorAll('.transcript-panel select')[1]?.value === 'server', null, { timeout: 20000 })
    const status = () => page.locator('.transcript-panel p[role=status]')
    const look = async () => ({
      status: (await status().innerText()).trim(),
      error: await status().evaluate((node) => node.classList.contains('is-error')),
      cancel: await page.locator('.transcript-panel .btn-text').count(),
      listenDisabled: await page.locator('.transcript-panel .btn-outline').first().isDisabled(),
      text: (await page.locator('.transcript-panel textarea').inputValue()).replace(/\s+/g, ' ').trim(),
    })
    const press = () => page.locator('.transcript-panel .btn-outline').first().click()
    return { context, page, calls, asks, pulses, look, press }
  }

  // 5. 한 번 바쁘다고 한 뒤 자리가 난다
  {
    const run = await openBusy('busy-once', (n) => n >= 1)
    await run.press()
    await run.page.waitForFunction((text) => document.querySelector('.transcript-panel p[role=status]')?.textContent?.trim() === text, WAITING, { timeout: 60000 })
    const waiting = await run.look()
    ok('5 a busy server is not a failure — the editor says it is waiting for a turn', waiting.status === WAITING && !waiting.error, waiting.status)
    ok('5 while waiting there is a Cancel button and Transcribe is off', waiting.cancel === 1 && waiting.listenDisabled && (await run.page.locator('.transcript-panel .btn-text').innerText()).trim() === 'Cancel', JSON.stringify(waiting))
    await run.page.waitForFunction(() => document.querySelector('.transcript-panel textarea').value.trim().length > 10, null, { timeout: 60000 })
    const after = await run.look()
    const gap = run.calls.length >= 2 ? (run.calls[1] - run.calls[0]) / 1000 : 0
    ok('5 the same sound is sent again about 3 seconds later', run.calls.length === 2 && gap > 2.5 && gap < 6, `${run.calls.length} requests · ${gap.toFixed(1)}s apart`)
    ok('5 the words come in and the Cancel button is gone', after.text === 'Hello there. This is a test.' && after.cancel === 0 && !after.listenDisabled && !after.error, JSON.stringify(after))
    ok('5 counted as a finished transcription, not a failure', run.pulses.includes('transcribe_ok') && !run.pulses.includes('transcribe_busy') && !run.pulses.includes('transcribe_failed'), run.pulses.join(' '))
    await run.context.close()
  }

  // 6. 기다리다 그만둔다
  {
    let open = false
    const run = await openBusy('busy-cancel', () => open)
    await run.press()
    await run.page.waitForFunction((text) => document.querySelector('.transcript-panel p[role=status]')?.textContent?.trim() === text, WAITING, { timeout: 60000 })
    await run.page.locator('.transcript-panel .btn-text').click()
    const stopped = await run.look()
    ok('6 Cancel goes back to the first note — no error, no Cancel button, Transcribe is on again', stopped.status === IDLE && !stopped.error && stopped.cancel === 0 && !stopped.listenDisabled, JSON.stringify(stopped))
    const sentBefore = run.calls.length
    await nap(4500)
    const later = await run.look()
    ok('6 nothing more is sent after Cancel (the 3-second resend never happens)', sentBefore === 1 && run.calls.length === 1 && later.status === IDLE, `${sentBefore} → ${run.calls.length} requests · ${later.status.slice(0, 40)}`)
    ok('6 stopping on purpose is not counted as a failure', !run.pulses.includes('transcribe_busy') && !run.pulses.includes('transcribe_failed') && !run.pulses.includes('transcribe_ok'), run.pulses.join(' '))
    open = true
    await run.press()
    await run.page.waitForFunction(() => document.querySelector('.transcript-panel textarea').value.trim().length > 10, null, { timeout: 60000 })
    const again = await run.look()
    ok('6 pressing Transcribe again afterwards works', again.text === 'Hello there. This is a test.' && run.calls.length === 2 && again.cancel === 0, `${again.text} · ${run.calls.length} requests`)
    await run.context.close()
  }

  // 7. 5분을 기다려도 자리가 없다 — 시계를 앞으로 돌린다(기다림 한 번은 길어야 10초)
  {
    const run = await openBusy('busy-forever', () => false, { fakeClock: true })
    await run.press()
    await run.page.waitForFunction((text) => document.querySelector('.transcript-panel p[role=status]')?.textContent?.trim() === text, WAITING, { timeout: 60000 })
    let turns = 0
    for (; turns < 80; turns++) {
      if ((await run.look()).error) break
      const before = run.calls.length
      await run.page.clock.fastForward(10500)
      for (let i = 0; i < 100 && run.calls.length === before && !(await run.look()).error; i++) await nap(30)
    }
    await nap(300)
    const end = await run.look()
    ok('7 after about 5 minutes of waiting the editor gives up and says the server stayed busy', end.error && end.status === GAVE_UP, `${end.status} (after ${turns} waits)`)
    ok('7 it kept asking all that time (3 · 5 · 8 s, then every 10 s) and then stopped', run.calls.length >= 28 && run.calls.length <= 36 && end.cancel === 0 && !end.listenDisabled, `${run.calls.length} requests`)
    const sentAtEnd = run.calls.length
    await run.page.clock.fastForward(60000)
    await nap(400)
    ok('7 nothing is sent after giving up', run.calls.length === sentAtEnd, `${sentAtEnd} → ${run.calls.length}`)
    ok('7 the operator can see how often this happens (usage count transcribe_busy)', run.pulses.filter((event) => event === 'transcribe_busy').length === 1 && !run.pulses.includes('transcribe_failed'), run.pulses.join(' '))
    await run.context.close()
  }

  // 8. 말이 없는 영상
  {
    const NO_SPEECH = 'No speech was found. You can type the script below instead.'
    const run = await openBusy('no-speech', () => true, { video: HUM })
    await run.press()
    await run.page.waitForFunction(() => document.querySelector('.transcript-panel p[role=status]')?.classList.contains('is-error'), null, { timeout: 60000 })
    await nap(500)
    const end = await run.look()
    ok('8 a video whose sound never rises and falls is not sent to the speech server', run.calls.length === 0, `${run.calls.length} requests`)
    ok('8 the editor says no speech was found and leaves the script empty', end.status === NO_SPEECH && end.text === '' && end.cancel === 0 && !end.listenDisabled, JSON.stringify(end))
    ok('8 counted as "no speech", not as a failure', run.pulses.filter((event) => event === 'transcribe_empty').length === 1 && !run.pulses.includes('transcribe_failed') && !run.pulses.includes('transcribe_ok'), run.pulses.join(' '))
    await run.context.close()
  }

  // 9. 서버가 자리가 없다고 알려 주는 동안에는 소리를 올리지 않는다
  {
    let room = false
    const run = await openBusy('no-room', () => true, { room: () => room })
    const asksBefore = run.asks.length
    await run.press()
    await run.page.waitForFunction((text) => document.querySelector('.transcript-panel p[role=status]')?.textContent?.trim() === text, WAITING, { timeout: 60000 })
    const waiting = await run.look()
    ok('9 when the server says it has no room, the editor waits for a turn (Cancel is offered)', waiting.status === WAITING && !waiting.error && waiting.cancel === 1 && waiting.listenDisabled, JSON.stringify(waiting))
    // 3초 뒤 한 번 더 묻고(여전히 자리 없음) 다시 기다린다
    await nap(4500)
    const asked = run.asks.length - asksBefore
    ok('9 it asks again after about 3 seconds — and the sound is never uploaded meanwhile', asked === 2 && run.calls.length === 0 && (await run.look()).status === WAITING, `${asked} questions · ${run.calls.length} uploads`)
    room = true
    await run.page.waitForFunction(() => document.querySelector('.transcript-panel textarea').value.trim().length > 10, null, { timeout: 60000 })
    const after = await run.look()
    ok('9 once there is room the sound is uploaded once and the words come in', run.calls.length === 1 && after.text === 'Hello there. This is a test.' && after.cancel === 0 && !after.error, `${run.calls.length} uploads · ${after.text}`)
    ok('9 counted as a finished transcription', run.pulses.includes('transcribe_ok') && !run.pulses.includes('transcribe_busy') && !run.pulses.includes('transcribe_failed'), run.pulses.join(' '))
    await run.context.close()
  }

  // 10. 올리던 연결이 끊겼다
  {
    // 처음 올린 것은 답 없이 끊기고, 그때 물으면 자리가 없다 — 서버가 바빠서 끊은 것이다
    let room = true
    const run = await openBusy('dropped', (n) => (n === 0 ? ((room = false), 'drop') : true), { room: () => room })
    await run.press()
    await run.page.waitForFunction((text) => document.querySelector('.transcript-panel p[role=status]')?.textContent?.trim() === text, WAITING, { timeout: 60000 })
    const waiting = await run.look()
    ok('10 an upload cut off by a full server is not shown as a failure — the editor waits for a turn', waiting.status === WAITING && !waiting.error && run.calls.length === 1, `${waiting.status} · ${run.calls.length} uploads`)
    room = true
    await run.page.waitForFunction(() => document.querySelector('.transcript-panel textarea').value.trim().length > 10, null, { timeout: 60000 })
    const after = await run.look()
    ok('10 when room appears the sound is uploaded again and the words come in', run.calls.length === 2 && after.text === 'Hello there. This is a test.' && !after.error, `${run.calls.length} uploads · ${after.text}`)
    await run.context.close()

    // 자리가 있는데도 끊기기만 하면(서버가 아니라 연결이 고장): 한 번만 다시 올려 보고 고장으로 알린다
    const broken = await openBusy('broken', () => 'drop', { room: () => true })
    await broken.press()
    await broken.page.waitForFunction(() => document.querySelector('.transcript-panel p[role=status]')?.classList.contains('is-error'), null, { timeout: 60000 })
    await nap(1200)
    const end = await broken.look()
    ok('10 a connection that keeps dropping while the server has room is tried once more, then reported as a failure', broken.calls.length === 2 && end.error && end.status !== GAVE_UP && end.cancel === 0 && !end.listenDisabled, `${broken.calls.length} uploads · ${end.status}`)
    ok('10 that one is counted as a failure, not as "busy"', broken.pulses.includes('transcribe_failed') && !broken.pulses.includes('transcribe_busy'), broken.pulses.join(' '))
    await broken.context.close()
  }

  console.log(results.join('\n'))
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors')
  await browser.close()
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
