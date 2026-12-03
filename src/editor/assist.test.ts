import { describe, expect, it } from 'vitest'
import type { Graphic } from '../motion/types'
import { applyOps, compactGraphics, parseAssistState, sameDoc, validateOps } from './assist'
import type { AssistState } from './assist'

const graphics: Graphic[] = [
  { id: 'g1', kind: 'title', start: 0.2, end: 3, text: 'Three habits' },
  { id: 'g2', kind: 'lowerThird', start: 0.5, end: 4, name: 'Mina Park', role: 'Researcher' },
  { id: 'g3', kind: 'stat', start: 4, end: 7, value: 37, prefix: '', suffix: '%', decimals: 0, label: 'faster' },
  { id: 'g4', kind: 'list', start: 7, end: 10, title: 'Tips', items: ['No screens', 'Same time'], itemTimes: [7.4, 8.2] },
  { id: 'g5', kind: 'captions', start: 0, end: 10, words: [{ text: 'Hello', start: 0, end: 0.5 }] },
]
const state: AssistState = { duration: 12, theme: 'neon', script: 'Hello there, teh world', graphics: compactGraphics(graphics) }

describe('compactGraphics (AI 에게 보내는 요약)', () => {
  it('자막 낱말·항목 시각은 빼고, 시간은 0.1초로', () => {
    const compact = compactGraphics([{ ...graphics[0], start: 0.234 }, graphics[3], graphics[4]])
    expect(compact[0]).toEqual({ id: 'g1', kind: 'title', start: 0.2, end: 3, text: 'Three habits' })
    expect(compact[1]).not.toHaveProperty('itemTimes')
    expect(compact[2]).toEqual({ id: 'g5', kind: 'captions', start: 0, end: 10 })
  })
})

