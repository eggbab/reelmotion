import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import vm from 'node:vm'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { scriptTokens } from '../../src/captions/segment'
import { MAX_SCRIPT, MAX_SECONDS, describePlan, draftPath, guessLang, isDraftId, planFromScript } from '../../src/connect/plan'
import type { Lang } from '../../src/langs'
import { THEMES } from '../../src/motion/themes'
import type { ThemeId } from '../../src/motion/types'
import { SITE_COPY } from '../../src/site/copy'
import { createRateLimiter } from './assist'

/**
 * Claude·ChatGPT 커넥터: MCP 서버(/api/mcp — 바깥 주소는 /mcp, deploy/Caddyfile). 로그인 없이 누구나 붙을 수 있다.
 * 영상은 다루지 않는다 — 대본(글)만 받아 편집기와 같은 규칙으로 그래픽 계획을 내놓고, 편집기에서 열 짧은 주소를 만든다.
 *  - list_styles · plan_motion_graphics: 읽기만(아무것도 저장하지 않는다)
 *  - open_in_editor: 대본·스타일을 초안으로 7일 두고 그 주소를 돌려준다 — 개인정보처리방침에 「7일 뒤 지운다, 백업에 넣지 않는다」고 적었다.
 *    그래서 초안은 계정 저장소(reelmotion.db — 날마다 백업)와 다른 파일(drafts.db)에 둔다. 누구 것인지는 적지 않는다.
 * 쿠키·계정을 보지 않으므로 다른 사이트가 불러도 할 수 있는 일이 같다(그래서 Origin 확인에서 뺐다 — app.ts).
 * 남용 막기 — 초안 만들기:
 *  - 부르는 곳(IP)마다 1분에 20개, 하루에 2,000개. Claude·ChatGPT 는 회사 서버 몇 곳에서 부르므로 사람마다 나누지는 못하지만,
 *    한 곳에서 몰아 부르는 것이 모두의 몫을 다 쓰지는 못하게 한다. 하루 2,000개면 한 곳이 7일 내내 만들어도 표(20,000개)를 혼자 채우지 못한다.
 *    IP 는 메모리에만 두고 하루 뒤 사라진다(저장·기록하지 않음).
 *  - 모두 합쳐 1분에 60개, 표는 20,000개까지(차면 가장 오래된 것부터 지운다 — 링크가 7일보다 일찍 닫힐 수 있다), 요청 본문 64KB.
 *  - 그래도 안 되면 끈다: CONNECTOR=0(config.ts) — 커넥터는 503, 이미 만든 링크는 기한까지 열린다.
 * 남용 막기 — 서버를 붙잡지 못하게(앱 서버는 한 줄로 일한다. 계획 계산이 오래 걸리면 그동안 로그인·저장이 모두 멈춘다 — 2026-12-03 보안 점검):
 *  - 요청은 부르는 곳마다 1분에 300개(넘으면 429), 계획 계산은 부르는 곳마다 1분에 60번.
 *  - 계획 계산 하나는 0.4초를 넘기면 그만둔다(PLAN_DEADLINE_MS — 보통 0.02초 안에 끝난다). 넘긴 곳은 1분 동안 계획을 못 낸다.
 *  - 계획 계산에 쓰는 시간은 모두 합쳐 1분에 5초까지(PLAN_BUDGET_MS). 넘으면 잠시 뒤에 다시 하라고 알린다.
 *  - 여러 요청을 한 통에 묶어 보내는 것(JSON-RPC 배열)은 받지 않는다 — 한 통으로 계산을 수십 번 시킬 수 있어서. Claude·ChatGPT 는 하나씩 보낸다.
 * 요청마다 서버를 새로 만든다(상태 없음 — 공식 SDK 가 권하는 방식).
 */
export const DRAFT_DAYS = 7
export const MAX_DRAFTS = 20_000
export const DRAFTS_PER_MINUTE = 60
export const DRAFTS_PER_VISITOR = 20
export const DRAFTS_PER_VISITOR_DAY = 2_000
export const REQUESTS_PER_VISITOR = 300
export const PLANS_PER_VISITOR = 60
export const PLAN_DEADLINE_MS = 400
export const PLAN_BUDGET_MS = 5_000
const MINUTE = 60_000
const DAY = 86_400_000
const MAX_BODY = 64 * 1024

/**
 * fn 을 돌리되 ms 를 넘기면 그만두고 null 을 돌려준다. 정규식이나 루프 한가운데서도 멈춘다(V8 의 실행 중단 — node:vm 의 timeout).
 * 같은 줄에서 돌므로 그동안 서버는 멈춘다 — 그래서 ms 는 짧게 잡는다.
 */
