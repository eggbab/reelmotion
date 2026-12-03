import { BUSINESS } from '../../src/site/business'
import type { AppConfig } from './app'
import { CONTACT_PER_VISITOR } from './inbox'
import { SIGNUP_PER_DAY, SIGNUP_PER_VISITOR } from './signup'
import type { GoogleConfig } from './google'

/**
 * 앱 서버 설정(환경 변수). 비밀값(GOOGLE_CLIENT_SECRET)은 저장소·로그에 남기지 않는다 — deploy/.env(git 에 넣지 않음)로만 준다.
 * | 이름 | 기본 | 뜻 |
 * | APP_HOST / APP_PORT | 0.0.0.0 / 8787 | 듣는 곳 |
 * | DATA_DIR | ./data | SQLite 파일(reelmotion.db)을 두는 폴더 |
 * | SITE_ORIGIN | (없음) | https://도메인. 구글 로그인 돌아오는 주소와 다른 사이트 요청 막기에 쓴다 |
 * | GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET | (없음) | 둘 다 있고 SITE_ORIGIN 이 있으면 구글 로그인을 켠다 |
 * | COOKIE_SECURE | SITE_ORIGIN 이 https 면 1 | 로그인 쿠키에 Secure |
 * | AUTH_DEV | 0 | 1 이면 개발·시험용 가짜 로그인(메일만 적으면 그 사람으로 로그인된다). 운영에서 켜지 않는다 — https 주소나 구글 비밀값과 함께 켜면 서버가 뜨지 않는다 |
 * | ENFORCE_PLANS | 0 | 1 이면 요금제 한도(길이·횟수·워터마크)를 지킨다. 결제를 붙이는 날 켠다 |
 * | ASSIST_URL | (없음) | 말로 고치기 AI(llama.cpp 서버) 주소, 예: http://assist:8080. 없으면 대화창이 「지금은 쓸 수 없어요」 |
 * | BACKUP_DAYS | 7 | 자동 백업(DATA_DIR/backups, 하루 하나)을 며칠 남길지. 0 이면 끔. 개인정보처리방침에 「백업은 30일이 지나면 지운다」고 적어 30을 넘지 못한다 |
 * | ALERT_EMAIL | 문의 메일(business.ts) | 장애 알림을 받는 곳(사용자 지시 2026-11-15: vmelabs@outlook.com) |
 * | SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM | (없음) / 587 | 알림을 보내는 메일 계정. 없으면 알림은 앱 기록에만. 비밀번호는 deploy/.env 에만 |
 * | WEB_URL / ASR_URL | (없음) | 장애 확인에서 볼 웹·받아쓰기 서버 주소(compose.yml 이 넣는다) |
 * | DISK_MIN_GB | 2 | 저장 공간이 이보다 적으면 알린다 |
 * | WATCH_SECONDS | 300 | 장애 확인 간격(초, 10 이상). 세 번 잇달아 문제면 알린다 |
 * | ADMIN_EMAILS | 문의 메일(business.ts) | 관리자 화면(/admin)을 쓸 수 있는 로그인 메일, 쉼표로 여럿 |
 * | CONNECTOR | 1 | 0 이면 Claude·ChatGPT 커넥터(/mcp)를 끈다 — 남용될 때 쓰는 스위치. 이미 만든 링크는 기한(7일)까지 열린다 |
 * | CONTACT_LIMIT | 5 | 문의하기: 한 곳(IP)에서 10분에 받는 수(1~1000). 화면 시험만 늘린다(e2e/compose.test.yml) |
 * | SIGNUP_PER_DAY | 1000 | 가입 남용 막기: 모두 합쳐 24시간에 만들 수 있는 새 계정 수(1~1000000). 닿으면 새 가입을 닫고 운영자에게 알린다 — 사람이 몰린 것이면 올린다 |
 * | SIGNUP_LIMIT | 10 | 가입 남용 막기: 한 곳(IP)에서 24시간에 만들 수 있는 새 계정 수(1~100000). 화면 시험만 늘린다 |
 */
export type SmtpConfig = { host: string; port: number; user: string | null; pass: string | null; from: string }
export type ServerConfig = AppConfig & {
  host: string
  port: number
  dataDir: string
  google: GoogleConfig | null
  assistUrl: string | null
  backupDays: number
  alertEmail: string | null
  smtp: SmtpConfig | null
  webUrl: string | null
  asrUrl: string | null
  diskMinBytes: number
  watchMs: number
  adminEmails: string[]
}

export const MAX_BACKUP_DAYS = 30

