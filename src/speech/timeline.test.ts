import { describe, expect, it } from 'vitest'
import { createTimeline, downmix, fitToTimeline } from './timeline'

const tone = (frames: number, value = 0.5) => new Float32Array(frames).fill(value)
/** 첫 소리가 나는 자리(초) — 조용함 뒤 값이 절반을 넘는 첫 칸 */
const onset = (audio: Float32Array, level = 0.25) => audio.findIndex((value) => Math.abs(value) > level) / 16000

describe('영상에서 꺼낸 소리 조각 다루기', () => {
  it('여러 채널은 평균해 한 채널로, 한 채널은 그대로(앞 frames 칸만)', () => {
    expect([...downmix([Float32Array.of(1, 0.5, 9), Float32Array.of(0, 0.5, 9)], 2)]).toEqual([0.5, 0.5])
    expect([...downmix([Float32Array.of(0.25, -0.25, 9)], 2)]).toEqual([0.25, -0.25])
    expect([...downmix([Float32Array.of(0.3), Float32Array.of(0.6), Float32Array.of(0.9)], 1)][0]).toBeCloseTo(0.6)
  })

  it('소리 조각을 영상의 시각에 맞춘다', () => {
    // 이어지는 조각(어긋남 20ms 안)은 그대로
    expect(fitToTimeline(1, 1.0001, 1024, 48000)).toEqual({ silence: 0, skip: 0 })
    expect(fitToTimeline(1, 0.99, 1024, 48000)).toEqual({ silence: 0, skip: 0 })
    // 소리가 0.5초 늦게 시작하는 영상: 그만큼 조용함을 넣는다
    expect(fitToTimeline(0, 0.5, 1024, 48000)).toEqual({ silence: 24000, skip: 0 })
    // 0초보다 앞의 준비용 소리(AAC 는 보통 1024칸 = 21ms)는 버린다
    expect(fitToTimeline(0, -1024 / 48000, 1024, 48000)).toEqual({ silence: 0, skip: 1024 })
    // 0초에 걸친 조각은 앞부분만 버린다
    expect(fitToTimeline(0, -0.05, 4800, 48000)).toEqual({ silence: 0, skip: 2400 })
    // 조각보다 많이 겹치면 조각을 통째로
    expect(fitToTimeline(2, 1, 1024, 48000)).toEqual({ silence: 0, skip: 1024 })
    // 0초보다 한참 앞에서 시작하는 소리(앞을 잘라 낸 영상)는 0초가 될 때까지 계속 버린다
    expect(fitToTimeline(0, -5, 1024, 48000)).toEqual({ silence: 0, skip: 1024 })
    // 소리를 넣던 중에 시각이 처음으로 되돌아간 조각(잘못 적힌 시각)은 버리지 않는다
    expect(fitToTimeline(300, 0, 1024, 48000)).toEqual({ silence: 0, skip: 0 })
  })
})

