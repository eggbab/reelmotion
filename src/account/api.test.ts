import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SavedProject } from '../editor/projects'
import { putRemote } from './api'

const project: SavedProject = {
  version: 1,
  id: 'p1',
  name: 'Talk',
  createdAt: 1,
  updatedAt: 2,
  source: { kind: 'sample', clip: 'explainer' },
  hasMedia: false,
  script: '',
  recognized: null,
  graphics: [],
  theme: 'neon',
  speechLanguage: 'auto',
  duration: 10,
  portrait: false,
  thumbnail: null,
  owner: null,
}

const answer = (status: number, body: unknown = {}) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })))

afterEach(() => vi.unstubAllGlobals())

describe('계정에 작업 올리기(putRemote) — 서버 답을 편집기의 저장 표시로', () => {
  it('저장됨', async () => {
    answer(200, { ok: true })
    expect(await putRemote(project)).toBe('ok')
  })

  it('다른 기기의 더 새 판이 있다(stale)', async () => {
    answer(409, { error: 'stale', project })
    expect(await putRemote(project)).toBe('stale')
  })

  it('계정에 자리가 찼다(작업 수·합친 크기)', async () => {
    answer(409, { error: 'too_many' })
    expect(await putRemote(project)).toBe('full')
    answer(409, { error: 'storage_full' })
    expect(await putRemote(project)).toBe('full')
  })

  it('이 작업 하나가 너무 크다(413) — 다시 해도 같으므로 따로 알린다', async () => {
    answer(413, { error: 'too_large' })
    expect(await putRemote(project)).toBe('large')
  })

  it('그 밖(잠시 막힘 429·서버 저장 공간 507·오류·연결 끊김)은 「계정에는 아직」', async () => {
    for (const status of [400, 429, 500, 507]) {
      answer(status, { error: 'x' })
      expect(await putRemote(project), String(status)).toBe('failed')
    }
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))))
    expect(await putRemote(project)).toBe('failed')
  })
})
