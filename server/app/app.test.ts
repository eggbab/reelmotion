import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { SavedProject } from '../../src/editor/projects'
import { LOGIN_STARTS_PER_VISITOR, MAX_ACCOUNT_BYTES, OPEN_DEADLINE, OPEN_PER_VISITOR, OPEN_PROJECTS_PER_ACCOUNT, PROJECT_DEADLINE, PROJECT_LISTS, PROJECT_READS, PROJECT_WINDOW, PROJECT_WRITES, createApp, effectivePlan } from './app'
import type { AppConfig } from './app'
import { openDb } from './db'
import type { UserRow } from './db'
import { LoginError } from './google'
import type { GoogleClaims, GoogleClient } from './google'
import { LOGIN_WINDOW, MAX_LOGIN_STATES, MAX_SESSION_DAYS } from './sessions'
import { openTombstones } from './tombstones'
import type { Tombstones } from './tombstones'

const ORIGIN = 'https://reelmotion.test'
const config: AppConfig = { siteOrigin: ORIGIN, secureCookies: true, devLogin: false }
// https 에서 쓰는 쿠키 이름(sessions.ts)
const SESSION_COOKIE = '__Host-rm_session'
const LOGIN_COOKIE = '__Host-rm_login'
/** 응답이 준 쿠키 하나(「이름=값」). 지우는 쿠키(값이 빈 것)는 없는 것으로 본다. */
const cookieOf = (response: Response, name: string) => {
  const found = response.headers.getSetCookie().find((item) => item.startsWith(`${name}=`))?.split(';')[0]
  return found && found !== `${name}=` ? found : null
}

function setup(options: { claims?: GoogleClaims; devLogin?: boolean; google?: boolean; freeBytes?: () => number | null; onBusy?: () => void; tombstones?: Tombstones } = {}) {
  const db = openDb(':memory:')
  let now = 1_800_000_000_000
  let current: GoogleClaims = options.claims ?? { sub: 'g-1', email: 'mina@example.com', name: 'Mina' }
  const google: GoogleClient = {
    authUrl: ({ state }) => `https://accounts.example/auth?state=${state}`,
    signIn: async (code) => {
      if (code !== 'good') throw new LoginError('bad code')
      return current
    },
  }
  const app = createApp({ db, google: options.google === false ? null : google, config: { ...config, devLogin: options.devLogin ?? false }, now: () => now, freeBytes: options.freeBytes ?? null, onBusy: options.onBusy, tombstones: options.tombstones ?? null })
  const request = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const headers = new Headers(init.headers)
    if (init.cookie) headers.set('cookie', init.cookie)
    if (init.method && init.method !== 'GET' && !headers.has('origin')) headers.set('origin', ORIGIN)
    return app.request(path, { ...init, headers })
  }
  /** 구글 로그인을 시작한다: 구글로 가는 주소의 state 와, 이 브라우저가 받은 로그인 쿠키 */
  const begin = async (next = '/ko/app') => {
    const start = await request(`/api/auth/google?next=${encodeURIComponent(next)}`)
    return { start, state: new URL(start.headers.get('location')!).searchParams.get('state')!, started: cookieOf(start, LOGIN_COOKIE)! }
  }
  /** 구글 로그인을 끝까지 하고 쿠키를 돌려준다. */
  const login = async (next = '/ko/app', code = 'good') => {
    const { state, started } = await begin(next)
    const back = await request(`/api/auth/google/callback?state=${state}&code=${code}`, { cookie: started })
    const cookie = cookieOf(back, SESSION_COOKIE) ?? ''
    return { cookie, back }
  }
  return { db, app, request, begin, login, advance: (ms: number) => (now += ms), claims: (next: GoogleClaims) => (current = next) }
}

const project = (id: string, updatedAt: number, name = 'Talk'): SavedProject => ({
  version: 1,
  id,
  name,
  createdAt: 1,
  updatedAt,
  source: { kind: 'file', name: 'talk.mp4', size: 10, type: 'video/mp4', lastModified: 0 },
  hasMedia: true,
  script: 'hello',
  recognized: null,
  graphics: [{ id: 'u101', kind: 'title', start: 0, end: 2, text: 'hello' }],
  theme: 'neon',
  speechLanguage: 'en',
  duration: 12,
  portrait: false,
  thumbnail: null,
  owner: null,
})

