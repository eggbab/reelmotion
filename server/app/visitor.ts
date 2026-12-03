import { isIPv4, isIPv6 } from 'node:net'

/**
 * 방문자를 가르는 열쇠: 웹 서버(deploy/Caddyfile)가 계산해 `X-Real-IP` 로 넘겨준 주소에서 만든다.
 * 남용 막기(방문자별 한도)에만 쓰고 저장·기록하지 않는다.
 *
 * 방문자가 보낸 `X-Forwarded-For` 는 보지 않는다 — 그 값은 방문자가 마음대로 적을 수 있어서, 그대로 믿으면 요청마다 다른 주소를 적어
 * 방문자별 한도(문의·가입·말로 고치기·커넥터)를 모두 피할 수 있다(2026-12-03 보안 점검). 웹 서버가 앞단(home-edge)이 붙인 값만 골라
 * `X-Real-IP` 를 새로 적는다(방문자가 보낸 `X-Real-IP` 는 덮어쓴다).
 *
 * - IPv4 는 주소 그대로.
 * - IPv6 는 앞 64비트(통신사가 한 집·한 기기에 주는 묶음)까지만 본다. 한 사람이 그 안의 주소를 수없이 바꿔 쓸 수 있어서,
 *   주소 전체로 세면 한도가 없는 것과 같다.
 * - 진짜 방문자 주소가 아니면(사설·내 컴퓨터 주소, 없음, 주소가 아닌 글) null: 앞단이 방문자 주소를 넘겨주지 않고 있다는 뜻이다
 *   (예: 앞단이 도커 안에서 돌아 모든 방문자가 172.18.0.1 로 보일 때). 그때 한도는 모든 방문자를 한 묶음으로 센다
 *   (createRateLimiter 의 SHARED_FACTOR — 한 사람 몫의 여러 배). 관리자 화면이 「방문자 주소가 넘어오지 않는다」고 알린다
 *   (docs/operations.md 「방문자 주소 확인」).
 */
export function visitorKey(value: string | undefined | null): string | null {
  const text = value?.trim().toLowerCase() ?? ''
  if (text === '' || text.length > 45) return null
  if (isIPv4(text)) return localV4(text) ? null : text
  if (!isIPv6(text) || text.includes('%')) return null
  const groups = expandV6(text)
  if (!groups) return null
  // IPv4 를 IPv6 꼴로 적은 것(::ffff:203.0.113.9)은 IPv4 로 본다
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const v4 = `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`
    return localV4(v4) ? null : v4
  }
  // 내 컴퓨터(::1)·없음(::)·사설(fc00::/7)·같은 선 안(fe80::/10)
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] <= 1) return null
  if ((groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfe80) return null
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`
}

function localV4(text: string): boolean {
  const [a, b] = text.split('.').map(Number)
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
}

/** IPv6 주소를 16비트 여덟 묶음으로 편다(`::` 와 끝의 IPv4 꼴 포함). 꼴이 맞는지는 부르는 쪽이 isIPv6 로 먼저 본다. */
function expandV6(text: string): number[] | null {
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parse = (part: string): number[] | null => {
    if (part === '') return []
    const out: number[] = []
    for (const piece of part.split(':')) {
      if (piece.includes('.')) {
        if (!isIPv4(piece)) return null
        const [a, b, c, d] = piece.split('.').map(Number)
        out.push((a << 8) | b, (c << 8) | d)
      } else {
        const value = Number.parseInt(piece, 16)
        if (!/^[0-9a-f]{1,4}$/.test(piece) || Number.isNaN(value)) return null
        out.push(value)
      }
    }
    return out
  }
  const head = parse(halves[0])
  const tail = halves.length === 2 ? parse(halves[1]) : []
  if (!head || !tail) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const missing = 8 - head.length - tail.length
  return missing < 1 ? null : [...head, ...new Array<number>(missing).fill(0), ...tail]
}

/**
 * 방문자 주소가 넘어오는지 세는 작은 기록(관리자 화면의 경고용). 하루마다 새로 센다. 주소 자체는 두지 않는다.
 * 웹 서버를 거친 요청(`X-Real-IP` 가 있는 요청)만 센다 — 서버 안에서 부르는 상태 확인은 세지 않는다.
 */
export function createVisitorWatch(now: () => number) {
  const DAY = 24 * 60 * 60 * 1000
  let since = now()
  let real = 0
  let missing = 0
  return {
    note(header: string | undefined | null) {
      if (header === undefined || header === null) return
      if (now() - since > DAY) {
        since = now()
        real = 0
        missing = 0
      }
      if (visitorKey(header)) real += 1
      else missing += 1
    },
    /** ok: 진짜 주소가 온다 · missing: 요청은 오는데 진짜 주소가 하나도 없다 · unknown: 아직 모른다(요청이 적다) */
    state(): 'ok' | 'missing' | 'unknown' {
      if (real > 0) return 'ok'
      return missing >= 20 ? 'missing' : 'unknown'
    },
  }
}
