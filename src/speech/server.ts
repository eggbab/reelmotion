import type { Word } from '../captions/types'
import { alignTokensToWords } from './align'
import type { AsrToken } from './align'
import { decodeToMono16k } from './audio'
import { offsetWords, splitAudio } from './chunks'
import { levelSpeech } from './level'
import { isSilent } from './silence'
import type { SpeechLanguage } from './transcribe'
import { encodeWav } from './wav'
import { release } from '../http'

/**
 * ReelMotion 받아쓰기 서버(Qwen3-ASR, `server/asr/`). 영상이 아니라 소리만 보낸다. 서버는 받은 소리를 저장하지 않는다.
 * 같은 주소의 `/api/asr/*` 로 부른다(개발 중에는 vite 가 127.0.0.1:8008 로 넘긴다).
 */
export type SpeechServer = { ready: boolean; model: string; device: string; maxSeconds: number }

export class ServerBusyError extends Error {}
export class ServerTooLongError extends Error {
  maxSeconds: number
  constructor(maxSeconds: number) {
    super('too long')
    this.maxSeconds = maxSeconds
  }
}

type Health = Partial<SpeechServer> & { engine?: string; room?: boolean }

/** 상태 주소의 답. 받아쓰기 서버의 답이 아니면(아직 배포 전 · 다른 것이 답함) null. 연결이 안 되면 던진다 */
async function readHealth(signal?: AbortSignal): Promise<Health | null> {
  const response = await fetch('/api/asr/health', { signal, cache: 'no-store' })
  if (response.status !== 200 && response.status !== 503) {
    release(response)
    return null
  }
  const data = (await response.json()) as Health
  return data.engine === 'qwen3-asr' ? data : null
}

/** 서버가 있으면 상태를, 없으면(아직 배포 전·꺼짐) null 을 돌려준다. 모델을 올리는 중이면 ready=false. */
export async function checkSpeechServer(signal?: AbortSignal): Promise<SpeechServer | null> {
  try {
    const data = await readHealth(signal)
    return data && { ready: Boolean(data.ready), model: data.model ?? '', device: data.device ?? '', maxSeconds: data.maxSeconds ?? 600 }
  } catch {
    return null
  }
}

/** 지금 소리를 올리면 받아 줄 자리가 있는가. unknown: 서버가 알려 주지 않는다(옛 서버 · 상태 주소가 답하지 않음) */
type Room = 'free' | 'full' | 'unknown'

/**
 * 소리를 올리기 전에 자리가 있는지 가볍게 묻는다(상태 주소의 room: 줄 · 받는 중인 요청 · 이 방문자의 몫을 다 본 답).
 * 10분짜리 소리는 19MB 다 — 줄이 찬 서버에 그것을 올렸다 거절당하기를 몇 초마다 되풀이하지 않으려는 것이다.
 * 모델을 올리는 중(ready=false)도 자리가 없는 것으로 친다. 모르겠으면 올려 본다(서버가 다시 한 번 판단한다).
 */
async function askRoom(signal?: AbortSignal): Promise<Room> {
  try {
    const data = await readHealth(signal)
    if (!data) return 'unknown'
    if (data.ready === false || data.room === false) return 'full'
    return data.room === true ? 'free' : 'unknown'
  } catch (error) {
    if (signal?.aborted) throw error
    return 'unknown'
  }
}

/** 긴 소리를 나눠 보낼 때 몇 번째 조각인지(chunks.ts). 한 번에 보내면 없다 */
export type ServerPart = { index: number; count: number }
/** serverWaiting: 서버가 바빠서(줄이 찼거나 모델을 올리는 중) 차례를 기다리는 중 */
export type ServerProgress = { stage: 'decoding' } | { stage: 'uploading'; part?: ServerPart } | { stage: 'serverListening'; part?: ServerPart } | { stage: 'serverWaiting'; part?: ServerPart }

/**
 * 서버에 자리가 없으면(물었더니 없다 · 올렸더니 503) 바로 그만두지 않고 기다렸다 다시 묻는다: 3초 · 5초 · 8초 뒤, 그다음부터 10초마다.
 * 서버는 한 번에 하나씩 받아 적고 줄에는 몇 개만 세운다(server/asr 의 max_waiting) — 사람이 몰리면 줄이 금방 차는데,
 * 짧은 영상 하나는 몇 초~수십 초면 끝나므로 조금 기다리면 자리가 난다. 긴 영상은 조각 하나 때문에 앞 조각을 버리지 않게 된다.
 */
const BUSY_WAITS = [3, 5, 8, 10]
/** 한 조각을 두고 이만큼(초) 기다려도 자리가 없으면 바쁘다고 알린다 */
export const BUSY_PATIENCE = 300

/** ms 만큼 쉰다. 그만두라는 신호가 오면 바로 깨어 그 까닭으로 끝낸다 */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stopped = () => signal?.reason ?? new DOMException('Aborted', 'AbortError')
    if (signal?.aborted) return reject(stopped())
    const stop = () => {
      window.clearTimeout(timer)
      reject(stopped())
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
}

const SAMPLE_RATE = 16000

