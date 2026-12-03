// 화면 시험에 넣을 영상 넷을 만든다(ffmpeg 필요). 저장소의 예시 영상을 이어 붙이고 소리를 넣는다 — 내보내기·받아쓰기 시험이 소리까지 보기 때문이다.
// 말소리는 들어 있지 않다(받아쓰기 정확도는 이 시험들이 재지 않는다). 다만 소리의 크기는 말처럼 오르내린다(1초에 서너 번):
// 편집기는 크기가 내내 고른 소리(무음·웅웅거림·고른 잡음)를 「말이 없다」고 보고 받아쓰기 서버로 보내지 않는다(src/speech/silence.ts).
//   e2e/media/talk.mp4    24초 · 1280×720 · 크기가 오르내리는 음(220Hz)
//   e2e/media/long70.mp4  70초 · 1280×720 · 크기가 오르내리는 음(330Hz) — 무료 요금제의 1분 한도, 긴 영상의 타임라인 밀기·확대
//   e2e/media/late.mp4    talk.mp4 와 같되 소리가 영상보다 0.5초 늦게 시작한다(소리를 영상의 시각에 맞춰 꺼내는지 — listen 시험)
//   e2e/media/hum.mp4     8초 · 크기가 내내 고른 음(220Hz) — 말이 없는 영상(받아쓰기 서버로 보내지 않는지 — listen 시험)
//   e2e/media/said.mp4    진짜 말소리(영어 세 문장, ffmpeg 의 flite 로 만든 목소리) — 가운데 문장만 20dB 작다. 진짜 받아쓰기 서버로 끝까지 보는 said 시험.
//                         문장이 놓인 시각은 said.json 에 적는다. ffmpeg 에 flite 가 없으면 만들지 않는다(said 시험은 건너뛴다)
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const out = path.join(__dirname, 'media')
fs.mkdirSync(out, { recursive: true })

/** steady: 크기가 내내 고른 음(말이 없는 영상). 아니면 크기가 말처럼 오르내린다(작을 때 35% · 클 때 100%, 0.3초마다 한 번 — 음높이는 그대로) */
function make(name, clip, seconds, tone, { steady = false } = {}) {
  const target = path.join(out, name)
  const swell = steady ? '1' : '(0.35+0.65*abs(sin(2*PI*1.7*t)))'
  execFileSync(
    'ffmpeg',
    [
      '-y', '-v', 'error',
      '-stream_loop', String(Math.ceil(seconds / 10)), '-i', path.join(root, 'public', 'media', clip),
      '-f', 'lavfi', '-i', `aevalsrc=sin(2*PI*${tone}*t)*${swell}:sample_rate=48000`,
      '-t', String(seconds), '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-r', '30',
      '-c:a', 'aac', '-b:a', '96k', '-af', 'volume=0.05', '-movflags', '+faststart',
      target,
    ],
    { stdio: 'inherit' },
  )
  console.log(`${path.relative(root, target)} · ${(fs.statSync(target).size / 1e6).toFixed(1)}MB`)
}

make('talk.mp4', 'podcast-a.mp4', 24, 220)
make('long70.mp4', 'studio.mp4', 70, 330)
make('hum.mp4', 'podcast-a.mp4', 8, 220, { steady: true })

// 소리만 0.5초 늦춘다(다시 만들지 않고 그대로 옮겨 담는다)
const late = path.join(out, 'late.mp4')
execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', path.join(out, 'talk.mp4'), '-itsoffset', '0.5', '-i', path.join(out, 'talk.mp4'), '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', late], { stdio: 'inherit' })
console.log(`${path.relative(root, late)} · ${(fs.statSync(late).size / 1e6).toFixed(1)}MB`)

// ── 진짜 말소리(said.mp4) ──
// 목소리는 ffmpeg 에 든 flite 로 만든다(녹음을 저장소에 넣지 않으려고). 숫자·쉼표가 없는 문장만 — 받아쓰기가 「15」「fifteen」처럼 달리 적지 않게.
const SAID = [
  { text: 'Welcome back to the channel. Today we are making a simple tomato pasta.', volume: 0 },
  { text: 'You only need a few ingredients and it does not take long.', volume: -20 },
  { text: 'Stay until the end because the last step makes all the difference.', volume: 0 },
]
const GAP = 0.4
const hasFlite = /\bflite\b/.test(execFileSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
if (!hasFlite) {
  console.log('said.mp4 는 만들지 않았다: 이 ffmpeg 에 flite(말소리 합성)가 없다 — said 시험은 건너뛴다')
} else {
  const seconds = (file) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim())
  const parts = SAID.map((sentence, i) => {
    const text = path.join(out, `said-${i}.txt`)
    const wav = path.join(out, `said-${i}.wav`)
    fs.writeFileSync(text, sentence.text)
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `flite=textfile=${text}:voice=slt`, '-ar', '48000', '-ac', '1', wav], { stdio: 'inherit' })
    fs.rmSync(text)
    return { ...sentence, wav, seconds: seconds(wav) }
  })
  // 문장 · 틈 · 문장 · 틈 · 문장 순으로 잇는다(앞에도 틈 하나)
  let at = GAP
  const spans = parts.map((part) => {
    const span = { text: part.text, volume: part.volume, start: Math.round(at * 1000) / 1000, end: Math.round((at + part.seconds) * 1000) / 1000 }
    at += part.seconds + GAP
    return span
  })
  const total = Math.ceil(at + 0.5)
  const chain = parts.map((part, i) => `[${i + 1}:a]volume=${part.volume}dB,adelay=${Math.round(spans[i].start * 1000)}:all=1[s${i}]`).join(';')
  const said = path.join(out, 'said.mp4')
  execFileSync(
    'ffmpeg',
    [
      '-y', '-v', 'error',
      '-stream_loop', String(Math.ceil(total / 10)), '-i', path.join(root, 'public', 'media', 'podcast-a.mp4'),
      ...parts.flatMap((part) => ['-i', part.wav]),
      '-filter_complex', `${chain};${parts.map((_, i) => `[s${i}]`).join('')}amix=inputs=${parts.length}:normalize=0,apad[a]`,
      '-t', String(total), '-map', '0:v:0', '-map', '[a]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-r', '30',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-movflags', '+faststart',
      said,
    ],
    { stdio: 'inherit' },
  )
  for (const part of parts) fs.rmSync(part.wav)
  fs.writeFileSync(path.join(out, 'said.json'), JSON.stringify({ seconds: total, sentences: spans }, null, 1))
  console.log(`${path.relative(root, said)} · ${(fs.statSync(said).size / 1e6).toFixed(1)}MB · ${spans.map((span) => `${span.start}–${span.end}s`).join(' · ')}`)
}
