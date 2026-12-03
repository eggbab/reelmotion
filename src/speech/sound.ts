/**
 * 소리에서 「말일 수 있는 구간」을 찾는 계산. 무음 거르기(silence.ts)와 조용한 말 키우기(level.ts)가 함께 쓴다.
 * 서버도 같은 계산으로 무음을 거른다(server/asr/reelmotion_asr/audio.py) — 숫자와 차례를 함께 고칠 것.
 *
 * 소리 크기만으로는 말과 잡음을 가를 수 없다(2026-12-03 실측): 아주 작게 녹음된 진짜 말은 가장 큰 25ms 구간도 최대의 0.12% 였고,
 * 고른 잡음은 크기가 얼마든 모델이 "The." 같은 말을 지어냈다. 그래서 크기가 아니라 **들쭉날쭉함**을 본다 —
 * 말은 소리 크기가 낱말마다 크게 오르내리고, 무음과 고른 잡음(바람 소리·웅웅거림)은 내내 고르다.
 * 차례: 구간(25ms)마다의 크기 → 주변보다 뚜렷이 큰 「소리 구간」 → 가까운 소리 구간끼리 묶은 덩어리 가운데 크기가 오르내리는 「말 구간」.
 *
 * 얼마나 뚜렷해야 하는지는 쓰는 곳마다 다르다: 조용한 말을 키울 때는 엄격하게(여기의 기본값 — 말이 아닌 소리를 키우면 안 된다),
 * 무음을 거를 때는 너그럽게(silence.ts — 소음에 묻힌 말을 버리면 안 된다).
 */

/** 16kHz 의 25ms */
export const FRAME = 400
/** 낮은 웅웅거림 빼기: 10ms 이동 평균을 뺀다(약 70Hz 아래 — 말소리에는 없는 대역). 느리게 출렁이는 잡음을 말로 보지 않게 */
const HUM = 160
/** 주변의 바닥을 보는 창: 한쪽 2초 */
const NEAR = 80
/** 이보다 작은 소리는 없는 것으로 본다(최대의 0.02% — 16비트 녹음의 바닥 잡음 근처) */
export const FLOOR = 0.0002
/** 주변의 조용한 바닥보다 이만큼(6dB) 넘게 커야 「소리」 */
const STAND_OUT = 2
/** 이보다 짧은 틈(250ms)은 한 덩어리로 본다 */
const BRIDGE = 10
/** 한 덩어리에 소리 구간이 이만큼(150ms)은 있어야 말일 수 있다 — 딸깍 소리 하나는 말이 아니다 */
export const MIN_SOUND = 6
/**
 * 덩어리 안의 소리 크기가 이만큼(3dB)은 오르내려야 말일 수 있다 — 고른 잡음이 켜지고 꺼지는 것(장면이 바뀌며 달라지는 바탕 소리)은 말이 아니다.
 * 2026-12-03 실측: 실제 말은 가장 고른 곳도 4.5dB 넘게 오르내렸고(음성 90개의 3초 창 3,950개), 고른 잡음은 0.7~1.5dB 였다.
 */
const SPREAD = 1.41

/** 구간(25ms)마다의 소리 크기(낮은 웅웅거림을 뺀 RMS)와 가장 큰 표본. 구간을 못 채운 꼬리는 보지 않는다 */
export function frameEnergy(samples: Float32Array): { energy: Float64Array; peak: Float64Array } {
  const count = Math.floor(samples.length / FRAME)
  const energy = new Float64Array(count)
  const peak = new Float64Array(count)
  const length = count * FRAME
  const half = HUM / 2
  // 표본 i 의 둘레 [i - half, i + half) 의 합을 밀면서 구한다(양 끝은 있는 만큼만)
  let sum = 0
  for (let i = 0; i < Math.min(half, length); i++) sum += samples[i]
  let square = 0
  let top = 0
  for (let i = 0; i < length; i++) {
    const from = Math.max(i - half, 0)
    const to = Math.min(i + half, length)
    const flat = samples[i] - sum / (to - from)
    square += flat * flat
    const size = Math.abs(samples[i])
    if (size > top) top = size
    if ((i + 1) % FRAME === 0) {
      const frame = (i + 1) / FRAME - 1
      energy[frame] = Math.sqrt(square / FRAME)
      peak[frame] = top
      square = 0
      top = 0
    }
    // 다음 표본의 둘레로: 새로 들어오는 것을 더하고 빠지는 것을 뺀다
    if (i + half < length) sum += samples[i + half]
    if (i + 1 - half > 0) sum -= samples[i - half]
  }
  return { energy, peak }
}