describe('로그인', () => {
  it('로그인 전에는 사용자가 없고, 구글 로그인을 쓸 수 있는지 알려 준다', async () => {
    const { request } = setup()
    expect(await (await request('/api/me')).json()).toEqual({
      user: null,
      login: { google: true, dev: false },
      billing: { enforced: false, connected: false, provider: null },
      usage: null,
      admin: false,
    })
    const off = setup({ google: false })
    expect((await off.request('/api/auth/google')).status).toBe(503)
  })

  it('구글 로그인 → 쿠키(HttpOnly·Secure·SameSite=Lax) → 돌아갈 곳 → 내 정보', async () => {
    const { request, login } = setup()
    const { cookie, back } = await login('/ko/app?project=p1')
    expect(back.status).toBe(302)
    expect(back.headers.get('location')).toBe('/ko/app?project=p1')
    const setCookie = back.headers.getSetCookie().find((item) => item.startsWith(`${SESSION_COOKIE}=`))!
    expect(setCookie).toMatch(/HttpOnly/)
    expect(setCookie).toMatch(/Secure/)
    expect(setCookie).toMatch(/SameSite=Lax/)
    expect(setCookie).toMatch(/Path=\//)
    expect(setCookie).not.toMatch(/Domain=/i)
    const me = (await (await request('/api/me', { cookie })).json()) as { user: { email: string; plan: string } }
    expect(me.user).toMatchObject({ email: 'mina@example.com', plan: 'free' })
  })

  it('state 가 틀리거나 다시 쓰이거나 10분이 지나면 실패, 취소는 취소로', async () => {
    const { request, begin, advance } = setup()
    const failed = await request('/api/auth/google/callback?state=nope&code=good', { cookie: `${LOGIN_COOKIE}=nope` })
    expect(failed.headers.get('location')).toBe('/account?login=failed')

    const { state, started } = await begin('/ja/app')
    const cancelled = await request(`/api/auth/google/callback?state=${state}&error=access_denied`, { cookie: started })
    expect(cancelled.headers.get('location')).toBe('/ja/account?login=cancelled')
    expect((await request(`/api/auth/google/callback?state=${state}&code=good`, { cookie: started })).headers.get('location')).toBe('/account?login=failed')

    const late = await begin('/ko/app')
    advance(11 * 60 * 1000)
    expect((await request(`/api/auth/google/callback?state=${late.state}&code=good`, { cookie: late.started })).headers.get('location')).toBe('/ko/account?login=failed')
  })

  it('로그인을 시작한 브라우저만 끝낼 수 있다 — 남이 시작한 로그인의 「돌아오는 주소」를 열어도 그 사람 계정에 로그인되지 않는다', async () => {
    const { db, request, begin } = setup()
    // 공격자가 자기 브라우저에서 로그인을 시작해 구글에서 돌아오는 주소(state·code)를 얻었다
    const attacker = await begin('/ko/app')
    const url = `/api/auth/google/callback?state=${attacker.state}&code=good`
    // 피해자가 그 주소를 연다: 로그인 쿠키가 없거나(로그인을 시작한 적이 없다)…
    const none = await request(url)
    expect(none.headers.get('location')).toBe('/account?login=failed')
    expect(cookieOf(none, SESSION_COOKIE)).toBeNull()
    // …자기가 시작한 다른 로그인의 쿠키를 가지고 있다
    const victim = await begin('/ko/app')
    const other = await request(url, { cookie: victim.started })
    expect(other.headers.get('location')).toBe('/account?login=failed')
    expect(cookieOf(other, SESSION_COOKIE)).toBeNull()
    expect(db.prepare('select count(*) as n from users').get()).toEqual({ n: 0 })
    expect(db.prepare('select count(*) as n from sessions').get()).toEqual({ n: 0 })
    // 남의 주소를 열었다고 그 사람의 로그인이 깨지지는 않는다: 시작한 브라우저는 그대로 끝낸다
    const mine = await request(url, { cookie: attacker.started })
    expect(mine.headers.get('location')).toBe('/ko/app')
    expect(cookieOf(mine, SESSION_COOKIE)).not.toBeNull()
  })

  it('로그인 쿠키: 10분·HttpOnly·Secure·SameSite=Lax, 이름은 __Host- 로 시작하고 돌아오면 지운다', async () => {
    const { request, begin } = setup()
    const { start, state, started } = await begin()
    const set = start.headers.getSetCookie().find((item) => item.startsWith(`${LOGIN_COOKIE}=`))!
    expect(started).toBe(`${LOGIN_COOKIE}=${state}`)
    expect(set).toMatch(/Max-Age=600/)
    expect(set).toMatch(/HttpOnly/)
    expect(set).toMatch(/Secure/)
    expect(set).toMatch(/SameSite=Lax/)
    expect(set).toMatch(/Path=\//)
    expect(set).not.toMatch(/Domain=/i)
    const back = await request(`/api/auth/google/callback?state=${state}&code=good`, { cookie: started })
    expect(back.headers.getSetCookie().find((item) => item.startsWith(`${LOGIN_COOKIE}=`))).toMatch(/Max-Age=0/)
  })

  it('http(로컬 시험)에서는 쿠키 이름에 __Host- 를 붙이지 않는다 — 브라우저가 받지 않기 때문', async () => {
    const app = createApp({ db: openDb(':memory:'), google: { authUrl: ({ state }) => `https://g/auth?state=${state}`, signIn: async () => ({ sub: 'g-1', email: 'a@example.com', name: 'A' }) }, config: { ...config, secureCookies: false } })
    const start = await app.request('/api/auth/google?next=/app')
    const started = start.headers.getSetCookie()[0]
    expect(started).toMatch(/^rm_login=/)
    expect(started).not.toMatch(/Secure/)
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    const back = await app.request(`/api/auth/google/callback?state=${state}&code=x`, { headers: { cookie: started.split(';')[0] } })
    expect(back.headers.getSetCookie().some((item) => item.startsWith('rm_session='))).toBe(true)
  })

  it(`로그인 시작은 한 곳에서 10분에 ${LOGIN_STARTS_PER_VISITOR}번까지 — 넘으면 저장소에 쓰지 않고 돌려보낸다`, async () => {
    const { db, request, advance } = setup()
    const from = (ip: string) => request('/api/auth/google?next=/ko/app', { headers: { 'x-real-ip': ip } })
    for (let i = 0; i < LOGIN_STARTS_PER_VISITOR; i++) expect((await from('203.0.113.9')).headers.get('location')).toMatch(/^https:\/\/accounts\.example/)
    const blocked = await from('203.0.113.9')
    expect(blocked.headers.get('location')).toBe('/ko/account?login=too_many')
    expect(blocked.headers.getSetCookie()).toEqual([])
    expect(db.prepare('select count(*) as n from oauth_states').get()).toEqual({ n: LOGIN_STARTS_PER_VISITOR })
    // 다른 곳은 그대로, 10분이 지나면 다시
    expect((await from('198.51.100.7')).headers.get('location')).toMatch(/^https:\/\/accounts\.example/)
    advance(LOGIN_WINDOW + 1)
    expect((await from('203.0.113.9')).headers.get('location')).toMatch(/^https:\/\/accounts\.example/)
    // 10분이 지난 시작 기록은 새로 시작할 때 지운다(한 시간마다의 청소를 기다리지 않는다)
    expect(db.prepare('select count(*) as n from oauth_states').get()).toEqual({ n: 1 })
  })

  it(`시작만 하고 끝내지 않은 로그인이 쌓여도 ${MAX_LOGIN_STATES}줄까지만 둔다(가장 오래된 것부터 지운다)`, async () => {
    const { db, request } = setup()
    const insert = db.prepare('insert into oauth_states (state, nonce, verifier, next, created_at) values (?, ?, ?, ?, ?)')
    for (let i = 0; i < MAX_LOGIN_STATES + 50; i++) insert.run(`s${i}`, 'n', 'v', '/app', 1_800_000_000_000 - 1000 + i)
    await request('/api/auth/google?next=/ko/app', { headers: { 'x-real-ip': '203.0.113.9' } })
    expect(db.prepare('select count(*) as n from oauth_states').get()).toEqual({ n: MAX_LOGIN_STATES })
    // 가장 오래된 것이 지워졌다
    expect(db.prepare("select count(*) as n from oauth_states where state = 's0'").get()).toEqual({ n: 0 })
  })

  it(`로그인은 쓰는 동안 이어지지만, 처음 로그인한 때부터 ${MAX_SESSION_DAYS}일이 지나면 끝난다`, async () => {
    const { request, login, advance } = setup()
    const { cookie } = await login()
    const DAY = 24 * 60 * 60 * 1000
    const user = async () => ((await (await request('/api/me', { cookie })).json()) as { user: unknown }).user
    // 20일마다 들어오면 30일 기한이 계속 늘어난다
    for (let day = 20; day < MAX_SESSION_DAYS; day += 20) {
      advance(20 * DAY)
      expect(await user(), `${day}일째`).not.toBeNull()
    }
    advance(20 * DAY)
    expect(await user()).toBeNull()
  })

  it('같은 메일인데 다른 구글 계정이면 로그인시키지 않는다 — 먼저 있던 계정의 작업을 넘겨주지 않는다', async () => {
    const { db, request, login, claims } = setup()
    const first = await login()
    await request('/api/projects/p1', { method: 'PUT', cookie: first.cookie, body: JSON.stringify(project('p1', 10)) })
    // 같은 메일 주소를 가진 다른 구글 계정(고유번호가 다르다): 회사 도메인의 주인이 바뀌었거나, 지운 주소를 다른 사람이 다시 만든 경우
    claims({ sub: 'g-other', email: 'mina@example.com', name: 'Someone else' })
    const second = await login()
    expect(second.back.headers.get('location')).toBe('/ko/account?login=account_conflict')
    expect(second.cookie).toBe('')
    expect(db.prepare('select google_sub, name from users').all()).toEqual([{ google_sub: 'g-1', name: 'Mina' }])
    expect(db.prepare('select count(*) as n from sessions').get()).toEqual({ n: 1 })
    // 원래 주인은 그대로 로그인된다
    claims({ sub: 'g-1', email: 'mina@example.com', name: 'Mina' })
    expect((await login()).back.headers.get('location')).toBe('/ko/app')
  })

  it('구글 계정의 메일이 바뀌면 계정의 메일도 따라 바뀐다 — 그 메일을 다른 계정이 쓰고 있으면 옛 메일 그대로(로그인은 된다)', async () => {
    const { db, request, login, claims } = setup()
    await login()
    claims({ sub: 'g-2', email: 'jun@example.com', name: 'Jun' })
    await login()
    // 미나가 구글 계정의 메일을 바꿨다
    claims({ sub: 'g-1', email: 'mina.new@example.com', name: 'Mina' })
    const moved = await login()
    expect(((await (await request('/api/me', { cookie: moved.cookie })).json()) as { user: { email: string } }).user.email).toBe('mina.new@example.com')
    // 준의 구글 계정 메일이 미나가 쓰는 주소로 바뀌었다(드문 일): 준은 로그인되고, 준의 계정에는 옛 메일이 남는다
    claims({ sub: 'g-2', email: 'mina.new@example.com', name: 'Jun' })
    const clash = await login()
    expect(clash.back.headers.get('location')).toBe('/ko/app')
    expect(((await (await request('/api/me', { cookie: clash.cookie })).json()) as { user: { email: string } }).user.email).toBe('jun@example.com')
    expect(db.prepare('select count(*) as n from users').get()).toEqual({ n: 2 })
  })

  it('개발용 로그인으로 만든 계정(구글 고유번호 없음)은 같은 메일의 구글 로그인이 이어받는다', async () => {
    const { db, request, login } = setup({ devLogin: true })
    await request('/api/auth/dev', { method: 'POST', body: JSON.stringify({ email: 'mina@example.com', name: 'Dev' }) })
    expect((await login()).back.headers.get('location')).toBe('/ko/app')
    expect(db.prepare('select google_sub from users').all()).toEqual([{ google_sub: 'g-1' }])
  })

  it('로그아웃하면 세션이 사라진다', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    expect((await request('/api/auth/logout', { method: 'POST', cookie })).status).toBe(200)
    expect(((await (await request('/api/me', { cookie })).json()) as { user: unknown }).user).toBeNull()
  })

  it('다른 사이트에서 온(Origin 이 다르거나 없는) 바꾸는 요청은 거절', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    expect((await request('/api/auth/logout', { method: 'POST', cookie, headers: { origin: 'https://evil.example' } })).status).toBe(403)
    expect((await request('/api/account', { method: 'DELETE', cookie, headers: { origin: 'null' } })).status).toBe(403)
  })

  it('개발용 로그인은 켰을 때만', async () => {
    expect((await setup().request('/api/auth/dev', { method: 'POST', body: JSON.stringify({ email: 'a@b.c' }) })).status).toBe(404)
    const dev = setup({ devLogin: true })
    const response = await dev.request('/api/auth/dev', { method: 'POST', body: JSON.stringify({ email: 'Test@Example.com', name: 'Tester' }) })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { user: { email: string } }).user.email).toBe('test@example.com')
  })
})