describe('흘려 읽은 조각을 영상의 시각에 맞춰 잇기(createTimeline)', () => {
  it('이어지는 조각은 길이 그대로 16,000 으로(48,000 · 두 채널 3초 → 48,000칸)', () => {
    const timeline = createTimeline({ seconds: 3 })
    for (let i = 0; i < 3 * 48000; i += 1024) {
      const frames = Math.min(1024, 3 * 48000 - i)
      timeline.add(i / 48000, 48000, [tone(1024, 0.6), tone(1024, 0.2)], frames)
    }
    const audio = timeline.finish()
    expect(Math.abs(audio.length - 48000)).toBeLessThanOrEqual(1)
    // 두 채널의 평균(0.4)
    expect(audio[24000]).toBeCloseTo(0.4, 3)
  })

  it('소리가 영상보다 0.5초 늦게 시작하면 앞을 조용함으로 채운다 — 낱말 시각이 영상과 맞게', () => {
    const timeline = createTimeline({ seconds: 2.5 })
    for (let i = 0; i < 2 * 48000; i += 1024) timeline.add(0.5 + i / 48000, 48000, [tone(1024)], 1024)
    const audio = timeline.finish()
    expect(onset(audio)).toBeCloseTo(0.5, 2)
    expect(audio.length / 16000).toBeCloseTo(2.5, 1)
  })

  it('파일 전체가 0초가 아닌 시각(10초)에서 시작하면 그 시각을 0으로 본다 — 내보내는 영상의 시각과 같게', () => {
    // 영상은 10.0초, 소리는 준비용 조각 때문에 9.976초에서 시작하는 파일: 내보내기는 가장 이른 시각(9.976)을 0초로 삼는다
    const timeline = createTimeline({ origin: 9.976, seconds: 2 })
    for (let i = 0; i < 2 * 44100; i += 1024) timeline.add(9.976 + i / 44100, 44100, [tone(1024)], 1024)
    const audio = timeline.finish()
    expect(onset(audio)).toBeLessThan(0.01)
    expect(audio.length / 16000).toBeCloseTo(2, 1)
  })

  it('0초보다 앞의 준비용 소리는 버린다', () => {
    const timeline = createTimeline({ seconds: 1 })
    timeline.add(-1024 / 48000, 48000, [tone(1024, 0.9)], 1024)
    for (let i = 0; i < 48000; i += 1024) timeline.add(i / 48000, 48000, [tone(1024, 0.3)], 1024)
    const audio = timeline.finish()
    expect(audio.length / 16000).toBeCloseTo(1, 1)
    // 버린 조각의 큰 소리(0.9)가 앞에 남지 않는다
    expect(Math.max(...audio.subarray(0, 200))).toBeLessThan(0.4)
  })

  it('가운데 빈틈(소리가 2초 끊긴 영상)은 조용함으로 채워 뒤의 시각을 지킨다', () => {
    const timeline = createTimeline({ seconds: 4 })
    for (let i = 0; i < 48000; i += 1024) timeline.add(i / 48000, 48000, [tone(1024)], 1024)
    for (let i = 0; i < 48000; i += 1024) timeline.add(3 + i / 48000, 48000, [tone(1024)], 1024)
    const audio = timeline.finish()
    expect(audio.length / 16000).toBeCloseTo(4, 1)
    expect(Math.abs(audio[2 * 16000])).toBeLessThan(0.01)
    expect(audio[Math.round(3.5 * 16000)]).toBeCloseTo(0.5, 2)
  })

  it('엉뚱한 시각(몇 시간 뒤)이 적힌 조각은 영상 길이까지만 채운다 — 망가진 파일이 메모리를 다 쓰지 않게', () => {
    const timeline = createTimeline({ seconds: 2 })
    for (let i = 0; i < 48000; i += 1024) timeline.add(i / 48000, 48000, [tone(1024)], 1024)
    timeline.add(5 * 3600, 48000, [tone(1024)], 1024)
    const audio = timeline.finish()
    expect(audio.length / 16000).toBeLessThan(3.2)
  })

  it('시각이 처음으로 되돌아가는 파일(이어 붙인 녹화)도 뒤쪽 소리를 버리지 않는다', () => {
    const timeline = createTimeline({ seconds: 10 })
    for (let i = 0; i < 5 * 48000; i += 1024) timeline.add(i / 48000, 48000, [tone(1024, 0.2)], 1024)
    for (let i = 0; i < 5 * 48000; i += 1024) timeline.add(i / 48000, 48000, [tone(1024, 0.7)], 1024)
    const audio = timeline.finish()
    expect(audio.length / 16000).toBeCloseTo(10, 1)
    expect(audio[Math.round(7.5 * 16000)]).toBeCloseTo(0.7, 2)
  })

  it('길이를 모르는 파일은 한 번에 60초까지만 채운다', () => {
    const timeline = createTimeline()
    timeline.add(0, 16000, [tone(16000)], 16000)
    timeline.add(3600, 16000, [tone(16000)], 16000)
    expect(timeline.finish().length / 16000).toBeCloseTo(62, 0)
  })

  it('도중에 빠르기가 바뀌어도(드물다) 시각이 이어진다', () => {
    const timeline = createTimeline({ seconds: 2 })
    for (let i = 0; i < 48000; i += 1024) timeline.add(i / 48000, 48000, [tone(1024)], Math.min(1024, 48000 - i))
    for (let i = 0; i < 44100; i += 1024) timeline.add(1 + i / 44100, 44100, [tone(1024)], Math.min(1024, 44100 - i))
    const audio = timeline.finish()
    expect(audio.length / 16000).toBeCloseTo(2, 1)
    expect(audio[Math.round(1.5 * 16000)]).toBeCloseTo(0.5, 2)
  })

  it('소리가 하나도 없으면 빈 결과, 짐작한 길이가 실제보다 훨씬 길어도 남는 자리를 쥐고 있지 않는다', () => {
    expect(createTimeline({ seconds: 10 }).finish().length).toBe(0)
    const timeline = createTimeline({ seconds: 1800 })
    timeline.add(0, 16000, [tone(16000)], 16000)
    const audio = timeline.finish()
    expect(audio.length).toBe(16000)
    expect(audio.buffer.byteLength).toBeLessThan(16000 * 4 * 2)
  })
})
