// 진짜 말소리 영상을 진짜 받아쓰기 서버로 끝까지: 편집기 → 영상에서 소리 꺼내기 → 작은 말 키우기 → 서버(실제 모델) → 글 → 자막 파일 → 그래픽.
// 다른 화면 시험은 받아쓰기 서버의 답을 흉내 낸다(listen) — 이 시험만 실제 모델이 받아 적는다. 받아쓰기 서버가 떠 있어야 하고, CPU 로는 10~40초 걸린다.
// 시험 영상(e2e/media/said.mp4)은 합성한 영어 세 문장이고 가운데 문장만 20dB 작다(문장의 시각은 said.json).
//  1. 세 문장이 모두 글로 들어온다
//  2. 서버로 간 소리에서 가운데 문장이 커져 있다(큰 문장의 절반쯤 — src/speech/level.ts). 큰 문장과 문장 사이의 조용한 틈은 그대로다
//  3. 낱말 시각이 영상과 맞는다: 서버가 준 낱말 시각과 자막 파일(SRT)의 글이 그 문장이 놓인 시각 안에 있다
//  4. 「그래픽 만들기」를 누르면 그래픽이 생긴다
//  5. (참고) 같은 소리를 키우지 않고 서버에 바로 보내면 무엇이 오는지 — 판정하지 않고 적기만 한다.
//     합성한 목소리는 잡음이 없어 작아도 잘 들린다. 실제 녹음에서 작은 말을 빼먹는 것은 음성 자료로 따로 쟀다(AGENTS.md 「말소리 인식」)
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const { chromium } = require('playwright')
const { BASE, OUT, SAID } = require('../env.cjs')

if (!fs.existsSync(SAID)) {
  console.log(`SKIP ${SAID} 가 없다 — npm run e2e:media 로 만든다(ffmpeg 에 flite 가 있어야 한다)`)
  process.exit(0)
}
const PLAN = JSON.parse(fs.readFileSync(SAID.replace(/\.mp4$/, '.json'), 'utf8'))

/** 받은 WAV 의 표본(−1~1) */
function readWav(buffer) {
  const dataAt = buffer.indexOf('data', 12, 'latin1') + 8
  const samples = new Float32Array(Math.floor((buffer.length - dataAt) / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = buffer.readInt16LE(dataAt + i * 2) / 32768
  return samples
}
const rms = (samples, from, to) => {
  let sum = 0
  const first = Math.round(from * 16000)
  const last = Math.min(Math.round(to * 16000), samples.length)
  for (let i = first; i < last; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / Math.max(1, last - first))
}
const words = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
/** 낱말 단위 편집 거리 */
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = keep
    }
  }
  return row[b.length]
}
/** "00:00:05,120" → 초 */
const clock = (text) => {
  const [h, m, rest] = text.split(':')
  return Number(h) * 3600 + Number(m) * 60 + Number(rest.replace(',', '.'))
}