describe('작업 저장(영상 제외)', () => {
  it('로그인해야 쓸 수 있다', async () => {
    const { request } = setup()
    expect((await request('/api/projects')).status).toBe(401)
    expect((await request('/api/projects/p1', { method: 'PUT', body: JSON.stringify(project('p1', 10)) })).status).toBe(401)
  })

  it('저장·목록·하나 읽기·지우기. 서버 기록은 영상 없음(hasMedia=false)', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 10)) })).status).toBe(200)
    expect((await request('/api/projects/p2', { method: 'PUT', cookie, body: JSON.stringify(project('p2', 20, 'Second')) })).status).toBe(200)
    const list = (await (await request('/api/projects', { cookie })).json()) as { projects: { id: string; name: string }[] }
    expect(list.projects.map((item) => item.id)).toEqual(['p2', 'p1'])
    expect(list.projects[0]).not.toHaveProperty('graphics')
    const one = (await (await request('/api/projects/p1', { cookie })).json()) as { project: SavedProject }
    expect(one.project.hasMedia).toBe(false)
    expect(one.project.graphics).toHaveLength(1)
    await request('/api/projects/p1', { method: 'DELETE', cookie })
    expect((await request('/api/projects/p1', { cookie })).status).toBe(404)
  })

  it('더 새 기록을 옛 기록이 덮지 못한다(409 와 함께 서버 기록)', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 50, 'New')) })
    const stale = await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 40, 'Old')) })
    expect(stale.status).toBe(409)
    expect(((await stale.json()) as { project: SavedProject }).project.name).toBe('New')
  })

  it('형식이 틀리거나 주소의 id 와 다르면 400', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify({ hello: 1 }) })).status).toBe(400)
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p9', 1)) })).status).toBe(400)
  })

  it('검사해서 저장한다: 긴 이름은 자르고, 틀린 그래픽 칸은 기본값으로, 모르는 칸·모르는 그래픽은 버린다', async () => {
    const { db, request, login } = setup()
    const { cookie } = await login()
    const user = (db.prepare('select id from users').get() as { id: string }).id
    const sent = {
      ...project('p1', 10, 'n'.repeat(5000)),
      owner: 'someone-else',
      junk: 'x'.repeat(1000),
      graphics: [
        { id: 'u1', kind: 'title', start: 0, end: 1, text: { evil: true }, extra: 1 },
        { id: 'u2', kind: 'nope', start: 0, end: 1 },
      ],
    }
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(sent) })).status).toBe(200)
    const one = ((await (await request('/api/projects/p1', { cookie })).json()) as { project: Record<string, unknown> }).project
    expect(one.name).toHaveLength(300)
    expect(one.owner).toBe(user)
    expect(one.hasMedia).toBe(false)
    expect(one).not.toHaveProperty('junk')
    expect(one.graphics).toEqual([{ id: 'u1', kind: 'title', start: 0, end: 1, text: '' }])
  })

  it('번호(id)가 이상하면 받지 않는다', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    for (const id of ['a b', 'x'.repeat(65), '프로젝트', 'a.b']) {
      expect((await request(`/api/projects/${encodeURIComponent(id)}`, { method: 'PUT', cookie, body: JSON.stringify(project(id, 1)) })).status, id).toBe(400)
    }
  })

  it('먼 미래의 시각으로 올려도 지금으로 적는다 — 그 뒤에도 다른 기기에서 고칠 수 있다', async () => {
    const { request, login, advance } = setup()
    const { cookie } = await login()
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 1e308)) })).status).toBe(200)
    const one = ((await (await request('/api/projects/p1', { cookie })).json()) as { project: SavedProject }).project
    expect(one.updatedAt).toBe(1_800_000_000_000)
    advance(1000)
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 1_800_000_000_500, 'Later')) })).status).toBe(200)
    const list = (await (await request('/api/projects', { cookie })).json()) as { projects: { name: string; updatedAt: number }[] }
    expect(list.projects).toMatchObject([{ name: 'Later', updatedAt: 1_800_000_000_500 }])
  })

  it('목록은 저장할 때 만들어 둔 요약으로 답한다(작업 내용을 읽지 않는다) — 그림은 싣지 않고 그림 주소만', async () => {
    const { db, request, login } = setup()
    const { cookie } = await login()
    const thumbnail = `data:image/jpeg;base64,${Buffer.from('jpeg bytes').toString('base64')}`
    await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify({ ...project('p1', 10), thumbnail }) })
    // 그림이 아닌 것(SVG)은 그림 없이 저장한다
    await request('/api/projects/p2', { method: 'PUT', cookie, body: JSON.stringify({ ...project('p2', 20, 'Second "quoted"'), thumbnail: 'data:image/svg+xml;base64,AAAA' }) })
    // 내용을 못 읽게 망가뜨려도 목록은 그대로다
    db.prepare("update projects set data = 'broken'").run()
    const response = await request('/api/projects', { cookie })
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const source = project('p1', 10).source
    expect(await response.json()).toEqual({
      projects: [
        { id: 'p2', name: 'Second "quoted"', updatedAt: 20, createdAt: 1, duration: 12, portrait: false, source, thumbnail: null },
        { id: 'p1', name: 'Talk', updatedAt: 10, createdAt: 1, duration: 12, portrait: false, source, thumbnail: '/api/projects/p1/thumb?v=10' },
      ],
    })
  })

  it('목록의 그림 주소로 그림을 받는다 — 내 것만, 그림 파일로, 브라우저에 남기지 않게', async () => {
    const first = setup({ claims: { sub: 'g-1', email: 'a@example.com', name: 'A' } })
    const { cookie } = await first.login()
    const thumbnail = `data:image/jpeg;base64,${Buffer.from('jpeg bytes').toString('base64')}`
    await first.request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify({ ...project('p1', 10), thumbnail }) })
    await first.request('/api/projects/p2', { method: 'PUT', cookie, body: JSON.stringify(project('p2', 20)) })
    const image = await first.request('/api/projects/p1/thumb?v=10', { cookie })
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/jpeg')
    expect(image.headers.get('cache-control')).toBe('no-store')
    expect(Buffer.from(await image.arrayBuffer()).toString()).toBe('jpeg bytes')
    // 그림이 없는 작업·없는 작업·로그인 안 함
    expect((await first.request('/api/projects/p2/thumb', { cookie })).status).toBe(404)
    expect((await first.request('/api/projects/nope/thumb', { cookie })).status).toBe(404)
    expect((await first.request('/api/projects/p1/thumb')).status).toBe(401)
    // 다른 사람은 받지 못한다
    first.claims({ sub: 'g-2', email: 'b@example.com', name: 'B' })
    const other = await first.login()
    expect((await first.request('/api/projects/p1/thumb', { cookie: other.cookie })).status).toBe(404)
  })

  it('저장 공간이 거의 찼으면 계정 저장을 받지 않는다(507) — 여유가 생기면 다시 받는다', async () => {
    let free: number | null = 100_000_000
    const { request, login, advance } = setup({ freeBytes: () => free })
    const { cookie } = await login()
    const put = () => request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 10)) })
    const full = await put()
    expect(full.status).toBe(507)
    expect(await full.json()).toEqual({ error: 'server_full' })
    free = 5_000_000_000
    advance(10_000)
    expect((await put()).status).toBe(200)
    // 남은 공간을 알 수 없으면 받는다
    free = null
    advance(10_000)
    expect((await put()).status).toBe(200)
  })

  it('한 계정이 10분에 할 수 있는 저장·읽기·목록 수가 정해져 있다 — 넘으면 429, 시간이 지나면 풀린다', async () => {
    const { request, login, advance } = setup()
    const { cookie } = await login()
    const body = JSON.stringify(project('p1', 10))
    for (let index = 0; index < PROJECT_WRITES; index++) expect((await request('/api/projects/p1', { method: 'PUT', cookie, body })).status).toBe(200)
    const blocked = await request('/api/projects/p1', { method: 'PUT', cookie, body })
    expect(blocked.status).toBe(429)
    expect(await blocked.json()).toEqual({ error: 'rate_limited' })
    for (let index = 0; index < PROJECT_READS; index++) expect((await request('/api/projects/p1', { cookie })).status).toBe(200)
    expect((await request('/api/projects/p1', { cookie })).status).toBe(429)
    for (let index = 0; index < PROJECT_LISTS; index++) expect((await request('/api/projects', { cookie })).status).toBe(200)
    expect((await request('/api/projects', { cookie })).status).toBe(429)
    // 지우기는 막지 않는다(자리를 비우는 일)
    expect((await request('/api/projects/p1', { method: 'DELETE', cookie })).status).toBe(200)
    advance(PROJECT_WINDOW + 1000)
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body })).status).toBe(200)
    expect((await request('/api/projects/p1', { cookie })).status).toBe(200)
    expect((await request('/api/projects', { cookie })).status).toBe(200)
  })

  it('다른 사람의 작업은 보이지 않는다', async () => {
    const first = setup({ claims: { sub: 'g-1', email: 'a@example.com', name: 'A' } })
    const a = await first.login()
    await first.request('/api/projects/p1', { method: 'PUT', cookie: a.cookie, body: JSON.stringify(project('p1', 10)) })
    const other = createApp({
      db: first.db,
      google: { authUrl: ({ state }) => `https://g/auth?state=${state}`, signIn: async () => ({ sub: 'g-2', email: 'b@example.com', name: 'B' }) },
      config,
    })
    const start = await other.request('/api/auth/google?next=/app')
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    const cookie = cookieOf(await other.request(`/api/auth/google/callback?state=${state}&code=x`, { headers: { cookie: cookieOf(start, LOGIN_COOKIE)! } }), SESSION_COOKIE)!
    expect(((await (await other.request('/api/projects', { headers: { cookie } })).json()) as { projects: unknown[] }).projects).toEqual([])
    expect((await other.request('/api/projects/p1', { headers: { cookie } })).status).toBe(404)
  })
})

