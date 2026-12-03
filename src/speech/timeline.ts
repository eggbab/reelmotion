import { createResampler } from './resample'
import type { Resampler } from './resample'

/** 말소리 인식이 받는 소리 형식: 1초에 16000개, 한 채널. */
export const SAMPLE_RATE = 16000

/** 채널들을 평균해 한 채널로. planes[c] 는 그 채널의 값들 */
export function downmix(planes: Float32Array[], frames: number): Float32Array {
  if (planes.length === 1) return planes[0].subarray(0, frames)
  const mono = new Float32Array(frames)
  for (const plane of planes) for (let i = 0; i < frames; i++) mono[i] += plane[i]
  const scale = 1 / planes.length
  for (let i = 0; i < frames; i++) mono[i] *= scale
  return mono
}

/**
 * 소리 조각을 영상의 시각에 맞춘다: 지금까지 넣은 끝(expected 초)과 이 조각이 시작하는 시각(timestamp 초)이 20ms 넘게 어긋나면
 * 빈틈은 조용함으로 채우고(gap > 0 → 앞에 넣을 조용한 칸 수), 겹친 만큼은 버린다(skip — 조각의 앞에서 버릴 칸 수).
 * 영상의 소리는 0초보다 조금 앞에서 시작하거나(풀기 준비용 — 그만큼 버린다) 늦게 시작할 수 있다.
 * 시각이 크게 되돌아간 조각(잘못 적힌 시각)은 버리지 않는다.
 */
export function fitToTimeline(expected: number, timestamp: number, frames: number, rate: number): { silence: number; skip: number } {
  const gap = timestamp - expected
  if (gap > 0.02) return { silence: Math.round(gap * rate), skip: 0 }
  if (gap < -0.02) {
    // 이미 소리를 넣은 뒤에 시각이 1초 넘게 되돌아가면 시각이 잘못 적힌 것이다(이어 붙인 녹화에서 시각이 0으로 돌아가는 식).
    // 그대로 믿으면 시각이 다시 따라올 때까지의 소리를 모두 버리게 되므로, 버리지 않고 이어 붙인다.
    if (expected > 0 && gap < -1) return { silence: 0, skip: 0 }
    return { silence: 0, skip: Math.min(frames, Math.round(-gap * rate)) }
  }
  return { silence: 0, skip: 0 }
}

/** 길이를 모르는 파일에서 한 번에 채우는 조용함의 한도(초) */
const BLIND_GAP_SECONDS = 60
/** 결과를 담을 자리를 미리 잡는 한도(초). 더 길면 쓰면서 늘린다 — 길이가 엉뚱하게 적힌 파일이 큰 자리를 잡지 않게 */
const RESERVE_SECONDS = 35 * 60

export type Timeline = {
  /** timestamp: 이 조각이 시작하는 시각(초, 파일에 적힌 시각). planes: 채널마다의 값 — 앞 frames 칸만 쓴다 */
  add(timestamp: number, rate: number, planes: Float32Array[], frames: number): void
  /** 다 넣은 뒤: 16,000 · 한 채널. 소리가 하나도 없었으면 길이 0 */
  finish(): Float32Array
}

/**
 * 흘려 읽은 소리 조각을 영상의 시각에 맞춰 이어 붙인다(16,000 · 한 채널). 풀기(브라우저)와 떼어 두어 시험할 수 있다.
 * origin: 이 파일에서 0초로 볼 시각 — 내보내기(Mediabunny 의 Conversion)가 0초로 삼는 것과 같은 값이어야 낱말 시각이 내보낸 영상과 맞는다.
 * seconds: origin 부터 잰 영상의 길이(모르면 0). 빈틈을 조용함으로 채울 때 이 길이를 넘기지 않는다(엉뚱한 시각이 적힌 파일 대비).
 */
export function createTimeline(options: { origin?: number; seconds?: number } = {}): Timeline {
  const origin = options.origin ?? 0
  const known = options.seconds !== undefined && options.seconds > 0
  const limit = known ? (options.seconds as number) + 1 : Infinity
  // 결과를 담을 자리: 길이를 알면 그만큼(2초 여유), 모자라면 1.5배씩 늘린다
  let out = new Float32Array(Math.ceil((Math.min(known ? (options.seconds as number) : 60, RESERVE_SECONDS) + 2) * SAMPLE_RATE))
  let length = 0
  const write = (chunk: Float32Array) => {
    if (length + chunk.length > out.length) {
      const bigger = new Float32Array(Math.ceil(Math.max(out.length * 1.5, length + chunk.length)))
      bigger.set(out.subarray(0, length))
      out = bigger
    }
    out.set(chunk, length)
    length += chunk.length
  }
  let resampler: Resampler | null = null
  let rate = 0
  /** 지금 빠르기로 넣은 칸 수와, 그 앞(빠르기가 바뀌기 전)까지의 초 */
  let fed = 0
  let before = 0
  return {
    add(timestamp, sampleRate, planes, frames) {
      if (frames <= 0) return
      if (!resampler || sampleRate !== rate) {
        // 처음이거나 도중에 빠르기가 바뀜(드물다): 앞의 것을 마저 내고 새로 시작한다
        if (resampler) write(resampler.flush())
        before += rate > 0 ? fed / rate : 0
        fed = 0
        rate = sampleRate
        resampler = createResampler(rate, SAMPLE_RATE)
      }
      const expected = before + fed / rate
      const fit = fitToTimeline(expected, timestamp - origin, frames, rate)
      if (fit.silence > 0) {
        // 조용함은 1초씩 넣는다(큰 빈틈을 한 덩어리로 만들지 않는다). 영상 길이를 넘는 빈틈은 시각이 잘못 적힌 것으로 본다.
        const room = known ? Math.max(0, limit - expected) : BLIND_GAP_SECONDS
        const block = new Float32Array(rate)
        for (let left = Math.min(fit.silence, Math.round(room * rate)); left > 0; left -= block.length) {
          write(resampler.push(left >= block.length ? block : block.subarray(0, left)))
          fed += Math.min(left, block.length)
        }
      }
      if (fit.skip >= frames) return
      const mono = downmix(planes, frames)
      write(resampler.push(fit.skip > 0 ? mono.subarray(fit.skip) : mono))
      fed += frames - fit.skip
    },
    finish() {
      if (resampler) write(resampler.flush())
      // 잡아 둔 자리가 실제보다 많이 크면(10초 넘게) 줄여서 돌려준다 — 받는 쪽이 이 자리를 통째로 넘겨받는다(transcribe.ts)
      return out.length - length > 10 * SAMPLE_RATE ? out.slice(0, length) : out.subarray(0, length)
    },
  }
}
