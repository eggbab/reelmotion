// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUSY_PATIENCE, ServerBusyError, transcribeAudioOnServer } from './server'
import type { ServerProgress } from './server'
import { hiss, join, rms, talk } from './testSounds'
import { encodeWav } from './wav'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const RATE = 16000
const reply = (text: string, tokens: { text: string; start: number; end: number }[]) => new Response(JSON.stringify({ text, tokens }), { status: 200 })
/** 상태 주소의 답: 자리가 있다 · 없다 · 모델을 올리는 중 */
const health = (room: boolean, ready = true) => new Response(JSON.stringify({ engine: 'qwen3-asr', ready, room, maxSeconds: 600 }), { status: ready ? 200 : 503 })

type Post = { body: Blob; signal?: AbortSignal }
/**
 * 서버 흉내. 편집기는 소리를 올리기 전에 상태 주소(/api/asr/health)에 자리가 있는지 묻는다 — 묻는 것(asks)과 올리는 것(posts)을 따로 센다.
 * ask 를 주지 않으면 늘 자리가 있다고 답한다.
 */
function stubServer(post: (init: Post) => Response | Promise<Response>, ask: () => Response | Promise<Response> = () => health(true)) {
  const posts = vi.fn(post)
  const asks = vi.fn(ask)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: Post) => (String(url).startsWith('/api/asr/health') ? asks() : posts(init))),
  )
  return { posts, asks }
}
/** 서버로 간 WAV(16비트)의 표본을 -1 ~ 1 로 */
const sent = async (body: Blob) => Float32Array.from(new Int16Array((await body.arrayBuffer()).slice(44)), (value) => value / 32768)