describe('validateOps (AI 가 준 고치기 검사)', () => {
  it('놓이는 쪽(side)은 왼쪽·오른쪽만, 쪽을 고르는 그래픽에만', () => {
    const ops = validateOps(
      {
        ops: [
          { op: 'update', id: 'g3', fields: { side: 'left' } },
          { op: 'update', id: 'g1', fields: { side: 'top' } },
          { op: 'update', id: 'g5', fields: { side: 'right' } },
        ],
      },
      state,
    )
    expect(ops).toEqual([{ op: 'update', id: 'g3', fields: { side: 'left' } }])
    const after = applyOps({ graphics, theme: 'neon', script: '', duration: 12 }, ops, () => 'x')
    expect(after.graphics.find((graphic) => graphic.id === 'g3')?.side).toBe('left')
    expect(compactGraphics([{ ...graphics[2], side: 'right' }])[0]).toMatchObject({ side: 'right' })
  })

  it('놓이는 높이(level)는 위·가운데·아래만(이름표는 위·아래만), 높이를 고르는 그래픽에만', () => {
    const quote: Graphic = { id: 'g6', kind: 'quote', start: 10, end: 12, text: 'Sleep first.', author: '' }
    const tall: AssistState = { ...state, portrait: true, graphics: compactGraphics([...graphics, quote]) }
    const ops = validateOps(
      {
        ops: [
          { op: 'update', id: 'g3', fields: { level: 'top' } },
          { op: 'update', id: 'g1', fields: { level: 'left' } },
          { op: 'update', id: 'g2', fields: { level: 'middle' } },
          { op: 'update', id: 'g2', fields: { level: 'top' } },
          { op: 'update', id: 'g6', fields: { level: 'bottom' } },
          { op: 'update', id: 'g5', fields: { level: 'top' } },
        ],
      },
      tall,
    )
    expect(ops).toEqual([
      { op: 'update', id: 'g3', fields: { level: 'top' } },
      { op: 'update', id: 'g2', fields: { level: 'top' } },
      { op: 'update', id: 'g6', fields: { level: 'bottom' } },
    ])
    const after = applyOps({ graphics: [...graphics, quote], theme: 'neon', script: '', duration: 12 }, ops, () => 'x')
    expect(after.graphics.find((graphic) => graphic.id === 'g3')?.level).toBe('top')
    expect(compactGraphics([{ ...graphics[2], level: 'bottom' }])[0]).toMatchObject({ level: 'bottom' })
  })

  it('영상 모양에 맞지 않는 자리는 버린다: 세로 영상의 쪽(side), 가로 영상의 높이(level)', () => {
    const both = { ops: [{ op: 'update', id: 'g3', fields: { side: 'left', level: 'top' } }] }
    expect(validateOps(both, { ...state, portrait: true })).toEqual([{ op: 'update', id: 'g3', fields: { level: 'top' } }])
    expect(validateOps(both, { ...state, portrait: false })).toEqual([{ op: 'update', id: 'g3', fields: { side: 'left' } }])
    // 영상 모양을 모르면(옛 편집기) 둘 다 받는다
    expect(validateOps(both, state)).toEqual([{ op: 'update', id: 'g3', fields: { side: 'left', level: 'top' } }])
    // 맞지 않는 자리만 고치려던 것은 통째로 버린다(「일부는 못 했어요」로 알린다)
    expect(validateOps({ ops: [{ op: 'update', id: 'g3', fields: { side: 'left' } }] }, { ...state, portrait: true })).toEqual([])
    // 새로 더할 때도 같다
    const added = validateOps({ ops: [{ op: 'add', kind: 'stat', start: 1, end: 3, fields: { value: 5, side: 'left', level: 'bottom' } }] }, { ...state, portrait: true })
    expect(added).toEqual([{ op: 'add', kind: 'stat', start: 1, end: 3, fields: { value: 5, level: 'bottom' } }])
  })

  it('작업 요약 검사(서버): 영상 모양(portrait)은 참·거짓만 남긴다', () => {
    const raw = { duration: 12, theme: 'neon', script: 'hi', graphics: [{ id: 'g3', kind: 'stat', start: 4, end: 7, value: 37, level: 'bottom', side: 'left' }] }
    expect(parseAssistState({ ...raw, portrait: true })).toMatchObject({ portrait: true, graphics: [{ id: 'g3', level: 'bottom' }] })
    expect(parseAssistState({ ...raw, portrait: true })!.graphics[0]).not.toHaveProperty('side')
    expect(parseAssistState({ ...raw, portrait: false })).toMatchObject({ portrait: false, graphics: [{ id: 'g3', side: 'left' }] })
    expect(parseAssistState({ ...raw, portrait: 'yes' })).not.toHaveProperty('portrait')
    expect(parseAssistState(raw)).toMatchObject({ graphics: [{ id: 'g3', side: 'left', level: 'bottom' }] })
  })

  it('바른 고치기는 남기고, 없는 그래픽·모르는 칸·틀린 값은 버린다', () => {
    const ops = validateOps(
      {
        ops: [
          { op: 'update', id: 'g1', fields: { text: 'Morning routine', color: 'red' } },
          { op: 'update', id: 'nope', fields: { text: 'x' } },
          { op: 'update', id: 'g3', fields: { value: 'many' } },
          { op: 'remove', id: 'g2' },
          { op: 'theme', theme: 'seoul' },
          { op: 'theme', theme: 'retro' },
          { op: 'replace', find: 'teh', replace: 'the' },
          { op: 'replace', find: 'absent', replace: 'x' },
          { op: 'fly' },
        ],
      },
      state,
    )
    expect(ops).toEqual([
      { op: 'update', id: 'g1', fields: { text: 'Morning routine' } },
      { op: 'remove', id: 'g2' },
      { op: 'theme', theme: 'seoul' },
      { op: 'replace', find: 'teh', replace: 'the' },
    ])
  })

  it('시간은 영상 길이 안으로, 너무 짧으면 버리고, 위치는 0~1 로', () => {
    const ops = validateOps(
      {
        ops: [
          { op: 'update', id: 'g1', fields: { start: -2, end: 40 } },
          { op: 'update', id: 'g2', fields: { start: 3, end: 3.1 } },
          { op: 'add', kind: 'callout', start: 2, end: 5, fields: { text: 'Look', x: 1.7, y: -1 } },
        ],
      },
      state,
    )
    expect(ops[0]).toEqual({ op: 'update', id: 'g1', fields: { start: 0, end: 12 } })
    // g2 는 0.1초라 시간을 버리고, 남은 칸이 없어 고치기 전체를 버린다.
    expect(ops[1]).toEqual({ op: 'add', kind: 'callout', start: 2, end: 5, fields: { text: 'Look', x: 1, y: 0 } })
    expect(ops).toHaveLength(2)
  })

  it('시작이나 끝 하나만 바꾸면 다른 하나는 지금 값으로', () => {
    expect(validateOps({ ops: [{ op: 'update', id: 'g2', fields: { start: 2.5 } }] }, state)).toEqual([{ op: 'update', id: 'g2', fields: { start: 2.5, end: 4 } }])
    expect(validateOps({ ops: [{ op: 'update', id: 'g3', fields: { end: 9 } }] }, state)).toEqual([{ op: 'update', id: 'g3', fields: { start: 4, end: 9 } }])
    // 끝보다 늦게 시작하게 되면 버린다
    expect(validateOps({ ops: [{ op: 'update', id: 'g2', fields: { start: 5 } }] }, state)).toEqual([])
  })

  it('목록·차트 항목은 글·숫자만, 8개까지', () => {
    const ops = validateOps(
      {
        ops: [
          { op: 'update', id: 'g4', fields: { items: ['A', 2, 'C'] } },
          { op: 'add', kind: 'bars', start: 1, end: 6, fields: { title: 'Share', items: [{ label: 'A', value: 50 }, { label: 'B', value: 'x' }] } },
          { op: 'update', id: 'g4', fields: { items: Array.from({ length: 12 }, (_, i) => `item ${i}`) } },
        ],
      },
      state,
    )
    expect(ops[0]).toEqual({ op: 'update', id: 'g4', fields: { items: ['A', 'C'] } })
    expect(ops[1]).toEqual({ op: 'add', kind: 'bars', start: 1, end: 6, fields: { title: 'Share', items: [{ label: 'A', value: 50 }] } })
    expect((ops[2] as unknown as { fields: { items: string[] } }).fields.items).toHaveLength(8)
  })

  it('형식이 틀리면 빈 목록, 고치기는 12개까지', () => {
    expect(validateOps('nope', state)).toEqual([])
    expect(validateOps({ ops: Array.from({ length: 20 }, () => ({ op: 'theme', theme: 'clean' })) }, state)).toHaveLength(12)
  })
})