describe('한꺼번에 열어 둘 수 있는 요청 수(천천히 올리거나 천천히 받아 서버 메모리를 채우지 못하게)', () => {
  /** 서버 어댑터가 넣어 주는 응답 객체 흉내: close 를 내보내면 그 요청이 끝난 것. destroy 는 서버가 연결을 끊는 것(끊기면 close 가 난다) */
  const held = () => {
    const outgoing = Object.assign(new EventEmitter(), { destroyed: 0, destroy: () => void ((outgoing.destroyed += 1), outgoing.emit('close')) })
    return outgoing
  }

  it('한 방문자가 열어 둔 요청이 많으면 더 받지 않는다(503) — 끝나면 다시 받는다', async () => {
    const { app } = setup()
    const visitor = { 'x-real-ip': '203.0.113.7' }
    const open = Array.from({ length: OPEN_PER_VISITOR }, held)
    for (const outgoing of open) expect((await app.request('/api/me', { headers: visitor }, { outgoing })).status).toBe(200)
    const refused = await app.request('/api/me', { headers: visitor }, { outgoing: held() })
    expect(refused.status).toBe(503)
    expect(await refused.json()).toEqual({ error: 'busy' })
    // 다른 방문자는 그대로 쓴다
    expect((await app.request('/api/me', { headers: { 'x-real-ip': '203.0.113.8' } }, { outgoing: held() })).status).toBe(200)
    open[0].emit('close')
    expect((await app.request('/api/me', { headers: visitor }, { outgoing: held() })).status).toBe(200)
  })

  it('작업 저장·읽기는 한 계정이 한꺼번에 몇 개까지만 열어 둔다', async () => {
    const { app, login } = setup()
    const { cookie } = await login()
    const headers = { cookie, origin: ORIGIN, 'x-real-ip': '203.0.113.7' }
    const body = JSON.stringify(project('p1', 10))
    const open = Array.from({ length: OPEN_PROJECTS_PER_ACCOUNT }, held)
    for (const outgoing of open) expect((await app.request('/api/projects/p1', { method: 'PUT', headers, body }, { outgoing })).status).toBe(200)
    expect((await app.request('/api/projects/p1', { method: 'PUT', headers, body }, { outgoing: held() })).status).toBe(503)
    expect((await app.request('/api/projects/p1', { headers }, { outgoing: held() })).status).toBe(503)
    // 목록·그림은 작아서 이 묶음에 들지 않는다
    expect((await app.request('/api/projects', { headers }, { outgoing: held() })).status).toBe(200)
    open[0].emit('close')
    expect((await app.request('/api/projects/p1', { headers }, { outgoing: held() })).status).toBe(200)
  })

  it('끝나지 않는 요청은 정해 둔 시간이 지나면 서버가 끊는다 — 자리를 끝없이 붙들지 못한다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { app, login } = setup()
      const { cookie } = await login()
      const headers = { cookie, origin: ORIGIN, 'x-real-ip': '203.0.113.7' }
      // 작업 읽기·저장: 2분
      const project1 = held()
      expect((await app.request('/api/projects/p1', { method: 'PUT', headers, body: JSON.stringify(project('p1', 10)) }, { outgoing: project1 })).status).toBe(200)
      vi.advanceTimersByTime(PROJECT_DEADLINE - 1)
      expect(project1.destroyed).toBe(0)
      vi.advanceTimersByTime(1)
      expect(project1.destroyed).toBe(1)
      // 그 밖의 요청: 훨씬 길게(큰 백업을 느린 선으로 받는 관리자도 끊기지 않게)
      const plain = held()
      expect((await app.request('/api/me', { headers }, { outgoing: plain })).status).toBe(200)
      vi.advanceTimersByTime(OPEN_DEADLINE - 1)
      expect(plain.destroyed).toBe(0)
      vi.advanceTimersByTime(1)
      expect(plain.destroyed).toBe(1)
      // 제때 끝난 요청은 끊지 않는다(시계를 지운다)
      const done = held()
      expect((await app.request('/api/me', { headers }, { outgoing: done })).status).toBe(200)
      done.emit('close')
      vi.advanceTimersByTime(OPEN_DEADLINE * 2)
      expect(done.destroyed).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('자리가 없어 돌려보낸 요청을 센다(장애 확인이 「요청 몰림」으로 알린다)', async () => {
    let refused = 0
    const { app } = setup({ onBusy: () => (refused += 1) })
    const visitor = { 'x-real-ip': '203.0.113.7' }
    for (let i = 0; i < OPEN_PER_VISITOR; i += 1) await app.request('/api/me', { headers: visitor }, { outgoing: held() })
    expect(refused).toBe(0)
    expect((await app.request('/api/me', { headers: visitor }, { outgoing: held() })).status).toBe(503)
    expect((await app.request('/api/me', { headers: visitor }, { outgoing: held() })).status).toBe(503)
    expect(refused).toBe(2)
  })
})

describe('탈퇴', () => {
  it('계정·작업·세션·내보내기 횟수를 모두 지운다', async () => {
    const { db, request, login } = setup()
    const { cookie } = await login()
    await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 10)) })
    await request('/api/usage/export/done', { method: 'POST', cookie, body: '{}' })
    expect(db.prepare('select count(*) as n from usage').get()).toEqual({ n: 1 })
    expect((await request('/api/account', { method: 'DELETE', cookie })).status).toBe(200)
    expect(db.prepare('select count(*) as n from users').get()).toEqual({ n: 0 })
    expect(db.prepare('select count(*) as n from projects').get()).toEqual({ n: 0 })
    expect(db.prepare('select count(*) as n from sessions').get()).toEqual({ n: 0 })
    expect(db.prepare('select count(*) as n from usage').get()).toEqual({ n: 0 })
    expect(((await (await request('/api/me', { cookie })).json()) as { user: unknown }).user).toBeNull()
  })
})