describe('받아쓰기 서버로 보내기', () => {
  it('한계보다 긴 소리는 조각마다 보내고, 낱말 시간을 조각이 시작하는 때만큼 밀어 이어 붙인다', async () => {
    const calls: number[] = []
    stubServer((init) => {
      calls.push((init.body.size - 44) / 2 / RATE)
      return reply('hello world', [{ text: 'hello', start: 0.1, end: 0.4 }, { text: 'world', start: 0.5, end: 0.9 }])
    })
    // 150초짜리 말, 서버 한계 60초
    const audio = talk(150, 0.3)
    const progress: ServerProgress[] = []
    const words = await transcribeAudioOnServer(audio, { language: 'en', onProgress: (p) => progress.push(p), maxSeconds: 60 })
    expect(calls.length).toBeGreaterThanOrEqual(3)
    for (const seconds of calls) expect(seconds).toBeLessThanOrEqual(60)
    expect(calls.reduce((a, b) => a + b, 0)).toBeCloseTo(150, 3)
    expect(words).toHaveLength(calls.length * 2)
    // 둘째 조각의 첫 낱말은 첫 조각 길이만큼 뒤에
    expect(words[2].start).toBeCloseTo(calls[0] + 0.1, 3)
    // 시간이 앞으로만 간다
    for (let i = 1; i < words.length; i++) expect(words[i].start).toBeGreaterThan(words[i - 1].start)
    expect(progress.filter((p) => p.stage === 'uploading').map((p) => (p.stage === 'uploading' ? p.part : null))).toEqual(calls.map((_, i) => ({ index: i + 1, count: calls.length })))
  })

  it('짧은 소리는 한 번에 보내고 조각 표시가 없다', async () => {
    stubServer(() => reply('hi', [{ text: 'hi', start: 0, end: 0.2 }]))
    const progress: ServerProgress[] = []
    const words = await transcribeAudioOnServer(talk(1, 0.3), { language: null, onProgress: (p) => progress.push(p), maxSeconds: 600 })
    expect(words.map((word) => word.text)).toEqual(['hi'])
    expect(progress).toEqual([{ stage: 'uploading', part: undefined }])
  })

  it('말소리가 없는 소리는 서버에 보내지 않고 빈 결과로 답한다(모델은 조용한 소리에도 말을 지어낸다)', async () => {
    const { posts, asks } = stubServer(() => reply('Okay.', [{ text: 'Okay', start: 0, end: 0.3 }]))
    const options = { language: 'en' as const, onProgress: () => {}, maxSeconds: 600 }
    expect(await transcribeAudioOnServer(new Float32Array(5 * RATE), options)).toEqual([])
    // 내내 고른 잡음도
    expect(await transcribeAudioOnServer(hiss(5, 0.2), options)).toEqual([])
    // 올리지도, 자리를 묻지도 않는다
    expect(posts).not.toHaveBeenCalled()
    expect(asks).not.toHaveBeenCalled()
  })

  it('나눠 보낼 때 조용한 조각만 건너뛰고, 나머지 조각의 시간은 그대로다', async () => {
    const calls: number[] = []
    stubServer((init) => {
      calls.push((init.body.size - 44) / 2 / RATE)
      return reply('hello', [{ text: 'hello', start: 0.1, end: 0.4 }])
    })
    // 말 50초 + 조용한 60초 + 말 40초, 서버 한계 60초
    const audio = join(talk(50, 0.3), new Float32Array(60 * RATE), talk(40, 0.3, 2))
    const words = await transcribeAudioOnServer(audio, { language: 'en', onProgress: () => {}, maxSeconds: 60 })
    expect(calls.length).toBeGreaterThanOrEqual(2)
    expect(calls.reduce((a, b) => a + b, 0)).toBeLessThan(150)
    expect(words).toHaveLength(calls.length)
    // 마지막 조각은 조용한 가운데 구간 뒤에서 시작한다 — 건너뛴 조각만큼 시간이 당겨지지 않는다
    expect(words[words.length - 1].start).toBeGreaterThan(60)
  })

  it('크기가 고른 말은 손대지 않고 그대로 보낸다', async () => {
    const bodies: Blob[] = []
    stubServer((init) => {
      bodies.push(init.body)
      return reply('hi', [{ text: 'hi', start: 0, end: 0.2 }])
    })
    const audio = talk(12, 0.3)
    await transcribeAudioOnServer(audio, { language: 'en', onProgress: () => {}, maxSeconds: 600 })
    expect(bodies).toHaveLength(1)
    expect(new Uint8Array(await bodies[0].arrayBuffer())).toEqual(new Uint8Array(await encodeWav(audio, RATE).arrayBuffer()))
  })

  it('큰 말 곁의 훨씬 작은 말은 키워서 보낸다 — 큰 말과 낱말 시간은 그대로', async () => {
    const bodies: Blob[] = []
    stubServer((init) => {
      bodies.push(init.body)
      return reply('loud quiet', [{ text: 'loud', start: 1, end: 1.4 }, { text: 'quiet', start: 9, end: 9.5 }])
    })
    // 큰 말 8초 뒤에 25분의 1 크기(-28dB)의 말 8초
    const audio = join(talk(8, 0.5), talk(8, 0.02, 2))
    const before = audio.slice()
    const words = await transcribeAudioOnServer(audio, { language: 'en', onProgress: () => {}, maxSeconds: 600 })
    const heard = await sent(bodies[0])
    expect(heard).toHaveLength(audio.length)
    // 작은 말은 큰 말의 절반 크기까지 올라오고(약 12.8배), 큰 말은 그대로다
    expect(rms(heard, 9 * RATE, 16 * RATE) / rms(audio, 9 * RATE, 16 * RATE)).toBeCloseTo(12.77, 1)
    expect(rms(heard, 0, 7.6 * RATE) / rms(audio, 0, 7.6 * RATE)).toBeCloseTo(1, 3)
    // 편집기가 가진 소리는 바꾸지 않는다(보내는 소리만 고친다)
    expect(audio).toEqual(before)
    expect(words.map((word) => [word.text, word.start])).toEqual([['loud', 1], ['quiet', 9]])
  })
})

