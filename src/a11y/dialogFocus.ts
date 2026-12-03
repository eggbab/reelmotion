import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

/**
 * 창(role="dialog")의 초점 — 키보드와 화면 낭독기로 쓰는 사람을 위해:
 * 열리면 초점을 창으로 옮기고(제목부터 읽는다), Tab 이 창 밖으로 나가지 않게 돌리고, Esc 로 닫고, 닫히면 열기 전에 있던 곳으로 돌려보낸다.
 * 2026-12-03 전에는 창이 떠도 초점이 뒤의 화면에 남아, 키보드로는 창에 닿기 어렵고 낭독기는 창이 뜬 줄 몰랐다.
 */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])'

/** 창 안에서 Tab 으로 닿는 것(감춘 것은 빼고) */
export function tabStops(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => !element.hidden && element.closest('[hidden], [inert]') === null)
}

/** Tab 을 눌렀을 때 초점이 갈 곳(창 안에서 돈다). 브라우저에 맡겨도 되면 null */
export function nextStop(root: HTMLElement, active: Element | null, backwards: boolean): HTMLElement | null {
  const stops = tabStops(root)
  if (stops.length === 0) return root
  const first = stops[0]
  const last = stops[stops.length - 1]
  if (!active || !root.contains(active)) return backwards ? last : first
  if (backwards && (active === first || active === root)) return last
  if (!backwards && active === last) return first
  return null
}

/** onClose 가 null 이면 Esc 로 닫지 않는다(내보내는 중처럼 실수로 닫으면 안 될 때) */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, onClose: (() => void) | null): void {
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // 창 자체에 둔다(tabIndex=-1) — 첫 단추가 「닫기」라 거기에 두면 Enter 한 번에 닫힌다
    dialog.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!close.current) return
        event.preventDefault()
        event.stopPropagation()
        close.current()
        return
      }
      if (event.key !== 'Tab') return
      const target = nextStop(dialog, document.activeElement, event.shiftKey)
      if (!target) return
      event.preventDefault()
      target.focus()
    }
    // 잡는 단계에서 듣는다 — 편집기의 단축키보다 먼저
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [ref])
}

/** 창이 떠 있는 동안에는 뒤 화면의 단축키(재생·지우기·되돌리기)가 듣지 않게 — 편집기의 키 처리가 묻는다 */
export const dialogOpen = () => document.querySelector('[role="dialog"][aria-modal="true"]') !== null
