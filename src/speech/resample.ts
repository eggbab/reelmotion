/**
 * 소리의 빠르기(1초에 몇 개)를 바꾼다 — 영상의 소리(보통 48,000·44,100)를 받아쓰기가 받는 16,000 으로.
 * 낮출 때는 새 빠르기가 담지 못하는 높은 소리(절반 = 8kHz 위)를 먼저 걸러야 한다: 거르지 않으면 그 소리가 낮은 소리로
 * 접혀 들어와(12kHz → 4kHz) 말소리에 섞인다. 창을 씌운 sinc 로 거르면서 새 자리의 값을 구한다(띠 제한 보간).
 * 흘려 넣을 수 있다 — push(조각)마다 그만큼의 결과를 돌려주고 끝에 flush(). 그래서 긴 영상도 조금씩 읽으며 바꾼다(audio.ts).
 */
/** 거르는 창의 한쪽 길이(걸러 낸 뒤 빠르기의 표본 수). 길수록 경계가 날카롭다 */
const ZEROS = 24
/** 자리 사이를 이만큼 나눠 계수를 미리 만들어 둔다 */
const PHASES = 256

export type Resampler = { push(input: Float32Array): Float32Array; flush(): Float32Array }

export function createResampler(fromRate: number, toRate: number): Resampler {
  if (fromRate === toRate) return { push: (input) => input.slice(), flush: () => new Float32Array(0) }
  /** 결과 한 칸마다 넘어가는 입력 칸 수 */
  const step = fromRate / toRate
  // 낮출 때는 새 빠르기의 절반보다 조금 아래(0.94)에서 자른다. 올릴 때는 입력의 절반까지 그대로.
  const cutoff = Math.min(1, toRate / fromRate) * 0.94
  const half = Math.ceil(ZEROS / cutoff)
  const taps = half * 2
  // 계수: 자리의 어긋남(0~1)을 PHASES 로 나눈 것마다 taps 개. 합이 1 이 되게 맞춘다(크기가 바뀌지 않게).
  const table = new Float32Array((PHASES + 1) * taps)
  for (let phase = 0; phase <= PHASES; phase++) {
    const shift = phase / PHASES
    let sum = 0
    for (let k = 0; k < taps; k++) {
      const x = k - half + 1 - shift
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x)
      // 블랙먼 창
      const w = x / half
      const window = Math.abs(w) >= 1 ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * w) + 0.08 * Math.cos(2 * Math.PI * w)
      const value = cutoff * sinc * window
      table[phase * taps + k] = value
      sum += value
    }
    for (let k = 0; k < taps; k++) table[phase * taps + k] /= sum
  }

  // 아직 다 쓰지 못한 입력. 맨 앞에 half 만큼의 조용함을 두어 첫 결과가 입력의 0초에 맞게 한다.
  let pending = new Float32Array(half)
  /** pending[0] 이 입력의 몇 번째 칸인지(조용함을 넣었으므로 −half 에서 시작) */
  let base = -half
  /** 다음 결과가 놓일 입력 자리 */
  let position = 0
  /** 지금까지 받은 입력 칸 수 */
  let received = 0

  const produce = (final: boolean): Float32Array => {
    // 결과 한 칸은 [floor(position) − half + 1, floor(position) + half] 의 입력을 쓴다
    const end = base + pending.length
    const count = final ? Math.max(0, Math.round(received / step) - Math.round(position / step)) : Math.max(0, Math.floor((end - half - 1 - position) / step) + 1)
    const out = new Float32Array(count)
    for (let n = 0; n < count; n++) {
      const whole = Math.floor(position)
      const phase = Math.round((position - whole) * PHASES)
      const from = whole - half + 1 - base
      const row = phase * taps
      let value = 0
      for (let k = 0; k < taps; k++) value += pending[from + k] * table[row + k]
      out[n] = value
      // 더해 나가면 어긋남이 쌓이므로 칸 번호에서 다시 구한다
      position = (Math.round(position / step) + 1) * step
    }
    // 다음에 쓸 입력만 남긴다
    const keep = Math.max(0, Math.floor(position) - half + 1 - base)
    if (keep > 0) {
      pending = pending.slice(keep)
      base += keep
    }
    return out
  }

  return {
    push(input) {
      const next = new Float32Array(pending.length + input.length)
      next.set(pending)
      next.set(input, pending.length)
      pending = next
      received += input.length
      return produce(false)
    },
    flush() {
      // 끝에 조용함을 붙여 남은 결과를 마저 낸다
      const next = new Float32Array(pending.length + half + 1)
      next.set(pending)
      pending = next
      return produce(true)
    },
  }
}

/** 한 번에 바꾸기 */
export function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input
  const resampler = createResampler(fromRate, toRate)
  const body = resampler.push(input)
  const tail = resampler.flush()
  const out = new Float32Array(body.length + tail.length)
  out.set(body)
  out.set(tail, body.length)
  return out
}
