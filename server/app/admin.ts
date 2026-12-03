import { copyFileSync, existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { monthKey } from '../../src/site/entitlements'
import { PLANS } from '../../src/site/plans'
import { setPlan } from './admin-data'
import { ASIDE_DAYS } from './backup'
import { openDb, settle } from './db'
import type { Db, UserRow } from './db'
import { TOMBSTONE_DAYS, TOMBSTONE_FILE, openTombstones } from './tombstones'
import type { Tombstones } from './tombstones'

const date = (ms: number | null) => (ms === null ? '-' : new Date(ms).toISOString().slice(0, 10))

/**
 * 관리 명령(운영 PC 에서): docker compose exec app node main.js admin <명령>
 *   users                         가입한 사람 수와 최근 50명(메일·요금제·끝나는 날)
 *   set-plan <메일> <요금제> [일수] 요금제 주기(결제를 붙이기 전, 계좌 이체 손님 등). free 면 끝나는 날 없음
 *   usage <메일>                   달마다 내보내기 수
 *   backup <파일>                  저장소를 한 파일로 복사(쓰는 중에도 안전 — VACUUM INTO). 같은 이름이 있으면 멈춘다
 *   delete-user <메일> [--yes]     계정 지우기 — 탈퇴를 대신 해 달라는 요청(로그인할 수 없게 된 사람 등)을 받았을 때.
 *                                 화면의 「계정 지우기」와 같은 것을 지운다(계정·저장한 작업·로그인·내보내기 수). --yes 없이는 무엇이 지워지는지만 보여 준다.
 *                                 문의하기로 보낸 글은 계정과 이어져 있지 않아 여기서 지워지지 않는다(관리자 화면의 문의함에서 지운다).
 *   restore <파일>                 백업으로 되돌리기 — 앱을 끈 뒤에만(restoreDatabase, main.ts 가 켜져 있으면 멈춘다)
 * tombstones: 지운 것의 목록(tombstones.ts) — 계정을 지우면 여기 적어, 백업으로 되돌려도 되살아나지 않게 한다.
 */
export function runAdmin(db: Db, args: string[], now: number, tombstones?: Tombstones | null): string {
  const [command, ...rest] = args
  const userByEmail = (email: string | undefined) => (email ? (db.prepare('select * from users where email = ?').get(email.toLowerCase()) as UserRow | undefined) : undefined)
  switch (command) {
    case 'users': {
      const { count } = db.prepare('select count(*) as count from users').get() as { count: number }
      const rows = db.prepare('select email, plan, plan_until, created_at from users order by created_at desc limit 50').all() as Pick<UserRow, 'email' | 'plan' | 'plan_until' | 'created_at'>[]
      return [`users: ${count}`, ...rows.map((row) => `${row.email}\t${row.plan}\tuntil ${date(row.plan_until)}\tjoined ${date(row.created_at)}`)].join('\n')
    }
    case 'set-plan': {
      const [email, plan, days] = rest
      const result = setPlan(db, email, plan, days === undefined ? undefined : Number(days), now)
      if (!result.ok && result.error === 'no_user') return `no user: ${email ?? ''}`
      if (!result.ok && result.error === 'bad_plan') return `plan must be one of: ${PLANS.map((item) => item.id).join(', ')}`
      if (!result.ok) return 'days must be a positive whole number'
      return `${result.user.email}: ${result.user.plan} until ${date(result.user.plan_until)}`
    }
    case 'usage': {
      const user = userByEmail(rest[0])
      if (!user) return `no user: ${rest[0] ?? ''}`
      const rows = db.prepare('select month, exports from usage where user_id = ? order by month desc limit 12').all(user.id) as { month: string; exports: number }[]
      return [`${user.email} (${user.plan}) — this month ${monthKey(now)}`, ...rows.map((row) => `${row.month}\t${row.exports} exports`)].join('\n')
    }
    case 'backup': {
      const file = rest[0]
      if (!file) return 'usage: backup <file>'
      if (existsSync(file)) return `already exists: ${file}`
      db.prepare('VACUUM INTO ?').run(file)
      return `backed up to ${file}`
    }
    case 'delete-user': {
      const [email] = rest.filter((word) => !word.startsWith('--'))
      if (!email) return 'usage: delete-user <email> [--yes]'
      const user = userByEmail(email)
      if (!user) return `no user: ${email}`
      const { n } = db.prepare('select count(*) as n from projects where user_id = ?').get(user.id) as { n: number }
      const what = `account, ${n} saved projects, logins and export counts`
      if (!rest.includes('--yes')) return `this deletes ${user.email}: the ${what}. It cannot be undone.\nto delete, run again with --yes`
      // 목록에 먼저 적는다 — 적지 못하면(디스크 가득 등) 지우지 않고 멈춘다. 지웠는데 목록에 없으면 되돌릴 때 되살아난다.
      tombstones?.account(user.id, now)
      db.prepare('delete from users where id = ?').run(user.id)
      settle(db)
      return `deleted ${user.email} (${what})`
    }
    default:
      return 'commands: users | set-plan <email> <plan> [days] | usage <email> | backup <file> | delete-user <email> [--yes] | restore <file>'
  }
}

const DAY = 86_400_000
const minute = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`

/**
 * 백업 파일로 되돌린다. 앱 서버를 끈 채로(저장소를 연 사람이 없을 때) 부른다 — docs/operations.md 「백업」.
 * 백업이 멀쩡한 ReelMotion 저장소인지 먼저 보고, 지금 저장소(와 -wal·-shm)는 이름을 바꿔 옆에 둔 뒤 백업을 복사해 넣는다.
 * 복사는 앱 사용자(node)로 하므로 되살린 파일을 앱이 그대로 쓸 수 있다. 그런 다음(2026-12-03 보안 점검):
 *  - 이 백업을 만든 뒤에 탈퇴한 계정과 지운 작업을 다시 지운다(지운 것의 목록 — tombstones.ts). 목록 파일이 있는데 읽을 수 없으면
 *    아무것도 바꾸지 않고 멈춘다 — 탈퇴한 사람의 정보가 되살아난 채로 서비스가 열리면 안 된다.
 *  - 로그인을 모두 푼다. 백업에는 그 뒤에 로그아웃한(다른 기기에서 끊은) 로그인도 살아 있기 때문이다.
 * 옆에 둔 옛 저장소는 ASIDE_DAYS 일 뒤 앱 서버가 지운다(backup.ts 의 pruneAside) — 그 안에는 되돌리기 전의 모든 정보가 있다.
 */
export function restoreDatabase(dataDir: string, file: string | undefined, now: number): string {
  if (!file) return 'usage: restore <backup file>'
  if (!existsSync(file)) return `no such file: ${file}`
  let newest = 0
  try {
    const backup = new DatabaseSync(file, { readOnly: true })
    try {
      const integrity = backup.prepare('PRAGMA integrity_check').get() as { integrity_check: string }
      if (integrity.integrity_check !== 'ok') return `damaged backup: ${file}`
      const users = backup.prepare("select count(*) as n from sqlite_master where type = 'table' and name = 'users'").get() as { n: number }
      if (users.n !== 1) return `not a ReelMotion backup: ${file}`
      // 이 백업에 든 가장 늦은 때(가입·로그인·작업 저장): 백업은 적어도 이때보다 뒤에 만들었다.
      const last = backup
        .prepare('select max((select coalesce(max(created_at), 0) from users), (select coalesce(max(created_at), 0) from sessions), (select coalesce(max(updated_at), 0) from projects)) as at')
        .get() as { at: number }
      newest = last.at
    } finally {
      backup.close()
    }
  } catch {
    return `cannot use ${file}: not a database`
  }
  const listFile = join(dataDir, TOMBSTONE_FILE)
  let deleted: Tombstones | null = null
  if (existsSync(listFile)) {
    try {
      deleted = openTombstones(listFile, now)
    } catch {
      return `cannot read the list of deleted accounts (${listFile}): nothing was changed. To restore without the list, remove that file and run this again — accounts and projects deleted after this backup will then be back`
    }
  }
  try {
    const target = join(dataDir, 'reelmotion.db')
    const aside = `${target}.before-restore-${new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15)}`
    // 지금 저장소와 그 기록(-wal·-shm)을 같은 이름으로 함께 옮겨야 옮긴 쪽도 온전히 열린다.
    let moved = false
    for (const suffix of ['', '-wal', '-shm']) {
      if (!existsSync(target + suffix)) continue
      renameSync(target + suffix, aside + suffix)
      moved = true
    }
    copyFileSync(file, target)
    const db = openDb(target)
    let again: { accounts: number; projects: number } | null = null
    try {
      if (deleted) again = deleted.apply(db)
      db.exec('delete from sessions; delete from oauth_states')
      settle(db)
    } finally {
      db.close()
    }
    const lines = [`restored from ${file} (${moved ? `previous database kept for ${ASIDE_DAYS} days as ${aside}` : 'there was no database here before'})`]
    lines.push(
      again
        ? `removed again: ${again.accounts} accounts and ${again.projects} projects deleted after this backup`
        : `no list of deleted accounts here (${TOMBSTONE_FILE}): accounts and projects deleted after this backup are back`,
    )
    // 목록이 아는 것은 적기 시작한 때부터, 그리고 TOMBSTONE_DAYS 일 전까지다. 백업이 그보다 앞의 것일 수 있으면 알린다
    // (백업에 든 가장 늦은 때로 어림한다 — 그 뒤로 조용했다면 헛경보일 수 있다). 30일 넘은 백업은 방침대로면 이미 지웠어야 하는 파일이다.
    const covered = deleted ? Math.max(deleted.since(), now - TOMBSTONE_DAYS * DAY) : 0
    if (deleted && newest > 0 && newest < covered)
      lines.push(
        `warning: this backup may be older than the list of deleted accounts (newest record in the backup: ${minute(newest)}, the list knows deletions since ${minute(covered)}). Accounts and projects deleted in between are back`,
      )
    lines.push('everyone has to log in again')
    return lines.join('\n')
  } finally {
    deleted?.close()
  }
}
