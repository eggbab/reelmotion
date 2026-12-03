import { createHash, randomBytes } from 'node:crypto'
import type { Db, UserRow } from './db'

/**
 * 로그인 유지: 30일, 하루에 한 번 늘린다(쓰는 동안 이어진다). 처음 로그인한 때부터 180일이 지나면 쓰고 있어도 끝난다 — 다시 로그인한다.
 * 쿠키에는 무작위 토큰, 저장소에는 그 해시만 둔다(저장소가 새어도 쿠키를 만들 수 없게).
 * 쿠키 이름: https 에서는 `__Host-` 를 붙인다 — 브라우저가 이 이름의 쿠키는 그 주소(호스트) 자신이 Secure·Path=/ 로 만든 것만 받으므로,
 * 같은 도메인의 다른 하위 주소에 있는 쪽이 우리 쿠키를 심지 못한다(2026-12-03 보안 점검).
 */
export const sessionCookie = (secure: boolean) => (secure ? '__Host-rm_session' : 'rm_session')
/** 구글 로그인을 시작한 브라우저를 알아보는 쿠키(10분 — app.ts 의 로그인 주소) */
export const loginCookie = (secure: boolean) => (secure ? '__Host-rm_login' : 'rm_login')
export const SESSION_DAYS = 30
export const MAX_SESSION_DAYS = 180
/** 로그인 요청(oauth_states)은 10분 안에 끝내야 한다. 표에는 이만큼까지만 둔다(넘으면 가장 오래된 것부터 지운다). */
export const LOGIN_WINDOW = 10 * 60 * 1000
export const MAX_LOGIN_STATES = 2_000
const DAY = 24 * 60 * 60 * 1000

export const newToken = () => randomBytes(32).toString('base64url')
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export function createSession(db: Db, userId: string, now: number): string {
  const token = newToken()
  db.prepare('insert into sessions (token_hash, user_id, created_at, expires_at) values (?, ?, ?, ?)').run(hashToken(token), userId, now, now + SESSION_DAYS * DAY)
  return token
}

/** 토큰의 사용자. 끝났으면 지우고 null. 남은 기간이 29일보다 짧으면 30일로 늘린다(하루에 한 번만 쓴다) — 처음 로그인한 때부터 180일까지만. */
export function sessionUser(db: Db, token: string, now: number): UserRow | null {
  const hash = hashToken(token)
  const row = db.prepare('select user_id, created_at, expires_at from sessions where token_hash = ?').get(hash) as { user_id: string; created_at: number; expires_at: number } | undefined
  if (!row) return null
  const hardEnd = row.created_at + MAX_SESSION_DAYS * DAY
  if (row.expires_at <= now || hardEnd <= now) {
    db.prepare('delete from sessions where token_hash = ?').run(hash)
    return null
  }
  const extended = Math.min(now + SESSION_DAYS * DAY, hardEnd)
  if (row.expires_at - now < (SESSION_DAYS - 1) * DAY && extended > row.expires_at) db.prepare('update sessions set expires_at = ? where token_hash = ?').run(extended, hash)
  return (db.prepare('select * from users where id = ?').get(row.user_id) as UserRow | undefined) ?? null
}

export function deleteSession(db: Db, token: string) {
  db.prepare('delete from sessions where token_hash = ?').run(hashToken(token))
}

/** 끝난 세션과 10분 넘은 로그인 요청을 치운다(서버가 뜰 때와 한 시간마다). */
export function sweep(db: Db, now: number) {
  db.prepare('delete from sessions where expires_at <= ? or created_at <= ?').run(now, now - MAX_SESSION_DAYS * DAY)
  sweepLoginStates(db, now)
}

/**
 * 10분 넘은 로그인 요청을 지우고, 그래도 많으면 가장 오래된 것부터 지운다(로그인 주소를 누가 마구 불러도 표가 끝없이 늘지 않게).
 * 로그인을 시작할 때마다 부른다 — 표가 작아서(MAX_LOGIN_STATES) 금방 끝난다.
 */
export function sweepLoginStates(db: Db, now: number) {
  db.prepare('delete from oauth_states where created_at <= ?').run(now - LOGIN_WINDOW)
  db.prepare('delete from oauth_states where state in (select state from oauth_states order by created_at desc, rowid desc limit -1 offset ?)').run(MAX_LOGIN_STATES)
}
