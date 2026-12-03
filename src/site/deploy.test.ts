import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const root = new URL('../../', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8')
const lines = (path: string) =>
  read(path)
    .split('\n')
    .map((line) => line.trim())

/** 운영 설정(deploy/)이 지켜야 하는 것 — 2026-12-03 보안 점검에서 정했다(docs/operations.md 「띄우기」). */
describe('비밀값이 든 설정 파일(deploy/.env)', () => {
  it('저장소에 올라가지 않는다(.gitignore) — 견본만 올라간다', () => {
    const ignore = lines('.gitignore')
    expect(ignore).toContain('.env')
    expect(ignore).toContain('.env.*')
    expect(ignore).toContain('!.env.example')
    // 내려받은 백업(가입자·작업이 들어 있다)
    expect(ignore).toContain('*.db')
  })

  it('이미지를 만드는 재료에 들어가지 않는다(.dockerignore) — 시험용 설정(e2e)과 저장소 파일도', () => {
    const ignore = lines('.dockerignore')
    for (const entry of ['.env', '**/.env', '**/.env.*', 'e2e', '**/*.db', 'data']) expect(ignore, entry).toContain(entry)
  })

  it('견본(deploy/.env.example)에 compose 가 읽는 변수가 모두 있고, 비밀값은 비어 있다', () => {
    const example = Object.fromEntries(
      lines('deploy/.env.example')
        .filter((line) => /^[A-Z_]+=/.test(line))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    )
    const used = new Set([...`${read('deploy/compose.yml')}\n${read('deploy/compose.gpu.yml')}`.matchAll(/\$\{([A-Z_]+)/g)].map((match) => match[1]))
    expect(used.size).toBeGreaterThan(10)
    for (const name of used) expect(Object.keys(example), `견본에 ${name} 줄이 없다`).toContain(name)
    for (const secret of ['GOOGLE_CLIENT_SECRET', 'SMTP_PASS', 'SMTP_USER', 'GOOGLE_CLIENT_ID']) expect(example[secret], secret).toBe('')
    // 시험용 가짜 로그인은 견본에 켜는 줄이 없다
    expect(Object.keys(example)).not.toContain('AUTH_DEV')
  })

  it('운영 설정(compose.yml)은 시험용 가짜 로그인을 켜지 않는다', () => {
    expect(read('deploy/compose.yml')).not.toMatch(/AUTH_DEV/)
    expect(read('deploy/compose.gpu.yml')).not.toMatch(/AUTH_DEV/)
  })
})
