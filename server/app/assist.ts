import { MAX_OPS, validateOps } from '../../src/editor/assist'
import type { AssistOp, AssistState } from '../../src/editor/assist'
import type { Lang } from '../../src/langs'
import { THEMES } from '../../src/motion/themes'

/**
 * 「말로 고치기」의 AI: 우리 서버의 오픈 모델(llama.cpp 서버 + Qwen3-4B-Instruct-2507, Apache-2.0 — deploy/compose.yml 의 assist).
 * 지시와 작업 요약(그래픽 글·시간·스타일·대본)을 보내고, 정해진 JSON 꼴(RESPONSE_SCHEMA)로만 답하게 한 뒤 검사한다.
 * 보낸 글은 저장하지 않고 학습에 쓰지 않는다(개인정보처리방침). 유료 AI 서비스는 쓰지 않는다(사용자 결정).
 */
export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export interface AssistModel {
  ready(): Promise<boolean>
  /** signal: 부른 사람이 떠나면 꺼지는 신호 — 꺼지면 AI 에게 맡긴 일도 그만둔다 */
  complete(messages: ChatMessage[], schema: object, signal?: AbortSignal): Promise<string>
}

export function createLlamaModel(baseUrl: string, fetchImpl: typeof fetch = fetch): AssistModel {
  const base = baseUrl.replace(/\/+$/, '')
  return {
    async ready() {
      try {
        return (await fetchImpl(`${base}/health`, { signal: AbortSignal.timeout(3000) })).ok
      } catch {
        return false
      }
    },
    async complete(messages, schema, signal) {
      // CPU 로 돌 때를 생각해 넉넉히(그래픽 카드에서는 몇 초). 부른 사람이 떠나면 바로 끊는다 — 아무도 기다리지 않는 답을 3분까지 만들지 않게.
      const deadline = AbortSignal.timeout(180_000)
      const response = await fetchImpl(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
        body: JSON.stringify({ messages, temperature: 0.2, max_tokens: 700, response_format: { type: 'json_schema', json_schema: { name: 'edits', schema } } }),
      })
      if (!response.ok) throw new Error(`assist ${response.status}`)
      const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[] }
      const content = body.choices?.[0]?.message?.content
      if (typeof content !== 'string') throw new Error('assist: no content')
      return content
    },
  }
}

const KINDS = ['title', 'lowerThird', 'stat', 'bars', 'list', 'callout', 'quote', 'captions']
const THEME_IDS = THEMES.map((theme) => theme.id)

/** 답의 꼴. llama.cpp 가 이 꼴 밖의 글자를 내지 못하게 막는다(문법 제약). */
export const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    ops: {
      type: 'array',
      maxItems: MAX_OPS,
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['update', 'add', 'remove', 'theme', 'replace'] },
          id: { type: 'string' },
          kind: { type: 'string', enum: KINDS },
          start: { type: 'number' },
          end: { type: 'number' },
          fields: { type: 'object' },
          theme: { type: 'string', enum: THEME_IDS },
          find: { type: 'string' },
          replace: { type: 'string' },
        },
        required: ['op'],
        additionalProperties: false,
      },
    },
  },
  required: ['reply', 'ops'],
  additionalProperties: false,
}

const LANGUAGE: Record<Lang, string> = { en: 'English', ko: 'Korean', ja: 'Japanese' }
/** 사이트 글과 같은 말투: 한국어는 해요체, 일본어는 です・ます. */
const TONE: Record<Lang, string> = { en: '', ko: ' (해요체, for example "바꿨어요", never "변경했습니다")', ja: ' (です・ます調, for example "変更しました")' }

/**
 * 그래픽 자리를 알려 주는 말. 영상 모양에 맞는 칸 하나만 알려 준다(작은 모델이 쓸 수 없는 칸을 고르지 않게):
 * 세로 영상은 높이(level), 가로 영상은 쪽(side). 모양을 모르면(이 기능 전에 열어 둔 편집기) 지금까지처럼 쪽만.
 */
function placement(portrait: boolean | undefined): { most: string; quote: string; note: string } {
  if (portrait === true) {
    return {
      most: ', level',
      quote: ', level',
      note: '"level" is "top", "middle" or "bottom": how high on this portrait video the graphic sits ("bottom" is chest height, just above the captions; a name tag takes only "top" or "bottom"). The editor first picks the height that keeps the speaker\'s face clear. On a portrait video only a callout can move left or right.',
    }
  }
  if (portrait === false) {
    return {
      most: ', side',
      quote: '',
      note: '"side" is "left" or "right": which side of this landscape video the graphic sits on. The editor first puts it on the side away from the speaker\'s face. On a landscape video only a callout can move up or down.',
    }
  }
  return {
    most: ', side',
    quote: '',
    note: '"side" is "left" or "right": which side of a landscape video the graphic sits on. The editor first puts it on the side away from the speaker\'s face; in a portrait video graphics are always centered, so "side" changes nothing there.',
  }
}

