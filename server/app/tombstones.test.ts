import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDb } from './db'
import { PROJECT_TOMBSTONES_PER_ACCOUNT, TOMBSTONE_DAYS, TOMBSTONE_FILE, openTombstones, openTombstonesOrRestart } from './tombstones'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 3, 3)

/** 계정 둘(u1·u2)과 작업 셋이 든 저장소 — 「백업에서 되살린 저장소」 흉내 */
function restored() {
  const db = openDb(':memory:')
  for (const [id, email] of [
    ['u1', 'mina@example.com'],
    ['u2', 'jun@example.com'],
  ]) {
    db.prepare('insert into users (id, google_sub, email, name, created_at) values (?, ?, ?, ?, ?)').run(id, `g-${id}`, email, id, NOW - 40 * DAY)
    db.prepare('insert into sessions (token_hash, user_id, created_at, expires_at) values (?, ?, ?, ?)').run(`hash-${id}`, id, NOW - DAY, NOW + DAY)
    db.prepare('insert into usage (user_id, month, exports) values (?, ?, 3)').run(id, '2026-11')
  }
  for (const [user, id] of [
    ['u1', 'p1'],
    ['u1', 'p2'],
    ['u2', 'p1'],
  ]) {
    db.prepare("insert into projects (user_id, id, updated_at, data, bytes, card) values (?, ?, ?, '{}', 2, '{}')").run(user, id, NOW - 10 * DAY)
  }
  const count = (table: string) => (db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n
  return { db, count }
}

describe('지운 것의 목록(백업으로 되돌려도 되살아나지 않게)', () => {
  it('탈퇴한 계정은 되살린 저장소에서 다시 지운다 — 그 사람의 작업·로그인·횟수도 함께', () => {
    const store = openTombstones(':memory:')
    store.account('u1', NOW)
    const { db, count } = restored()
    expect(store.apply(db)).toEqual({ accounts: 1, projects: 0 })
    expect(db.prepare('select id from users').all()).toEqual([{ id: 'u2' }])
    expect(count('projects')).toBe(1)
    expect(count('sessions')).toBe(1)
    expect(count('usage')).toBe(1)
    // 여러 번 해도 같다
    expect(store.apply(db)).toEqual({ accounts: 0, projects: 0 })
  })

  it('지운 작업도 다시 지운다 — 같은 번호라도 다른 계정의 작업은 건드리지 않는다', () => {
    const store = openTombstones(':memory:')
    store.project('u1', 'p1', NOW)
    const { db } = restored()
    expect(store.apply(db)).toEqual({ accounts: 0, projects: 1 })
    expect(db.prepare('select user_id, id from projects order by user_id, id').all()).toEqual([
      { user_id: 'u1', id: 'p2' },
      { user_id: 'u2', id: 'p1' },
    ])
  })

  it('지운 뒤 같은 번호로 다시 저장한 작업은 지우지 않는다', () => {
    const store = openTombstones(':memory:')
    store.project('u1', 'p1', NOW)
    store.saved('u1', 'p1')
    const { db, count } = restored()
    expect(store.apply(db)).toEqual({ accounts: 0, projects: 0 })
    expect(count('projects')).toBe(3)
  })

  it('백업이 남아 있을 수 있는 동안(30일 + 이틀)만 두고 지운다', () => {
    expect(TOMBSTONE_DAYS).toBe(32)
    const store = openTombstones(':memory:')
    store.account('u1', NOW)
    store.project('u2', 'p1', NOW)
    expect(store.sweep(NOW + TOMBSTONE_DAYS * DAY)).toBe(0)
    expect(store.size()).toEqual({ accounts: 1, projects: 1 })
    expect(store.sweep(NOW + TOMBSTONE_DAYS * DAY + 1)).toBe(2)
    expect(store.size()).toEqual({ accounts: 0, projects: 0 })
    const { db, count } = restored()
    expect(store.apply(db)).toEqual({ accounts: 0, projects: 0 })
    expect(count('users')).toBe(2)
  })

  it('계정을 지우면 그 계정의 작업 표시는 필요 없다(계정 표시 하나로 다 지워진다)', () => {
    const store = openTombstones(':memory:')
    store.project('u1', 'p1', NOW)
    store.project('u1', 'p2', NOW)
    store.account('u1', NOW + 1)
    expect(store.size()).toEqual({ accounts: 1, projects: 0 })
  })

  it('한 계정이 작업을 끝없이 만들고 지워도 표시는 정해 둔 수까지만 — 오래된 것부터 버린다', () => {
    const store = openTombstones(':memory:')
    for (let i = 0; i < PROJECT_TOMBSTONES_PER_ACCOUNT + 25; i += 1) store.project('u1', `p${i}`, NOW + i)
    store.project('u2', 'p0', NOW)
    expect(store.size()).toEqual({ accounts: 0, projects: PROJECT_TOMBSTONES_PER_ACCOUNT + 1 })
    // 가장 최근에 지운 것은 남아 있다
    const { db } = restored()
    db.prepare("insert into projects (user_id, id, updated_at, data, bytes, card) values ('u1', ?, 1, '{}', 2, '{}')").run(`p${PROJECT_TOMBSTONES_PER_ACCOUNT + 24}`)
    db.prepare("insert into projects (user_id, id, updated_at, data, bytes, card) values ('u1', 'p0', 1, '{}', 2, '{}')").run()
    expect(store.apply(db).projects).toBe(1)
    expect(db.prepare("select count(*) as n from projects where user_id = 'u1' and id = 'p0'").get()).toEqual({ n: 1 })
  })

  it('이름·메일·내용은 적지 않는다 — 번호와 때뿐', () => {
    const store = openTombstones(':memory:')
    store.account('u1', NOW)
    store.project('u2', 'p1', NOW)
    expect(store.dump()).toEqual({ accounts: [{ user_id: 'u1', deleted_at: NOW }], projects: [{ user_id: 'u2', id: 'p1', deleted_at: NOW }] })
  })
})

describe('목록 파일', () => {
  it('적기 시작한 때를 처음 만들 때 한 번만 적는다 — 다시 열어도 그대로', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rm-deleted-')), TOMBSTONE_FILE)
    const first = openTombstones(path, NOW)
    expect(first.since()).toBe(NOW)
    first.account('u1', NOW + 1000)
    first.close()
    const again = openTombstones(path, NOW + 5 * DAY)
    expect(again.since()).toBe(NOW)
    expect(again.size()).toEqual({ accounts: 1, projects: 0 })
    again.close()
  })

  it('멀쩡한 목록은 그대로 연다', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rm-deleted-')), TOMBSTONE_FILE)
    const first = openTombstones(path, NOW)
    first.account('u1', NOW)
    first.close()
    const { store, restarted } = openTombstonesOrRestart(path, NOW + DAY)
    expect(restarted).toBe(false)
    expect(store.size().accounts).toBe(1)
    expect(store.since()).toBe(NOW)
    store.close()
  })

  it('데이터베이스가 아닌 파일이면 열 때 알리고, 서버가 켜질 때는 지우고 새 목록을 시작한다(지금부터만 안다)', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rm-deleted-')), TOMBSTONE_FILE)
    writeFileSync(path, 'this is not a database. '.repeat(100))
    expect(() => openTombstones(path, NOW)).toThrow()
    const { store, restarted } = openTombstonesOrRestart(path, NOW)
    expect(restarted).toBe(true)
    expect(store.size()).toEqual({ accounts: 0, projects: 0 })
    expect(store.since()).toBe(NOW)
    store.account('u1', NOW)
    store.close()
    expect(existsSync(path)).toBe(true)
  })

  it('가운데가 깨진 목록도 새로 시작한다', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rm-deleted-')), TOMBSTONE_FILE)
    const first = openTombstones(path, NOW)
    for (let i = 0; i < 400; i++) first.project('u1', `project-${String(i).padStart(4, '0')}-${'x'.repeat(40)}`, NOW + i)
    first.close()
    // 파일의 뒤쪽 절반을 엉뚱한 글자로 덮는다(디스크가 망가진 흉내)
    const damaged = Buffer.from(readFileSync(path))
    damaged.fill(0x41, 4096 * 2)
    writeFileSync(path, damaged)
    const { store, restarted } = openTombstonesOrRestart(path, NOW + DAY)
    expect(restarted).toBe(true)
    expect(store.size()).toEqual({ accounts: 0, projects: 0 })
    expect(store.since()).toBe(NOW + DAY)
    store.close()
  })
})
