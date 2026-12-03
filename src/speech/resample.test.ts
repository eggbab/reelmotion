import { describe, expect, it } from 'vitest'
import { createResampler, resample } from './resample'

const sine = (hz: number, rate: number, seconds: number, amp = 0.5) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate))
const rms = (x: Float32Array, from = 0, to = x.length) => {
  let sum = 0
  for (let i = from; i < to; i++) sum += x[i] * x[i]
  return Math.sqrt(sum / (to - from))
}

describe('소리 빠르기 바꾸기(받아쓰기는 1초에 16,000개를 받는다)', () => {
  it('길이는 비율대로, 고른 소리(DC)는 그대로', () => {
    const out = resample(new Float32Array(48000).fill(0.25), 48000, 16000)
    expect(Math.abs(out.length - 16000)).toBeLessThanOrEqual(1)
    // 양 끝(창의 절반)을 뺀 가운데는 0.25
    for (let i = 200; i < out.length - 200; i += 997) expect(out[i]).toBeCloseTo(0.25, 3)
  })

  it('말소리 대역(1kHz)은 그대로 지나간다 — 48,000·44,100·32,000 에서', () => {
    for (const rate of [48000, 44100, 32000]) {
      const out = resample(sine(1000, rate, 1), rate, 16000)
      const expected = sine(1000, 16000, 1)
      let worst = 0
      for (let i = 400; i < out.length - 400; i++) worst = Math.max(worst, Math.abs(out[i] - expected[i]))
      expect(worst, String(rate)).toBeLessThan(0.005)
    }
  })

  it('7kHz 도 거의 그대로(치찰음 ㅅ·s 가 있는 곳)', () => {
    const out = resample(sine(7000, 48000, 1), 48000, 16000)
    expect(rms(out, 400, out.length - 400) / rms(sine(7000, 16000, 1))).toBeGreaterThan(0.9)
  })

  it('8kHz 를 넘는 소리는 걸러 낸다 — 거르지 않으면 낮은 소리로 접혀 들어와(12kHz → 4kHz) 말소리에 섞인다', () => {
    for (const hz of [9500, 12000, 15000, 20000]) {
      const out = resample(sine(hz, 48000, 1), 48000, 16000)
      // 0.5 크기의 소리가 100분의 1(−40dB) 아래로
      expect(rms(out, 400, out.length - 400), String(hz)).toBeLessThan((0.5 / Math.SQRT2) * 0.01)
    }
  })

  it('이미 16,000 이면 그대로, 더 낮은 빠르기(8,000)는 올린다', () => {
    const same = sine(440, 16000, 0.5)
    expect(resample(same, 16000, 16000)).toEqual(same)
    const up = resample(sine(440, 8000, 1), 8000, 16000)
    const expected = sine(440, 16000, 1)
    let worst = 0
    for (let i = 400; i < up.length - 400; i++) worst = Math.max(worst, Math.abs(up[i] - expected[i]))
    expect(worst).toBeLessThan(0.005)
  })

  it('조각으로 나눠 넣어도 한 번에 넣은 것과 같다(영상에서 흘려 읽을 때)', () => {
    const input = Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i * 0.05) * 0.4 + Math.sin(i * 0.31) * 0.2)
    const whole = resample(input, 44100, 16000)
    const resampler = createResampler(44100, 16000)
    const parts: Float32Array[] = []
    let at = 0
    for (const size of [1, 1024, 7, 4096, 333, 9999, 2048, 50000]) {
      parts.push(resampler.push(input.subarray(at, Math.min(input.length, at + size))))
      at = Math.min(input.length, at + size)
    }
    parts.push(resampler.flush())
    const joined = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
    let offset = 0
    for (const part of parts) {
      joined.set(part, offset)
      offset += part.length
    }
    expect(joined.length).toBe(whole.length)
    for (let i = 0; i < whole.length; i++) expect(joined[i]).toBeCloseTo(whole[i], 6)
  })
})
