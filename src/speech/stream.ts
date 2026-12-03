import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny'
import { NoAudioError } from './audio'
import { createTimeline } from './timeline'

/**
 * 흘려 읽기: 영상 처리 라이브러리(Mediabunny)가 파일을 조금씩 읽고 브라우저(WebCodecs)가 푼다. 풀지 못하는 꼴이면 오류를 던진다.
 * 이 파일은 내보내기(src/export/exportVideo.ts)와 한 묶음으로 따로 받는다(src/export/media.ts) — 영상 처리 라이브러리가 편집기를 여는 데 끼지 않게.
 */
export async function streamToMono16k(file: Blob): Promise<Float32Array> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track) throw new NoAudioError()
    if (!(await track.canDecode())) throw new Error('this browser cannot decode the audio track as a stream')
    // 0초로 볼 시각: 내보내기(exportVideo.ts 의 Conversion)와 같은 규칙 — 모든 트랙 가운데 가장 이른 시작 시각, 0보다 앞이면 0.
    // 보통은 0 이다. 영상·소리가 모두 10초에서 시작하는 파일이면 10 — 그만큼 빼야 낱말 시각이 내보낸 영상과 맞는다.
    const origin = Math.max(await input.getFirstTimestamp().catch(() => 0), 0)
    const seconds = Math.max(0, (await input.computeDuration().catch(() => 0)) - origin)
    const timeline = createTimeline({ origin, seconds })
    let planes: Float32Array[] = []
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        const frames = sample.numberOfFrames
        if (frames === 0) continue
        if (planes.length !== sample.numberOfChannels || planes[0].length < frames) planes = Array.from({ length: sample.numberOfChannels }, () => new Float32Array(Math.max(frames, 4096)))
        for (let channel = 0; channel < sample.numberOfChannels; channel++) sample.copyTo(planes[channel], { planeIndex: channel, format: 'f32-planar' })
        timeline.add(sample.timestamp, sample.sampleRate, planes, frames)
      } finally {
        sample.close()
      }
    }
    const audio = timeline.finish()
    if (audio.length === 0) throw new NoAudioError()
    return audio
  } finally {
    input.dispose()
  }
}
