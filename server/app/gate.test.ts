import { describe, expect, it } from 'vitest'
import { SHARED_FACTOR } from './assist'
import { createGate } from './gate'

describe('한꺼번에 처리 중인 요청 수 묶기', () => {
  it('한 열쇠가 열어 둘 수 있는 수까지만 — 하나가 끝나면 다시 들어온다', () => {
    const gate = createGate(2, 100)
    const first = gate.enter('a')
    const second = gate.enter('a')
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(gate.enter('a')).toBeNull()
    // 다른 열쇠는 따로 센다
    expect(gate.enter('b')).not.toBeNull()
    first!()
    expect(gate.enter('a')).not.toBeNull()
    expect(gate.size).toBe(3)
  })

  it('모두 합친 수도 묶는다', () => {
    const gate = createGate(5, 3)
    const leave = ['a', 'b', 'c'].map((key) => gate.enter(key))
    expect(leave.every(Boolean)).toBe(true)
    expect(gate.enter('d')).toBeNull()
    leave[0]!()
    expect(gate.enter('d')).not.toBeNull()
  })

  it('끝났다는 알림이 여러 번 와도 한 번만 센다 · 끝난 열쇠는 잊는다', () => {
    const gate = createGate(1, 10)
    const leave = gate.enter('a')!
    leave()
    leave()
    leave()
    expect(gate.size).toBe(0)
    expect(gate.keys).toBe(0)
    const again = gate.enter('a')
    expect(again).not.toBeNull()
    expect(gate.enter('a')).toBeNull()
  })

  it('방문자 주소를 모르면(null) 한 묶음으로 세고, 한 사람 몫의 여러 배까지', () => {
    const gate = createGate(2, 1000)
    for (let index = 0; index < 2 * SHARED_FACTOR; index++) expect(gate.enter(null)).not.toBeNull()
    expect(gate.enter(null)).toBeNull()
    expect(gate.enter('a')).not.toBeNull()
  })
})