describe('지운 것을 적어 둔다(백업으로 되돌려도 되살아나지 않게 — tombstones.ts)', () => {
  it('탈퇴하면 그 계정의 번호를 적는다', async () => {
    const tombstones = openTombstones(':memory:')
    const { db, request, login } = setup({ tombstones })
    const { cookie } = await login()
    const { id } = db.prepare('select id from users').get() as { id: string }
    await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 10)) })
    expect(tombstones.size()).toEqual({ accounts: 0, projects: 0 })
    expect((await request('/api/account', { method: 'DELETE', cookie })).status).toBe(200)
    expect(tombstones.dump().accounts).toEqual([{ user_id: id, deleted_at: 1_800_000_000_000 }])
    // 이름·메일은 적지 않는다
    expect(JSON.stringify(tombstones.dump())).not.toMatch(/mina|Mina|example\.com/)
  })

  it('작업을 지우면 그 작업의 번호를 적고, 같은 번호로 다시 저장하면 지운다 — 없는 작업을 지우라는 요청은 적지 않는다', async () => {
    const tombstones = openTombstones(':memory:')
    const { db, request, login } = setup({ tombstones })
    const { cookie } = await login()
    const { id } = db.prepare('select id from users').get() as { id: string }
    await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 10)) })
    expect((await request('/api/projects/never-saved', { method: 'DELETE', cookie })).status).toBe(200)
    expect(tombstones.size()).toEqual({ accounts: 0, projects: 0 })
    expect((await request('/api/projects/p1', { method: 'DELETE', cookie })).status).toBe(200)
    expect(tombstones.dump().projects).toEqual([{ user_id: id, id: 'p1', deleted_at: 1_800_000_000_000 }])
    // 지운 것을 다시 지워도 그대로
    expect((await request('/api/projects/p1', { method: 'DELETE', cookie })).status).toBe(200)
    expect(tombstones.size().projects).toBe(1)
    // 다른 기기가 같은 작업을 다시 올리면(되돌리기 등) 이제 지운 것이 아니다
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 30)) })).status).toBe(200)
    expect(tombstones.size().projects).toBe(0)
    // 받아들이지 않은 저장(옛 기록)은 목록을 건드리지 않는다
    await request('/api/projects/p1', { method: 'DELETE', cookie })
    await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify({ ...project('p1', 40), id: 'other' }) })
    expect(tombstones.size().projects).toBe(1)
  })

  it('목록 없이도(시험·옛 설정) 탈퇴와 지우기는 된다', async () => {
    const { db, request, login } = setup()
    const { cookie } = await login()
    await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 10)) })
    expect((await request('/api/projects/p1', { method: 'DELETE', cookie })).status).toBe(200)
    expect((await request('/api/account', { method: 'DELETE', cookie })).status).toBe(200)
    expect(db.prepare('select count(*) as n from users').get()).toEqual({ n: 0 })
  })
})

