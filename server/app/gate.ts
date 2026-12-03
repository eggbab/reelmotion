import { SHARED_FACTOR } from './assist'

/**
 * 한꺼번에 처리 중인 요청 수를 묶는다(2026-12-03 보안 점검).
 * 요청을 보내는 쪽이 본문을 일부러 천천히 보내거나 응답을 천천히 읽으면, 다 끝날 때까지 서버가 그 글을 메모리에 들고 있다.
 * 요청 수 한도(createRateLimiter)는 「10분에 몇 번」만 세므로, 끝나지 않은 요청을 수백 개 열어 두는 것은 막지 못한다.
 * 그래서 열쇠(방문자 주소·계정)마다 열어 둘 수 있는 수와 모두 합친 수를 정해 두고, 넘으면 받지 않는다(503 busy).
 * 열쇠는 요청이 끝나면 바로 잊는다(방문자 주소를 요청을 처리하는 동안만 메모리에 둔다 — 저장·기록하지 않는다).
 * 열쇠가 null(방문자 주소를 모름 — visitor.ts)이면 모두를 한 묶음으로 세고, 그 묶음은 한 사람 몫의 SHARED_FACTOR 배까지.
 */
export function createGate(perKey: number, total: number) {
  const open = new Map<string, number>()
  let all = 0
  return {
    /** 들어올 수 있으면 「끝났다」고 알릴 함수를 돌려준다(여러 번 불러도 한 번만 센다). 자리가 없으면 null. */
    enter(key: string | null): (() => void) | null {
      const name = key ?? '\u0000shared'
      const cap = key === null ? perKey * SHARED_FACTOR : perKey
      const count = open.get(name) ?? 0
      if (all >= total || count >= cap) return null
      open.set(name, count + 1)
      all += 1
      let left = false
      return () => {
        if (left) return
        left = true
        all -= 1
        const rest = (open.get(name) ?? 1) - 1
        if (rest <= 0) open.delete(name)
        else open.set(name, rest)
      }
    },
    /** 지금 열려 있는 요청 수 */
    get size() {
      return all
    },
    /** 기억하고 있는 열쇠 수(끝난 열쇠는 남지 않는다) */
    get keys() {
      return open.size
    },
  }
}