;(async () => {
  const browser = await chromium.launch()
  const results = []
  const errors = []
  const ok = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
  const note = (text) => results.push(`NOTE ${text}`)

  const health = await (await fetch(`${BASE}/api/asr/health`)).json().catch(() => ({}))
  ok('0 the real speech server is ready', health.ready === true && health.engine === 'qwen3-asr', `${health.model} on ${health.device}`)

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', serviceWorkers: 'block', acceptDownloads: true })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(`pageerror ${String(e).slice(0, 160)}`))
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(`console ${m.text().slice(0, 160)}`))
  const sent = []
  const answers = []
  const pulses = []
  page.on('request', (request) => {
    if (!request.url().endsWith('/api/pulse')) return
    try {
      pulses.push(JSON.parse(request.postData() ?? '{}').event)
    } catch {}
  })
  // 보낸 소리를 적어 두고 그대로 진짜 서버로 넘긴다(큰 본문은 길목에 서야 읽을 수 있다)
  await page.route('**/api/asr/transcribe**', async (route) => {
    sent.push(route.request().postDataBuffer())
    await route.continue()
  })
  page.on('response', async (response) => {
    if (!response.url().includes('/api/asr/transcribe')) return
    answers.push({ status: response.status(), body: await response.json().catch(() => null) })
  })

  await page.goto(`${BASE}/app`, { waitUntil: 'networkidle' })
  await page.locator('.drop input[type=file]').setInputFiles(SAID)
  await page.waitForSelector('.transcript-panel textarea')
  await page.waitForFunction(() => document.querySelectorAll('.transcript-panel select')[1]?.value === 'server', null, { timeout: 30000 })
  const started = Date.now()
  await page.locator('.transcript-panel .btn-outline').first().click()
  await page.waitForFunction(() => document.querySelector('.transcript-panel textarea').value.trim().length > 10, null, { timeout: 480000 })
  const took = (Date.now() - started) / 1000
  const text = (await page.locator('.transcript-panel textarea').inputValue()).replace(/\s+/g, ' ').trim()
  const status = (await page.locator('.transcript-panel p[role=status]').innerText()).trim()

  // ── 1. 글 ──
  const reference = words(PLAN.sentences.map((sentence) => sentence.text).join(' '))
  const heard = words(text)
  const wrong = distance(reference, heard)
  ok('1 all three sentences are written down by the real model', wrong <= 3, `${wrong} of ${reference.length} words differ · ${took.toFixed(1)}s · “${text}”`)
  const quiet = PLAN.sentences.find((sentence) => sentence.volume < 0)
  const quietWords = words(quiet.text)
  const quietHeard = quietWords.filter((word) => heard.includes(word)).length
  ok('1 the quiet middle sentence is there too', quietHeard >= quietWords.length - 1, `${quietHeard} of ${quietWords.length} words of “${quiet.text}”`)
  ok('1 the editor says how many words it wrote and counts a finished transcription', /^\d+ words written down\.$/.test(status) && pulses.includes('transcribe_ok'), `${status} · ${pulses.join(' ')}`)

  // ── 2. 서버로 간 소리 ──
  const wav = sent[0] ? readWav(sent[0]) : new Float32Array(0)
  const [first, middle, last] = PLAN.sentences
  const level = (samples, span) => rms(samples, span.start + 0.3, span.end - 0.3)
  let inFile = null
  try {
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', SAID, '-ar', '16000', '-ac', '1', '-f', 's16le', '-'], { maxBuffer: 64 * 1024 * 1024 })
    const samples = new Float32Array(raw.length / 2)
    for (let i = 0; i < samples.length; i++) samples[i] = raw.readInt16LE(i * 2) / 32768
    inFile = { ratio: level(samples, middle) / level(samples, first), loud: level(samples, first), samples }
  } catch {
    note('ffmpeg is not here — the level inside the file itself was not measured')
  }
  const ratio = level(wav, middle) / level(wav, first)
  ok('2 one request with as much sound as the video', sent.length === 1 && Math.abs(wav.length / 16000 - PLAN.seconds) < 0.2, `${sent.length} request · ${(wav.length / 16000).toFixed(2)}s`)
  if (inFile) ok('2 in the video file the middle sentence is about ten times quieter', inFile.ratio > 0.05 && inFile.ratio < 0.2, `middle ÷ first = ${inFile.ratio.toFixed(3)}`)
  ok('2 in the sound sent to the server it is raised to about half of the loud speech', ratio > 0.3 && ratio < 0.8, `middle ÷ first = ${ratio.toFixed(3)}`)
  if (inFile) {
    const kept = level(wav, first) / inFile.loud
    const keptLast = level(wav, last) / level(inFile.samples, last)
    ok('2 the loud sentences are sent as they are', Math.abs(kept - 1) < 0.08 && Math.abs(keptLast - 1) < 0.08, `first ×${kept.toFixed(3)} · last ×${keptLast.toFixed(3)}`)
  }
  const gap = rms(wav, first.end + 0.1, middle.start - 0.1)
  ok('2 the silence between sentences stays silent', gap < level(wav, first) * 0.02, `gap ${gap.toFixed(5)} · speech ${level(wav, first).toFixed(4)}`)

  // ── 3. 낱말 시각 ──
  const tokens = answers[0]?.body?.tokens ?? []
  const inside = (span) => tokens.filter((token) => token.start >= span.start - 0.3 && token.end <= span.end + 0.4)
  const counts = PLAN.sentences.map((sentence) => `${inside(sentence).length}/${words(sentence.text).length}`)
  ok(
    '3 the server’s word times fall inside each sentence’s place in the video',
    answers[0]?.status === 200 && PLAN.sentences.every((sentence) => inside(sentence).length >= words(sentence.text).length - 2) && tokens.every((token) => PLAN.sentences.some((sentence) => inside(sentence).includes(token))),
    `words inside: ${counts.join(' · ')} of ${tokens.length}`,
  )
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.subtitle-files button', { hasText: 'SRT' }).click()])
  const srtPath = `${OUT}/${download.suggestedFilename()}`
  await download.saveAs(srtPath)
  const cues = fs
    .readFileSync(srtPath, 'utf8')
    .replace(/^﻿/, '')
    .trim()
    .split('\n\n')
    .map((block) => {
      const [, times, ...lines] = block.split('\n')
      const [from, to] = times.split(' --> ')
      return { start: clock(from), end: clock(to), text: lines.join(' ') }
    })
  const cueOf = (word) => cues.find((cue) => words(cue.text).includes(word))
  const marks = [
    ['tomato', first],
    ['ingredients', middle],
    ['difference', last],
  ].map(([word, span]) => {
    const cue = cueOf(word)
    return { word, good: Boolean(cue) && cue.start >= span.start - 0.3 && cue.end <= span.end + 0.6, cue: cue ? `${cue.start.toFixed(2)}–${cue.end.toFixed(2)}s` : 'none', span: `${span.start}–${span.end}s` }
  })
  ok('3 the subtitle file puts each sentence where it is spoken', marks.every((mark) => mark.good), marks.map((mark) => `${mark.word} ${mark.cue} (spoken ${mark.span})`).join(' · '))

  // ── 4. 그래픽 ──
  await page.locator('.transcript-panel .btn-mint').click()
  await page.waitForSelector('.block', { timeout: 30000 })
  const blocks = await page.locator('.block').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
  ok('4 “Make graphics” puts graphics on the timeline from the real transcript', blocks.length >= 1, blocks.join(' | ').slice(0, 200))

  // ── 5. 참고: 키우지 않고 보내면 ──
  if (inFile) {
    const bytes = inFile.samples.length * 2
    const head = Buffer.alloc(44)
    head.write('RIFF', 0)
    head.writeUInt32LE(36 + bytes, 4)
    head.write('WAVEfmt ', 8)
    head.writeUInt32LE(16, 16)
    head.writeUInt16LE(1, 20)
    head.writeUInt16LE(1, 22)
    head.writeUInt32LE(16000, 24)
    head.writeUInt32LE(32000, 28)
    head.writeUInt16LE(2, 32)
    head.writeUInt16LE(16, 34)
    head.write('data', 36)
    head.writeUInt32LE(bytes, 40)
    const body = Buffer.alloc(bytes)
    for (let i = 0; i < inFile.samples.length; i++) body.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(inFile.samples[i] * 32767))), i * 2)
    const plain = await fetch(`${BASE}/api/asr/transcribe?lang=en`, { method: 'POST', body: Buffer.concat([head, body]), headers: { 'content-type': 'audio/wav', origin: BASE, 'sec-fetch-site': 'same-origin' } })
    const data = await plain.json().catch(() => ({}))
    const plainHeard = words(data.text ?? '')
    note(`5 sent without raising the quiet sentence (not judged): ${quietWords.filter((word) => plainHeard.includes(word)).length} of ${quietWords.length} words of the quiet sentence · “${(data.text ?? '').slice(0, 160)}”`)
  }

  console.log(results.join('\n'))
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors')
  await browser.close()
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