type ServerOptions = {
  language: SpeechLanguage
  onProgress: (progress: ServerProgress) => void
  signal?: AbortSignal
  /** 서버가 한 번에 받는 길이(초, 서버 상태의 maxSeconds). 넘으면 조용한 틈에서 나눠 차례로 보낸다 */
  maxSeconds?: number
  /** 영상의 소리를 흘려 읽지 못해 통째로 풀었을 때(audio.ts) */
  onWholeFile?: () => void
}

export async function transcribeOnServer(file: Blob, options: ServerOptions): Promise<Word[]> {
  options.onProgress({ stage: 'decoding' })
  const audio = await decodeToMono16k(file, options)
  options.signal?.throwIfAborted()
  return transcribeAudioOnServer(audio, options)
}

/** 16kHz 한 채널 소리를 받아 적는다. 길면 조각마다 보내고 낱말 시간을 이어 붙인다 */
export async function transcribeAudioOnServer(audio: Float32Array, options: ServerOptions): Promise<Word[]> {
  const pieces = splitAudio(audio, SAMPLE_RATE, options.maxSeconds ?? 600)
  const words: Word[] = []
  for (const [i, piece] of pieces.entries()) {
    const part = pieces.length > 1 ? { index: i + 1, count: pieces.length } : undefined
    const heard = await sendPiece(audio.subarray(piece.start, piece.end), options, part)
    words.push(...offsetWords(heard, piece.start / SAMPLE_RATE))
  }
  return words
}

async function sendPiece(samples: Float32Array, options: ServerOptions, part: ServerPart | undefined): Promise<Word[]> {
  // 말소리가 없는 조각은 보내지 않는다 — 기다릴 까닭이 없고, 모델은 조용한 소리에도 말을 지어낸다(서버도 같은 기준으로 거른다)
  if (isSilent(samples)) return []
  // 큰 말 곁의 뚜렷이 작은 말은 키워서 보낸다 — 모델은 한 번에 받은 소리에서 가장 큰 말을 기준으로 듣고 훨씬 작은 말을 빼먹는다(level.ts).
  // 보내는 소리만 고친다: 영상의 소리와 낱말 시간은 그대로다.
  const wav = encodeWav(levelSpeech(samples), SAMPLE_RATE)
  let waited = 0
  let waits = 0
  /** 자리가 날 때까지 한 번 쉰다. 이 조각을 두고 쉰 시간이 BUSY_PATIENCE 를 넘게 되면 바쁘다고 알린다 */
  const waitTurn = async () => {
    const wait = BUSY_WAITS[Math.min(waits, BUSY_WAITS.length - 1)]
    if (waited + wait > BUSY_PATIENCE) throw new ServerBusyError('busy')
    options.onProgress({ stage: 'serverWaiting', part })
    await pause(wait * 1000, options.signal)
    waited += wait
    waits += 1
  }
  /** 올리다 연결이 끊겨 다시 올려 본 적이 있는가 — 조각마다 한 번만 */
  let resent = false
  /** 방금 물어서 아는 답(한 번 쓰고 버린다) */
  let known: Room | null = null
  for (;;) {
    const room = known ?? (await askRoom(options.signal))
    known = null
    if (room === 'full') {
      await waitTurn()
      continue
    }
    options.onProgress({ stage: 'uploading', part })
    const request = fetch(`/api/asr/transcribe?lang=${options.language ?? 'auto'}`, {
      method: 'POST',
      body: wav,
      headers: { 'content-type': 'audio/wav' },
      signal: options.signal,
    })
    // 보내는 데는 보통 1~2초면 끝나므로 곧바로 「서버가 듣는 중」으로 바꿔 보여 준다.
    const timer = window.setTimeout(() => options.onProgress({ stage: 'serverListening', part }), 900)
    let response: Response
    try {
      // 답이 오든 끊기든 「듣는 중」으로 바꾸려던 것은 거둔다(끊긴 뒤 기다리는 동안 「듣는 중」이 뜨면 안 된다)
      response = await request.finally(() => window.clearTimeout(timer))
    } catch (error) {
      if (options.signal?.aborted) throw error
      // 연결이 끊겼다. 서버는 줄이 차면 소리를 다 받지 않고 거절한 뒤 연결을 닫는데, 큰 소리를 올리던 브라우저는 그 거절 대신
      // 연결 오류를 보기도 한다 — 그래서 자리가 있는지 다시 묻는다: 없다면 바빠서 끊긴 것이니 기다리고, 있다면 한 번만 다시 올린다.
      const now = await askRoom(options.signal)
      if (now === 'full') {
        await waitTurn()
        continue
      }
      if (resent) throw error
      resent = true
      known = now
      continue
    }
    if (response.status === 413) {
      const data = (await response.json().catch(() => ({}))) as { maxSeconds?: number }
      throw new ServerTooLongError(data.maxSeconds ?? 600)
    }
    if (response.ok) {
      const data = (await response.json()) as { text: string; tokens: AsrToken[] }
      return alignTokensToWords(data.text, data.tokens)
    }
    release(response)
    if (response.status !== 503) throw new Error(`speech server ${response.status}`)
    // 물었을 때는 자리가 있었는데 그 사이 찼다(또는 모델을 올리는 중이다)
    await waitTurn()
  }
}