describe('서버가 바쁠 때', () => {
  const busy = () => new Response(JSON.stringify({ error: 'busy' }), { status: 503 })
  const hello = () => reply('hello', [{ text: 'hello', start: 0.1, end: 0.4 }])
  const options = (more: Partial<Parameters<typeof transcribeAudioOnServer>[1]> = {}) => ({ language: 'en' as const, onProgress: () => {}, maxSeconds: 600, ...more })

  it('소리를 올리기 전에 자리가 있는지 묻고, 없으면 올리지 않고 기다렸다가 다시 묻는다', async () => {
    vi.useFakeTimers()
    const rooms = [false, false, true]
    const { posts, asks } = stubServer(hello, () => health(rooms.shift() ?? true))
    const progress: ServerProgress[] = []
    const done = transcribeAudioOnServer(talk(3, 0.3), options({ onProgress: (p) => progress.push(p) }))
    await vi.advanceTimersByTimeAsync(0)
    expect(asks).toHaveBeenCalledTimes(1)
    // 처음엔 3초, 다음엔 5초 기다린다 — 그동안 소리는 한 번도 올리지 않는다
    await vi.advanceTimersByTimeAsync(2900)
    expect(asks).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(asks).toHaveBeenCalledTimes(2)
    expect(posts).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5000)
    expect((await done).map((word) => word.text)).toEqual(['hello'])
    expect(asks).toHaveBeenCalledTimes(3)
    expect(posts).toHaveBeenCalledTimes(1)
    expect(progress.map((p) => p.stage)).toEqual(['serverWaiting', 'serverWaiting', 'uploading'])
  })

  it('자리가 있다고 듣고 올렸는데 그 사이 줄이 차면(503) 기다렸다가 다시 한다', async () => {
    vi.useFakeTimers()
    const answers = [busy(), busy(), hello()]
    const { posts } = stubServer(() => answers.shift()!)
    const progress: ServerProgress[] = []
    const done = transcribeAudioOnServer(talk(3, 0.3), options({ onProgress: (p) => progress.push(p) }))
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2900)
    expect(posts).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(posts).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(posts).toHaveBeenCalledTimes(3)
    expect((await done).map((word) => word.text)).toEqual(['hello'])
    expect(progress.map((p) => p.stage)).toEqual(['uploading', 'serverWaiting', 'uploading', 'serverWaiting', 'uploading'])
  })

  it('모델을 올리는 중(서버가 막 다시 켜졌을 때)에도 올리지 않고 기다린다', async () => {
    vi.useFakeTimers()
    const states = [health(false, false), health(true)]
    const { posts } = stubServer(hello, () => states.shift() ?? health(true))
    const done = transcribeAudioOnServer(talk(3, 0.3), options())
    await vi.advanceTimersByTimeAsync(2900)
    expect(posts).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(await done).toHaveLength(1)
    expect(posts).toHaveBeenCalledTimes(1)
  })

  it('올린 뒤에 「모델을 올리는 중」이라는 답(503)이 와도 기다린다', async () => {
    vi.useFakeTimers()
    const answers = [new Response(JSON.stringify({ error: 'not_ready' }), { status: 503 }), hello()]
    stubServer(() => answers.shift()!)
    const done = transcribeAudioOnServer(talk(3, 0.3), options())
    await vi.advanceTimersByTimeAsync(3000)
    expect(await done).toHaveLength(1)
  })

  it('자리를 알려 주지 않는 서버(옛 판)나 상태 주소가 답하지 않을 때는 그냥 올린다', async () => {
    const old = stubServer(hello, () => new Response(JSON.stringify({ engine: 'qwen3-asr', ready: true, maxSeconds: 600 }), { status: 200 }))
    expect(await transcribeAudioOnServer(talk(3, 0.3), options())).toHaveLength(1)
    expect(old.posts).toHaveBeenCalledTimes(1)
    const silent = stubServer(hello, () => Promise.reject(new TypeError('Failed to fetch')))
    expect(await transcribeAudioOnServer(talk(3, 0.3), options())).toHaveLength(1)
    expect(silent.posts).toHaveBeenCalledTimes(1)
    const strange = stubServer(hello, () => new Response('<html>', { status: 502 }))
    expect(await transcribeAudioOnServer(talk(3, 0.3), options())).toHaveLength(1)
    expect(strange.posts).toHaveBeenCalledTimes(1)
  })

  it('긴 영상의 조각 하나가 바쁘다고 해도 앞 조각을 버리지 않는다', async () => {
    vi.useFakeTimers()
    let call = 0
    stubServer(() => (++call === 2 ? busy() : hello()))
    const progress: ServerProgress[] = []
    const done = transcribeAudioOnServer(talk(150, 0.3), options({ onProgress: (p) => progress.push(p), maxSeconds: 60 }))
    await vi.advanceTimersByTimeAsync(60_000)
    const words = await done
    // 조각 수만큼 낱말이 있고(다시 보낸 조각도 한 번만), 기다린 것은 둘째 조각이다
    expect(words).toHaveLength(call - 1)
    expect(progress.filter((p) => p.stage === 'serverWaiting')).toEqual([{ stage: 'serverWaiting', part: { index: 2, count: call - 1 } }])
  })

  it('끝내 자리가 나지 않으면(5분) 바쁘다고 알린다 — 그동안 소리는 한 번도 올리지 않는다', async () => {
    vi.useFakeTimers()
    const { posts, asks } = stubServer(hello, () => health(false))
    const done = transcribeAudioOnServer(talk(3, 0.3), options())
    const failed = expect(done).rejects.toBeInstanceOf(ServerBusyError)
    await vi.advanceTimersByTimeAsync(BUSY_PATIENCE * 1000 + 1000)
    await failed
    // 5분 동안 3 · 5 · 8 · 10 · 10 … 초마다: 서른 번 남짓 묻는다
    expect(BUSY_PATIENCE).toBe(300)
    expect(asks.mock.calls.length).toBeGreaterThan(25)
    expect(asks.mock.calls.length).toBeLessThan(40)
    expect(posts).not.toHaveBeenCalled()
    const calls = asks.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asks).toHaveBeenCalledTimes(calls)
  })

  it('자리가 없다는 답(503)만 되풀이돼도 5분 뒤에는 그만둔다', async () => {
    vi.useFakeTimers()
    const { posts } = stubServer(busy)
    const done = transcribeAudioOnServer(talk(3, 0.3), options())
    const failed = expect(done).rejects.toBeInstanceOf(ServerBusyError)
    await vi.advanceTimersByTimeAsync(BUSY_PATIENCE * 1000 + 1000)
    await failed
    expect(posts.mock.calls.length).toBeGreaterThan(25)
    expect(posts.mock.calls.length).toBeLessThan(40)
  })

  it('기다리는 중에 그만두면 다시 묻지도 올리지도 않는다', async () => {
    vi.useFakeTimers()
    const { posts, asks } = stubServer(hello, () => health(false))
    const controller = new AbortController()
    const done = transcribeAudioOnServer(talk(3, 0.3), options({ signal: controller.signal }))
    const failed = expect(done).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(1000)
    controller.abort()
    await failed
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asks).toHaveBeenCalledTimes(1)
    expect(posts).not.toHaveBeenCalled()
  })

  it('올리는 도중 연결이 끊겼는데 서버에 자리가 없다면, 바빠서 끊긴 것으로 보고 기다린다', async () => {
    // 서버는 줄이 차면 본문을 다 받지 않고 답한 뒤 연결을 닫는다 — 큰 소리를 올리던 브라우저는 그 답 대신 연결 오류를 보기도 한다
    vi.useFakeTimers()
    const rooms = [true, false, true]
    let call = 0
    const { posts, asks } = stubServer(
      () => (++call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : hello()),
      () => health(rooms.shift() ?? true),
    )
    const progress: ServerProgress[] = []
    const done = transcribeAudioOnServer(talk(3, 0.3), options({ onProgress: (p) => progress.push(p) }))
    await vi.advanceTimersByTimeAsync(3100)
    expect((await done).map((word) => word.text)).toEqual(['hello'])
    expect(posts).toHaveBeenCalledTimes(2)
    expect(asks).toHaveBeenCalledTimes(3)
    expect(progress.map((p) => p.stage)).toEqual(['uploading', 'serverWaiting', 'uploading'])
  })

  it('연결이 끊겼는데 서버에 자리는 있다면 한 번만 다시 올리고, 또 끊기면 고장으로 알린다', async () => {
    const once = stubServer(vi.fn<(init: Post) => Promise<Response>>().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(hello()))
    expect(await transcribeAudioOnServer(talk(3, 0.3), options())).toHaveLength(1)
    expect(once.posts).toHaveBeenCalledTimes(2)
    const twice = stubServer(() => Promise.reject(new TypeError('Failed to fetch')))
    await expect(transcribeAudioOnServer(talk(3, 0.3), options())).rejects.toThrow('Failed to fetch')
    expect(twice.posts).toHaveBeenCalledTimes(2)
  })

  it('긴 영상에서 조각마다 한 번씩은 다시 올려 본다(앞 조각에서 써 버리지 않는다)', async () => {
    let call = 0
    // 조각마다 첫 올리기가 끊긴다
    const { posts } = stubServer(() => (++call % 2 === 1 ? Promise.reject(new TypeError('Failed to fetch')) : hello()))
    const words = await transcribeAudioOnServer(talk(150, 0.3), options({ maxSeconds: 60 }))
    expect(words.length).toBeGreaterThanOrEqual(3)
    expect(posts).toHaveBeenCalledTimes(words.length * 2)
  })

  it('바쁜 것이 아닌 고장(500)은 기다리지 않고 바로 알린다', async () => {
    const { posts } = stubServer(() => new Response('', { status: 500 }))
    await expect(transcribeAudioOnServer(talk(3, 0.3), options())).rejects.toThrow('speech server 500')
    expect(posts).toHaveBeenCalledTimes(1)
  })

  it('올리는 중에 그만두면 다시 올리지 않고 그만둔 까닭 그대로 끝난다', async () => {
    const controller = new AbortController()
    const { posts } = stubServer(
      (init) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
          controller.abort()
        }),
    )
    await expect(transcribeAudioOnServer(talk(3, 0.3), options({ signal: controller.signal }))).rejects.toMatchObject({ name: 'AbortError' })
    expect(posts).toHaveBeenCalledTimes(1)
  })
})
