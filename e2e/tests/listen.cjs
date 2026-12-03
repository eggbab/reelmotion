// 편집기의 받아쓰기 앞 절반: 영상에서 소리를 꺼내 받아쓰기 서버로 보내는 데까지(src/speech/audio.ts · stream.ts · timeline.ts).
// 받아쓰기 서버의 답은 흉내 낸다 — 시험 영상에는 말소리가 없고(낮은 음), 받아쓰기 정확도는 이 시험이 재지 않는다.
//  1. 소리를 흘려 읽는다: 파일을 통째로 풀지 않고(브라우저의 decodeAudioData 를 부르지 않는다),
//     보낸 소리는 16kHz · 한 채널 · 16비트 WAV 이며 길이가 영상과 같고 영상의 음(220Hz)이 그대로다
//  2. 소리가 영상보다 0.5초 늦게 시작하는 영상: 보낸 소리의 앞 0.5초가 조용하다 — 낱말 시각이 영상과 맞게
//  3. 흘려 풀지 못하는 브라우저(WebCodecs 없음)는 예전 방식(통째로 풀기)으로 물러난다 — 같은 길이의 소리를 보내고, 그랬다는 쓰임 숫자를 센다
//  4. 받아 적은 글이 화면에 들어오고, 영상 처리 묶음(media)은 한 번만 받는다
const { chromium } = require('playwright')
const { BASE, VIDEO, LATE, needMedia } = require('../env.cjs')
needMedia(VIDEO, LATE)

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

  console.log(results.join('\n'))
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors')
  await browser.close()
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
