import { describe, expect, it } from 'vitest'
import type { Word } from '../../src/captions/types'
import { scriptToWords } from '../../src/captions/segment'
import type { ProjectSource, SavedProject } from '../../src/editor/projects'
import { direct } from '../../src/motion/direct'
import type { Graphic } from '../../src/motion/types'
import { MAX_GRAPHICS, MAX_ITEMS, MAX_NAME, MAX_TEXT, MAX_THUMB, cardOf, checkProject, listJson, storedCard, thumbFile, thumbPath } from './projects'

const NOW = 1_800_000_000_000
const DAY = 86_400_000

/** 낱말의 모든 칸(형에 칸을 더하면 여기가 컴파일되지 않는다 → 아래 시험이 서버 검사에도 더하라고 알려 준다) */
const WORD: Required<Word> = { text: '안녕하세요', start: 1.25, end: 1.75, lineEnd: true, joinNext: false }

type Kind = Graphic['kind']
/** 그래픽 종류마다 모든 칸을 채운 보기 */
const GRAPHICS: { [K in Kind]: Required<Extract<Graphic, { kind: K }>> } = {
  title: { id: 'u101', kind: 'title', start: 0, end: 2.5, side: 'left', level: 'bottom', text: 'Three things I learned', emphasis: 1 },
  lowerThird: { id: 'u102', kind: 'lowerThird', start: 3, end: 6, side: 'right', level: 'top', name: '김민아', role: '제품 디자이너' },
  stat: { id: 'u103', kind: 'stat', start: 7, end: 9, side: 'right', level: 'bottom', value: 12.5, prefix: '$', suffix: '%', decimals: 1, label: 'faster' },
  bars: { id: 'u104', kind: 'bars', start: 10, end: 14, side: 'left', level: 'middle', title: '매출', unit: '억', items: [{ label: '2024', value: 3 }, { label: '2025', value: 7.5 }] },
  list: { id: 'u105', kind: 'list', start: 15, end: 20, side: 'left', level: 'top', title: '準備するもの', items: ['カメラ', 'マイク'], itemTimes: [15.5, 17] },
  callout: { id: 'u106', kind: 'callout', start: 21, end: 23, side: 'right', level: 'middle', text: 'Here', x: 0.4, y: 0.6 },
  quote: { id: 'u107', kind: 'quote', start: 24, end: 28, side: 'left', level: 'bottom', text: 'Make it simple.', author: 'Someone' },
  captions: { id: 'u108', kind: 'captions', start: 0, end: 30, side: 'left', level: 'top', words: [WORD, { text: 'hi', start: 2, end: 2.2 } as Required<Word>] },
}

const FILE: Required<Extract<ProjectSource, { kind: 'file' }>> = { kind: 'file', name: 'talk.mp4', size: 123_456_789, type: 'video/mp4', lastModified: 1_799_000_000_000 }
const THUMB = `data:image/jpeg;base64,${'A'.repeat(4000)}`

/** 작업의 모든 칸을 채운 보기(편집기가 계정에 올리는 모양: 영상 없음) */
const full = (over: Partial<SavedProject> = {}): SavedProject => ({
  version: 1,
  id: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  name: 'My talk',
  createdAt: NOW - 5 * DAY,
  updatedAt: NOW - 1000,
  source: FILE,
  hasMedia: false,
  script: 'Three things I learned.\nNumber one.',
  recognized: [WORD, { text: 'hi', start: 2, end: 2.2 }],
  graphics: Object.values(GRAPHICS),
  theme: 'seoul',
  speechLanguage: 'ko',
  duration: 31.5,
  portrait: true,
  thumbnail: THUMB,
  owner: null,
  ...over,
})