const deadlineBox: { run: (() => unknown) | null } = { run: null }
const deadlineContext = vm.createContext(deadlineBox)
const deadlineScript = new vm.Script('run()')
export function withDeadline<T>(fn: () => T, ms: number): T | null {
  deadlineBox.run = fn
  try {
    return deadlineScript.runInContext(deadlineContext, { timeout: ms }) as T
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return null
    throw error
  } finally {
    deadlineBox.run = null
  }
}

/** 본문을 한도까지만 읽는다. 넘으면 null */
async function readCapped(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > max) return null
  const reader = request.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      void reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    all.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(all)
}

const rpcError = (status: number, code: number, message: string, headers?: Record<string, string>) => Response.json({ jsonrpc: '2.0', error: { code, message }, id: null }, { status, headers })

const LANGS = ['en', 'ko', 'ja'] as const
const STYLE_IDS = THEMES.map((theme) => theme.id) as [ThemeId, ...ThemeId[]]

const INSTRUCTIONS = [
  'ReelMotion places motion graphics (titles, name tags, counters, charts, checklists, quotes and captions) on talking videos.',
  'These tools work with the script text only. The video itself is added and edited in the user’s browser at the link from open_in_editor and is never uploaded, so do not ask the user to send a video here.',
  'Typical flow: call plan_motion_graphics with what is said in the video to preview the graphics the editor will place, adjust the script with the user if they want different graphics, then call open_in_editor and give the user the link. In the editor they add their video, fix anything, and export an MP4.',
  'How graphics are chosen: a self-introduction becomes a name tag, one number becomes a counter (a change such as “from 9 to 3” shows as “9 → 3”), numbers in the same unit listed with commas become a chart, “First… Second…” or “Start by… Then… Finally…” becomes a checklist, quoted words or “As NAME said, …” become a quote, the first sentence becomes the title, and the whole script becomes captions.',
  'Supported spoken languages: English, Korean and Japanese.',
].join(' ')

const scriptField = z
  .string()
  .max(MAX_SCRIPT)
  .describe(`What is said in the video, in the speaker’s words (script or transcript), up to ${MAX_SCRIPT} characters. Put each sentence on its own line.`)
const languageField = z.enum(LANGS).optional().describe('Language spoken in the video: en, ko or ja. Detected from the script when omitted.')

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] })
const failure = (value: string) => ({ ...text(value), isError: true })
const PLAN_ERRORS = {
  empty: 'The script is empty. Pass what is said in the video.',
  too_long: `The script is too long. Keep it under ${MAX_SCRIPT} characters, or split the video.`,
  bad_seconds: `video_seconds must be between 1 and ${MAX_SECONDS}.`,
}

export type Draft = { script: string; theme: ThemeId; lang: Lang; expiresAt: number }

export type DraftStore = DatabaseSync

/** 초안을 두는 곳(운영: DATA_DIR/drafts.db — 백업하지 않는다, 시험: ':memory:') */
export function openDraftStore(path: string): DraftStore {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 3000')
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  db.exec('create table if not exists drafts (id text primary key, lang text not null, theme text not null, script text not null, created_at integer not null)')
  db.exec('create index if not exists drafts_created on drafts(created_at)')
  return db
}

type ConnectorOptions = {
  db: DraftStore
  now: () => number
  siteOrigin: string | null
  enabled?: boolean
  /** 계획을 냈거나 링크를 만들었을 때(쓰임 숫자 — 누가 불렀는지는 넘기지 않는다) */
  onUse?: (event: 'connector_plan' | 'connector_link') => void
  /** 계획 계산과 그 시간을 재는 시계(시험에서 바꿔 끼운다) */
  plan?: typeof planFromScript
  timer?: () => number
  deadlineMs?: number
}