/** 차례대로 놓인 값들에서 fraction 번째(0~1) 값 — 서버와 같은 반올림 */
export const pick = (sorted: ArrayLike<number>, count: number, fraction: number) => sorted[Math.floor(fraction * (count - 1) + 0.5)]

/** 크기순으로 늘 정돈된 값 묶음(창을 한 칸씩 밀며 넣고 뺀다) */
export class SortedValues {
  private readonly values: number[] = []
  get size() {
    return this.values.length
  }
  private indexOf(value: number) {
    let low = 0
    let high = this.values.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.values[middle] < value) low = middle + 1
      else high = middle
    }
    return low
  }
  add(value: number) {
    this.values.splice(this.indexOf(value), 0, value)
  }
  remove(value: number) {
    this.values.splice(this.indexOf(value), 1)
  }
  at(fraction: number) {
    return pick(this.values, this.values.length, fraction)
  }
}

/** 주변(앞 2초 · 뒤 2초 가운데 더 조용한 쪽)의 바닥보다 뚜렷이(standOut 배 넘게) 큰 구간에 1 */
export function soundFrames(energy: Float64Array, standOut = STAND_OUT): Uint8Array {
  const count = energy.length
  const sound = new Uint8Array(count)
  if (count === 0) return sound
  const size = Math.min(NEAR, count)
  // low[j] = energy[j .. j+size) 의 20번째 백분위
  const low = new Float64Array(count - size + 1)
  const window = new SortedValues()
  for (let i = 0; i < size; i++) window.add(energy[i])
  low[0] = window.at(0.2)
  for (let j = 1; j < low.length; j++) {
    window.remove(energy[j - 1])
    window.add(energy[j + size - 1])
    low[j] = window.at(0.2)
  }
  const last = low.length - 1
  for (let i = 0; i < count; i++) {
    const before = low[Math.min(Math.max(i - size + 1, 0), last)]
    const after = low[Math.min(i, last)]
    if (energy[i] > Math.max(FLOOR, standOut * Math.min(before, after))) sound[i] = 1
  }
  return sound
}

/**
 * 말 같은 덩어리에 든 소리 구간에 1. 덩어리는 틈 BRIDGE 까지 이어진 소리 구간들이고(첫 소리 구간부터 마지막 소리 구간까지),
 * 소리 구간이 MIN_SOUND 넘게 있고 그 안의 크기가 spread 배 넘게 오르내려야 말 같은 덩어리다.
 */
export function speechFrames(energy: Float64Array, sound: Uint8Array, spread = SPREAD): Uint8Array {
  const speech = new Uint8Array(energy.length)
  let first = -1
  let last = -1
  let count = 0
  const close = () => {
    if (count >= MIN_SOUND) {
      const inside = Array.from(energy.subarray(first, last + 1)).sort((a, b) => a - b)
      if (pick(inside, inside.length, 0.95) >= spread * pick(inside, inside.length, 0.2)) {
        for (let i = first; i <= last; i++) speech[i] = sound[i]
      }
    }
  }
  for (let i = 0; i < sound.length; i++) {
    if (!sound[i]) continue
    if (last >= 0 && i - last - 1 > BRIDGE) {
      close()
      count = 0
    }
    if (count === 0) first = i
    count++
    last = i
  }
  close()
  return speech
}