describe('applyOps (편집기에 적용)', () => {
  it('글 바꾸기·지우기·더하기·스타일·낱말 고치기', () => {
    let next = 100
    const result = applyOps(
      { graphics, theme: 'neon', script: 'Hello there, teh world', duration: 12 },
      [
        { op: 'update', id: 'g1', fields: { text: 'Morning routine' } },
        { op: 'remove', id: 'g2' },
        { op: 'add', kind: 'quote', start: 8, end: 11, fields: { text: 'Sleep is a skill', author: 'Mina' } },
        { op: 'theme', theme: 'tokyo' },
        { op: 'replace', find: 'teh', replace: 'the' },
      ],
      () => `u${++next}`,
    )
    expect(result.theme).toBe('tokyo')
    expect(result.script).toBe('Hello there, the world')
    expect(result.graphics.find((g) => g.id === 'g1')).toMatchObject({ text: 'Morning routine' })
    expect(result.graphics.some((g) => g.id === 'g2')).toBe(false)
    expect(result.graphics.find((g) => g.id === 'u101')).toMatchObject({ kind: 'quote', start: 8, end: 11, text: 'Sleep is a skill', author: 'Mina' })
  })

  // 자동 배치는 항목을 그 말을 하는 때에 나타나게 맞춰 둔다(direct.ts) — 말로 고쳤다고 그 시각이 고르게 흩어지면 안 된다
  describe('목록 항목이 나타나는 시각', () => {
    const doc = { graphics, theme: 'neon' as const, script: '', duration: 12 }
    const list = (fields: Record<string, unknown>) => {
      const result = applyOps(doc, [{ op: 'update', id: 'g4', fields }], () => 'x')
      return result.graphics.find((g) => g.id === 'g4') as { start: number; end: number; items: string[]; itemTimes: number[] }
    }

    it('머리글만 바꾸거나 같은 항목을 다시 보내면 그대로다', () => {
      expect(list({ title: 'Sleep tips' }).itemTimes).toEqual([7.4, 8.2])
      expect(list({ title: 'Sleep tips', items: ['No screens', 'Same time'] }).itemTimes).toEqual([7.4, 8.2])
    })

    it('한 항목의 글만 바꾸면 그 자리의 시각을 지킨다', () => {
      expect(list({ items: ['No screens', 'Wake at seven'] }).itemTimes).toEqual([7.4, 8.2])
      expect(list({ items: ['Phones away', 'Wake at seven'] }).itemTimes).toEqual([7.4, 8.2])
    })

    it('항목을 빼면 남은 항목은 제 시각을 지킨다', () => {
      expect(list({ items: ['Same time'] }).itemTimes).toEqual([8.2])
      expect(list({ items: ['No screens'] }).itemTimes).toEqual([7.4])
    })

    it('항목을 더하면 있던 항목은 그대로 두고 새 항목만 사이나 뒤에 놓는다', () => {
      // 뒤에: 앞 항목 0.8초 뒤(끝나기 0.3초 전을 넘지 않게)
      expect(list({ items: ['No screens', 'Same time', 'No coffee'] }).itemTimes).toEqual([7.4, 8.2, 9])
      expect(list({ items: ['No screens', 'Same time', 'No coffee', 'Dark room', 'Cool room'] }).itemTimes).toEqual([7.4, 8.2, 9, 9.7, 9.7])
      // 사이에: 앞뒤 항목의 가운데
      expect(list({ items: ['No screens', 'No coffee', 'Same time'] }).itemTimes).toEqual([7.4, 7.8, 8.2])
      // 앞에: 뒤 항목 0.8초 앞(시작보다 이르지 않게)
      expect(list({ items: ['No coffee', 'No screens', 'Same time'] }).itemTimes).toEqual([7, 7.4, 8.2])
    })

    it('차례를 바꿔도 위 줄이 먼저 나타난다', () => {
      expect(list({ items: ['Same time', 'No screens'] }).itemTimes).toEqual([7.4, 8.2])
    })

    it('통째로 옮기면(길이는 그대로) 항목도 함께 옮긴다', () => {
      expect(list({ start: 5, end: 8 }).itemTimes).toEqual([5.4, 6.2])
      expect(list({ start: 8.5, end: 11.5 }).itemTimes).toEqual([8.9, 9.7])
    })

    it('길이만 바꾸면: 항목이 여전히 그 안이면 그대로, 밖으로 나가면 같은 비율로 다시 놓는다', () => {
      expect(list({ end: 12 }).itemTimes).toEqual([7.4, 8.2])
      expect(list({ start: 6 }).itemTimes).toEqual([7.4, 8.2])
      // 끝나기 0.3초 전까지는 「그 안」이다
      expect(list({ end: 8.5 }).itemTimes).toEqual([7.4, 8.2])
      // 3초짜리를 1초로: 시작 뒤 0.4초·1.2초였던 것이 0.13초·0.4초로
      expect(list({ end: 8 }).itemTimes).toEqual([7.1, 7.4])
      // 항목도 시간도 바꾸면 둘 다 한다
      expect(list({ items: ['A', 'B', 'C'], start: 2, end: 6 })).toMatchObject({ start: 2, end: 6, items: ['A', 'B', 'C'], itemTimes: [2.5, 3.6, 4.7] })
    })

    it('시각이 없던 목록(직접 넣은 것)은 고르게 놓는다', () => {
      const plain = graphics.map((g) => (g.id === 'g4' ? { id: 'g4', kind: 'list' as const, start: 7, end: 10, title: 'Tips', items: ['No screens', 'Same time'] } : g))
      const result = applyOps({ ...doc, graphics: plain }, [{ op: 'update', id: 'g4', fields: { items: ['A', 'B', 'C'] } }], () => 'x')
      expect((result.graphics.find((g) => g.id === 'g4') as { itemTimes: number[] }).itemTimes).toEqual([7.4, 8.3, 9.2])
    })
  })

  describe('숫자의 소수 자리', () => {
    const doc = { graphics, theme: 'neon' as const, script: '', duration: 12 }
    const stat = (fields: Record<string, unknown>, from: Graphic[] = graphics) => applyOps({ ...doc, graphics: from }, [{ op: 'update', id: 'g3', fields }], () => 'x').graphics.find((g) => g.id === 'g3') as { value: number; decimals: number }

    it('숫자를 바꾸면 소수 자리를 새 숫자에 맞춘다(37.5 가 38 로 보이지 않게)', () => {
      expect(stat({ value: 37.5 })).toMatchObject({ value: 37.5, decimals: 1 })
      expect(stat({ value: 2.25 })).toMatchObject({ value: 2.25, decimals: 2 })
      expect(stat({ value: 0.1 + 0.2 })).toMatchObject({ decimals: 1 })
      expect(stat({ value: 1.23456 })).toMatchObject({ decimals: 3 })
      expect(stat({ value: 50 })).toMatchObject({ value: 50, decimals: 0 })
    })

    it('소수였던 숫자를 정수로 바꾸면 소수 자리를 없앤다(3 이 3.0 으로 보이지 않게)', () => {
      const decimal = graphics.map((g) => (g.id === 'g3' ? { ...g, value: 2.5, decimals: 1 } : g)) as Graphic[]
      expect(stat({ value: 3 }, decimal)).toMatchObject({ value: 3, decimals: 0 })
    })

    it('소수 자리를 함께 말했으면 그대로 따르고, 숫자가 그대로면 건드리지 않는다', () => {
      expect(stat({ value: 37.5, decimals: 2 })).toMatchObject({ value: 37.5, decimals: 2 })
      const rating = graphics.map((g) => (g.id === 'g3' ? { ...g, value: 4, decimals: 1 } : g)) as Graphic[]
      expect(stat({ value: 4, label: 'stars' }, rating)).toMatchObject({ value: 4, decimals: 1 })
    })

    it('새로 넣는 숫자도 맞춘다', () => {
      const result = applyOps(doc, [{ op: 'add', kind: 'stat', start: 1, end: 4, fields: { value: 12.5, suffix: 'kg' } }], () => 'new')
      expect(result.graphics.find((g) => g.id === 'new')).toMatchObject({ value: 12.5, decimals: 1, suffix: 'kg' })
    })
  })
})

