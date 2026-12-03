import { describe, expect, it } from 'vitest'
import { MAX_PROJECT_BYTES, SMALL_BODY, createApp } from './app'
import { openDb } from './db'

const ORIGIN = 'https://reelmotion.test'

function setup() {
  const db = openDb(':memory:')
  const app = createApp({
    db,
    google: null,
    config: { siteOrigin: ORIGIN, secureCookies: true, devLogin: true },
    admin: { emails: ['boss@example.com'], backupDir: null, alerts: { email: null, mail: false, test: null } },
  })
  const request = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const headers = new Headers(init.headers)
    if (init.cookie) headers.set('cookie', init.cookie)
    headers.set('origin', ORIGIN)
    return app.request(path, { ...init, headers })
  }
  const login = async (email: string) => {
    const response = await request('/api/auth/dev', { method: 'POST', body: JSON.stringify({ email, name: 'Boss' }) })
    return response.headers.get('set-cookie')!.split(';')[0]
  }
  return { app, request, login }
}

/** 본문을 받을 수 있는 주소 전부(「메서드 주소」). 주소의 :이름 자리는 1 로 채운다. 새 주소를 더하면 이 목록에 저절로 들어온다. */
function writeRoutes(app: ReturnType<typeof createApp>): [string, string][] {
  const seen = new Map<string, [string, string]>()
  for (const route of app.routes) {
    if (route.method === 'GET' || route.method === 'HEAD' || route.path.includes('*')) continue
    const method = route.method === 'ALL' ? 'POST' : route.method
    const path = route.path.replace(/:[A-Za-z]+/g, '1')
    seen.set(`${method} ${path}`, [method, path])
  }
  return [...seen.values()]
}

describe('요청 본문 크기 한도', () => {
  it('본문을 받을 수 있는 모든 주소가 1MB 를 넘는 본문을 413 으로 돌려보낸다(관리자로 로그인한 채로도)', async () => {
    const { app, request, login } = setup()
    const boss = await login('boss@example.com')
    const routes = writeRoutes(app)
    // 주소를 제대로 모았는지: 작업 저장·문의·커넥터·관리자 쓰기가 다 들어 있다
    for (const known of ['PUT /api/projects/1', 'POST /api/contact', 'POST /api/mcp', 'POST /api/admin/plan', 'POST /api/auth/logout', 'DELETE /api/account']) {
      expect(routes.map(([method, path]) => `${method} ${path}`), known).toContain(known)
    }
    const body = 'x'.repeat(MAX_PROJECT_BYTES + 1)
    for (const [method, path] of routes) {
      const response = await request(path, { method, cookie: boss, body })
      expect(response.status, `${method} ${path}`).toBe(413)
    }
    // 큰 본문 때문에 계정이 지워지거나 로그아웃되지 않았다
    expect(((await (await request('/api/me', { cookie: boss })).json()) as { user: unknown }).user).not.toBeNull()
  })

  it('한도를 따로 적지 않은 주소는 16KB 까지만 받는다', async () => {
    const { request, login } = setup()
    const boss = await login('boss@example.com')
    const pad = (bytes: number, more: Record<string, unknown>) => {
      const base = JSON.stringify({ ...more, pad: '' })
      return JSON.stringify({ ...more, pad: 'x'.repeat(bytes - base.length) })
    }
    const small: [string, string, Record<string, unknown>][] = [
      ['POST', '/api/usage/export', { duration: 10 }],
      ['POST', '/api/usage/export/done', {}],
      ['POST', '/api/billing/checkout', { plan: 'creator' }],
      ['POST', '/api/auth/dev', { email: 'mina@example.com' }],
      ['POST', '/api/auth/logout', {}],
      ['PUT', '/api/admin/notice', { active: false, level: 'info', text: {} }],
      ['POST', '/api/admin/messages/1/done', { done: true }],
      ['POST', '/api/admin/plan', { email: 'mina@example.com', plan: 'pro', days: 30 }],
      ['POST', '/api/admin/test-alert', {}],
    ]
    for (const [method, path, more] of small) {
      const over = pad(SMALL_BODY + 1, more)
      expect(over.length).toBe(SMALL_BODY + 1)
      expect((await request(path, { method, cookie: boss, body: over })).status, `${method} ${path} (넘침)`).toBe(413)
    }
    // 꼭 16KB 인 본문은 받는다(한도는 「넘으면」)
    const fits = await request('/api/usage/export', { method: 'POST', cookie: boss, body: pad(SMALL_BODY, { duration: 10 }) })
    expect(fits.status).toBe(200)
  })

  it('길이를 미리 밝힌 요청은 본문을 읽기 전에 머리글만 보고 돌려보낸다', async () => {
    const { request, login } = setup()
    const boss = await login('boss@example.com')
    // 본문은 작지만 길이를 크게 적었다 — 읽어 보지 않고 413
    const lied = await request('/api/admin/plan', { method: 'POST', cookie: boss, body: '{}', headers: { 'content-length': String(SMALL_BODY + 1) } })
    expect(lied.status).toBe(413)
  })

  it('한도를 따로 적은 주소는 그 한도를 그대로 쓴다(작업 저장은 1MB, 16KB 로 줄지 않는다)', async () => {
    const { request, login } = setup()
    const boss = await login('boss@example.com')
    const project = {
      version: 1,
      id: 'p1',
      name: 'Talk',
      createdAt: 1,
      updatedAt: 2,
      source: { kind: 'file', name: 'talk.mp4', size: 10, type: 'video/mp4', lastModified: 0 },
      hasMedia: false,
      script: '가'.repeat(100_000),
      recognized: null,
      graphics: [],
      theme: 'neon',
      speechLanguage: 'ko',
      duration: 12,
      portrait: false,
      thumbnail: null,
      owner: null,
    }
    const saved = await request('/api/projects/p1', { method: 'PUT', cookie: boss, body: JSON.stringify(project) })
    expect(saved.status).toBe(200)
  })
})
