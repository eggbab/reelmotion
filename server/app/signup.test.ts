import { describe, expect, it, vi } from 'vitest'
import { createApp } from './app'
import { openDb } from './db'
import type { GoogleClaims, GoogleClient } from './google'
import { SIGNUP_PER_DAY, SIGNUP_PER_VISITOR, SIGNUP_WINDOW } from './signup'
import type { Mailer } from './watch'

const ORIGIN = 'https://reelmotion.test'

/** 구글 로그인을 흉내 낸다: code 가 곧 그 사람(sub·메일) */
function setup(options: { perVisitor?: number; perDay?: number; mailer?: Mailer | null } = {}) {
  const db = openDb(':memory:')
  let now = 1_800_000_000_000
  const google: GoogleClient = {
    authUrl: ({ state }) => `https://accounts.example/auth?state=${state}`,
    signIn: async (code): Promise<GoogleClaims> => ({ sub: `g-${code}`, email: `${code}@example.com`, name: code }),
  }
  const sent: { subject: string; text: string }[] = []
  const mailer: Mailer = { send: async (subject, text) => void sent.push({ subject, text }) }
  const app = createApp({
    db,
    google,
    config: { siteOrigin: ORIGIN, secureCookies: true, devLogin: true, signupPerVisitor: options.perVisitor, signupPerDay: options.perDay },
    now: () => now,
    mailer: options.mailer === undefined ? mailer : options.mailer,
    admin: { emails: ['boss@example.com'], backupDir: null, alerts: { email: 'vmelabs@outlook.com', mail: true, test: null } },
  })
  const request = (path: string, init: RequestInit & { ip?: string } = {}) => {
    const headers = new Headers(init.headers)
    if (init.method && init.method !== 'GET') headers.set('origin', ORIGIN)
    headers.set('x-real-ip', init.ip ?? '203.0.113.9')
    return app.request(path, { ...init, headers })
  }
  /** 구글 로그인을 끝까지: 돌아간 주소와 쿠키(없으면 null) */
  const login = async (who: string, ip?: string) => {
    const start = await request('/api/auth/google?next=/ko/app', { ip })
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    // 로그인을 시작한 브라우저의 쿠키를 들고 돌아온다
    const started = start.headers.getSetCookie()[0].split(';')[0]
    const back = await request(`/api/auth/google/callback?state=${state}&code=${who}`, { ip, headers: { cookie: started } })
    const session = back.headers.getSetCookie().find((item) => item.startsWith('__Host-rm_session='))
    return { location: back.headers.get('location'), cookie: session?.split(';')[0] ?? null }
  }
  const users = () => (db.prepare('select count(*) as n from users').get() as { n: number }).n
  return { db, request, login, users, sent, advance: (ms: number) => (now += ms) }
}

describe('가입 남용 막기 — 새 계정 만들기만 센다', () => {
  it(`한 곳(IP)에서 24시간에 ${SIGNUP_PER_VISITOR}개까지, 이미 있는 계정의 로그인은 막지 않는다`, async () => {
    const { login, users, advance } = setup()
    for (let i = 0; i < SIGNUP_PER_VISITOR; i++) expect((await login(`user${i}`)).location).toBe('/ko/app')
    const blocked = await login('one-more')
    expect(blocked.location).toBe('/ko/account?login=signup_limited')
    expect(blocked.cookie).toBeNull()
    expect(users()).toBe(SIGNUP_PER_VISITOR)
    // 이미 만든 계정은 같은 곳에서도 로그인된다
    expect((await login('user0')).location).toBe('/ko/app')
    // 다른 곳에서는 새 계정을 만들 수 있다
    expect((await login('elsewhere', '198.51.100.7')).location).toBe('/ko/app')
    // 24시간이 지나면 다시
    advance(SIGNUP_WINDOW + 1)
    expect((await login('one-more')).location).toBe('/ko/app')
  })

  it('막힌 시도는 횟수에 넣지 않는다(한도가 풀리는 때가 밀리지 않게)', async () => {
    const { login, advance } = setup({ perVisitor: 2 })
    await login('a')
    advance(1000)
    await login('b')
    for (let i = 0; i < 5; i++) expect((await login(`x${i}`)).location).toContain('signup_limited')
    // 첫 가입에서 24시간이 지나면 한 자리가 난다
    advance(SIGNUP_WINDOW - 500)
    expect((await login('c')).location).toBe('/ko/app')
  })

  it(`모두 합쳐 24시간에 ${SIGNUP_PER_DAY}개(설정)까지 — 넘으면 새 가입을 닫고 운영자에게 한 번 알린다`, async () => {
    const { login, users, sent, advance } = setup({ perDay: 3, perVisitor: 100 })
    for (let i = 0; i < 3; i++) expect((await login(`user${i}`, `10.0.0.${i}`)).location).toBe('/ko/app')
    expect((await login('late', '10.0.1.1')).location).toBe('/ko/account?login=signup_paused')
    expect((await login('later', '10.0.1.2')).location).toBe('/ko/account?login=signup_paused')
    expect(users()).toBe(3)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sent).toHaveLength(1)
    expect(sent[0].subject).toBe('[ReelMotion] 새 가입을 잠시 닫았어요')
    expect(sent[0].text).toContain('SIGNUP_PER_DAY')
    // 메일에 가입한 사람의 정보는 없다
    expect(sent[0].text).not.toContain('@example.com')
    // 이미 있는 계정은 그대로 로그인
    expect((await login('user1', '10.0.0.1')).location).toBe('/ko/app')
    advance(SIGNUP_WINDOW + 1)
    expect((await login('late', '10.0.1.1')).location).toBe('/ko/app')
  })

  it('메일 설정이 없어도 닫는다, 시험용 로그인도 같은 한도', async () => {
    const quiet = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { request, users } = setup({ perVisitor: 1, mailer: null })
    const dev = (email: string) => request('/api/auth/dev', { method: 'POST', body: JSON.stringify({ email, name: 'x' }) })
    expect((await dev('a@example.com')).status).toBe(200)
    const blocked = await dev('b@example.com')
    expect(blocked.status).toBe(429)
    expect(await blocked.json()).toEqual({ error: 'signup_limited' })
    expect((await dev('a@example.com')).status).toBe(200)
    expect(users()).toBe(1)
    quiet.mockRestore()
  })

  it('관리자 화면에 지난 24시간 가입 수와 한도', async () => {
    const { request, login } = setup({ perDay: 50 })
    await login('mina')
    const boss = await request('/api/auth/dev', { method: 'POST', body: JSON.stringify({ email: 'boss@example.com', name: 'boss' }), ip: '10.9.9.9' })
    const cookie = boss.headers.get('set-cookie')!.split(';')[0]
    const overview = (await (await request('/api/admin/overview', { headers: { cookie } })).json()) as { signups: unknown }
    expect(overview.signups).toEqual({ last24h: 2, perDay: 50, paused: false })
  })
})