describe('sameDoc (고쳐도 그대로인가)', () => {
  const doc = { graphics, theme: 'neon' as const, script: 'Hello there', duration: 12 }
  const after = (ops: Parameters<typeof applyOps>[1]) => applyOps(doc, ops, () => 'x')

  it('같은 값으로 바꾸는 고치기는 아무것도 바꾸지 않은 것이다', () => {
    expect(sameDoc(doc, after([]))).toBe(true)
    expect(sameDoc(doc, after([{ op: 'update', id: 'g1', fields: { text: 'Three habits' } }]))).toBe(true)
    expect(sameDoc(doc, after([{ op: 'update', id: 'g4', fields: { items: ['No screens', 'Same time'] } }]))).toBe(true)
    expect(sameDoc(doc, after([{ op: 'update', id: 'g3', fields: { value: 37 } }]))).toBe(true)
    expect(sameDoc(doc, after([{ op: 'theme', theme: 'neon' }]))).toBe(true)
    expect(sameDoc(doc, after([{ op: 'replace', find: 'Hello', replace: 'Hello' }]))).toBe(true)
  })

  it('하나라도 달라지면 바뀐 것이다', () => {
    expect(sameDoc(doc, after([{ op: 'update', id: 'g1', fields: { text: 'Morning routine' } }]))).toBe(false)
    expect(sameDoc(doc, after([{ op: 'update', id: 'g3', fields: { side: 'left' } }]))).toBe(false)
    expect(sameDoc(doc, after([{ op: 'remove', id: 'g2' }]))).toBe(false)
    expect(sameDoc(doc, after([{ op: 'add', kind: 'quote', start: 1, end: 4, fields: { text: 'A' } }]))).toBe(false)
    expect(sameDoc(doc, after([{ op: 'theme', theme: 'tokyo' }]))).toBe(false)
    expect(sameDoc(doc, after([{ op: 'replace', find: 'Hello', replace: 'Hi' }]))).toBe(false)
  })
})