describe('계정에 올리는 작업 검사', () => {
  it('편집기가 만든 작업은 모든 칸이 그대로 남는다', () => {
    const project = full()
    expect(checkProject(JSON.parse(JSON.stringify(project)), NOW)).toEqual(project)
  })

  it('예시 영상 작업, 받아쓰기 전(null), 그림 없음도 그대로', () => {
    const project = full({ source: { kind: 'sample', clip: 'explainer' }, recognized: null, thumbnail: null, graphics: [], speechLanguage: 'auto' })
    expect(checkProject(JSON.parse(JSON.stringify(project)), NOW)).toEqual(project)
  })

  it('대본으로 자동 배치한 그래픽은 하나도 바뀌지 않는다(세 언어)', () => {
    const scripts = [
      'Hi, I am Mina Kim, a product designer.\nToday, three things I learned this year.\nFirst, ship early.\nSecond, talk to 30 customers.\nThird, sales grew 45 percent.',
      '안녕하세요, 제품 디자이너 김민아입니다.\n오늘은 올해 배운 세 가지를 말씀드릴게요.\n첫째, 빨리 내놓기.\n둘째, 고객 30명과 이야기하기.\n셋째, 매출이 45퍼센트 늘었습니다.',
      'こんにちは、デザイナーの田中です。\n今日は今年学んだ三つのことを話します。\n一つ目、早く出すこと。\n二つ目、30人のお客様と話すこと。\n三つ目、売上が45パーセント伸びました。',
    ]
    for (const script of scripts) {
      const words = scriptToWords(script, 40)
      const graphics = direct(words)
      expect(graphics.length).toBeGreaterThan(1)
      const project = full({ script, recognized: words, graphics })
      const checked = checkProject(JSON.parse(JSON.stringify(project)), NOW)
      expect(checked?.graphics).toEqual(JSON.parse(JSON.stringify(graphics)))
      expect(checked?.recognized).toEqual(JSON.parse(JSON.stringify(words)))
    }
  })

  it('영상은 서버에 없다(hasMedia)·주인은 서버가 정한다(owner)', () => {
    const checked = checkProject({ ...full(), hasMedia: true, owner: 'someone-else' }, NOW)
    expect(checked).toMatchObject({ hasMedia: false, owner: null })
  })

  it('모양이 틀리면 받지 않는다', () => {
    expect(checkProject(null, NOW)).toBeNull()
    expect(checkProject({ hello: 1 }, NOW)).toBeNull()
    expect(checkProject({ ...full(), version: 2 }, NOW)).toBeNull()
    expect(checkProject({ ...full(), script: 5 }, NOW)).toBeNull()
  })

  it('번호(id)는 짧은 글자·숫자·-·_ 만 — 길거나 다른 글자가 있으면 받지 않는다', () => {
    expect(checkProject(full({ id: 'p1' }), NOW)?.id).toBe('p1')
    for (const id of ['x'.repeat(65), 'a b', '../x', 'a/b', '프로젝트', 'a\nb', '']) expect(checkProject(full({ id }), NOW), id).toBeNull()
  })

  it('이름·영상 이름은 길면 자른다(글자 반쪽은 남기지 않는다)', () => {
    const long = `${'가'.repeat(MAX_NAME - 1)}😀끝`
    const checked = checkProject(full({ name: long, source: { ...FILE, name: `${'a'.repeat(400)}.mp4`, type: 'x'.repeat(500) } }), NOW)!
    expect(checked.name).toBe('가'.repeat(MAX_NAME - 1))
    const source = checked.source as Extract<ProjectSource, { kind: 'file' }>
    expect(source.name).toHaveLength(MAX_NAME)
    expect(source.type.length).toBeLessThanOrEqual(100)
  })

  it('시각은 지금보다 하루 넘게 앞서지 못한다 — 넘으면 지금으로, 0보다 작으면 0', () => {
    expect(checkProject(full({ updatedAt: 1e308, createdAt: 1e308 }), NOW)).toMatchObject({ updatedAt: NOW, createdAt: NOW })
    expect(checkProject(full({ updatedAt: NOW + DAY - 1 }), NOW)?.updatedAt).toBe(NOW + DAY - 1)
    expect(checkProject(full({ updatedAt: -5, createdAt: -1 }), NOW)).toMatchObject({ updatedAt: 0, createdAt: 0 })
  })

  it('길이(초)는 0 ~ 하루, 받아쓰기 언어는 짧은 언어 표시만', () => {
    expect(checkProject(full({ duration: -3 }), NOW)?.duration).toBe(0)
    expect(checkProject(full({ duration: 1e12 }), NOW)?.duration).toBe(86_400)
    expect(checkProject(full({ speechLanguage: 'pt-BR' }), NOW)?.speechLanguage).toBe('pt-BR')
    expect(checkProject(full({ speechLanguage: 'x'.repeat(5000) }), NOW)?.speechLanguage).toBe('auto')
    expect(checkProject(full({ speechLanguage: '<script>' }), NOW)?.speechLanguage).toBe('auto')
  })

  it('목록 그림은 작은 JPEG·PNG·WebP 만 — 크거나 다른 것이면 그림 없이 저장한다', () => {
    expect(checkProject(full({ thumbnail: `data:image/png;base64,${'B'.repeat(100)}==` }), NOW)?.thumbnail).toContain('image/png')
    expect(checkProject(full({ thumbnail: `data:image/webp;base64,${'B'.repeat(100)}` }), NOW)?.thumbnail).toContain('image/webp')
    for (const thumbnail of [
      `data:image/jpeg;base64,${'A'.repeat(MAX_THUMB)}`,
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'data:image/svg+xml,<svg onload="alert(1)"/>',
      'data:image/jpeg;base64,AAAA" onerror="x',
      'data:image/jpeg,plain',
      'data:image/jpeg;base64,',
    ]) {
      expect(checkProject(full({ thumbnail }), NOW)?.thumbnail, thumbnail.slice(0, 40)).toBeNull()
    }
  })

  it('그래픽은 아는 칸만으로 다시 짓는다: 틀린 형은 기본값, 모르는 칸은 버린다', () => {
    const graphics = [
      { id: 'a', kind: 'title', start: 0, end: 1, text: { evil: true }, emphasis: 'x', extra: 'x'.repeat(1000) },
      { id: 'b', kind: 'stat', start: 0, end: 1, value: 'NaN', prefix: 5, suffix: null, decimals: 99, label: ['x'] },
      { id: 'c', kind: 'bars', start: 0, end: 1, title: 'T', unit: 'u', items: [{ label: 'ok', value: 1 }, { label: 5, value: 'x' }, 'junk', null] },
      { id: 'd', kind: 'list', start: 0, end: 1, title: 'T', items: ['one', 5, null, 'two'], itemTimes: 'soon' },
      { id: 'e', kind: 'callout', start: 0, end: 1, text: 'here', x: 'left', y: 2 },
      { id: 'f', kind: 'captions', start: 0, end: 1, words: [{ text: 'ok', start: 0, end: 1, junk: 1 }, { text: 5, start: 0, end: 1 }, 'x'] },
      { id: 'g', kind: 'quote', start: 0, end: 1, text: 'q', author: 7, side: 'middle', level: 'left' },
      { id: 'h', kind: 'lowerThird', start: 0, end: 1 },
    ]
    const checked = checkProject({ ...full(), graphics }, NOW)!
    expect(checked.graphics).toEqual([
      { id: 'a', kind: 'title', start: 0, end: 1, text: '' },
      { id: 'b', kind: 'stat', start: 0, end: 1, value: 0, prefix: '', suffix: '', decimals: 6, label: '' },
      { id: 'c', kind: 'bars', start: 0, end: 1, title: 'T', unit: 'u', items: [{ label: 'ok', value: 1 }, { label: '', value: 0 }] },
      { id: 'd', kind: 'list', start: 0, end: 1, title: 'T', items: ['one', 'two'] },
      { id: 'e', kind: 'callout', start: 0, end: 1, text: 'here', x: 0.5, y: 2 },
      { id: 'f', kind: 'captions', start: 0, end: 1, words: [{ text: 'ok', start: 0, end: 1 }] },
      { id: 'g', kind: 'quote', start: 0, end: 1, text: 'q', author: '' },
      { id: 'h', kind: 'lowerThird', start: 0, end: 1, name: '', role: '' },
    ])
  })

  it('긴 글·많은 항목·많은 그래픽은 자른다', () => {
    const many = Array.from({ length: MAX_GRAPHICS + 50 }, (_, index) => ({ id: `u${index}`, kind: 'title', start: index, end: index + 1, text: 't' }))
    expect(checkProject({ ...full(), graphics: many }, NOW)?.graphics).toHaveLength(MAX_GRAPHICS)
    const checked = checkProject(
      {
        ...full(),
        graphics: [
          { id: 'a', kind: 'title', start: 0, end: 1, text: 'x'.repeat(MAX_TEXT + 100) },
          { id: 'b', kind: 'list', start: 0, end: 1, title: 'T', items: Array.from({ length: MAX_ITEMS + 5 }, () => 'item'), itemTimes: Array.from({ length: MAX_ITEMS + 5 }, (_, index) => index) },
          { id: 'x'.repeat(200), kind: 'title', start: 0, end: 1, text: 'gone' },
        ],
      },
      NOW,
    )!
    expect(checked.graphics).toHaveLength(2)
    expect((checked.graphics[0] as Extract<Graphic, { kind: 'title' }>).text).toHaveLength(MAX_TEXT)
    const list = checked.graphics[1] as Extract<Graphic, { kind: 'list' }>
    expect(list.items).toHaveLength(MAX_ITEMS)
    expect(list.itemTimes).toHaveLength(MAX_ITEMS)
  })

  it('받아 적은 낱말도 아는 칸만(틀린 낱말이 하나라도 있으면 받아쓰기 전으로 — 브라우저와 같게)', () => {
    expect(checkProject({ ...full(), recognized: [{ text: 'a', start: 0, end: 1, junk: 'x' }] }, NOW)?.recognized).toEqual([{ text: 'a', start: 0, end: 1 }])
    expect(checkProject({ ...full(), recognized: [{ text: 'a', start: 0, end: 1 }, { text: 5 }] }, NOW)?.recognized).toBeNull()
  })
})

