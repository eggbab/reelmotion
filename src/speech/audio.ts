import { createResampler } from './resample'
import { SAMPLE_RATE, downmix } from './timeline'

export class NoAudioError extends Error {}

/**
 * 영상(또는 소리) 파일에서 소리만 꺼내 인식용 형식(1초에 16,000개 · 한 채널)으로 바꾼다. 파일은 이 브라우저 안에서만 다룬다.
 * 먼저 흘려 읽는다(stream.ts 의 streamToMono16k): 파일을 조금씩 읽어 풀고 곧바로 16,000 으로 바꾼다 — 큰 영상도 메모리에 통째로 올리지 않는다
 * (2026-12-03 전에는 파일 전체와 다 푼 소리를 한꺼번에 메모리에 올려, 휴대폰으로 찍은 긴 영상에서 탭이 죽을 수 있었다).
 * 브라우저가 그 소리를 흘려 풀지 못하면(WebCodecs 가 없거나 모르는 꼴) 통째로 읽어 푼다(decodeWholeToMono16k) — 그때 onWholeFile 을 부른다.
 */
export async function decodeToMono16k(file: Blob, options: { onWholeFile?: () => void } = {}): Promise<Float32Array> {
  try {
    // 영상 처리 라이브러리가 든 묶음 — 편집기는 영상이 들어오면 미리 받아 둔다(EditorPage 의 loadExport 와 같은 파일)
    const { streamToMono16k } = await import('../export/media')
    return await streamToMono16k(file)
  } catch (error) {
    if (error instanceof NoAudioError) throw error
    // 얼마나 자주 이쪽으로 오는지 운영자가 볼 수 있게 알린다(편집기가 쓰임 숫자 audio_whole_file 로 센다)
    options.onWholeFile?.()
    return decodeWholeToMono16k(file)
  }
}

/** 통째로 읽어 풀기(브라우저의 소리 풀기 — 흘려 읽지 못할 때). 파일 전체와 다 푼 소리를 메모리에 올린다. */
export async function decodeWholeToMono16k(file: Blob): Promise<Float32Array> {
  const context = new AudioContext()
  try {
    let decoded: AudioBuffer
    try {
      decoded = await context.decodeAudioData(await file.arrayBuffer())
    } catch {
      throw new NoAudioError()
    }
    if (decoded.length === 0) throw new NoAudioError()
    const planes = Array.from({ length: decoded.numberOfChannels }, (_, channel) => decoded.getChannelData(channel))
    const mono = downmix(planes, decoded.length)
    const resampler = createResampler(decoded.sampleRate, SAMPLE_RATE)
    const body = resampler.push(mono)
    const tail = resampler.flush()
    const out = new Float32Array(body.length + tail.length)
    out.set(body)
    out.set(tail, body.length)
    return out
  } finally {
    void context.close()
  }
}
