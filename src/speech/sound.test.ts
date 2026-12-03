import { describe, expect, it } from 'vitest'
import { FRAME, SortedValues, frameEnergy, pick, soundFrames, speechFrames } from './sound'
import { clicks, hiss, join, talk } from './testSounds'

const total = (frames: Uint8Array) => frames.reduce((sum, on) => sum + on, 0)
/** [주변보다 뚜렷이 큰 구간 수, 그 가운데 말 같은 덩어리에 든 수] */
const count = (samples: Float32Array) => {
  const { energy } = frameEnergy(samples)
  const sound = soundFrames(energy)
  return [total(sound), total(speechFrames(energy, sound))]
}

describe('소리에서 말일 수 있는 구간 찾기', () => {
  it('25ms 구간마다 크기와 가장 큰 표본을 재고, 구간을 못 채운 꼬리는 보지 않는다', () => {
    const samples = new Float32Array(FRAME * 3 + 123)
    for (let i = FRAME; i < FRAME * 2; i++) samples[i] = i % 2 ? 0.5 : -0.5
    samples[FRAME * 3 + 50] = 0.9
    const { energy, peak } = frameEnergy(samples)
    expect(energy).toHaveLength(3)
    expect(energy[1]).toBeCloseTo(0.5, 2)
    expect(energy[2]).toBeLessThan(0.01)
    expect(Array.from(peak)).toEqual([0, 0.5, 0])
  })

  it('한쪽으로 쏠린 소리와 낮은 웅웅거림은 크기에서 뺀다(말소리에 없는 대역)', () => {
    const offset = new Float32Array(16000).fill(0.3)
    expect(Math.max(...frameEnergy(offset).energy)).toBeLessThan(1e-6)
    const tone = (hz: number) => new Float32Array(16000).map((_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / 16000))
    const middle = (hz: number) => frameEnergy(tone(hz)).energy[20]
    // 30Hz 웅웅거림은 거의 사라지고, 말소리 대역(300Hz·1kHz)은 그대로 남는다
    expect(middle(30)).toBeLessThan(0.05)
    expect(middle(300)).toBeGreaterThan(0.18)
    expect(middle(1000)).toBeGreaterThan(0.2)
  })

  it('몇 번째 값인지는 서버와 같은 반올림으로 고른다', () => {
    const values = Array.from({ length: 80 }, (_, i) => i)
    expect(pick(values, 80, 0.2)).toBe(16)
    expect(pick(values, 80, 0.95)).toBe(75)
    expect(pick(values, 6, 0.2)).toBe(1)
    expect(pick(values, 1, 0.95)).toBe(0)
    // 딱 절반에 걸리면 올린다(파이썬의 round 는 짝수 쪽으로 가므로 쓰지 않는다)
    expect(pick(values, 6, 0.5)).toBe(3)
  })

  it('정돈된 값 묶음은 넣고 빼도 차례를 지킨다(같은 값이 여럿이어도)', () => {
    const sorted = new SortedValues()
    for (const value of [5, 1, 3, 3, 9, 0]) sorted.add(value)
    expect(sorted.size).toBe(6)
    expect(sorted.at(0)).toBe(0)
    expect(sorted.at(1)).toBe(9)
    sorted.remove(3)
    sorted.remove(0)
    expect(sorted.size).toBe(4)
    expect([sorted.at(0), sorted.at(0.34), sorted.at(0.67), sorted.at(1)]).toEqual([1, 3, 5, 9])
  })

  // 여기는 조용한 말을 키울 때의 엄격한 기준(기본값)이다. 거를 때의 너그러운 기준은 silence.test.ts 가 서버와 맞춰 본다
  it('주변보다 뚜렷이(6dB) 큰 구간과 그 가운데 말 구간을 센다', () => {
    expect(count(talk(10, 0.3))).toEqual([255, 255])
    expect(count(talk(10, 0.1, 1, 0.03))).toEqual([190, 190])
    expect(count(talk(10, 0.1, 1, 0.05))).toEqual([124, 124])
    expect(count(join(new Float32Array(14 * 16000), talk(2, 0.05), new Float32Array(14 * 16000)))).toEqual([65, 65])
    expect(count(talk(0.3, 0.3))).toEqual([9, 9])
    expect(count(hiss(5, 0.3))).toEqual([0, 0])
    expect(count(new Float32Array(16000))).toEqual([0, 0])
  })

  it('소리 구간이 있어도 말 같은 덩어리가 아니면 말 구간이 아니다(딸깍 소리 · 켜졌다 꺼지는 고른 잡음)', () => {
    expect(count(clicks(30, 0.3))).toEqual([22, 0])
    // 잡음이 3초 나다가 꺼진다 · 3초 뒤에 켜진다 · 열 배로 커진다 · 잠깐(0.3초) 커진다
    expect(count(join(hiss(3, 0.05), new Float32Array(48000)))).toEqual([64, 0])
    expect(count(join(new Float32Array(48000), hiss(3, 0.05)))).toEqual([64, 0])
    expect(count(join(hiss(3, 0.005), hiss(3, 0.05, 2)))).toEqual([63, 0])
    expect(count(join(hiss(4, 0.005), hiss(0.3, 0.05, 2), hiss(4, 0.005, 3)))).toEqual([12, 0])
  })

  it('덩어리는 소리 구간이 0.15초 넘게 모이고(0.25초까지의 틈은 잇는다) 그 안의 크기가 오르내려야 말 같은 것이다', () => {
    const speech = (levels: Record<number, number>, length = 200) => {
      const energy = new Float64Array(length).fill(0.001)
      const sound = new Uint8Array(length)
      for (const [at, level] of Object.entries(levels)) {
        energy[Number(at)] = level
        sound[Number(at)] = 1
      }
      return total(speechFrames(energy, sound))
    }
    const run = (from: number, levels: number[], step = 1) => Object.fromEntries(levels.map((level, i) => [from + i * step, level]))
    expect(speech({})).toBe(0)
    // 다섯 구간은 모자라고 여섯 구간부터
    expect(speech(run(10, [0.1, 0.3, 0.5, 0.3, 0.1]))).toBe(0)
    expect(speech(run(10, [0.1, 0.3, 0.5, 0.5, 0.3, 0.1]))).toBe(6)
    // 크기가 고르면(3dB 안) 말이 아니다
    expect(speech(run(10, [0.5, 0.5, 0.52, 0.5, 0.48, 0.5, 0.5, 0.51]))).toBe(0)
    // 틈이 10구간까지면 한 덩어리 — 틈의 조용한 구간도 덩어리 안의 크기로 친다
    expect(speech(run(10, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], 11))).toBe(6)
    expect(speech(run(10, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], 12))).toBe(0)
    // 떨어진 덩어리끼리는 더하지 않는다
    expect(speech({ ...run(10, [0.1, 0.5, 0.3]), ...run(100, [0.1, 0.5, 0.3]) })).toBe(0)
    // 말 같은 덩어리와 아닌 덩어리가 함께 있으면 말 같은 쪽만
    expect(speech({ ...run(10, [0.1, 0.3, 0.5, 0.5, 0.3, 0.1]), ...run(100, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]) })).toBe(6)
  })
})