describe('목록에 보이는 요약', () => {
  it('작업에서 목록 한 줄(요약)과 그림을 따로 뽑는다 — 요약에는 그림 대신 그림 주소가 들어간다', () => {
    const project = full()
    const { card, thumb } = cardOf(project)
    expect(JSON.parse(card)).toEqual({
      id: project.id,
      name: 'My talk',
      updatedAt: project.updatedAt,
      createdAt: project.createdAt,
      duration: 31.5,
      portrait: true,
      source: FILE,
      thumbnail: `/api/projects/${project.id}/thumb?v=${project.updatedAt}`,
    })
    expect(thumb).toBe(THUMB)
    expect(card.length).toBeLessThan(500)
    expect(cardOf(full({ thumbnail: null }))).toMatchObject({ thumb: null })
    expect(JSON.parse(cardOf(full({ thumbnail: null })).card).thumbnail).toBeNull()
  })

  it('그림 주소는 번호에 무엇이 들어 있어도 주소로 안전하다(옛 줄)', () => {
    expect(thumbPath('a b/"c"', 5)).toBe('/api/projects/a%20b%2F%22c%22/thumb?v=5')
  })

  it('목록은 요약을 이어 붙여 만든다(작업 내용을 읽지 않는다) — 화면이 읽던 모양 그대로', () => {
    const a = full({ id: 'a', name: 'A "quoted" \\ name' })
    const b = full({ id: 'b', name: '이름', thumbnail: null })
    const list = JSON.parse(listJson([cardOf(a).card, cardOf(b).card])) as { projects: Record<string, unknown>[] }
    expect(list.projects).toEqual([
      { id: 'a', name: 'A "quoted" \\ name', updatedAt: a.updatedAt, createdAt: a.createdAt, duration: 31.5, portrait: true, source: FILE, thumbnail: thumbPath('a', a.updatedAt) },
      { id: 'b', name: '이름', updatedAt: b.updatedAt, createdAt: b.createdAt, duration: 31.5, portrait: true, source: FILE, thumbnail: null },
    ])
    expect(JSON.parse(listJson([]))).toEqual({ projects: [] })
  })

  it('작업 500개의 목록도 작다(그림을 싣지 않는다)', () => {
    const thumb = `data:image/jpeg;base64,${'A'.repeat(90_000)}`
    const cards = Array.from({ length: 500 }, (_, index) => cardOf(full({ id: `p${index}`, name: '가'.repeat(MAX_NAME), thumbnail: thumb })).card)
    expect(listJson(cards).length).toBeLessThan(600_000)
  })

  it('저장해 둔 그림을 그림 파일로 바꾼다', () => {
    const file = thumbFile(`data:image/png;base64,${Buffer.from('hello').toString('base64')}`)
    expect(file?.type).toBe('image/png')
    expect(file?.bytes.toString()).toBe('hello')
    expect(thumbFile('data:image/svg+xml;base64,AAAA')).toBeNull()
    expect(thumbFile('nope')).toBeNull()
  })

  it('옛 줄(요약이 없던 때 저장한 것)에서도 요약을 만든다: 못 읽는 것은 목록에서 빠진다', () => {
    const old = { ...full({ name: 'x'.repeat(MAX_NAME + 50), thumbnail: `data:image/jpeg;base64,${'A'.repeat(MAX_THUMB)}` }), hasMedia: true }
    const stored = storedCard(JSON.stringify(old), NOW)!
    expect(JSON.parse(stored.card).name).toHaveLength(MAX_NAME)
    expect(JSON.parse(stored.card).thumbnail).toBeNull()
    expect(stored.thumb).toBeNull()
    expect(storedCard('not json', NOW)).toBeNull()
    expect(storedCard('{"name":"x"}', NOW)).toBeNull()
  })
})
