import { FRAME, SortedValues, frameEnergy, soundFrames, speechFrames } from './sound'

/**
 * 한 녹음 안에서 눈에 띄게 작은 말을 키운다(받아쓰기 서버로 보내기 전에 — server.ts).
 *
 * 서버 모델은 한 번에 받은 소리를 가장 큰 소리에 맞춰 듣는다. 그래서 큰 말과 작은 말이 섞여 있으면 작은 말을 통째로 빼먹는다
 * (2026-12-03 실측: 서로 다른 크기의 두 음성을 이어 붙였을 때 크기 차이 10dB 까지는 모두 들었고 12dB 부터 빼먹기 시작했다 —
 * 마이크에서 먼 사람·작게 말하는 두 번째 사람의 말이 사라진다). 작은 말을 가장 큰 말의 절반 크기(-6dB)까지 올려 주면 빼먹지 않는다.
 *
 * 평소 녹음은 건드리지 않는다: 큰 말이 없는 SPAN 동안 이어지는 말소리가 가장 큰 말의 절반에 못 미칠 때만 키운다. 손댈 곳이 없으면 받은 배열을 그대로 돌려준다.
 * - 말소리 크기: SPAN 길이의 창마다, 그 안의 말 구간(sound.ts)들의 95번째 백분위. 말 구간이 MIN_SPAN 에 못 미치는 창은 믿지 않는다
 *   (짧은 숨소리·잡음을 말로 보고 키우지 않게). 가장 큰 창의 크기가 「가장 큰 말」이다.
 * - 구간마다, 그 구간을 품은 창들 가운데 가장 조용한 창의 크기를 따른다 — 큰 말 사이에 낀 작은 말도, 큰 말이 없는 창이 하나라도 있으면 처음부터 끝까지 키운다.
 * - 어떤 소리도 가장 큰 말의 절반보다 크게는 키우지 않는다(큰 말의 끝자락, 작은 말 사이에 섞인 큰 소리).
 * - 배수는 로그 눈금으로 잇고 0.125초에 걸쳐 고르게 한 뒤, 넘치지 않게 막는다.
 * 한계: 말과 다른 소리를 크기의 오르내림으로만 가르므로, 큰 말이 없는 동안 1초 넘게 이어지는 작은 소리(뒤에서 들리는 다른 사람의 말·음악)도 함께 커진다.
 * SPAN 보다 짧게 끼어드는 작은 말(짧은 맞장구)은 키우지 못한다.
 */

/** 말소리 크기를 보는 창 */
const SPAN = 120
/** 창 안에 말 구간이 이만큼(1초)은 있어야 그 크기를 믿는다 */
const MIN_SPAN = 40
/** 가장 큰 말보다 이만큼(6dB) 넘게 작은 말만 키운다 — 그 크기까지 */
const KNEE = 2
/** 가장 크게 키우는 배수(34dB) */
const MAX_GAIN = 50
/** 배수를 고르게 하는 구간 수(0.125초) */
const SMOOTH = 5
/** 둘레 ±50ms 의 가장 큰 소리로 「이 소리가 얼마나 큰가」를 본다 */
const REACH = 2
const CEILING = 0.98

/** levels[j] = energy[j .. j+size) 가운데 말 구간의 95번째 백분위(말 구간이 MIN_SPAN 보다 적으면 NaN) */
function spanLevels(energy: Float64Array, speech: Uint8Array, size: number): Float64Array {
  const levels = new Float64Array(energy.length - size + 1)
  const window = new SortedValues()
  for (let i = 0; i < size; i++) if (speech[i]) window.add(energy[i])
  for (let j = 0; j < levels.length; j++) {
    if (j > 0) {
      if (speech[j - 1]) window.remove(energy[j - 1])
      if (speech[j + size - 1]) window.add(energy[j + size - 1])
    }
    levels[j] = window.size >= MIN_SPAN ? window.at(0.95) : Number.NaN
  }
  return levels
}

/** 구간마다의 배수. 손댈 곳이 없으면 null */
export function speechGains(energy: Float64Array, peak: Float64Array): Float64Array | null {
  const count = energy.length
  if (count < MIN_SPAN) return null
  const size = Math.min(SPAN, count)
  const levels = spanLevels(energy, speechFrames(energy, soundFrames(energy)), size)
  let loudest = 0
  for (const level of levels) if (level > loudest) loudest = level
  if (loudest === 0) return null
  // 아는 구간의 배수(로그). 모르는 구간은 양옆을 곧게 잇는다(양 끝은 가까운 값)
  const log = new Float64Array(count)
  const last = levels.length - 1
  let most = 1
  let from = -1
  for (let i = 0; i < count; i++) {
    // 이 구간을 품은 창(시작이 i-size+1 … i) 가운데 가장 조용한 말소리 크기
    let low = Number.NaN
    for (let j = Math.max(i - size + 1, 0); j <= Math.min(i, last); j++) if (levels[j] < low || Number.isNaN(low)) low = levels[j]
    if (Number.isNaN(low)) continue
    const wanted = Math.min(Math.max(loudest / KNEE / low, 1), MAX_GAIN)
    most = Math.max(most, wanted)
    log[i] = Math.log(wanted)
    if (from < 0) for (let k = 0; k < i; k++) log[k] = log[i]
    else {
      const slope = (log[i] - log[from]) / (i - from)
      for (let k = from + 1; k < i; k++) log[k] = slope * (k - from) + log[from]
    }
    from = i
  }
  if (most <= 1.0001) return null
  for (let k = from + 1; k < count; k++) log[k] = log[from]
  const gain = new Float64Array(count)
  const reach = (SMOOTH - 1) / 2
  most = 1
  for (let i = 0; i < count; i++) {
    let sum = 0
    for (let k = i - reach; k <= i + reach; k++) sum += log[Math.min(Math.max(k, 0), count - 1)]
    let local = 0
    for (let k = Math.max(i - REACH, 0); k <= Math.min(i + REACH, count - 1); k++) local = Math.max(local, energy[k])
    const near = Math.max(peak[i], peak[Math.max(i - 1, 0)], peak[Math.min(i + 1, count - 1)])
    gain[i] = Math.min(Math.exp(sum / SMOOTH), Math.max(1, loudest / KNEE / Math.max(local, 1e-12)), Math.max(1, CEILING / Math.max(near, 1e-9)))
    most = Math.max(most, gain[i])
  }
  return most <= 1.0001 ? null : gain
}

/** 조용한 말을 키운 소리. 손댈 곳이 없으면 받은 배열을 그대로 돌려준다(16kHz 한 채널) */
export function levelSpeech(samples: Float32Array): Float32Array {
  const { energy, peak } = frameEnergy(samples)
  const gain = speechGains(energy, peak)
  if (!gain) return samples
  const out = new Float32Array(samples.length)
  const last = gain.length - 1
  for (let i = 0; i < samples.length; i++) {
    // 구간 가운데 사이를 곧게 잇는다(맨 앞·맨 뒤는 가까운 구간의 배수)
    const position = (i - FRAME / 2) / FRAME
    const index = Math.floor(position)
    const factor =
      position <= 0 ? gain[0] : index >= last ? gain[last] : ((gain[index + 1] - gain[index]) / FRAME) * (i - (index + 0.5) * FRAME) + gain[index]
    out[i] = Math.min(1, Math.max(-1, samples[i] * Math.fround(factor)))
  }
  return out
}