describe('요금제 기간', () => {
  it('기간이 끝난 유료 요금제는 무료로 본다', () => {
    const user = { plan: 'creator', plan_until: 100 } as UserRow
    expect(effectivePlan(user, 50)).toBe('creator')
    expect(effectivePlan(user, 100)).toBe('free')
    expect(effectivePlan({ plan: 'pro', plan_until: null } as UserRow, 1e15)).toBe('pro')
  })
})

describe('상태 주소(/api/status — 바깥 감시용)', () => {
  it('모두 정상이면 200, 하나라도 문제면 503. 자세한 내용(디스크 크기·오류)은 내보내지 않는다', async () => {
    let checks = [
      { id: 'web' as const, ok: true, detail: 'HTTP 200', since: 1 },
      { id: 'disk' as const, ok: true, detail: '50.0 GB free', since: 1 },
    ]
    const app = createApp({ db: openDb(':memory:'), google: null, config, watch: { status: () => ({ checkedAt: 5, checks }) } })
    const first = await app.request('/api/status')
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ ok: true, checkedAt: 5, checks: [{ id: 'web', ok: true }, { id: 'disk', ok: true }] })
    checks = [{ ...checks[0], ok: false, detail: 'no answer (ECONNREFUSED)' }, checks[1]]
    const second = await app.request('/api/status')
    expect(second.status).toBe(503)
    expect(JSON.stringify(await second.json())).not.toMatch(/ECONNREFUSED|GB free/)
  })

  it('아직 한 번도 확인하지 않았으면 503', async () => {
    const app = createApp({ db: openDb(':memory:'), google: null, config })
    const response = await app.request('/api/status')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, checkedAt: null, checks: [] })
  })
})

