/**
 * 시험에서 쓰는 소리. 서버 시험(server/asr/tests/sounds.py)과 숫자 하나까지 같은 소리를 만든다 —
 * 두 쪽의 「말이 없는 소리 거르기」가 같은 소리에 같은 답을 내는지 보려고. 한쪽을 고치면 다른 쪽도 고칠 것.
 */
const RATE = 16000

/** 정해진 차례로 나오는 잡음(-0.5 ~ 0.5). 씨앗이 같으면 늘 같다 */
export function noise(length: number, seed = 1): Float64Array {
  const out = new Float64Array(length)
  let state = seed >>> 0
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    out[i] = state / 4294967296 - 0.5
  }
  return out
}

/** 내내 고른 잡음(바람 소리·기계 소리처럼). level 은 가장 큰 값 */
export function hiss(seconds: number, level: number, seed = 1): Float32Array {
  const length = Math.round(seconds * RATE)
  const raw = noise(length, seed)
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) out[i] = raw[i] * 2 * level
  return out
}

/**
 * 말처럼 오르내리는 소리: 0.25초짜리 마디가 1.6초 이어지고 0.4초 쉰다. level 은 가장 큰 값.
 * floor 는 쉬는 동안에도 깔리는 고른 잡음의 가장 큰 값.
 */
export function talk(seconds: number, level: number, seed = 1, floor = 0): Float32Array {
  const length = Math.round(seconds * RATE)
  const raw = noise(length, seed)
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const p = (i % 4000) / 4000
    const speaking = i % 32000 < 25600 ? 4 * p * (1 - p) : 0
    out[i] = raw[i] * 2 * (level * speaking + floor)
  }
  return out
}

/** 고른 잡음 위에 2.7초마다 딸깍 소리(5ms) */
export function clicks(seconds: number, level: number, seed = 1): Float32Array {
  const length = Math.round(seconds * RATE)
  const raw = noise(length, seed)
  const out = new Float32Array(length)
  const first = Math.round(1.3 * RATE)
  const every = Math.round(2.7 * RATE)
  for (let i = 0; i < length; i++) {
    const click = i >= first && (i - first) % every < 80 ? level : 0
    out[i] = raw[i] * 2 * (level * 0.02) + click
  }
  return out
}

/** 이어 붙이기 */
export function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** from ~ to(표본 번호, 반올림한다) 의 소리 크기 */
export const rms = (samples: Float32Array, from = 0, to = samples.length) => {
  const start = Math.round(from)
  const end = Math.round(to)
  let sum = 0
  for (let i = start; i < end; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / Math.max(1, end - start))
}
