import { describe, expect, it, vi } from 'vitest'
import type { AssistState } from '../../src/editor/assist'
import { createApp } from './app'
import { buildMessages, createLlamaModel, createRateLimiter, parseReply, SHARED_FACTOR } from './assist'
import type { AssistModel } from './assist'
import { openDb } from './db'

const ORIGIN = 'https://reelmotion.test'
const state: AssistState = {
  duration: 10,
  theme: 'neon',
  script: 'Three habits for better sleep.',
  graphics: [{ id: 'g1', kind: 'title', start: 0, end: 3, text: 'Three habits' }],
}

function setup(answer: string | Error, ready = true) {
  let calls = 0
  const model: AssistModel = {
    ready: async () => ready,
    complete: async () => {
      calls += 1
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  const app = createApp({ db: openDb(':memory:'), google: null, config: { siteOrigin: ORIGIN, secureCookies: true, devLogin: false }, assist: model })
  const edit = (body: unknown, ip = '203.0.113.5') =>
    app.request('/api/assist/edit', { method: 'POST', headers: { origin: ORIGIN, 'x-real-ip': ip }, body: JSON.stringify(body) })
  return { app, edit, calls: () => calls }
}

describe('말로 고치기 API', () => {
  it('지시와 작업 요약을 보내면 검사한 고치기를 돌려준다', async () => {
    const { edit } = setup(JSON.stringify({ reply: '제목을 바꿨어요.', ops: [{ op: 'update', id: 'g1', fields: { text: '아침 루틴' } }, { op: 'remove', id: 'ghost' }] }))
    const response = await edit({ instruction: '제목을 아침 루틴으로', lang: 'ko', state })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ reply: '제목을 바꿨어요.', ops: [{ op: 'update', id: 'g1', fields: { text: '아침 루틴' } }], dropped: 1 })
  })

  it('세로 영상이면 높이(level) 고치기를 받고 쪽(side) 고치기는 버린다 — 가로 영상은 반대로', async () => {
    const answer = JSON.stringify({ reply: '옮겼어요.', ops: [{ op: 'update', id: 'g1', fields: { level: 'bottom' } }, { op: 'update', id: 'g1', fields: { side: 'right' } }] })
    const tall = await setup(answer).edit({ instruction: '제목을 아래로 내려 줘', lang: 'ko', state: { ...state, portrait: true } })
    expect(await tall.json()).toEqual({ reply: '옮겼어요.', ops: [{ op: 'update', id: 'g1', fields: { level: 'bottom' } }], dropped: 1 })
    const wide = await setup(answer).edit({ instruction: '제목을 오른쪽으로', lang: 'ko', state: { ...state, portrait: false } })
    expect(await wide.json()).toEqual({ reply: '옮겼어요.', ops: [{ op: 'update', id: 'g1', fields: { side: 'right' } }], dropped: 1 })
  })

  it('지시가 비었거나 너무 길거나 요약이 틀리면 400', async () => {
    const { edit } = setup('{}')
    expect((await edit({ instruction: '', state })).status).toBe(400)
    expect((await edit({ instruction: 'x'.repeat(501), state })).status).toBe(400)
    expect((await edit({ instruction: 'hi', state: { ...state, theme: 'retro' } })).status).toBe(400)
  })

  it('모델이 엉뚱한 답을 하거나 실패하면 502, AI 가 없으면 503', async () => {
    expect((await setup('not json').edit({ instruction: 'hi', state })).status).toBe(502)
    expect((await setup(new Error('down')).edit({ instruction: 'hi', state })).status).toBe(502)
    const off = createApp({ db: openDb(':memory:'), google: null, config: { siteOrigin: ORIGIN, secureCookies: true, devLogin: false } })
    expect((await off.request('/api/assist/edit', { method: 'POST', headers: { origin: ORIGIN }, body: JSON.stringify({ instruction: 'hi', state }) })).status).toBe(503)
    expect(await (await off.request('/api/assist/health')).json()).toEqual({ ready: false })
  })

  it('한 사람은 한 번에 하나만 — 답을 기다리는 동안 또 보내면 「바빠요」, 다른 사람은 받는다(혼자 자리를 다 차지하지 못한다)', async () => {
    const waiting: (() => void)[] = []
    let calls = 0
    const model: AssistModel = {
      ready: async () => true,
      complete: () => {
        calls += 1
        return new Promise((resolve) => waiting.push(() => resolve(JSON.stringify({ reply: 'ok', ops: [] }))))
      },
    }
    const app = createApp({ db: openDb(':memory:'), google: null, config: { siteOrigin: ORIGIN, secureCookies: true, devLogin: false }, assist: model })
    const edit = (ip: string) => app.request('/api/assist/edit', { method: 'POST', headers: { origin: ORIGIN, 'x-real-ip': ip }, body: JSON.stringify({ instruction: 'hi', state }) })
    const first = edit('203.0.113.5')
    await new Promise((resolve) => setTimeout(resolve, 0))
    const second = await edit('203.0.113.5')
    expect(second.status).toBe(503)
    expect(await second.json()).toEqual({ error: 'busy' })
    const other = edit('198.51.100.7')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toBe(2)
    for (const release of waiting) release()
    expect((await first).status).toBe(200)
    expect((await other).status).toBe(200)
    // 끝났으면 다시 보낼 수 있다. 막힌 요청은 횟수(10분에 20번)를 쓰지 않았다.
    const again = edit('203.0.113.5')
    await new Promise((resolve) => setTimeout(resolve, 0))
    waiting.at(-1)!()
    expect((await again).status).toBe(200)
  })

  it('보낸 사람이 기다리다 떠나면(연결이 끊기면) AI 에게 맡긴 일도 그만둔다', async () => {
    let seen: AbortSignal | undefined
    const model: AssistModel = {
      ready: async () => true,
      complete: (_messages, _schema, signal) => {
        seen = signal
        return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('gone'))))
      },
    }
    const app = createApp({ db: openDb(':memory:'), google: null, config: { siteOrigin: ORIGIN, secureCookies: true, devLogin: false }, assist: model })
    const leaving = new AbortController()
    const pending = app.request('/api/assist/edit', { method: 'POST', headers: { origin: ORIGIN, 'x-real-ip': '203.0.113.5' }, body: JSON.stringify({ instruction: 'hi', state }), signal: leaving.signal })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(seen?.aborted).toBe(false)
    leaving.abort()
    expect(seen?.aborted).toBe(true)
    expect((await pending).status).toBe(502)
    // 자리를 돌려줬다: 같은 사람이 다시 보낼 수 있다
    const next = app.request('/api/assist/edit', { method: 'POST', headers: { origin: ORIGIN, 'x-real-ip': '203.0.113.5' }, body: JSON.stringify({ instruction: 'hi', state }) })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await Promise.race([next, Promise.resolve('waiting')]))).toBe('waiting')
  })

  it('AI 서버를 부를 때: 3분 기한에 더해, 넘겨받은 신호가 꺼지면 그 요청도 끊는다', async () => {
    let signal: AbortSignal | undefined
    const fakeFetch = ((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    }) as typeof fetch
    const leaving = new AbortController()
    const pending = createLlamaModel('http://assist:8080', fakeFetch).complete([{ role: 'user', content: 'hi' }], {}, leaving.signal)
    expect(signal?.aborted).toBe(false)
    leaving.abort()
    await expect(pending).rejects.toThrow('aborted')
    expect(signal?.aborted).toBe(true)
  })

  it('같은 IP 는 10분에 20번까지(다른 IP 는 따로)', async () => {
    const { edit, calls } = setup(JSON.stringify({ reply: 'ok', ops: [] }))
    for (let i = 0; i < 20; i++) expect((await edit({ instruction: `try ${i}`, state })).status).toBe(200)
    expect((await edit({ instruction: 'one more', state })).status).toBe(429)
    expect((await edit({ instruction: 'other person', state }, '198.51.100.7')).status).toBe(200)
    expect(calls()).toBe(21)
  })

  it('다른 사이트에서 온 요청은 거절', async () => {
    const { app } = setup('{}')
    expect((await app.request('/api/assist/edit', { method: 'POST', headers: { origin: 'https://evil.example' }, body: JSON.stringify({ instruction: 'hi', state }) })).status).toBe(403)
  })
})

