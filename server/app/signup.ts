import { createRateLimiter } from './assist'
import type { Db } from './db'

/**
 * 가입 남용 막기: **새 계정 만들기만** 센다(이미 있는 계정의 로그인은 세지 않는다). 가입은 구글 계정으로만 되므로 구글의 가입 심사가
 * 첫 번째 문이고, 여기서는 자동 프로그램이 계정을 쏟아붓는 것을 막는다.
 * - 한 곳(IP)에서 24시간에 SIGNUP_PER_VISITOR 개까지. 학교·회사·통신사처럼 여러 사람이 한 주소를 쓰는 곳이 있어 넉넉히 둔다.
 *   방문자 주소를 모르면(null — visitor.ts) 모두를 한 묶음으로 센다(한 곳 몫의 SHARED_FACTOR 배).
 *   IP 는 서버 메모리에만 24시간까지 두고 저장하지 않는다(개인정보처리방침 「보유 기간」 — 바꾸면 방침도).
 * - 모두 합쳐 24시간에 SIGNUP_PER_DAY 개까지(계정 저장소에서 센다). 넘으면 새 가입을 닫고 운영자에게 한 번 알린다.
 *   사람이 정말 몰린 것이면 deploy/.env 의 SIGNUP_PER_DAY 를 올린다(docs/operations.md 「가입 남용 막기」).
 * 계정 하나가 쓰는 자리(작업 500개·합쳐 100MB — app.ts)와 함께, 계정을 많이 만들어 저장 공간을 채우는 것도 묶어 둔다.
 */
export const SIGNUP_PER_VISITOR = 10
export const SIGNUP_PER_DAY = 1000
export const SIGNUP_WINDOW = 24 * 60 * 60 * 1000

export type SignupVerdict = 'ok' | 'visitor' | 'day'

export function createSignupGate(options: { db: Db; now: () => number; perVisitor?: number; perDay?: number; onPaused?: (last24h: number) => void }) {
  const perVisitor = options.perVisitor ?? SIGNUP_PER_VISITOR
  const perDay = options.perDay ?? SIGNUP_PER_DAY
  const limiter = createRateLimiter(perVisitor, SIGNUP_WINDOW, options.now)
  let alertedAt = -Infinity
  const last24h = () => (options.db.prepare('select count(*) as n from users where created_at > ?').get(options.now() - SIGNUP_WINDOW) as { n: number }).n
  return {
    perDay,
    last24h,
    paused: () => last24h() >= perDay,
    /** 새 계정을 만들어도 되는지. 'ok' 면 이 곳(IP)의 횟수에 하나를 더한다 — 막힌 시도는 세지 않는다 */
    allow(visitor: string | null): SignupVerdict {
      const count = last24h()
      if (count >= perDay) {
        // 닫힌 동안 알림은 24시간에 한 번
        if (options.now() - alertedAt >= SIGNUP_WINDOW) {
          alertedAt = options.now()
          options.onPaused?.(count)
        }
        return 'day'
      }
      return limiter.hit(visitor) ? 'ok' : 'visitor'
    },
  }
}

/** 운영자에게 가는 알림. 가입한 사람의 정보는 넣지 않는다(숫자만) */
export function signupPausedMail(last24h: number, perDay: number): { subject: string; text: string } {
  return {
    subject: '[ReelMotion] 새 가입을 잠시 닫았어요',
    text: [
      `지난 24시간에 ${last24h}명이 가입해 한도(${perDay}명)에 닿았어요. 새 계정 만들기만 닫혔고, 이미 가입한 사람의 로그인과 편집기는 그대로 돼요.`,
      '',
      '관리자 화면의 「사람」 칸에서 최근 가입을 보세요.',
      '- 사람이 정말 몰린 것이면: deploy/.env 의 SIGNUP_PER_DAY 를 올리고 앱을 다시 띄우세요(docker compose up -d app).',
      '- 자동 프로그램으로 보이면: 그대로 두면 24시간이 지나며 저절로 다시 열려요.',
    ].join('\n'),
  }
}
