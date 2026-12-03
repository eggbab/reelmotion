import { describe, expect, it } from 'vitest'
import { levelSpeech } from './level'
import { hiss, join, rms, talk } from './testSounds'

const RATE = 16000
const loudest = (samples: Float32Array) => samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0)

describe('한 녹음 안의 작은 말 키우기', () => {
  it('크기가 고른 녹음은 건드리지 않는다(받은 배열을 그대로 돌려준다)', () => {
    for (const samples of [talk(10, 0.3), talk(10, 0.003), talk(10, 0.1, 1, 0.03), talk(1, 0.3)]) expect(levelSpeech(samples)).toBe(samples)
    // 절반 크기(6dB)까지의 차이는 모델이 그대로 듣는다 — 손대지 않는다
    const slight = join(talk(8, 0.5), talk(8, 0.3, 2))
    expect(levelSpeech(slight)).toBe(slight)
  })

  it('말이 없는 소리는 건드리지 않는다', () => {
    for (const samples of [new Float32Array(0), new Float32Array(100), new Float32Array(5 * RATE), hiss(10, 0.1)]) expect(levelSpeech(samples)).toBe(samples)
  })

  it('큰 말 뒤의 훨씬 작은 말을 큰 말의 절반 크기까지 키운다', () => {
    const mixed = join(talk(8, 0.5), talk(8, 0.02, 2))
    const leveled = levelSpeech(mixed)
    expect(leveled).not.toBe(mixed)
    expect(leveled).toHaveLength(mixed.length)
    // 작은 쪽: 0.02 → 0.25 쯤(12.5배)
    const gain = rms(leveled, 9 * RATE, 16 * RATE) / rms(mixed, 9 * RATE, 16 * RATE)
    expect(gain).toBeGreaterThan(12)
    expect(gain).toBeLessThan(13.5)
    // 조용한 말이 시작하는 곳부터 바로 커진다
    expect(rms(leveled, 8.05 * RATE, 8.6 * RATE) / rms(mixed, 8.05 * RATE, 8.6 * RATE)).toBeGreaterThan(12)
    // 큰 쪽은 한 표본도 달라지지 않는다
    for (let i = 0; i < 8 * RATE; i++) if (leveled[i] !== mixed[i]) throw new Error(`${i / RATE}초에서 큰 말이 달라졌다`)
    // 키운 소리가 큰 말보다 커지지 않는다
    expect(loudest(leveled)).toBeLessThanOrEqual(0.5)
  })

  it('작은 말이 앞에 있어도 키운다', () => {
    const mixed = join(talk(8, 0.02, 2), talk(8, 0.5))
    const leveled = levelSpeech(mixed)
    const gain = rms(leveled, 0, 7 * RATE) / rms(mixed, 0, 7 * RATE)
    expect(gain).toBeGreaterThan(12)
    expect(gain).toBeLessThan(13.5)
    for (let i = 8 * RATE; i < 16 * RATE; i++) if (leveled[i] !== mixed[i]) throw new Error(`${i / RATE}초에서 큰 말이 달라졌다`)
  })

  it('큰 말 사이에 낀 작은 말도 처음부터 끝까지 키운다(큰 말 없이 3초 넘게 이어질 때)', () => {
    for (const seconds of [3, 4, 6]) {
      const mixed = join(talk(8, 0.5), talk(seconds, 0.02, 2), talk(8, 0.5, 3))
      const leveled = levelSpeech(mixed)
      // 0.5초 토막마다 — 가운데가 비지 않는다
      for (let at = 8; at + 0.5 <= 8 + seconds; at += 0.5) {
        const sound = rms(mixed, at * RATE, (at + 0.5) * RATE)
        if (sound > 0.001) expect(rms(leveled, at * RATE, (at + 0.5) * RATE) / sound, `${seconds}초짜리의 ${at - 8}초`).toBeGreaterThan(12)
      }
      for (let i = 0; i < 8 * RATE; i++) if (leveled[i] !== mixed[i]) throw new Error(`앞의 큰 말이 ${i / RATE}초에서 달라졌다`)
      for (let i = (8 + seconds) * RATE; i < mixed.length; i++) if (leveled[i] !== mixed[i]) throw new Error(`뒤의 큰 말이 ${i / RATE}초에서 달라졌다`)
    }
  })

  it('큰 말 사이에 짧게 끼어든 작은 말은 키우지 못한다(알려진 한계)', () => {
    const mixed = join(talk(8, 0.5), talk(2, 0.02, 2), talk(8, 0.5, 3))
    const leveled = levelSpeech(mixed)
    expect(rms(leveled, 8 * RATE, 10 * RATE) / rms(mixed, 8 * RATE, 10 * RATE)).toBeLessThan(1.1)
  })

  it('많아야 50배까지만 키운다', () => {
    const far = join(talk(8, 0.9), talk(8, 0.001, 2))
    const leveled = levelSpeech(far)
    expect(rms(leveled, 9 * RATE, 16 * RATE) / rms(far, 9 * RATE, 16 * RATE)).toBeCloseTo(50, 1)
  })

  it('작은 말 사이에 섞인 큰 소리는 키우지 않고, 넘치지도 않는다', () => {
    const peaky = join(talk(8, 0.5), talk(8, 0.02, 2))
    for (let i = 12 * RATE; i < 12 * RATE + 40; i++) peaky[i] = 0.9
    const leveled = levelSpeech(peaky)
    expect(loudest(leveled)).toBeCloseTo(0.9, 5)
    // 그 둘레의 작은 말은 그대로 키운다
    expect(rms(leveled, 11 * RATE, 11.9 * RATE) / rms(peaky, 11 * RATE, 11.9 * RATE)).toBeGreaterThan(12)
  })

  it('잠깐의 큰 소리(0.3초)가 있으면 나머지 작은 말을 그 절반 크기까지 키운다', () => {
    const quiet = join(talk(8, 0.02, 2), talk(8, 0.02, 3))
    quiet.set(talk(0.3, 0.6, 5), 8 * RATE)
    const leveled = levelSpeech(quiet)
    expect(rms(leveled, 2 * RATE, 6 * RATE) / rms(quiet, 2 * RATE, 6 * RATE)).toBeGreaterThan(10)
    expect(loudest(leveled)).toBeLessThanOrEqual(0.6)
  })

  it('큰 말 뒤의 고른 잡음은 옆의 작은 말보다 더 키우지 않는다', () => {
    const mixed = join(talk(8, 0.5), hiss(1.5, 0.004, 4), new Float32Array(RATE), talk(8, 0.02, 2))
    const leveled = levelSpeech(mixed)
    const speech = rms(leveled, 12 * RATE, 18 * RATE) / rms(mixed, 12 * RATE, 18 * RATE)
    expect(speech).toBeGreaterThan(12)
    expect(rms(leveled, 8.2 * RATE, 9.3 * RATE) / rms(mixed, 8.2 * RATE, 9.3 * RATE)).toBeLessThanOrEqual(speech)
  })

  it('1초에 못 미치는 작은 소리는 말인지 알 수 없어 키우지 않는다', () => {
    const short = join(talk(8, 0.5), new Float32Array(RATE), talk(0.75, 0.02, 2), new Float32Array(RATE), talk(8, 0.5, 3))
    expect(levelSpeech(short)).toBe(short)
  })

  it('구간을 못 채운 꼬리도 마지막 배수로 키운다', () => {
    const mixed = join(talk(8, 0.5), talk(8, 0.02, 2), talk(0.01, 0.02, 3))
    const leveled = levelSpeech(mixed)
    expect(leveled).toHaveLength(mixed.length)
    const tail = mixed.length - 100
    expect(rms(leveled, tail) / rms(mixed, tail)).toBeGreaterThan(12)
  })
})