describe('내 정보 내려받기', () => {
  it('로그인한 사람의 계정·요금제·달마다 내보내기 수·로그인 시각·저장한 작업을 한 파일로 — 다른 사람 것과 로그인 비밀값은 없다', async () => {
    const { db, request, login } = setup()
    expect((await request('/api/me/export')).status).toBe(401)
    const { cookie } = await login()
    await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(project('p1', 10)) })
    await request('/api/projects/p2', { method: 'PUT', cookie, body: JSON.stringify(project('p2', 20, 'Second')) })
    await request('/api/usage/export/done', { method: 'POST', cookie, body: '{}' })
    // 다른 사람과 그 작업
    db.prepare("insert into users (id, google_sub, email, name, created_at) values ('other', 'g-2', 'jun@example.com', 'Jun', 1)").run()
    db.prepare("insert into projects (user_id, id, updated_at, data) values ('other', 'x1', 5, '{\"name\":\"Jun secret\"}')").run()

    const response = await request('/api/me/export', { cookie })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="reelmotion-data-\d{4}-\d{2}-\d{2}\.json"$/)
    const text = await response.text()
    const data = JSON.parse(text) as {
      format: string
      account: Record<string, unknown>
      usage: { month: string; exports: number }[]
      logins: Record<string, unknown>[]
      projects: { id: string; name: string; updatedAt: string; graphics: unknown[] }[]
    }
    expect(data.format).toBe('reelmotion-account-export')
    expect(data.account).toMatchObject({ email: 'mina@example.com', name: 'Mina', plan: 'free', googleId: 'g-1' })
    expect(data.usage).toHaveLength(1)
    expect(data.usage[0].exports).toBe(1)
    expect(data.logins).toHaveLength(1)
    expect(Object.keys(data.logins[0]).sort()).toEqual(['createdAt', 'expiresAt'])
    // 새로 고친 작업부터, 저장한 내용 그대로
    expect(data.projects.map((item) => item.id)).toEqual(['p2', 'p1'])
    expect(data.projects[0].name).toBe('Second')
    expect(data.projects[1].graphics).toEqual(project('p1', 10).graphics)
    expect(text).not.toContain('jun@example.com')
    expect(text).not.toContain('Jun secret')
    expect(text).not.toMatch(/token|hash/i)
  })

  it('이 파일에 없는 것(영상·문의)을 파일이 스스로 말한다 — 세 언어로', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    const data = (await (await request('/api/me/export', { cookie })).json()) as { notIncluded: Record<string, string[]> }
    expect(Object.keys(data.notIncluded).sort()).toEqual(['en', 'ja', 'ko'])
    for (const lang of ['en', 'ko', 'ja']) expect(data.notIncluded[lang], lang).toHaveLength(2)
    expect(data.notIncluded.ko.join(' ')).toMatch(/영상/)
    expect(data.notIncluded.ko.join(' ')).toMatch(/문의/)
    expect(data.notIncluded.en.join(' ')).toMatch(/Contact page/)
    expect(data.notIncluded.ja.join(' ')).toMatch(/お問い合わせ/)
  })

  it('작업이 없으면 빈 목록', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    const data = (await (await request('/api/me/export', { cookie })).json()) as { projects: unknown[]; usage: unknown[] }
    expect(data.projects).toEqual([])
    expect(data.usage).toEqual([])
  })

  it('다른 사이트가 연 요청에는 파일을 내주지 않는다(우리 화면에서 누르거나 주소를 직접 열 때만)', async () => {
    const { request, login } = setup()
    const { cookie } = await login()
    const from = (site: string) => request('/api/me/export', { cookie, headers: { 'sec-fetch-site': site } })
    expect((await from('cross-site')).status).toBe(403)
    expect((await from('same-site')).status).toBe(403)
    expect((await from('same-origin')).status).toBe(200)
    expect((await from('none')).status).toBe(200)
  })
})