export function systemPrompt(lang: Lang, portrait?: boolean): string {
  const place = placement(portrait)
  return `You are the editing assistant inside ReelMotion, a video editor that places motion graphics on a talking video.
You receive the current project and one instruction from the user. Respond with JSON only:
{"reply": "<one short sentence in ${LANGUAGE[lang]} saying what you changed>", "ops": [<operations>]}

Operations:
- {"op":"update","id":"<graphic id>","fields":{...}} change fields of one graphic (you can also change "start" and "end" in seconds)
- {"op":"add","kind":"<kind>","start":<seconds>,"end":<seconds>,"fields":{...}} add a new graphic
- {"op":"remove","id":"<graphic id>"} delete a graphic
- {"op":"theme","theme":"<style>"} change the style of every graphic
- {"op":"replace","find":"<exact text from the transcript>","replace":"<new text>"} fix words in the transcript (captions follow it)

Graphic kinds and their fields:
- title: text${place.most}
- lowerThird (name tag): name, role${place.most}
- stat (counter): value (a number), prefix, suffix (like "%" or "x"), decimals, label${place.most}
- bars (bar chart): title, unit, items [{"label": "...", "value": 12}]${place.most}
- list (checklist): title, items ["...", "..."]${place.most}
- callout (pointer): text, x, y (position on the screen from 0 to 1)
- quote: text, author${place.quote}
- captions: only start and end; the words come from the transcript
${place.note}

Styles: clean (plain white), neon (glowing colors), bold (thick and colorful), editorial (magazine, serif), seoul (Korean variety-show captions), tokyo (Japanese TV telop).

Rules:
- Only use ids that exist in the project. Keep every time between 0 and the video duration.
- Change only what the user asked for. Leave every other graphic as it is.
- Write graphic text in the language the project already uses, unless the user asks otherwise.
- If the instruction is unclear or cannot be done with these operations, return "ops": [] and say briefly in "reply" what you can do.
- Always write "reply" in ${LANGUAGE[lang]}, in a friendly polite tone${TONE[lang]}.`
}

const EXAMPLE_REPLY: Record<Lang, string> = {
  en: 'Changed the number to 40 and switched to the Seoul style.',
  ko: '숫자를 40으로 바꾸고 서울 스타일로 바꿨어요.',
  ja: '数字を40にして、ソウルのスタイルにしました。',
}

export function userPrompt(state: AssistState, instruction: string): string {
  const video = state.portrait === undefined ? {} : { video: state.portrait ? 'portrait' : 'landscape' }
  const project = { ...video, duration: Math.round(state.duration * 10) / 10, style: state.theme, graphics: state.graphics, transcript: state.script }
  return `Project:\n${JSON.stringify(project)}\n\nInstruction: ${instruction}`
}

/** 한 번 보여 주는 예(작은 모델이 꼴을 잘 따르게). */
export function buildMessages(state: AssistState, instruction: string, lang: Lang): ChatMessage[] {
  const example: AssistState = {
    ...(state.portrait === undefined ? {} : { portrait: state.portrait }),
    duration: 10,
    theme: 'neon',
    script: 'Three habits for better sleep. Most people fall asleep 37% faster.',
    graphics: [
      { id: 'a', kind: 'title', start: 0, end: 3, text: 'Three habits' },
      { id: 'b', kind: 'stat', start: 4, end: 7, value: 37, prefix: '', suffix: '%', decimals: 0, label: 'faster' },
    ],
  }
  return [
    { role: 'system', content: systemPrompt(lang, state.portrait) },
    { role: 'user', content: userPrompt(example, 'make the number 40 and use the Seoul style') },
    { role: 'assistant', content: JSON.stringify({ reply: EXAMPLE_REPLY[lang], ops: [{ op: 'update', id: 'b', fields: { value: 40 } }, { op: 'theme', theme: 'seoul' }] }) },
    { role: 'user', content: userPrompt(state, instruction) },
  ]
}

