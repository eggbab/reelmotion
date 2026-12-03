import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'

/**
 * 쪽을 옮겼을 때 화면 낭독기에 새 쪽의 제목을 알리고, 초점을 문서 맨 위로 돌려 Tab 이 처음(「본문으로 건너뛰기」)부터 시작하게 한다.
 * 이 사이트는 쪽을 옮겨도 문서를 새로 받지 않아서, 그대로 두면 낭독기는 쪽이 바뀐 줄 모르고 초점은 사라진 링크에 남는다.
 * 처음 열 때는 하지 않는다(브라우저가 한다). 구역으로만 가는 이동(#pricing)도 하지 않는다.
 * 문서의 맨 앞에 그려야 한다 — 초점을 여기로 옮긴 뒤의 Tab 이 머리줄로 이어지게.
 */
export function RouteAnnouncer() {
  const { pathname } = useLocation()
  const [text, setText] = useState('')
  const ref = useRef<HTMLParagraphElement>(null)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    ref.current?.focus({ preventScroll: true })
    // 새 쪽이 제목을 바꾸면 그것을 읽는다(따로 받는 쪽은 조금 늦게 바뀐다). 1초 안에 바뀌지 않으면 지금 제목을.
    const before = document.title
    let done = false
    const announce = () => {
      if (done) return
      done = true
      watcher.disconnect()
      window.clearTimeout(timer)
      setText(document.title)
    }
    const watcher = new MutationObserver(() => {
      if (document.title !== before) announce()
    })
    watcher.observe(document.head, { subtree: true, childList: true, characterData: true })
    const timer = window.setTimeout(announce, 1000)
    return () => {
      done = true
      watcher.disconnect()
      window.clearTimeout(timer)
    }
  }, [pathname])
  return (
    <p ref={ref} tabIndex={-1} className="sr-only" role="status" aria-live="polite" data-testid="route-announcer">
      {text}
    </p>
  )
}
