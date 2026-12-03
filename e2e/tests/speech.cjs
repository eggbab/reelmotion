// 받아쓰기 서버가 스스로 지키는 것을 실제 스택(웹 서버를 거쳐)에서. 브라우저 없이 요청만 보낸다. 보내는 소리는 1초짜리 무음이다 —
// 서버는 말이 없는 소리를 모델에 묻지 않고 빈 글로 답한다(모델이 실제로 받아 적는 것은 said 시험이 본다).
//   node e2e/tests/speech.cjs
// 방문자 주소는 x-forwarded-for 로 흉내 낸다(시험은 웹 서버가 믿는 안쪽 주소에서 보내므로 그 값이 방문자 주소가 된다 — connect-limits 와 같다).
const { BASE } = require('../env.cjs')
const URL_ = `${BASE}/api/asr/transcribe`

/** 16kHz 16비트 한 채널 WAV(조용한 소리) */
function wav(seconds) {
  const bytes = Math.round(seconds * 16000) * 2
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
  return Buffer.concat([head, Buffer.alloc(bytes)])
}

const EDITOR = { 'content-type': 'audio/wav', origin: BASE, 'sec-fetch-site': 'same-origin' }
const send = (body, headers = EDITOR, visitor) => fetch(`${URL_}?lang=en`, { method: 'POST', body, headers: { ...headers, ...(visitor ? { 'x-forwarded-for': visitor } : {}) } })

/** 소리를 보내다 마는 요청: 머리만 보내고 붙들고 있는다(그동안 그 방문자의 자리 하나와 「받는 중」 자리 하나를 쥔다). stop() 으로 끊는다. */
function holding(visitor) {
  const abort = new AbortController()
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(wav(1).subarray(0, 44))
    },
  })
  const done = fetch(`${URL_}?lang=en`, { method: 'POST', body, duplex: 'half', signal: abort.signal, headers: { ...EDITOR, 'x-forwarded-for': visitor } }).then(
    (response) => response.status,
    () => 'stopped',
  )
  return { done, stop: () => abort.abort() }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

;(async () => {
  const out = []
  const ok = (name, cond, extra = '') => out.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)

  const health = await fetch(`${BASE}/api/asr/health`)
  const info = await health.json()
  ok('1 the speech server is ready', health.status === 200 && info.ready === true, `${health.status} ${info.model} on ${info.device}`)

  // ── 누가 보낸 요청인가 ──
  const mine = await send(wav(1))
  const heard = await mine.json()
  ok('2 the editor’s kind of request is transcribed', mine.status === 200 && heard.duration === 1 && Array.isArray(heard.tokens), `${mine.status} ${JSON.stringify(heard).slice(0, 80)}`)
  ok('2 silence comes back as no words at all — the model is not asked to invent any', heard.text === '' && heard.tokens.length === 0, JSON.stringify(heard).slice(0, 120))
  ok('2 a tool without a browser (no Origin) is accepted', (await send(wav(1), { 'content-type': 'audio/wav' })).status === 200)
  const other = await send(wav(1), { ...EDITOR, origin: 'https://evil.example' })
  ok('3 a request opened by another site is refused', other.status === 403 && (await other.json()).error === 'cross_site', String(other.status))
  ok('3 sec-fetch-site: cross-site is refused', (await send(wav(1), { ...EDITOR, 'sec-fetch-site': 'cross-site' })).status === 403)
  const form = await send(wav(1), { ...EDITOR, 'content-type': 'text/plain' })
  ok('3 a form-style body (text/plain) is refused', form.status === 415 && (await form.json()).error === 'bad_type', String(form.status))

  // ── 무엇을 받는가 ──
  const junk = await send(Buffer.from('definitely not audio'))
  ok('4 something that is not audio answers 400, not a server error', junk.status === 400 && (await junk.json()).error === 'bad_audio', String(junk.status))
  ok('4 a file cut one byte short is still transcribed', (await send(wav(1).subarray(0, 44 + 31999))).status === 200)
  const started = Date.now()
  const long = await send(wav(630))
  ok('4 audio longer than the limit is refused quickly', long.status === 413 && (await long.json()).maxSeconds === info.maxSeconds && Date.now() - started < 5000, `${long.status} in ${Date.now() - started}ms`)

  // ── 한 방문자의 몫, 받는 중인 요청의 한도 ──
  const first = [holding('203.0.113.50'), holding('203.0.113.50')]
  await pause(600)
  const t0 = Date.now()
  const third = await send(wav(1), EDITOR, '203.0.113.50')
  ok('5 one visitor holding two requests: the third is told “busy” at once', third.status === 503 && (await third.json()).error === 'busy' && Date.now() - t0 < 2000, `${third.status} in ${Date.now() - t0}ms`)
  ok('5 another visitor still gets in', (await send(wav(1), EDITOR, '203.0.113.51')).status === 200)
  const more = [52, 53, 54, 55, 56, 57].map((n) => holding(`203.0.113.${n}`))
  await pause(600)
  const full = await send(wav(1), EDITOR, '203.0.113.60')
  ok('6 eight uploads in progress: a new one is told “busy” before its audio is read', full.status === 503, String(full.status))
  for (const held of [...first, ...more]) held.stop()
  await Promise.all([...first, ...more].map((held) => held.done))
  await pause(600)
  ok('6 the places come back when those requests end', (await send(wav(1), EDITOR, '203.0.113.60')).status === 200 && (await send(wav(1), EDITOR, '203.0.113.50')).status === 200)

  console.log(out.join('\n'))
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