/** 모델의 답을 읽어 검사한다. 버린 고치기 수도 알려 준다(편집기가 「일부는 못 했어요」를 띄운다). */
export function parseReply(content: string, state: AssistState): { reply: string; ops: AssistOp[]; dropped: number } | null {
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const body = raw as { reply?: unknown; ops?: unknown }
  const ops = validateOps(raw, state)
  const total = Array.isArray(body.ops) ? body.ops.length : 0
  const reply = typeof body.reply === 'string' ? body.reply.trim().slice(0, 300) : ''
  return { reply, ops, dropped: Math.max(0, Math.min(total, MAX_OPS) - ops.length) }
}

/** 방문자 주소를 모를 때(visitor.ts 의 null) 모든 방문자를 한 묶음으로 세는데, 그 묶음의 몫: 한 사람 몫의 이만큼 배 */
export const SHARED_FACTOR = 20
/** 기억하는 열쇠 수의 끝. 넘으면 가장 오래전에 처음 온 열쇠부터 잊는다(메모리를 끝없이 쓰지 않게). */
export const MAX_LIMITER_KEYS = 50_000
const SWEEP_FLOOR = 10_000
const SHARED_KEY = '\u0000shared'

/**
 * 남용 막기: 열쇠(계정 또는 방문자 주소 — visitor.ts)마다 시간 창 안의 요청 수. 메모리에만 둔다(저장·기록하지 않음).
 * 창이 지난 열쇠는 다음 요청을 기다리지 않고 시계로 지운다 — 개인정보처리방침의 「IP 주소는 서버 메모리에 10분까지」(말로 고치기)·
 * 「1분까지」(커넥터)가 요청이 뜸할 때도 맞도록.
 * - 열쇠가 null(방문자 주소를 모름)이면 모두를 한 묶음으로 세고, 그 묶음은 한 사람 몫의 SHARED_FACTOR 배까지 쓴다:
 *   한도가 사라지지도, 사이트 전체가 한 사람 몫만 쓰게 되지도 않게.
 * - 열쇠가 많아지면 전부 훑어 지난 것을 버리는데, 요청마다 하지 않고 열쇠 수가 두 배가 될 때만 한다
 *   (요청마다 훑으면 주소 수만 곳에서 오는 요청에 서버가 멈춘다 — 2026-12-03 보안 점검). 그래도 maxKeys 를 넘으면 오래된 열쇠부터 잊는다.
 */
export function createRateLimiter(limit: number, windowMs: number, now: () => number = Date.now, maxKeys: number = MAX_LIMITER_KEYS) {
  const hits = new Map<string, number[]>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let sweepAt = Math.min(SWEEP_FLOOR, maxKeys)

  /** 창이 지난 것을 버리고, 남은 것 가운데 가장 먼저 끝나는 때에 다시 온다 */
  const sweep = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    const time = now()
    let next = Infinity
    for (const [key, times] of hits) {
      const recent = times.filter((at) => at > time - windowMs)
      if (recent.length === 0) hits.delete(key)
      else {
        hits.set(key, recent)
        next = Math.min(next, recent[recent.length - 1] + windowMs - time)
      }
    }
    if (hits.size > 0) arm(next)
  }
  const arm = (delay: number) => {
    if (timer !== null) return
    // 시계가 요청을 붙잡아 두지 않게(unref) — 서버를 끌 때 기다리지 않는다
    timer = setTimeout(sweep, Math.min(windowMs, Math.max(0, delay)) + 50)
    timer.unref?.()
  }

  return {
    hit(visitor: string | null): boolean {
      const key = visitor ?? SHARED_KEY
      const cap = visitor === null ? limit * SHARED_FACTOR : limit
      const time = now()
      const recent = (hits.get(key) ?? []).filter((at) => at > time - windowMs)
      const allowed = recent.length < cap
      if (allowed) recent.push(time)
      // 다시 넣어 맨 뒤로 보낸다: 맨 앞은 가장 오래 조용했던 열쇠
      hits.delete(key)
      hits.set(key, recent)
      if (hits.size > sweepAt) {
        sweep()
        if (hits.size > maxKeys) {
          const keep = Math.floor(maxKeys * 0.9)
          for (const old of hits.keys()) {
            if (hits.size <= keep) break
            hits.delete(old)
          }
        }
        sweepAt = Math.min(maxKeys, Math.max(SWEEP_FLOOR, hits.size * 2))
      }
      arm(windowMs)
      return allowed
    },
    /** 지금 기억하고 있는 열쇠 수 */
    size: () => hits.size,
  }
}