describe('계정에 둘 수 있는 자리', () => {
  it('작업을 모두 합쳐 50MB 까지 — 넘으면 storage_full, 같은 작업을 고쳐 쓰는 것은 옛 판을 빼고 센다', async () => {
    const { db, request, login } = setup()
    const { cookie } = await login()
    const user = (db.prepare('select id from users').get() as { id: string }).id
    expect(MAX_ACCOUNT_BYTES).toBe(50_000_000)
    // 49.5MB 를 이미 쓰고 있는 계정(저장소에 바로 넣는다 — 크기는 bytes 칸으로 센다)
    const fill = db.prepare("insert into projects (user_id, id, updated_at, data, bytes) values (?, 'big', 1, '{}', ?)")
    fill.run(user, 49_500_000)
    const big = { ...project('p1', 10), script: 'y'.repeat(600_000) }
    const full = await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(big) })
    expect(full.status).toBe(409)
    expect(await full.json()).toEqual({ error: 'storage_full' })
    // 작은 작업은 들어간다
    expect((await request('/api/projects/p2', { method: 'PUT', cookie, body: JSON.stringify(project('p2', 10)) })).status).toBe(200)
    // 큰 작업을 지우면 다시 들어간다
    db.prepare("delete from projects where id = 'big'").run()
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(big) })).status).toBe(200)
    // 같은 작업을 고쳐 쓸 때는 그 작업의 옛 크기를 빼고 센다
    fill.run(user, 49_000_000)
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify({ ...big, updatedAt: 20 }) })).status).toBe(200)
  })

  it('크기는 글자 수가 아니라 바이트로 센다(한글 한 글자는 3바이트)', async () => {
    const { db, request, login } = setup()
    const { cookie } = await login()
    const user = (db.prepare('select id from users').get() as { id: string }).id
    const korean = { ...project('p1', 10), script: '가'.repeat(300_000) }
    expect((await request('/api/projects/p1', { method: 'PUT', cookie, body: JSON.stringify(korean) })).status).toBe(200)
    const row = db.prepare("select bytes, data from projects where id = 'p1'").get() as { bytes: number; data: string }
    expect(row.bytes).toBe(Buffer.byteLength(row.data))
    expect(row.bytes).toBeGreaterThan(900_000)
    // 글자 수로 세면 들어가지만(49.3MB + 30만 자) 바이트로는 넘는다(49.3MB + 0.9MB)
    db.prepare("insert into projects (user_id, id, updated_at, data, bytes) values (?, 'big', 1, '{}', 49_300_000)").run(user)
    const full = await request('/api/projects/p3', { method: 'PUT', cookie, body: JSON.stringify({ ...korean, id: 'p3' }) })
    expect(full.status).toBe(409)
    expect(await full.json()).toEqual({ error: 'storage_full' })
  })
})
