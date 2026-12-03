import { existsSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { MAX_BACKUP_DAYS } from './config'
import type { Db } from './db'

/**
 * 지운 것의 목록(2026-12-03 보안 점검). 저장소를 백업으로 되돌리면 그 백업을 만든 뒤에 탈퇴한 계정과 지운 작업이 되살아난다 —
 * 개인정보처리방침은 「탈퇴하면 바로 지운다」고 약속하므로, 되돌린 뒤에 다시 지울 수 있게 무엇을 지웠는지 적어 둔다.
 *  - 적는 것: 탈퇴한 계정의 내부 번호(무작위), 지운 작업의 번호(계정 번호와 함께), 지운 때. 이름·메일·작업 내용은 적지 않는다.
 *  - 계정 저장소(reelmotion.db)와 다른 파일(deleted.db)에 둔다 — 저장소를 백업으로 바꿔도 이 목록은 남아야 한다. 백업에 넣지 않는다.
 *  - 백업은 30일까지만 두므로(MAX_BACKUP_DAYS · 방침) 이 목록도 그 뒤 이틀(날짜 경계·내려받아 둔 백업을 지우는 날의 여유)까지만 둔다.
 *  - 쓰는 때: 앱 서버가 켜질 때마다(main.ts — 손으로 파일을 바꿔 넣어도 걸린다)와 되돌리기 명령(admin.ts 의 restoreDatabase).
 * 방침의 「백업」 줄에 이 목록을 적었다(src/site/legal/privacy.ts) — 적는 것·두는 날을 바꾸면 그 줄도.
 * 한계: PC 가 통째로 망가져 바깥에 둔 백업으로 새로 세울 때는 이 목록도 없다(docs/operations.md 「백업」).
 * 목록은 적기 시작한 때(since)부터만 안다 — 그 전에 만든 백업으로 되돌리면 되돌리기 명령이 빈틈을 알린다.
 */
export const TOMBSTONE_DAYS = MAX_BACKUP_DAYS + 2
/** 이 목록을 두는 파일(DATA_DIR 안). 계정 저장소와 따로 — 저장소를 백업으로 바꿔도 남아야 한다 */
export const TOMBSTONE_FILE = 'deleted.db'
/** 한 계정의 「지운 작업」 표시 수. 계정에 둘 수 있는 작업(500개)의 네 배 — 만들고 지우기를 되풀이해 이 파일을 키우지 못하게 */
export const PROJECT_TOMBSTONES_PER_ACCOUNT = 2000
const DAY = 86_400_000

export type Tombstones = ReturnType<typeof openTombstones>

/** SQLite 가 「데이터베이스가 아니다」·「깨졌다」고 답할 때의 번호 */
const NOT_A_DATABASE = 26
const DAMAGED = 11

export function openTombstones(path: string, now: number = Date.now()) {
  const store = new DatabaseSync(path)
  try {
    store.exec('PRAGMA busy_timeout = 3000')
    store.exec('PRAGMA secure_delete = ON')
    if (path !== ':memory:') store.exec('PRAGMA journal_mode = WAL')
    store.exec(`
      create table if not exists accounts (user_id text primary key, deleted_at integer not null);
      create table if not exists projects (user_id text not null, id text not null, deleted_at integer not null, primary key (user_id, id));
      create index if not exists accounts_deleted on accounts(deleted_at);
      create index if not exists projects_deleted on projects(deleted_at);
      create table if not exists meta (key text primary key, value integer not null);
    `)
    // 적기 시작한 때: 처음 만들 때 한 번만 적는다.
    store.prepare("insert or ignore into meta (key, value) values ('since', ?)").run(now)
    // 작은 파일이라 열 때마다 온전한지 본다 — 깨진 목록은 탈퇴를 막는다(적지 못하면 지우지 않으므로).
    const check = store.prepare('PRAGMA quick_check').get() as { quick_check: string }
    if (check.quick_check !== 'ok') throw Object.assign(new Error('the list of deleted accounts is damaged'), { errcode: DAMAGED })
  } catch (error) {
    // 읽을 수 없는 파일(망가졌거나 다른 파일)이면 연 것을 닫고 알린다 — 부르는 쪽이 멈출지 정한다(admin.ts · main.ts).
    store.close()
    throw error
  }
  const count = (table: 'accounts' | 'projects') => (store.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n
  return {
    /** 계정을 지웠다(탈퇴·관리 명령) */
    account(userId: string, now: number): void {
      store.prepare('insert into accounts (user_id, deleted_at) values (?, ?) on conflict(user_id) do update set deleted_at = excluded.deleted_at').run(userId, now)
      store.prepare('delete from projects where user_id = ?').run(userId)
    },
    /** 작업 하나를 지웠다 */
    project(userId: string, projectId: string, now: number): void {
      store.prepare('insert into projects (user_id, id, deleted_at) values (?, ?, ?) on conflict(user_id, id) do update set deleted_at = excluded.deleted_at').run(userId, projectId, now)
      const { n } = store.prepare('select count(*) as n from projects where user_id = ?').get(userId) as { n: number }
      if (n > PROJECT_TOMBSTONES_PER_ACCOUNT) {
        store
          .prepare('delete from projects where user_id = ? and id in (select id from projects where user_id = ? order by deleted_at, id limit ?)')
          .run(userId, userId, n - PROJECT_TOMBSTONES_PER_ACCOUNT)
      }
    },
    /** 같은 번호의 작업을 다시 저장했다 — 이제 지운 것이 아니다 */
    saved(userId: string, projectId: string): void {
      store.prepare('delete from projects where user_id = ? and id = ?').run(userId, projectId)
    },
    /** 저장소에서, 목록에 있는 계정과 작업을 지운다(되살아난 것만 걸린다 — 없으면 아무 일도 없다). 지운 수를 돌려준다. */
    apply(db: Db): { accounts: number; projects: number } {
      const dropUser = db.prepare('delete from users where id = ?')
      const dropProject = db.prepare('delete from projects where user_id = ? and id = ?')
      let accounts = 0
      let projects = 0
      db.exec('BEGIN')
      try {
        for (const row of store.prepare('select user_id from accounts').all() as { user_id: string }[]) accounts += Number(dropUser.run(row.user_id).changes)
        for (const row of store.prepare('select user_id, id from projects').all() as { user_id: string; id: string }[]) projects += Number(dropProject.run(row.user_id, row.id).changes)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return { accounts, projects }
    },
    /** 기한이 지난 표시를 지운다. 지운 수를 돌려준다. */
    sweep(now: number): number {
      const before = now - TOMBSTONE_DAYS * DAY
      return Number(store.prepare('delete from accounts where deleted_at < ?').run(before).changes) + Number(store.prepare('delete from projects where deleted_at < ?').run(before).changes)
    },
    size(): { accounts: number; projects: number } {
      return { accounts: count('accounts'), projects: count('projects') }
    },
    /** 이 목록을 적기 시작한 때 — 그 전에 지운 것은 여기 없다 */
    since(): number {
      return (store.prepare("select value from meta where key = 'since'").get() as { value: number }).value
    },
    /** 시험용: 적힌 것 전부 */
    dump() {
      return {
        accounts: store.prepare('select user_id, deleted_at from accounts order by user_id').all().map((row) => ({ ...row })),
        projects: store.prepare('select user_id, id, deleted_at from projects order by user_id, id').all().map((row) => ({ ...row })),
      }
    },
    close(): void {
      store.close()
    },
  }
}

/**
 * 앱 서버가 켜질 때 쓴다. 목록 파일이 데이터베이스가 아니거나 깨졌으면 지우고 새 목록을 시작한다 — 곁 파일 하나 때문에 서비스가 서거나
 * 탈퇴가 막히지 않게. 새 목록은 지금부터만 알므로(since), 그 전의 백업으로 되돌릴 때는 되돌리기 명령이 그 빈틈을 알려 준다.
 * 다른 까닭(디스크·권한)으로 열지 못하면 그대로 알린다(서버가 켜지지 않는다 — 계정 저장소를 못 열 때와 같다).
 */
export function openTombstonesOrRestart(path: string, now: number): { store: Tombstones; restarted: boolean } {
  try {
    return { store: openTombstones(path, now), restarted: false }
  } catch (error) {
    const errcode = (error as { errcode?: unknown }).errcode
    if (errcode !== NOT_A_DATABASE && errcode !== DAMAGED) throw error
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(path + suffix)) rmSync(path + suffix)
    return { store: openTombstones(path, now), restarted: true }
  }
}
