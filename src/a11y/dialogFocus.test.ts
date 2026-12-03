// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { dialogOpen, nextStop, tabStops } from './dialogFocus'

afterEach(() => {
  document.body.innerHTML = ''
})

function dialog(html: string): HTMLElement {
  document.body.innerHTML = `<button id="outside">밖</button><div id="d" role="dialog" aria-modal="true" tabindex="-1">${html}</div>`
  return document.getElementById('d')!
}

describe('창 안에서 도는 Tab', () => {
  it('닿는 것: 단추·링크·입력 칸·영상 조작 — 꺼진 것·감춘 것·tabindex=-1 은 빼고', () => {
    const root = dialog('<button id="a">a</button><button disabled>x</button><a href="/x" id="b">b</a><a id="nohref">no</a><input id="c" /><input type="hidden" /><input type="file" hidden /><div hidden><button>h</button></div><span tabindex="-1">s</span><video controls id="v"></video>')
    expect(tabStops(root).map((element) => element.id)).toEqual(['a', 'b', 'c', 'v'])
  })

  it('끝에서 Tab 은 처음으로, 처음(또는 창 자체)에서 Shift+Tab 은 끝으로, 가운데는 브라우저에 맡긴다', () => {
    const root = dialog('<button id="a">a</button><button id="b">b</button><button id="c">c</button>')
    const at = (id: string) => document.getElementById(id)
    expect(nextStop(root, at('c'), false)?.id).toBe('a')
    expect(nextStop(root, at('a'), true)?.id).toBe('c')
    expect(nextStop(root, root, true)?.id).toBe('c')
    expect(nextStop(root, at('b'), false)).toBeNull()
    expect(nextStop(root, at('b'), true)).toBeNull()
    // 창 자체에서 Tab 은 브라우저가 첫 단추로 보낸다
    expect(nextStop(root, root, false)).toBeNull()
  })

  it('초점이 창 밖에 있으면 창 안으로 데려온다, 닿을 것이 없으면 창 자체에', () => {
    const root = dialog('<button id="a">a</button><button id="b">b</button>')
    expect(nextStop(root, document.getElementById('outside'), false)?.id).toBe('a')
    expect(nextStop(root, document.getElementById('outside'), true)?.id).toBe('b')
    expect(nextStop(root, null, false)?.id).toBe('a')
    const empty = dialog('<p>글만</p>')
    expect(nextStop(empty, empty, false)).toBe(empty)
  })

  it('창이 떠 있는지', () => {
    expect(dialogOpen()).toBe(false)
    dialog('')
    expect(dialogOpen()).toBe(true)
  })
})