export function createConnector({ db, now, siteOrigin, enabled = true, onUse, plan = planFromScript, timer = () => performance.now(), deadlineMs = PLAN_DEADLINE_MS }: ConnectorOptions) {
  const limiter = createRateLimiter(DRAFTS_PER_MINUTE, MINUTE, now)
  const visitors = createRateLimiter(DRAFTS_PER_VISITOR, MINUTE, now)
  const visitorsDaily = createRateLimiter(DRAFTS_PER_VISITOR_DAY, DAY, now)
  const requests = createRateLimiter(REQUESTS_PER_VISITOR, MINUTE, now)
  const plans = createRateLimiter(PLANS_PER_VISITOR, MINUTE, now)
  /** 계획 계산에 쓴 시간(지난 1분) */
  let spent: { at: number; ms: number }[] = []
  const budgetLeft = () => {
    const time = now()
    spent = spent.filter((entry) => entry.at > time - MINUTE)
    return PLAN_BUDGET_MS - spent.reduce((sum, entry) => sum + entry.ms, 0)
  }
  /** 계획 계산이 한도 시간을 넘긴 곳 → 언제까지 못 내는지 */
  const slowed = new Map<string, number>()

  type Planned = ReturnType<typeof planFromScript> | 'busy' | 'slow'
  /** 계획 계산: 한도(부르는 곳마다의 횟수·모두의 시간)를 보고, 시간 제한을 걸어 돌린다 */
  const planWithin = (visitor: string | null, script: string, options: { language?: Lang; seconds?: number }): Planned => {
    const time = now()
    for (const [key, until] of slowed) if (until <= time) slowed.delete(key)
    if ((visitor !== null && slowed.has(visitor)) || !plans.hit(visitor) || budgetLeft() <= 0) return 'busy'
    const started = timer()
    const result = withDeadline(() => plan(script, options), deadlineMs)
    spent.push({ at: time, ms: Math.max(0, timer() - started) })
    if (result === null) {
      // 부른 곳을 모르면(방문자 주소가 넘어오지 않을 때) 쉬게 하지 않는다 — 한 사람 때문에 모두가 1분씩 막히지 않게. 시간 한도는 그대로 지킨다.
      if (visitor !== null) slowed.set(visitor, time + MINUTE)
      // 운영자가 볼 기록(docker logs): 이 줄이 보이면 느린 규칙이 생긴 것이다. 대본의 내용은 적지 않는다.
      console.warn(`[connect] planning hit the ${deadlineMs} ms deadline (script of ${script.length} characters)`)
      return 'slow'
    }
    return result
  }

  const saveDraft = (lang: Lang, theme: ThemeId, script: string): { id: string; expiresAt: number } => {
    const created = now()
    db.prepare('delete from drafts where created_at <= ?').run(created - DRAFT_DAYS * DAY)
    const id = `d_${randomBytes(16).toString('hex')}`
    db.prepare('insert into drafts (id, lang, theme, script, created_at) values (?, ?, ?, ?, ?)').run(id, lang, theme, script, created)
    // 표가 차면 가장 오래된 것부터 지운다
    db.prepare('delete from drafts where id in (select id from drafts order by created_at desc, id desc limit -1 offset ?)').run(MAX_DRAFTS)
    return { id, expiresAt: created + DRAFT_DAYS * DAY }
  }

  const readDraft = (id: unknown): Draft | null => {
    if (!isDraftId(id)) return null
    const row = db.prepare('select lang, theme, script, created_at from drafts where id = ?').get(id) as { lang: Lang; theme: ThemeId; script: string; created_at: number } | undefined
    if (!row || row.created_at <= now() - DRAFT_DAYS * DAY) return null
    return { script: row.script, theme: row.theme, lang: row.lang, expiresAt: row.created_at + DRAFT_DAYS * DAY }
  }

  const build = (origin: string, visitor: string | null) => {
    const server = new McpServer({ name: 'reelmotion', title: 'ReelMotion', version: '1.0.0' }, { instructions: INSTRUCTIONS })

    server.registerTool(
      'list_styles',
      {
        title: 'List style packs',
        description: 'Lists ReelMotion’s six style packs (the look of every graphic: fonts, colors and motion) so the user can pick one for open_in_editor. Seoul suits Korean text and Tokyo suits Japanese text.',
        outputSchema: { styles: z.array(z.object({ id: z.string(), name: z.string(), about: z.string(), made_for: z.string() })) },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async () => {
        const copy = SITE_COPY.en.styles
        const styles = THEMES.map((theme) => ({ id: theme.id, name: copy.names[theme.id], about: copy.about[theme.id], made_for: copy.regions[theme.region] }))
        return { ...text(styles.map((style) => `${style.id} — ${style.name}: ${style.about} (${style.made_for})`).join('\n')), structuredContent: { styles } }
      },
    )

    server.registerTool(
      'plan_motion_graphics',
      {
        title: 'Plan motion graphics from a script',
        description:
          'Previews the motion graphics ReelMotion will place for a talking video, from the script alone: which graphic appears when (title, name tag, counter, chart, checklist, quote, captions). Nothing is saved. Times are estimated from the script unless video_seconds is given; the editor re-times everything to the real video.',
        inputSchema: {
          script: scriptField,
          language: languageField,
          video_seconds: z.number().min(1).max(MAX_SECONDS).optional().describe('Length of the video in seconds, if known. Estimated from the script when omitted.'),
        },
        outputSchema: {
          language: z.enum(LANGS),
          seconds: z.number(),
          estimated: z.boolean().describe('True when the length was estimated from the script.'),
          graphics: z.array(z.object({ kind: z.string(), start: z.number(), end: z.number() }).passthrough()),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ script, language, video_seconds }) => {
        const planned = planWithin(visitor, script, { language, seconds: video_seconds })
        if (planned === 'busy') return failure('ReelMotion is planning too many scripts right now. Please try again in a minute.')
        if (planned === 'slow') return failure('This script took too long to plan. Try a shorter or simpler script; open_in_editor still works.')
        if (!planned.ok) return failure(PLAN_ERRORS[planned.error])
        onUse?.('connector_plan')
        const head = `${planned.graphics.length} graphics over ${planned.seconds}s${planned.estimated ? ' (length estimated from the script)' : ''}:`
        return { ...text(`${head}\n${describePlan(planned)}`), structuredContent: { language: planned.language, seconds: planned.seconds, estimated: planned.estimated, graphics: planned.graphics } }
      },
    )

    server.registerTool(
      'open_in_editor',
      {
        title: 'Open the script in the ReelMotion editor',
        description: `Creates a link that opens the ReelMotion editor with this script and style ready. The user opens it, adds their video (it stays in their browser), and the graphics are placed and can be edited and exported as MP4. The link works for ${DRAFT_DAYS} days; the script is kept on ReelMotion’s server for that long and then deleted.`,
        inputSchema: {
          script: scriptField,
          language: languageField,
          style: z.enum(STYLE_IDS).optional().describe('Style pack id from list_styles. Defaults to neon.'),
        },
        outputSchema: { url: z.string(), expires_at: z.string().describe('When the link stops working (ISO 8601).'), language: z.enum(LANGS), style: z.enum(STYLE_IDS) },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async ({ script, language, style }) => {
        // 여기서는 계획을 계산하지 않는다(대본이 비었는지·너무 긴지만 본다) — 편집기가 열릴 때 그 브라우저가 계산한다
        if (script.length > MAX_SCRIPT) return failure(PLAN_ERRORS.too_long)
        if (scriptTokens(script).length === 0) return failure(PLAN_ERRORS.empty)
        // 한 곳의 몫을 먼저 본다 — 거기서 막힌 요청은 모두의 몫을 쓰지 않는다
        if (!visitors.hit(visitor) || !visitorsDaily.hit(visitor) || !limiter.hit('drafts')) return failure('ReelMotion is making too many links right now. Please try again in a minute.')
        const lang = language ?? guessLang(script)
        const theme = style ?? 'neon'
        const draft = saveDraft(lang, theme, script)
        onUse?.('connector_link')
        const url = `${origin}${draftPath(lang, draft.id)}`
        const expires = new Date(draft.expiresAt).toISOString()
        return {
          ...text(`Open in the ReelMotion editor: ${url}\nThe user adds their video there (it is not uploaded), then edits and exports. The link works until ${expires.slice(0, 10)}.`),
          structuredContent: { url, expires_at: expires, language: lang, style: theme },
        }
      },
    )
    return server
  }

  return {
    readDraft,
    /**
     * MCP 요청 하나를 처리한다. POST 만 받는다 — 상태 없는 서버라 이어 둘 흐름(GET)도 닫을 세션(DELETE)도 없다.
     * (GET 을 SDK 에 넘기면 끝나지 않는 흐름을 열어 둔다.) 브라우저로 열어 본 사람에게는 안내를 준다.
     * visitor: 부르는 곳을 가르는 열쇠(visitor.ts — 웹 서버가 알려 준 주소에서) — 한도를 세는 데만 쓴다. 모르면 null(모두 한 묶음).
     */
    async handle(request: Request, visitor: string | null = null): Promise<Response> {
      const origin = siteOrigin ?? new URL(request.url).origin
      if (!enabled) {
        return Response.json({ jsonrpc: '2.0', error: { code: -32000, message: 'The ReelMotion connector is turned off for now. Please try again later.' }, id: null }, { status: 503 })
      }
      if (request.method !== 'POST') {
        return Response.json(
          { jsonrpc: '2.0', error: { code: -32000, message: `This is the ReelMotion MCP server. Add this address as a connector in Claude or ChatGPT; it only accepts POST. How to: ${origin}/help#connect` }, id: null },
          { status: 405, headers: { allow: 'POST' } },
        )
      }
      if (!requests.hit(visitor)) return rpcError(429, -32000, 'Too many requests. Please try again in a minute.', { 'retry-after': '60' })
      const body = await readCapped(request, MAX_BODY)
      if (body === null) return rpcError(413, -32000, `Request body is too large (the limit is ${MAX_BODY} bytes).`)
      let message: unknown
      try {
        message = JSON.parse(body)
      } catch {
        return rpcError(400, -32700, 'Parse error: the body is not valid JSON.')
      }
      // 한 통에 여러 요청을 묶은 것은 받지 않는다(한 통으로 계산을 수십 번 시킬 수 있다)
      if (Array.isArray(message)) return rpcError(400, -32600, 'Batch requests are not supported. Send one JSON-RPC message per request.')
      const server = build(origin, visitor)
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: MAX_BODY })
      await server.connect(transport)
      try {
        return await transport.handleRequest(request, { parsedBody: message })
      } finally {
        void server.close().catch(() => undefined)
      }
    },
  }
}