describe('프롬프트·답 읽기·횟수 세기', () => {
  it('언어마다 답을 그 언어로 쓰라고 하고, 예 하나를 보여 준 뒤 실제 작업을 보낸다', () => {
    const messages = buildMessages(state, '제목을 바꿔 줘', 'ko')
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(messages[0].content).toContain('in Korean')
    expect(messages[2].content).toContain('서울 스타일')
    expect(messages[3].content).toContain('"Three habits"')
    expect(messages[3].content).toContain('Instruction: 제목을 바꿔 줘')
  })

  it('영상 모양에 맞는 자리 칸만 알려 준다: 세로는 높이(level), 가로는 쪽(side)', () => {
    const tall = buildMessages({ ...state, portrait: true }, '숫자를 아래로 내려 줘', 'ko')
    expect(tall[0].content).toContain('"level" is "top", "middle" or "bottom"')
    expect(tall[0].content).not.toMatch(/"side"|, side/)
    expect(tall[0].content).toContain('- quote: text, author, level')
    expect(tall[0].content).toContain('- lowerThird (name tag): name, role, level')
    expect(tall[0].content).toContain('- callout (pointer): text, x, y')
    // 예로 보여 주는 작업과 실제 작업이 같은 꼴이어야 작은 모델이 헷갈리지 않는다
    expect(tall[1].content).toContain('"video":"portrait"')
    expect(tall[3].content).toContain('"video":"portrait"')

    const wide = buildMessages({ ...state, portrait: false }, 'move the number left', 'en')
    expect(wide[0].content).toContain('"side" is "left" or "right"')
    expect(wide[0].content).not.toMatch(/"level"|, level/)
    expect(wide[0].content).toContain('- quote: text, author\n')
    expect(wide[1].content).toContain('"video":"landscape"')
    expect(wide[3].content).toContain('"video":"landscape"')

    // 모양을 모르면(이 기능 전에 열어 둔 편집기) 지금까지처럼 쪽만 알려 준다
    const unknown = buildMessages(state, 'move the number left', 'en')
    expect(unknown[0].content).toContain('"side" is "left" or "right"')
    expect(unknown[0].content).not.toMatch(/"level"|, level/)
    expect(unknown[3].content).not.toContain('"video"')
  })

  it('JSON 이 아니면 null', () => {
    expect(parseReply('oops', state)).toBeNull()
  })

  it('시간 창이 지나면 다시 셀 수 있다', () => {
    let now = 0
    const limiter = createRateLimiter(2, 1000, () => now)
    expect([limiter.hit('a'), limiter.hit('a'), limiter.hit('a')]).toEqual([true, true, false])
    now = 1001
    expect(limiter.hit('a')).toBe(true)
  })

  it('방문자 주소를 모르면(null) 모두를 한 묶음으로 센다 — 한 사람 몫의 여러 배까지', () => {
    const limiter = createRateLimiter(2, 1000, () => 0)
    const allowed = Array.from({ length: 2 * SHARED_FACTOR + 5 }, () => limiter.hit(null)).filter(Boolean).length
    expect(allowed).toBe(2 * SHARED_FACTOR)
    // 주소를 아는 방문자는 그 묶음과 따로 센다
    expect([limiter.hit('a'), limiter.hit('a'), limiter.hit('a')]).toEqual([true, true, false])
  })

  it('열쇠가 아주 많아져도 요청마다 전부 훑지 않는다 — 주소 6만 곳에서 와도 금방 끝난다(2026-12-03 보안 점검)', () => {
    let now = 0
    const limiter = createRateLimiter(5, 60_000, () => now)
    const started = performance.now()
    for (let i = 0; i < 60_000; i++) {
      now += 1
      limiter.hit(`ip:${i}`)
    }
    // 고치기 전: 열쇠가 1만을 넘으면 요청마다 전부 훑어 6만 번에 20초가 넘었다
    expect(performance.now() - started).toBeLessThan(2000)
  })

  it('열쇠 수에 끝이 있다 — 넘으면 가장 오래전에 온 곳부터 잊는다', () => {
    const limiter = createRateLimiter(1, 60_000, () => 0, 1000)
    for (let i = 0; i < 5000; i++) limiter.hit(`ip:${i}`)
    expect(limiter.size()).toBeLessThanOrEqual(1000)
    // 방금 온 곳은 기억한다(한도가 그대로 걸린다)
    expect(limiter.hit('ip:4999')).toBe(false)
  })

  it('시간 창이 지나면 열쇠(IP)를 메모리에서 지운다 — 다음 요청을 기다리지 않는다(개인정보처리방침 「메모리에 10분까지」)', () => {
    vi.useFakeTimers()
    try {
      const limiter = createRateLimiter(2, 60_000)
      limiter.hit('ip:203.0.113.1')
      vi.advanceTimersByTime(30_000)
      limiter.hit('ip:203.0.113.2')
      expect(limiter.size()).toBe(2)
      // 61초: 첫 열쇠는 창이 지났다(그 뒤로 아무 요청이 없어도 지운다)
      vi.advanceTimersByTime(31_000)
      expect(limiter.size()).toBe(1)
      // 한도에 막힌 요청은 시간을 늘리지 않는다
      expect([limiter.hit('ip:203.0.113.2'), limiter.hit('ip:203.0.113.2')]).toEqual([true, false])
      vi.advanceTimersByTime(60_100)
      expect(limiter.size()).toBe(0)
      // 비운 뒤에도 다시 쓰면 다시 지운다
      limiter.hit('ip:203.0.113.3')
      expect(limiter.size()).toBe(1)
      vi.advanceTimersByTime(60_100)
      expect(limiter.size()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