export function readConfig(env: Record<string, string | undefined>): ServerConfig {
  const siteOrigin = env.SITE_ORIGIN?.trim().replace(/\/+$/, '') || null
  if (siteOrigin && !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(siteOrigin)) throw new Error(`SITE_ORIGIN 은 https://example.com 꼴이어야 합니다: ${siteOrigin}`)
  const clientId = env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim()
  const google = clientId && clientSecret && siteOrigin ? { clientId, clientSecret, redirectUri: `${siteOrigin}/api/auth/google/callback` } : null
  const flag = (value: string | undefined, fallback: boolean) => (value === undefined || value === '' ? fallback : value === '1' || value.toLowerCase() === 'true')
  // 가짜 로그인은 메일만 적으면 누구로든 로그인된다. 운영 설정(https 주소·구글 비밀값)과 함께 켜져 있으면 실수이므로 서버를 띄우지 않는다
  // (화면 시험용 설정 e2e/compose.test.yml 을 운영에 겹쳐 띄운 경우 — 2026-12-03 보안 점검).
  const devLogin = flag(env.AUTH_DEV, false)
  if (devLogin && (siteOrigin?.startsWith('https://') || clientSecret)) {
    throw new Error('AUTH_DEV(시험용 가짜 로그인)는 운영 설정과 함께 켤 수 없습니다: https 주소(SITE_ORIGIN)나 구글 비밀값(GOOGLE_CLIENT_SECRET)이 있습니다. AUTH_DEV 를 지우세요 — e2e/compose.test.yml 은 시험에서만 씁니다.')
  }
  const backupDays = env.BACKUP_DAYS === undefined || env.BACKUP_DAYS.trim() === '' ? 7 : Number(env.BACKUP_DAYS)
  if (!Number.isInteger(backupDays) || backupDays < 0 || backupDays > MAX_BACKUP_DAYS) throw new Error(`BACKUP_DAYS 는 0~${MAX_BACKUP_DAYS} 사이의 정수여야 합니다: ${env.BACKUP_DAYS}`)
  const text = (value: string | undefined) => value?.trim() || null
  const smtpHost = text(env.SMTP_HOST)
  let smtp: SmtpConfig | null = null
  if (smtpHost) {
    const user = text(env.SMTP_USER)
    const from = text(env.SMTP_FROM) ?? user
    if (!from) throw new Error('SMTP_HOST 를 쓰려면 SMTP_FROM(보내는 주소)이나 SMTP_USER 가 있어야 합니다')
    smtp = { host: smtpHost, port: Number(env.SMTP_PORT || 587), user, pass: env.SMTP_PASS ?? null, from }
  }
  const diskMinGb = Number(env.DISK_MIN_GB || 2)
  const watchSeconds = Number(env.WATCH_SECONDS || 300)
  const contactLimit = Number(env.CONTACT_LIMIT || CONTACT_PER_VISITOR)
  if (!Number.isInteger(contactLimit) || contactLimit < 1 || contactLimit > 1000) throw new Error(`CONTACT_LIMIT 는 1~1000 사이의 정수여야 합니다: ${env.CONTACT_LIMIT}`)
  const whole = (name: string, fallback: number, max: number) => {
    const value = Number(env[name] || fallback)
    if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${name} 는 1~${max} 사이의 정수여야 합니다: ${env[name]}`)
    return value
  }
  const signupPerDay = whole('SIGNUP_PER_DAY', SIGNUP_PER_DAY, 1_000_000)
  const signupPerVisitor = whole('SIGNUP_LIMIT', SIGNUP_PER_VISITOR, 100_000)
  return {
    host: env.APP_HOST || '0.0.0.0',
    port: Number(env.APP_PORT || 8787),
    dataDir: env.DATA_DIR || './data',
    siteOrigin,
    google,
    secureCookies: flag(env.COOKIE_SECURE, siteOrigin?.startsWith('https://') ?? false),
    devLogin,
    assistUrl: env.ASSIST_URL?.trim() || null,
    enforcePlans: flag(env.ENFORCE_PLANS, false),
    connector: flag(env.CONNECTOR, true),
    contactLimit,
    signupPerDay,
    signupPerVisitor,
    backupDays,
    alertEmail: text(env.ALERT_EMAIL) ?? BUSINESS.contactEmail,
    smtp,
    webUrl: text(env.WEB_URL),
    asrUrl: text(env.ASR_URL),
    diskMinBytes: Number.isFinite(diskMinGb) && diskMinGb >= 0 ? diskMinGb * 1e9 : 2e9,
    watchMs: Number.isFinite(watchSeconds) ? Math.max(10, watchSeconds) * 1000 : 300_000,
    adminEmails: text(env.ADMIN_EMAILS)
      ? env.ADMIN_EMAILS!.split(',').map((email) => email.trim().toLowerCase()).filter(Boolean)
      : BUSINESS.contactEmail
        ? [BUSINESS.contactEmail.toLowerCase()]
        : [],
  }
}
