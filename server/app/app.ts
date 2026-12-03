import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import type { Context, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { matchedRoutes } from 'hono/route'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { MAX_INSTRUCTION, parseAssistState } from '../../src/editor/assist'
import type { Lang } from '../../src/langs'
import { checkExport, monthKey } from '../../src/site/entitlements'
import { PLANS } from '../../src/site/plans'
import type { PlanId } from '../../src/site/plans'
import { langOfPath, pagePath, safeNext } from '../../src/site/routes'
import { buildMessages, createRateLimiter, parseReply, RESPONSE_SCHEMA } from './assist'
import type { AssistModel } from './assist'
import { BACKUP_FILE, effectivePlan, listBackups, overview, searchUsers, setPlan } from './admin-data'
import type { BillingProvider } from './billing'
import { createConnector, openDraftStore } from './connect'
import { accountExport, exportFileName } from './export-data'
import { HIGHLIGHT_SCHEMA } from '../../src/editor/highlights'
import { highlightMessages, parseHighlightRequest, parseHighlights } from './highlights'
import { CONTACT_MAILS_PER_DAY, CONTACT_PER_DAY, CONTACT_PER_VISITOR, CONTACT_PER_VISITOR_DAY, CONTACT_WINDOW, MAX_CONTACT_BYTES, contactAlert, createInbox, parseContact } from './inbox'
import { createGate } from './gate'
import { cardOf, checkProject, listJson, thumbFile } from './projects'
import { ERRORS_PER_MINUTE, MAX_ERROR_BODY, PULSE_PER_MINUTE, agentOf, cleanError, createPulse } from './pulse'
import { isClientEvent } from '../../src/pulseEvents'
import type { DraftStore } from './connect'
import { settle } from './db'
import type { Db, UserRow } from './db'
import { LoginError, pkcePair } from './google'
import type { GoogleClaims, GoogleClient } from './google'
import { LOGIN_WINDOW, SESSION_DAYS, createSession, deleteSession, loginCookie, newToken, sessionCookie, sessionUser, sweepLoginStates } from './sessions'
import { createSignupGate, signupPausedMail } from './signup'
import type { Tombstones } from './tombstones'
import { createVisitorWatch, visitorKey } from './visitor'
import type { Mailer, WatchStatus } from './watch'

/**
 * ReelMotion 앱 서버(/api): 로그인·계정·작업 저장. 받아쓰기(/api/asr)는 따로(server/asr).
 * 쿠키로 사용자를 알아보므로, 바꾸는 요청(POST·PUT·DELETE)은 우리 사이트에서 온 것만 받는다(Origin 확인 + SameSite=Lax).
 * 파일을 내려받는 주소(내 정보·백업)는 GET 이라 그 확인을 지나가므로, 다른 사이트가 연 요청이면 따로 거절한다(ownNavigation).
 */
export type AppConfig = {
  /** 사이트 주소(https://도메인). 없으면 요청의 Host 로 같은 사이트인지 본다(개발용). */
  siteOrigin: string | null
  /** 로그인 쿠키에 Secure 를 붙인다(https). 로컬 http 시험에서만 끈다. */
  secureCookies: boolean
  /** 개발·시험용 가짜 로그인(POST /api/auth/dev). 운영에서는 끈다. */
  devLogin: boolean
  /** 요금제 한도(길이·횟수·워터마크)를 지킨다. 베타 동안은 끄고, 결제를 붙이는 날 켠다. */
  enforcePlans?: boolean
  /** Claude·ChatGPT 커넥터(/mcp)를 켠다(기본). 남용될 때 끄는 스위치 — 이미 만든 링크는 기한까지 열린다. */
  connector?: boolean
  /** 문의하기: 한 곳(IP)에서 10분에 받는 수(기본 5 — inbox.ts) */
  contactLimit?: number
  /** 가입 남용 막기(signup.ts): 한 곳(IP)에서·모두 합쳐 24시간에 만들 수 있는 새 계정 수(기본 10·1000) */
  signupPerVisitor?: number
  signupPerDay?: number
}

/**
 * 요청이 끝났는지(응답을 다 보냈거나 연결이 끊겼는지) 아는 데 쓰는 것: 서버 어댑터(@hono/node-server)가 넣어 주는 응답 객체.
 * 시험처럼 어댑터 없이 부르면 없다 — 그때는 동시에 열린 요청 수를 세지 않는다.
 */
type Outgoing = { once(event: 'close', listener: () => void): unknown; destroy(): unknown }
type Env = { Variables: { user: UserRow | null; token: string | null }; Bindings: { outgoing?: Outgoing } }

export type AppDeps = {
  db: Db
  google: GoogleClient | null
  config: AppConfig
  now?: () => number
  assist?: AssistModel | null
  billing?: BillingProvider | null
  /** 장애 확인 결과(watch.ts) — /api/status 와 관리자 화면이 쓴다 */
  watch?: { status(): WatchStatus } | null
  /** 관리자 화면(/admin) */
  admin?: AdminDeps | null
  /** 커넥터 초안을 두는 곳(connect.ts). 주지 않으면 메모리에만(시험). */
  drafts?: DraftStore
  /** 문의 알림 메일(장애 알림과 같은 받는 곳 — main.ts). 없으면 관리자 화면에만 */
  mailer?: Mailer | null
  /** 저장소가 있는 디스크의 남은 공간(바이트). 모르면 null. 거의 찼으면 계정 저장을 받지 않는다(MIN_FREE_BYTES). */
  freeBytes?: (() => number | null) | null
  /** 자리가 없어(한꺼번에 열린 요청이 너무 많아) 돌려보낼 때마다 부른다 — 장애 확인의 「요청 몰림」(watch.ts)이 센다 */
  onBusy?: () => void
  /** 지운 것의 목록(tombstones.ts): 탈퇴한 계정·지운 작업의 번호를 적어, 백업으로 되돌려도 되살아나지 않게 한다. 없으면 적지 않는다(시험). */
  tombstones?: Tombstones | null
}

/** 관리자: ADMIN_EMAILS 의 메일로 로그인한 사람(구글은 확인된 메일만 받는다 — google.ts). */
export type AdminDeps = {
  emails: string[]
  /** 자동 백업 폴더(backup.ts) — 목록과 내려받기 */
  backupDir: string | null
  alerts: { email: string | null; mail: boolean; test: (() => Promise<void>) | null }
}

/** 말로 고치기: 계정(로그인) 또는 IP 마다 10분에 20번, 동시에 기다리는 요청은 3개까지 — 그 가운데 한 사람(계정·IP) 것은 하나만. */
export const ASSIST_LIMIT = 20
export const ASSIST_WINDOW = 10 * 60 * 1000
export const ASSIST_WAITING = 3

export const MAX_PROJECT_BYTES = 1_000_000
/**
 * 요청 본문 크기(바이트). 주소에 한도를 따로 적지 않으면(`limit(…)`) 이만큼만 받는다 — 새 주소를 더하면서 한도를 잊어도 작게 막힌다.
 * 글자 몇 개(요금제 이름·메일·공지 글)만 받는 주소에는 넉넉하다.
 */
export const SMALL_BODY = 16 * 1024
/** 결제사 알림(webhook)의 본문. 결제사를 붙일 때 그 회사의 알림 크기를 보고 맞춘다. */
const WEBHOOK_BODY = 64 * 1024
export const MAX_PROJECTS = 500
/**
 * 계정 하나가 서버에 두는 작업을 모두 합친 크기(바이트 — 한글·일본어는 한 글자가 3바이트다).
 * 보통 작업은 수십 KB, 30분 영상도 600KB 쯤이라 넉넉하다 — 계정 몇 개로 저장 공간을 채우지 못하게 묶는다(백업 7개가 이 크기를 다시 복사한다).
 * 약관 「이용 한도」에 같은 숫자가 있다(legal.test.ts).
 */
export const MAX_ACCOUNT_BYTES = 50_000_000
/**
 * 한 계정이 10분에 할 수 있는 작업 저장·하나 읽기·목록 읽기 수. 편집기는 고칠 때마다(0.8초 쉬면) 저장하고, 로그인하면 이 브라우저의 작업을
 * 한꺼번에 올린다(500개까지) — 그 둘을 합쳐도 닿지 않는 수다. 로그인한 한 사람이 큰 작업을 쉬지 않고 올려 서버를 붙잡지 못하게 한다.
 */
export const PROJECT_WINDOW = 10 * 60 * 1000
export const PROJECT_WRITES = 1500
export const PROJECT_READS = 600
export const PROJECT_LISTS = 120
/** 내 정보 내려받기: 한 계정이 한 시간에 이만큼까지(계정의 작업을 모두 읽어 보낸다) */
export const EXPORTS_PER_HOUR = 10
/** 한 계정이 10분에 받을 수 있는 목록 그림 수(「내 작업」에서 보이는 카드의 그림만 받는다) */
export const PROJECT_THUMBS = 3000
/**
 * 한꺼번에 열어 둘 수 있는 요청 수(gate.ts): 한 방문자·모두 합쳐. 보통 요청은 금방 끝나므로 평소에는 닿지 않는다 —
 * 본문을 천천히 올리거나 응답을 천천히 받아 서버 메모리를 채우는 것을 막는다.
 */
export const OPEN_PER_VISITOR = 64
export const OPEN_TOTAL = 400
/** 작업 저장·읽기(하나에 1MB 까지)는 더 좁게: 한 계정·모두 합쳐 */
export const OPEN_PROJECTS_PER_ACCOUNT = 6
export const OPEN_PROJECTS_TOTAL = 100
/**
 * 열린 요청을 붙들어 둘 수 있는 가장 긴 시간. 넘으면 서버가 그 연결을 끊고 자리를 돌려받는다 —
 * 응답을 받지 않고 붙들기만 하는 쪽이 자리를 끝없이 차지하지 못하게.
 * 작업 읽기·저장(1MB 까지)은 느린 휴대폰 선으로도 2분이면 끝난다. 그 밖의 요청은 길게 둔다(큰 백업 파일을 느린 선으로 내려받는 관리자).
 */
export const PROJECT_DEADLINE = 2 * 60_000
export const OPEN_DEADLINE = 60 * 60_000
/** 저장소가 있는 디스크에 이만큼도 안 남으면 계정 저장을 받지 않는다(507). 운영자 알림은 그보다 먼저(DISK_MIN_GB, 기본 2GB) 온다. */
export const MIN_FREE_BYTES = 300_000_000
/** 구글 로그인 시작: 한 곳(방문자 주소)에서 10분에 이만큼까지. 시작할 때마다 저장소에 한 줄을 쓰기 때문에 묶어 둔다. */
export const LOGIN_STARTS_PER_VISITOR = 30

export { effectivePlan }

export function publicUser(user: UserRow, now: number) {
  return { id: user.id, email: user.email, name: user.name, plan: effectivePlan(user, now), planUntil: user.plan_until, createdAt: user.created_at }
}

/**
 * 방문자를 가르는 열쇠(visitor.ts): 웹 서버가 계산해 X-Real-IP 로 넘겨준 주소에서 만든다(방문자가 적어 보낸 X-Forwarded-For 는 보지 않는다).
 * 남용 막기에만 쓰고 저장·기록하지 않는다. 주소를 모르면 null — 한도는 모든 방문자를 한 묶음으로 센다(createRateLimiter).
 */
function visitorOf(c: Context): string | null {
  return visitorKey(c.req.header('x-real-ip'))
}

/** 두 글이 같은지(걸린 시간으로 내용을 짐작하지 못하게) */
function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * 파일을 내려받는 GET 주소용: 다른 사이트의 링크·화면이 연 요청이면 false.
 * 브라우저가 붙이는 Sec-Fetch-Site 를 본다 — 우리 사이트 안에서 눌렀으면 same-origin, 주소창에 직접 쳤으면 none.
 * 이 머리글이 없는(아주 오래된) 브라우저는 그대로 둔다: 쿠키가 SameSite=Lax 라 다른 사이트는 어차피 화면 이동으로만 부를 수 있고,
 * 받은 파일은 그 사람의 컴퓨터에만 간다(다른 사이트가 읽지 못한다).
 */
function ownNavigation(c: Context): boolean {
  const site = c.req.header('sec-fetch-site')
  return site === undefined || site === 'same-origin' || site === 'none'
}

function sameSite(origin: string, c: Context, config: AppConfig): boolean {
  if (config.siteOrigin) return origin === config.siteOrigin
  try {
    return new URL(origin).host === c.req.header('host')
  } catch {
    return false
  }
}

type Claims = GoogleClaims | { email: string; name: string; sub: null }

/**
 * 이 사람의 계정. 구글 고유번호(sub)로 먼저 찾는다 — 메일은 바뀌거나 다른 사람에게 넘어갈 수 있지만 고유번호는 그 구글 계정에 붙어 있다.
 * 고유번호로 못 찾으면 메일로 찾되, 그 계정에 아직 고유번호가 없을 때만 잇는다(개발용 로그인으로 만든 계정).
 * 같은 메일인데 **다른 고유번호**가 이미 붙어 있으면 다른 구글 계정이다(회사 도메인의 주인이 바뀌었거나, 지운 메일 주소를 다른 사람이 다시 만든 경우):
 * 그 계정의 작업을 넘겨주지 않도록 'conflict' 를 돌려준다 — 로그인시키지 않는다(2026-12-03 보안 점검).
 * 없으면(undefined) 새로 가입하는 사람이다.
 */
function findUser(db: Db, claims: Claims): UserRow | 'conflict' | undefined {
  if (claims.sub) {
    const bySub = db.prepare('select * from users where google_sub = ?').get(claims.sub) as UserRow | undefined
    if (bySub) return bySub
  }
  const byEmail = db.prepare('select * from users where email = ?').get(claims.email) as UserRow | undefined
  if (byEmail && claims.sub && byEmail.google_sub && byEmail.google_sub !== claims.sub) return 'conflict'
  return byEmail
}

/** 로그인한 사람의 계정을 만들거나(없을 때) 이름·메일을 구글 쪽과 맞춘다. findUser 가 'conflict' 면 부르지 않는다. */
function upsertUser(db: Db, claims: Claims, existing: UserRow | undefined, now: number): UserRow {
  if (existing) {
    // 구글 계정의 메일이 바뀌었으면 따라 바꾼다. 그 메일을 다른 계정이 쓰고 있으면 옛 메일 그대로 둔다(로그인이 막히지 않게).
    const taken = claims.email !== existing.email && db.prepare('select 1 from users where email = ? and id != ?').get(claims.email, existing.id) !== undefined
    if (taken) console.log('login: the google account changed its email to one another account uses — kept the old email')
    db.prepare('update users set email = ?, name = ?, google_sub = coalesce(?, google_sub) where id = ?').run(taken ? existing.email : claims.email, claims.name || existing.name, claims.sub, existing.id)
    return db.prepare('select * from users where id = ?').get(existing.id) as UserRow
  }
  const id = randomUUID()
  db.prepare('insert into users (id, google_sub, email, name, created_at) values (?, ?, ?, ?, ?)').run(id, claims.sub, claims.email, claims.name, now)
  return db.prepare('select * from users where id = ?').get(id) as UserRow
}

export function createApp({ db, google, config, now = Date.now, assist = null, billing = null, watch = null, admin = null, drafts = openDraftStore(':memory:'), mailer = null, freeBytes = null, onBusy, tombstones = null }: AppDeps) {
  const app = new Hono<Env>().basePath('/api')
  const assistLimiter = createRateLimiter(ASSIST_LIMIT, ASSIST_WINDOW, now)
  let assistWaiting = 0
  // 쿠키 이름: https 에서는 __Host- 로 시작한다(sessions.ts)
  const SESSION = sessionCookie(config.secureCookies)
  const LOGIN = loginCookie(config.secureCookies)
  // 방문자 주소가 넘어오는지(관리자 화면의 경고 — visitor.ts)
  const visitorWatch = createVisitorWatch(now)

  const startSession = (c: Context, userId: string) => {
    setCookie(c, SESSION, createSession(db, userId, now()), { httpOnly: true, secure: config.secureCookies, sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 24 * 60 * 60 })
  }
  const endSession = (c: Context<Env>) => {
    const token = c.get('token')
    if (token) deleteSession(db, token)
    deleteCookie(c, SESSION, { path: '/', secure: config.secureCookies })
  }

  // 한꺼번에 열려 있는 요청 수(gate.ts). 요청이 끝나면(응답을 다 보냈거나 연결이 끊기면) 자리를 돌려준다.
  const openRequests = createGate(OPEN_PER_VISITOR, OPEN_TOTAL)
  const openProjects = createGate(OPEN_PROJECTS_PER_ACCOUNT, OPEN_PROJECTS_TOTAL)
  const enterGate = (c: Context<Env>, gate: ReturnType<typeof createGate>, key: string | null, deadline: number): boolean => {
    const outgoing = c.env?.outgoing
    if (!outgoing) return true
    const leave = gate.enter(key)
    if (!leave) {
      onBusy?.()
      return false
    }
    // 너무 오래 열려 있으면 끊는다(끊기면 close 가 나서 자리가 돌아온다)
    const timer = setTimeout(() => outgoing.destroy(), deadline)
    outgoing.once('close', () => {
      clearTimeout(timer)
      leave()
    })
    return true
  }

  app.use('*', async (c, next) => {
    if (!enterGate(c, openRequests, visitorOf(c), OPEN_DEADLINE)) return c.json({ error: 'busy' }, 503)
    // 결제사 알림(webhook)은 다른 곳에서 오므로 Origin 대신 결제사 서명으로 확인한다(billing.ts).
    // 커넥터(/api/mcp)는 Claude·ChatGPT 의 서버가 부르고 쿠키·계정을 보지 않으므로 확인하지 않는다(connect.ts).
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.path !== '/api/billing/webhook' && c.req.path !== '/api/mcp') {
      const origin = c.req.header('origin')
      if (!origin || !sameSite(origin, c, config)) return c.json({ error: 'bad_origin' }, 403)
    }
    visitorWatch.note(c.req.header('x-real-ip'))
    const token = getCookie(c, SESSION) ?? null
    c.set('token', token)
    c.set('user', token ? sessionUser(db, token, now()) : null)
    await next()
    c.header('Cache-Control', 'no-store')
  })

  // 요청 본문 크기 한도. 주소마다 `limit(바이트)` 로 적고, 적지 않은 주소는 SMALL_BODY 까지만 받는다.
  // 길이를 밝힌 요청(브라우저가 보내는 것)은 머리글만 보고 돌려보내고, 밝히지 않은 요청은 한도까지만 읽는다 —
  // 그래서 기본 한도를 작게 둔다(크게 두면 한도를 적지 않은 주소마다 그만큼을 메모리에 받아 놓게 된다).
  const tooLarge = (c: Context) => c.json({ error: 'too_large' }, 413)
  const ownLimit = new WeakSet<object>()
  const marked = (handler: MiddlewareHandler<Env>) => {
    ownLimit.add(handler)
    return handler
  }
  const limit = (maxSize: number) => marked(bodyLimit({ maxSize, onError: tooLarge }))
  /** 본문을 스스로 재며 읽는 주소(커넥터 — connect.ts 의 readCapped)에 붙인다: 기본 한도를 건너뛴다. */
  const readsCapped = marked((_, next) => next())
  const smallBody = bodyLimit({ maxSize: SMALL_BODY, onError: tooLarge })
  app.use('*', (c, next) => (matchedRoutes(c).some((route) => ownLimit.has(route.handler)) ? next() : smallBody(c, next)))

  // 가입 남용 막기(signup.ts): 새 계정을 만들 때만 센다. 닫히면 운영자에게 알린다(숫자만).
  const signups = createSignupGate({
    db,
    now,
    perVisitor: config.signupPerVisitor,
    perDay: config.signupPerDay,
    onPaused: (count) => {
      const mail = signupPausedMail(count, config.signupPerDay ?? signups.perDay)
      console.log(`signups paused: ${count} in the last 24 hours`)
      if (mailer) void mailer.send(mail.subject, mail.text).catch((error: unknown) => console.error('signup alert failed:', error instanceof Error ? error.message : error))
    },
  })

  const adminEmails = new Set((admin?.emails ?? []).map((email) => email.trim().toLowerCase()))
  const isAdmin = (user: UserRow | null) => user !== null && adminEmails.has(user.email.toLowerCase())
  const requireAdmin: MiddlewareHandler<Env> = async (c, next) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'login_required' }, 401)
    if (!isAdmin(user)) return c.json({ error: 'forbidden' }, 403)
    await next()
  }
  const requireUser: MiddlewareHandler<Env> = async (c, next) => {
    if (!c.get('user')) return c.json({ error: 'login_required' }, 401)
    await next()
  }
  const userOf = (c: Context<Env>) => c.get('user') as UserRow

  app.get('/health', (c) => c.json({ ok: true }))

  /** 바깥 감시 서비스용: 모두 정상이면 200, 아니면 503. 부분 이름과 정상 여부만(자세한 내용은 관리자 화면). */
  app.get('/status', (c) => {
    const status = watch?.status() ?? { checkedAt: null, checks: [] }
    const ok = status.checkedAt !== null && status.checks.every((check) => check.ok)
    return c.json({ ok, checkedAt: status.checkedAt, checks: status.checks.map((check) => ({ id: check.id, ok: check.ok })) }, ok ? 200 : 503)
  })

  const exportsThisMonth = (userId: string) =>
    ((db.prepare('select exports from usage where user_id = ? and month = ?').get(userId, monthKey(now())) as { exports: number } | undefined)?.exports ?? 0)
  const billingStatus = () => ({ enforced: config.enforcePlans === true, connected: billing !== null, provider: billing?.name ?? null })

  app.get('/me', (c) => {
    const user = c.get('user')
    return c.json({
      user: user ? publicUser(user, now()) : null,
      login: { google: google !== null, dev: config.devLogin },
      billing: billingStatus(),
      usage: user ? { month: monthKey(now()), exports: exportsThisMonth(user.id) } : null,
      admin: isAdmin(user),
    })
  })

  // ── 요금제 한도·사용량 ──
  /** 내보내기 전에 묻는다(세지 않음). 허락하면 워터마크를 넣을지와 이번 것을 빼고 남는 횟수를 알려 준다. */
  app.post('/usage/export', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { duration?: unknown } | null
    const duration = typeof body?.duration === 'number' && Number.isFinite(body.duration) && body.duration >= 0 ? body.duration : null
    if (duration === null) return c.json({ error: 'bad_request' }, 400)
    const user = c.get('user')
    const used = user ? exportsThisMonth(user.id) : 0
    const check = checkExport({ enforced: config.enforcePlans === true, plan: user ? effectivePlan(user, now()) : null, durationSeconds: duration, usedThisMonth: used })
    if (!check.ok) return c.json({ error: check.reason }, check.reason === 'login' ? 401 : 403)
    return c.json(check)
  })

  /** 영상을 다 만들었을 때 센다(로그인했을 때만). 취소하거나 실패한 내보내기는 횟수를 쓰지 않는다. */
  app.post('/usage/export/done', (c) => {
    const user = c.get('user')
    if (!user) return c.json({ ok: true, exports: null })
    db.prepare('insert into usage (user_id, month, exports) values (?, ?, 1) on conflict(user_id, month) do update set exports = exports + 1').run(user.id, monthKey(now()))
    return c.json({ ok: true, exports: exportsThisMonth(user.id) })
  })

  // ── 결제(카드) — 결제사를 붙이기 전에는 「준비 중」 ──
  app.post('/billing/checkout', requireUser, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { plan?: unknown; returnUrl?: unknown } | null
    const plan = PLANS.find((item) => item.id === body?.plan && item.monthlyWon > 0)
    if (!plan) return c.json({ error: 'bad_plan' }, 400)
    if (!billing) return c.json({ error: 'billing_not_connected' }, 503)
    const returnUrl = `${config.siteOrigin ?? ''}${safeNext(typeof body?.returnUrl === 'string' ? body.returnUrl : '/account')}`
    return c.json(await billing.startCheckout({ user: userOf(c), plan: plan.id as Exclude<PlanId, 'free'>, returnUrl }))
  })

  app.post('/billing/webhook', limit(WEBHOOK_BODY), async (c) => {
    if (!billing) return c.json({ error: 'not_found' }, 404)
    return billing.handleWebhook(c.req.raw, (userId, plan, until) => {
      db.prepare('update users set plan = ?, plan_until = ? where id = ?').run(plan, until, userId)
    })
  })

  // ── 구글 로그인 ──
  // 로그인을 시작한 브라우저에 짧은 쿠키(10분)를 주고, 돌아올 때 그 쿠키가 주소의 state 와 같아야 끝낸다.
  // 이것이 없으면 남이 자기 구글 계정으로 시작한 로그인의 「돌아오는 주소」를 다른 사람에게 열게 해서, 그 사람을 자기 계정에 로그인시킬 수 있다
  // (그러면 그 사람이 이 브라우저에서 만든 작업이 공격자의 계정으로 올라간다 — 2026-12-03 보안 점검).
  const loginStarts = createRateLimiter(LOGIN_STARTS_PER_VISITOR, LOGIN_WINDOW, now)

  app.get('/auth/google', (c) => {
    if (!google) return c.json({ error: 'login_not_configured' }, 503)
    const next = safeNext(c.req.query('next'))
    // 시작할 때마다 저장소에 한 줄을 쓰므로: 한 곳에서 10분에 LOGIN_STARTS_PER_VISITOR 번까지, 표는 MAX_LOGIN_STATES 줄까지(sessions.ts)
    if (!loginStarts.hit(visitorOf(c))) return c.redirect(`${pagePath('account', langOfPath(next))}?login=too_many`, 302)
    const state = newToken()
    const nonce = newToken()
    const { verifier, challenge } = pkcePair()
    db.prepare('insert into oauth_states (state, nonce, verifier, next, created_at) values (?, ?, ?, ?, ?)').run(state, nonce, verifier, next, now())
    sweepLoginStates(db, now())
    setCookie(c, LOGIN, state, { httpOnly: true, secure: config.secureCookies, sameSite: 'Lax', path: '/', maxAge: LOGIN_WINDOW / 1000 })
    return c.redirect(google.authUrl({ state, nonce, challenge }), 302)
  })

  app.get('/auth/google/callback', async (c) => {
    const state = c.req.query('state') ?? ''
    // 이 브라우저가 시작한 로그인인지: 쿠키와 주소의 state 가 같아야 한다. 아니면 저장소를 보지도, 구글에 묻지도 않는다.
    const started = getCookie(c, LOGIN) ?? ''
    deleteCookie(c, LOGIN, { path: '/', secure: config.secureCookies })
    const mine = state !== '' && sameText(state, started)
    const row = mine ? (db.prepare('select * from oauth_states where state = ?').get(state) as { nonce: string; verifier: string; next: string; created_at: number } | undefined) : undefined
    if (row) db.prepare('delete from oauth_states where state = ?').run(state)
    const next = row?.next ?? '/app'
    const back = (reason: string) => c.redirect(`${pagePath('account', langOfPath(next))}?login=${reason}`, 302)
    if (mine && c.req.query('error')) return back('cancelled')
    const code = c.req.query('code')
    if (!google || !row || !code || row.created_at < now() - LOGIN_WINDOW) return back('failed')
    try {
      const claims = await google.signIn(code, row.verifier, row.nonce)
      const existing = findUser(db, claims)
      if (existing === 'conflict') {
        console.log('login refused: this email already belongs to an account made with a different google account')
        return back('account_conflict')
      }
      // 새로 가입하는 사람이면 한도를 본다(이미 있는 계정의 로그인은 그대로)
      if (!existing) {
        const verdict = signups.allow(visitorOf(c))
        if (verdict !== 'ok') return back(verdict === 'visitor' ? 'signup_limited' : 'signup_paused')
      }
      startSession(c, upsertUser(db, claims, existing, now()).id)
      return c.redirect(next, 302)
    } catch (error) {
      console.error('google login failed:', error instanceof LoginError ? error.message : error)
      return back('failed')
    }
  })

  app.post('/auth/dev', async (c) => {
    if (!config.devLogin) return c.json({ error: 'not_found' }, 404)
    const body = (await c.req.json().catch(() => null)) as { email?: unknown; name?: unknown } | null
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) return c.json({ error: 'bad_email' }, 400)
    const claims: Claims = { email, name: typeof body?.name === 'string' ? body.name.slice(0, 100) : '', sub: null }
    // 고유번호가 없는 로그인이라 'conflict' 는 나오지 않는다(메일로만 찾는다)
    const found = findUser(db, claims)
    const existing = found === 'conflict' ? undefined : found
    if (!existing) {
      const verdict = signups.allow(visitorOf(c))
      if (verdict !== 'ok') return c.json({ error: verdict === 'visitor' ? 'signup_limited' : 'signup_paused' }, 429)
    }
    const user = upsertUser(db, claims, existing, now())
    startSession(c, user.id)
    return c.json({ user: publicUser(user, now()) })
  })

  app.post('/auth/logout', (c) => {
    endSession(c)
    return c.json({ ok: true })
  })

  /** 내 정보 내려받기(export-data.ts): 한 파일(JSON)로, 작업은 하나씩 흘려 보낸다 */
  const exportLimiter = createRateLimiter(EXPORTS_PER_HOUR, 60 * 60 * 1000, now)
  app.get('/me/export', requireUser, (c) => {
    if (!ownNavigation(c)) return c.json({ error: 'cross_site' }, 403)
    if (!exportLimiter.hit(userOf(c).id)) return c.json({ error: 'rate_limited' }, 429)
    const chunks = accountExport(db, userOf(c), now())
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks.next()
        if (next.done) controller.close()
        else controller.enqueue(encoder.encode(next.value))
      },
    })
    return c.body(stream, 200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${exportFileName(now())}"` })
  })

  /** 탈퇴: 계정과 서버에 둔 작업·세션·사용량을 모두 지운다(바로, 되돌릴 수 없다). */
  app.delete('/account', requireUser, (c) => {
    const user = userOf(c)
    // 지운 것의 목록에 먼저 적는다. 적지 못하면(디스크 가득 등) 지우지 않고 오류로 끝낸다 — 지웠는데 목록에 없으면 백업으로 되돌릴 때 되살아난다.
    tombstones?.account(user.id, now())
    endSession(c)
    db.prepare('delete from users where id = ?').run(user.id)
    // 지운 글이 기록 파일에 남지 않게 바로 비운다(db.ts 의 settle)
    settle(db)
    return c.json({ ok: true })
  })

  // ── 작업(영상 제외). 마지막에 고친 것이 이긴다. ──
  // 올린 작업은 검사해서(projects.ts) 저장하고, 그때 목록 한 줄(card)·작은 그림(thumb)·크기(bytes)를 함께 적어 둔다.
  // 목록과 하나 읽기는 적어 둔 글을 그대로 보낸다 — 작업 내용을 풀어 읽지 않는다(큰 작업을 많이 둔 계정이 서버를 붙잡지 못하게).
  // 목록에는 그림 대신 그림 주소가 들어 있고, 화면에 보이는 카드의 그림만 브라우저가 따로 받는다(/projects/:id/thumb).
  const projectWrites = createRateLimiter(PROJECT_WRITES, PROJECT_WINDOW, now)
  const projectReads = createRateLimiter(PROJECT_READS, PROJECT_WINDOW, now)
  const projectLists = createRateLimiter(PROJECT_LISTS, PROJECT_WINDOW, now)
  const projectThumbs = createRateLimiter(PROJECT_THUMBS, PROJECT_WINDOW, now)
  const rawJson = (c: Context, text: string, status: 200 | 409 = 200) => c.body(text, status, { 'content-type': 'application/json' })
  /** 큰 본문이 오가는 길(저장·하나 읽기): 한 계정이 한꺼번에 여러 개를 열어 두지 못하게 */
  const oneAtATime: MiddlewareHandler<Env> = async (c, next) => {
    if (!enterGate(c, openProjects, userOf(c).id, PROJECT_DEADLINE)) return c.json({ error: 'busy' }, 503)
    await next()
  }
  // 남은 디스크 공간은 5초에 한 번만 묻는다
  let disk = { at: -Infinity, low: false }
  const diskLow = () => {
    if (!freeBytes) return false
    const time = now()
    if (time - disk.at >= 5000) {
      const free = freeBytes()
      disk = { at: time, low: free !== null && free < MIN_FREE_BYTES }
    }
    return disk.low
  }

  app.get('/projects', requireUser, (c) => {
    const user = userOf(c)
    if (!projectLists.hit(user.id)) return c.json({ error: 'rate_limited' }, 429)
    const rows = db.prepare("select card from projects where user_id = ? and card != '' order by updated_at desc").all(user.id) as { card: string }[]
    return rawJson(c, listJson(rows.map((row) => row.card)))
  })

  /** 목록 카드의 작은 그림. 주소 끝의 ?v= 는 읽지 않는다(작업을 고치면 주소가 달라지게 목록이 붙인다). 브라우저에 남기지 않는다(no-store). */
  app.get('/projects/:id/thumb', requireUser, (c) => {
    const user = userOf(c)
    if (!projectThumbs.hit(user.id)) return c.json({ error: 'rate_limited' }, 429)
    const row = db.prepare('select thumb from projects where user_id = ? and id = ?').get(user.id, c.req.param('id')) as { thumb: string | null } | undefined
    const file = row?.thumb ? thumbFile(row.thumb) : null
    if (!file) return c.json({ error: 'not_found' }, 404)
    return c.body(new Uint8Array(file.bytes), 200, { 'content-type': file.type, 'content-length': String(file.bytes.length) })
  })

  app.get('/projects/:id', requireUser, oneAtATime, (c) => {
    const user = userOf(c)
    if (!projectReads.hit(user.id)) return c.json({ error: 'rate_limited' }, 429)
    const row = db.prepare('select data from projects where user_id = ? and id = ?').get(user.id, c.req.param('id')) as { data: string } | undefined
    return row ? rawJson(c, `{"project":${row.data}}`) : c.json({ error: 'not_found' }, 404)
  })

  app.put('/projects/:id', requireUser, oneAtATime, limit(MAX_PROJECT_BYTES), async (c) => {
    const user = userOf(c)
    if (!projectWrites.hit(user.id)) return c.json({ error: 'rate_limited' }, 429)
    if (diskLow()) return c.json({ error: 'server_full' }, 507)
    const project = checkProject(await c.req.json().catch(() => null), now())
    if (!project || project.id !== c.req.param('id')) return c.json({ error: 'bad_project' }, 400)
    // 영상은 서버에 없다(hasMedia: false): 이 기록을 받은 다른 브라우저는 영상을 다시 고른다.
    const record = { ...project, owner: user.id }
    const stored = db.prepare('select updated_at, data from projects where user_id = ? and id = ?').get(user.id, project.id) as { updated_at: number; data: string } | undefined
    if (stored && stored.updated_at > project.updatedAt) return rawJson(c, `{"error":"stale","project":${stored.data}}`, 409)
    const data = JSON.stringify(record)
    const bytes = Buffer.byteLength(data)
    // 계정에 둘 수 있는 만큼만: 작업 수와, 모두 합친 크기(이 작업의 옛 판은 빼고 센다). 화면은 「자리가 찼어요」로 안내한다.
    const used = db.prepare('select count(*) as count, coalesce(sum(bytes), 0) as bytes from projects where user_id = ? and id != ?').get(user.id, project.id) as { count: number; bytes: number }
    if (!stored && used.count >= MAX_PROJECTS) return c.json({ error: 'too_many' }, 409)
    if (used.bytes + bytes > MAX_ACCOUNT_BYTES) return c.json({ error: 'storage_full' }, 409)
    const { card, thumb } = cardOf(record)
    db.prepare(
      'insert into projects (user_id, id, updated_at, data, bytes, card, thumb) values (?, ?, ?, ?, ?, ?, ?) on conflict(user_id, id) do update set updated_at = excluded.updated_at, data = excluded.data, bytes = excluded.bytes, card = excluded.card, thumb = excluded.thumb',
    ).run(user.id, project.id, project.updatedAt, data, bytes, card, thumb)
    // 지웠던 번호를 다시 저장했다(다른 기기가 올렸거나 되돌리기) — 이제 지운 것이 아니다.
    tombstones?.saved(user.id, project.id)
    return c.json({ ok: true })
  })

  // 지우기는 횟수로 막지 않는다(자리를 비우는 일). 있던 작업만 「지운 것」으로 적는다 — 작업을 만들려면 저장을 거쳐야 하므로
  // (10분에 PROJECT_WRITES 번) 목록에 적는 수도 그만큼이고, 없는 번호를 지우라는 요청은 읽기 한 번으로 끝난다.
  app.delete('/projects/:id', requireUser, (c) => {
    const user = userOf(c)
    const id = c.req.param('id')
    if (db.prepare('select 1 from projects where user_id = ? and id = ?').get(user.id, id) === undefined) return c.json({ ok: true })
    tombstones?.project(user.id, id, now())
    db.prepare('delete from projects where user_id = ? and id = ?').run(user.id, id)
    settle(db)
    return c.json({ ok: true })
  })

  // ── 쓰임 숫자·브라우저 오류(누가 했는지는 남기지 않는다 — pulse.ts) ──
  const pulse = createPulse({ db, now })
  const pulseLimiter = createRateLimiter(PULSE_PER_MINUTE, 60_000, now)
  const errorLimiter = createRateLimiter(ERRORS_PER_MINUTE, 60_000, now)

  app.post('/pulse', limit(1024), async (c) => {
    const body = (await c.req.json().catch(() => null)) as { event?: unknown } | null
    const event = typeof body === 'object' && body !== null ? body.event : undefined
    if (!isClientEvent(event)) return c.json({ error: 'bad_request' }, 400)
    if (!pulseLimiter.hit(visitorOf(c))) return c.json({ error: 'rate_limited' }, 429)
    pulse.count(event, agentOf(c.req.header('user-agent')))
    return c.body(null, 204)
  })

  app.post('/client-error', limit(MAX_ERROR_BODY), async (c) => {
    const error = cleanError(await c.req.json().catch(() => null))
    if (!error) return c.json({ error: 'bad_request' }, 400)
    if (!errorLimiter.hit(visitorOf(c))) return c.json({ error: 'rate_limited' }, 429)
    pulse.reportError(error, agentOf(c.req.header('user-agent')))
    return c.body(null, 204)
  })

  // ── 문의하기(inbox.ts) — 누구나 보내고, 관리자 화면에서 읽는다. 알림 메일에는 번호·종류만. ──
  const inbox = createInbox({ db, now })
  const contactLimiter = createRateLimiter(config.contactLimit ?? CONTACT_PER_VISITOR, CONTACT_WINDOW, now)
  // 한 곳의 하루 몫. 화면 시험이 10분 몫을 늘렸으면(CONTACT_LIMIT) 하루 몫도 그만큼은 되게.
  const contactDaily = createRateLimiter(Math.max(CONTACT_PER_VISITOR_DAY, config.contactLimit ?? 0), 24 * 60 * 60 * 1000, now)

  app.post('/contact', limit(MAX_CONTACT_BYTES), async (c) => {
    const message = parseContact(await c.req.json().catch(() => null))
    if (message === null) return c.json({ error: 'bad_request' }, 400)
    // 방문자 주소는 메모리에만 있고 24시간 안에 사라진다(문의와 함께 저장하지 않는다)
    const visitor = visitorOf(c)
    if (!contactLimiter.hit(visitor) || !contactDaily.hit(visitor)) return c.json({ error: 'rate_limited' }, 429)
    // 숨긴 칸을 채운 자동 프로그램에는 받은 척만 한다(다른 방법을 찾지 않게)
    if (message === 'bot') return c.json({ ok: true })
    inbox.prune()
    if (inbox.today() >= CONTACT_PER_DAY) return c.json({ error: 'inbox_full' }, 503)
    const id = inbox.add(message)
    const today = inbox.today()
    if (mailer && today <= CONTACT_MAILS_PER_DAY) {
      const alert = contactAlert({ id, kind: message.kind, hasEmail: message.email !== null, adminUrl: `${config.siteOrigin ?? ''}${pagePath('admin', 'ko')}#messages`, last: today === CONTACT_MAILS_PER_DAY })
      // 메일을 기다리지 않는다 — 못 보내도 문의는 관리자 화면에 있다
      void mailer.send(alert.subject, alert.text).catch((error: unknown) => console.error('contact alert failed:', error instanceof Error ? error.message : error))
    }
    return c.json({ ok: true })
  })

  // ── 말로 고치기 ──
  /** 로그인했으면 계정, 아니면 방문자 주소로 센다(주소는 메모리에서 10분 안에 사라진다). 주소를 모르면 null(모두 한 묶음). */
  const assistKey = (c: Context<Env>): string | null => {
    const user = c.get('user')
    if (user) return `u:${user.id}`
    const visitor = visitorOf(c)
    return visitor ? `ip:${visitor}` : null
  }

  /**
   * AI 를 부르기 전에 자리를 잡는다. 모두 합쳐 ASSIST_WAITING 개까지, 한 사람(계정·방문자 주소)은 한 번에 하나만 —
   * 한 사람이 요청 여럿을 한꺼번에 보내 자리를 다 차지하면 그동안 아무도 쓰지 못한다(2026-12-03 보안 점검).
   * 자리가 없어 막힌 요청은 횟수(10분에 20번)를 쓰지 않는다.
   */
  const assistBusy = new Set<string>()
  const assistSeat = (c: Context<Env>): { refuse: Response } | { leave: () => void } => {
    const key = assistKey(c)
    if ((key !== null && assistBusy.has(key)) || assistWaiting >= ASSIST_WAITING) return { refuse: c.json({ error: 'busy' }, 503) }
    if (!assistLimiter.hit(key)) return { refuse: c.json({ error: 'rate_limited' }, 429) }
    assistWaiting += 1
    if (key !== null) assistBusy.add(key)
    return {
      leave: () => {
        assistWaiting -= 1
        if (key !== null) assistBusy.delete(key)
      },
    }
  }

  app.get('/assist/health', async (c) => c.json({ ready: assist ? await assist.ready() : false }))

  app.post('/assist/edit', limit(300_000), async (c) => {
    if (!assist) return c.json({ error: 'assist_off' }, 503)
    const body = (await c.req.json().catch(() => null)) as { instruction?: unknown; lang?: unknown; state?: unknown } | null
    const instruction = typeof body?.instruction === 'string' ? body.instruction.trim() : ''
    const lang: Lang = body?.lang === 'ko' || body?.lang === 'ja' ? body.lang : 'en'
    const state = parseAssistState(body?.state)
    if (!instruction || instruction.length > MAX_INSTRUCTION || !state) return c.json({ error: 'bad_request' }, 400)
    const seat = assistSeat(c)
    if ('refuse' in seat) return seat.refuse
    try {
      // 보낸 사람이 떠나면(c.req.raw.signal) AI 에게 맡긴 일도 그만둔다
      const result = parseReply(await assist.complete(buildMessages(state, instruction, lang), RESPONSE_SCHEMA, c.req.raw.signal), state)
      if (!result || (!result.reply && result.ops.length === 0)) return c.json({ error: 'bad_reply' }, 502)
      pulse.count('chat_edit', agentOf(c.req.header('user-agent')))
      return c.json(result)
    } catch (error) {
      if (!c.req.raw.signal.aborted) console.error('assist failed:', error instanceof Error ? error.message : error)
      return c.json({ error: 'assist_failed' }, 502)
    } finally {
      seat.leave()
    }
  })

  // 「AI로 강조할 순간 찾기」: 문장과 시간을 보내면 AI 가 고른 순간(문장 번호·글)을 검사해 돌려준다. 말로 고치기와 같은 한도·줄을 쓴다.
  app.post('/assist/highlights', limit(100_000), async (c) => {
    if (!assist) return c.json({ error: 'assist_off' }, 503)
    const request = parseHighlightRequest(await c.req.json().catch(() => null))
    if (!request) return c.json({ error: 'bad_request' }, 400)
    const seat = assistSeat(c)
    if ('refuse' in seat) return seat.refuse
    try {
      const picks = parseHighlights(await assist.complete(highlightMessages(request), HIGHLIGHT_SCHEMA, c.req.raw.signal), request)
      if (!picks) return c.json({ error: 'bad_reply' }, 502)
      pulse.count('ai_highlights', agentOf(c.req.header('user-agent')))
      return c.json({ picks })
    } catch (error) {
      if (!c.req.raw.signal.aborted) console.error('highlights failed:', error instanceof Error ? error.message : error)
      return c.json({ error: 'assist_failed' }, 502)
    } finally {
      seat.leave()
    }
  })

  // ── Claude·ChatGPT 커넥터(MCP)와 그 초안 ──
  const connector = createConnector({ db: drafts, now, siteOrigin: config.siteOrigin, enabled: config.connector ?? true, onUse: (event) => pulse.count(event, 'connector') })
  app.all('/mcp', readsCapped, (c) => connector.handle(c.req.raw, visitorOf(c)))

  /** 「편집기로 열기」 주소(?draft=)가 가리키는 대본·스타일. 7일이 지났거나 없으면 404. */
  app.get('/drafts/:id', (c) => {
    const draft = connector.readDraft(c.req.param('id'))
    return draft ? c.json({ draft }) : c.json({ error: 'not_found' }, 404)
  })

  // ── 공지 — 누구나 읽고, 관리자만 바꾼다 ──
  type NoticeRow = { active: number; level: string; text_ko: string; text_en: string; text_ja: string; updated_at: number }
  const readNotice = () => db.prepare('select * from notice where id = 1').get() as NoticeRow
  const noticeText = (row: NoticeRow) => ({ ko: row.text_ko, en: row.text_en, ja: row.text_ja })

  app.get('/notice', (c) => {
    const row = readNotice()
    const text = noticeText(row)
    const visible = row.active === 1 && Object.values(text).some((value) => value !== '')
    c.header('cache-control', 'no-store')
    return c.json({ notice: visible ? { version: row.updated_at, level: row.level, text } : null })
  })

  // ── 관리자 화면(/admin) — 관리자만 ──
  app.use('/admin/*', requireAdmin)

  app.get('/admin/notice', (c) => {
    const row = readNotice()
    return c.json({ notice: { active: row.active === 1, level: row.level, text: noticeText(row), version: row.updated_at } })
  })

  /** 공지 저장. 저장할 때마다 판(version)이 바뀌어, 닫았던 사람에게도 다시 보인다. 언어마다 300자까지. */
  app.put('/admin/notice', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { active?: unknown; level?: unknown; text?: Record<string, unknown> } | null
    if (!body || typeof body !== 'object' || typeof body.active !== 'boolean' || (body.level !== 'info' && body.level !== 'warning')) return c.json({ error: 'bad_request' }, 400)
    const text = Object.fromEntries((['ko', 'en', 'ja'] as const).map((lang) => [lang, typeof body.text?.[lang] === 'string' ? (body.text[lang] as string).replace(/\s+/g, ' ').trim() : ''])) as Record<Lang, string>
    if (Object.values(text).some((value) => value.length > 300)) return c.json({ error: 'too_long' }, 400)
    if (body.active && Object.values(text).every((value) => value === '')) return c.json({ error: 'empty' }, 400)
    db.prepare('update notice set active = ?, level = ?, text_ko = ?, text_en = ?, text_ja = ?, updated_at = ? where id = 1').run(body.active ? 1 : 0, body.level, text.ko, text.en, text.ja, now())
    const row = readNotice()
    return c.json({ notice: { active: row.active === 1, level: row.level, text: noticeText(row), version: row.updated_at } })
  })

  // 쓰임 숫자(최근 7일)와 브라우저 오류 — 관리자만
  app.get('/admin/pulse', (c) => c.json(pulse.summary()))
  app.get('/admin/errors', (c) => c.json({ errors: pulse.errors() }))
  app.delete('/admin/errors', (c) => {
    pulse.clearErrors()
    return c.json({ ok: true })
  })

  app.get('/admin/overview', (c) =>
    c.json({
      status: watch?.status() ?? { checkedAt: null, checks: [] },
      ...overview(db, now()),
      backups: listBackups(admin?.backupDir ?? null),
      alerts: { email: admin?.alerts.email ?? null, mail: admin?.alerts.mail ?? false },
      messages: { open: inbox.open() },
      signups: { last24h: signups.last24h(), perDay: signups.perDay, paused: signups.paused() },
      // 방문자 주소가 넘어오는지: ok · missing(앞단이 넘겨주지 않는다 — 방문자별 한도가 한 묶음으로 센다) · unknown(아직 요청이 적다)
      visitors: visitorWatch.state(),
      settings: { enforced: config.enforcePlans === true, billing: billing !== null, googleLogin: google !== null, connector: config.connector ?? true },
    }),
  )

  // 문의: 최근 100개(before 를 주면 그보다 먼저 온 100개), 답함 표시·되돌리기, 지우기(잘못 온 것·지워 달라는 요청)
  app.get('/admin/messages', (c) => {
    const before = c.req.query('before')
    if (before !== undefined && !/^\d{1,15}$/.test(before)) return c.json({ error: 'bad_request' }, 400)
    return c.json({ messages: inbox.list(100, before === undefined ? null : Number(before)), open: inbox.open(), total: inbox.total() })
  })
  app.post('/admin/messages/:id/done', async (c) => {
    const id = Number(c.req.param('id'))
    const body = (await c.req.json().catch(() => null)) as { done?: unknown } | null
    if (!Number.isInteger(id) || typeof body?.done !== 'boolean') return c.json({ error: 'bad_request' }, 400)
    return inbox.setDone(id, body.done) ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404)
  })
  app.delete('/admin/messages/:id', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) return c.json({ error: 'bad_request' }, 400)
    return inbox.remove(id) ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404)
  })

  app.get('/admin/users', (c) => c.json({ users: searchUsers(db, c.req.query('q') ?? '', now()) }))

  app.post('/admin/plan', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { email?: unknown; plan?: unknown; days?: unknown } | null
    const days = typeof body?.days === 'number' ? body.days : undefined
    const result = setPlan(db, typeof body?.email === 'string' ? body.email : undefined, typeof body?.plan === 'string' ? body.plan : undefined, days, now())
    if (!result.ok) return c.json({ error: result.error }, result.error === 'no_user' ? 404 : 400)
    return c.json({ user: publicUser(result.user, now()) })
  })

  /** 백업 내려받기(다른 곳에 보관할 때). 백업 이름 꼴만 — 다른 파일이나 위 폴더로는 갈 수 없다. */
  app.get('/admin/backups/:name', (c) => {
    const name = c.req.param('name')
    if (!ownNavigation(c)) return c.json({ error: 'cross_site' }, 403)
    const backup = listBackups(admin?.backupDir ?? null).find((item) => item.name === name)
    if (!backup || !BACKUP_FILE.test(name) || !admin?.backupDir) return c.json({ error: 'not_found' }, 404)
    const stream = Readable.toWeb(createReadStream(join(admin.backupDir, name))) as ReadableStream
    return c.body(stream, 200, {
      'content-type': 'application/octet-stream',
      'content-length': String(backup.bytes),
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    })
  })

  app.post('/admin/test-alert', async (c) => {
    const test = admin?.alerts.test
    if (!test) return c.json({ error: 'mail_not_set_up' }, 503)
    try {
      await test()
      return c.json({ ok: true, to: admin?.alerts.email ?? null })
    } catch (error) {
      return c.json({ error: 'send_failed', message: error instanceof Error ? error.message : String(error) }, 502)
    }
  })

  app.notFound((c) => c.json({ error: 'not_found' }, 404))
  app.onError((error, c) => {
    console.error('app error:', error)
    return c.json({ error: 'server_error' }, 500)
  })
  return app
}
