import { describe, expect, it } from 'vitest'
import { FAINT, isSilent } from './silence'
import { frameEnergy, soundFrames, speechFrames } from './sound'
import { clicks, hiss, join, talk } from './testSounds'

/** [주변보다 큰 구간 수, 그 가운데 말일 수 있는 구간 수] — 거를 때의 너그러운 기준으로 */
const count = (samples: Float32Array) => {
  const { energy } = frameEnergy(samples)
  const sound = soundFrames(energy, FAINT)
  const total = (frames: Uint8Array) => frames.reduce((sum, value) => sum + value, 0)
  return [total(sound), total(speechFrames(energy, sound, FAINT))]
}
const zeros = (seconds: number) => new Float32Array(seconds * 16000)

// 서버 시험(server/asr/tests/test_audio.py)이 같은 소리에 같은 답을 기대한다 — 두 쪽의 계산이 어긋나면 한쪽이 깨진다
describe('말소리가 없는 소리 거르기', () => {
  it('구간 수가 서버와 같다(같은 소리 · 같은 기준)', () => {
    expect(count(talk(10, 0.3))).toEqual([265, 265])
    expect(count(talk(1, 0.3))).toEqual([24, 24])
    expect(count(talk(0.3, 0.3))).toEqual([9, 9])
    expect(count(talk(10, 0.1, 1, 0.03))).toEqual([256, 256])
    expect(count(talk(10, 0.1, 1, 0.3))).toEqual([235, 235])
    expect(count(talk(10, 0.1, 1, 0.5))).toEqual([170, 137])
    expect(count(join(zeros(14), talk(2, 0.05), zeros(14)))).toEqual([65, 65])
    expect(count(join(talk(20, 0.2), hiss(11.3, 0.05, 3), talk(7.01, 0.004, 5)))).toEqual([832, 772])
    expect(count(hiss(5, 0.3))).toEqual([0, 0])
    expect(count(clicks(30, 0.3))).toEqual([22, 0])
    expect(count(join(hiss(3, 0.05), zeros(3)))).toEqual([64, 0])
    expect(count(join(zeros(3), hiss(3, 0.05)))).toEqual([64, 0])
    expect(count(join(hiss(3, 0.005), hiss(3, 0.05, 2)))).toEqual([63, 0])
    expect(count(join(hiss(4, 0.005), hiss(0.3, 0.05, 2), hiss(4, 0.005, 3)))).toEqual([12, 0])
  })

  it('소리가 없거나 너무 짧으면 말이 없는 것이다', () => {
    expect(isSilent(new Float32Array(0))).toBe(true)
    expect(isSilent(zeros(1))).toBe(true)
    expect(isSilent(zeros(30))).toBe(true)
    // 0.15초에 못 미치면 낱말 하나도 들어가지 않는다
    expect(isSilent(talk(0.14, 0.3))).toBe(true)
  })

  it('내내 고른 잡음은 크든 작든 말이 없는 것이다(모델은 이런 소리에 말을 지어낸다)', () => {
    expect(isSilent(hiss(5, 0.0005))).toBe(true)
    expect(isSilent(hiss(5, 0.02))).toBe(true)
    expect(isSilent(hiss(5, 0.3))).toBe(true)
    expect(isSilent(hiss(600, 0.1))).toBe(true)
  })

  it('낮은 웅웅거림과 딸깍 소리도 말이 아니다', () => {
    const hum = new Float32Array(10 * 16000).map((_, i) => 0.2 * Math.sin((2 * Math.PI * 60 * i) / 16000))
    expect(isSilent(hum)).toBe(true)
    expect(isSilent(clicks(30, 0.3))).toBe(true)
  })

  it('고른 잡음이 켜지고 꺼지거나 크기가 바뀌는 것도 말이 아니다(장면이 바뀌며 달라지는 바탕 소리)', () => {
    expect(isSilent(join(hiss(3, 0.05), zeros(3)))).toBe(true)
    expect(isSilent(join(zeros(3), hiss(3, 0.05)))).toBe(true)
    expect(isSilent(join(hiss(3, 0.005), hiss(3, 0.05, 2)))).toBe(true)
    expect(isSilent(join(hiss(4, 0.005), hiss(0.3, 0.05, 2), hiss(4, 0.005, 3)))).toBe(true)
  })

  it('말처럼 오르내리는 소리는 거르지 않는다', () => {
    expect(isSilent(talk(10, 0.3))).toBe(false)
    expect(isSilent(talk(0.3, 0.3))).toBe(false)
    // 쉬는 데 없이 이어지는 1초짜리도
    expect(isSilent(talk(1, 0.3))).toBe(false)
  })

  it('소음에 묻힌 말도 거르지 않는다 — 소음이 말만큼 크거나 몇 배 커도(모델은 그런 말도 꽤 알아듣는다)', () => {
    // 2026-12-03: 문턱이 6dB · 3dB 였을 때는 소음이 말만큼 큰 실제 음성 90개 가운데 7개를, 소음이 1.8배 크면 87개를 말이 없다고 버렸다
    expect(isSilent(talk(10, 0.1, 1, 0.05))).toBe(false)
    expect(isSilent(talk(10, 0.1, 1, 0.1))).toBe(false)
    expect(isSilent(talk(10, 0.1, 1, 0.3))).toBe(false)
    expect(isSilent(talk(10, 0.1, 1, 0.5))).toBe(false)
  })

  it('아주 작게 녹음된 말(가장 큰 값이 최대의 0.3%)도 거르지 않는다', () => {
    // 2026-12-03: 크기만 보던 때는 이런 실제 음성 4개(가장 큰 값 0.3~0.5%)를 말이 없다고 걸렀다
    expect(isSilent(talk(10, 0.003))).toBe(false)
    // 사실상 들리지 않는 크기(최대의 0.02%)는 거른다
    expect(isSilent(talk(10, 0.0002))).toBe(true)
  })

  it('긴 무음이나 잡음 가운데 잠깐 나오는 말도 놓치지 않는다', () => {
    expect(isSilent(join(zeros(14), talk(2, 0.05), zeros(14)))).toBe(false)
    const noisy = hiss(30, 0.002)
    noisy.set(talk(0.25, 0.05), 200000)
    expect(isSilent(noisy)).toBe(false)
  })
})
