import { afterEach, describe, expect, it, vi } from 'vitest'
import { NoAudioError, decodeToMono16k } from './audio'

const stream = vi.hoisted(() => ({ streamToMono16k: vi.fn() }))
vi.mock('../export/media', () => stream)

/** 브라우저의 통째로 풀기 흉내: 48,000 · 두 채널 1초(왼쪽 0.6 · 오른쪽 0.2) */
function stubWholeDecode(decode: () => Promise<unknown> = async () => wholeBuffer) {
  const calls = { decode: 0, close: 0 }
  vi.stubGlobal(
    'AudioContext',
    class {
      decodeAudioData() {
        calls.decode++
        return decode()
      }
      close() {
        calls.close++
        return Promise.resolve()
      }
    },
  )
  return calls
}
const wholeBuffer = {
  length: 48000,
  sampleRate: 48000,
  numberOfChannels: 2,
  getChannelData: (channel: number) => new Float32Array(48000).fill(channel === 0 ? 0.6 : 0.2),
}
const file = () => new Blob([new Uint8Array(16)])

afterEach(() => {
  vi.unstubAllGlobals()
  stream.streamToMono16k.mockReset()
})

describe('영상에서 소리 꺼내기(decodeToMono16k)', () => {
  it('먼저 흘려 읽는다 — 되면 통째로 풀지 않는다', async () => {
    const calls = stubWholeDecode()
    const heard = new Float32Array(16000).fill(0.25)
    stream.streamToMono16k.mockResolvedValue(heard)
    const onWholeFile = vi.fn()
    expect(await decodeToMono16k(file(), { onWholeFile })).toBe(heard)
    expect(calls.decode).toBe(0)
    expect(onWholeFile).not.toHaveBeenCalled()
  })

  it('흘려 읽지 못하면(풀 수 없는 꼴·도중 오류) 통째로 풀고, 그랬다고 알린다(운영자가 얼마나 잦은지 본다)', async () => {
    const calls = stubWholeDecode()
    stream.streamToMono16k.mockRejectedValue(new Error('this browser cannot decode the audio track as a stream'))
    const onWholeFile = vi.fn()
    const audio = await decodeToMono16k(file(), { onWholeFile })
    expect(calls).toEqual({ decode: 1, close: 1 })
    expect(onWholeFile).toHaveBeenCalledTimes(1)
    // 48,000 두 채널 1초 → 16,000 한 채널 1초, 두 채널의 평균(0.4)
    expect(Math.abs(audio.length - 16000)).toBeLessThanOrEqual(1)
    expect(audio[8000]).toBeCloseTo(0.4, 3)
  })

  it('소리가 없는 영상은 통째로 풀어 보지 않고 바로 「소리 없음」', async () => {
    const calls = stubWholeDecode()
    stream.streamToMono16k.mockRejectedValue(new NoAudioError())
    const onWholeFile = vi.fn()
    await expect(decodeToMono16k(file(), { onWholeFile })).rejects.toBeInstanceOf(NoAudioError)
    expect(calls.decode).toBe(0)
    expect(onWholeFile).not.toHaveBeenCalled()
  })

  it('통째로도 풀지 못하면 「소리 없음」으로 알린다(고장이 아니라 쓸 수 없는 파일)', async () => {
    const calls = stubWholeDecode(async () => {
      throw new Error('EncodingError')
    })
    stream.streamToMono16k.mockRejectedValue(new Error('unsupported'))
    await expect(decodeToMono16k(file())).rejects.toBeInstanceOf(NoAudioError)
    expect(calls).toEqual({ decode: 1, close: 1 })
  })
})
