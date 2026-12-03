import type { Word } from '../../src/captions/types'
import { PROJECT_VERSION, parseProject } from '../../src/editor/projects'
import type { ProjectSource, SavedProject } from '../../src/editor/projects'
import type { Graphic, Level, Side } from '../../src/motion/types'

/**
 * 계정에 올리는 작업의 검사와, 「내 작업」 목록에 보일 요약(2026-12-03 보안 점검 「계정 저장 검사」).
 *
 * 브라우저의 parseProject 는 모양만 본다(옛 작업도 열리게). 서버는 그 위에:
 *  - 목록에 실리는 칸(번호·이름·영상 이름·작은 그림)에 크기 상한 — 목록은 계정의 작업을 모두 싣기 때문에 여기가 커지면 서버가 멈춘다
 *  - 그래픽·낱말은 아는 칸만으로 다시 짓는다(틀린 형은 기본값, 모르는 칸은 버린다) — 계정을 아무 자료나 두는 곳으로 쓰지 못하게,
 *    그리고 다른 기기에서 열었을 때 편집기가 멈추지 않게
 *  - 시각은 지금보다 하루 넘게 앞서지 못한다(앞선 시각으로 올리면 그 작업을 다른 기기에서 다시 고칠 수 없게 된다)
 *
 * 그래픽·낱말·작업 형에 칸을 더하면 여기에도 더한다 — projects.test.ts 의 보기가 컴파일되지 않아 알려 준다.
 * 목록은 저장할 때 만들어 둔 요약(card)을 이어 붙여 만든다: 작업 내용(data)을 읽거나 풀지 않는다.
 * 목록에는 그림을 싣지 않고 그림 주소만 넣는다 — 화면에 보이는 카드의 그림만 브라우저가 따로 받는다(GET /api/projects/:id/thumb).
 * 전에는 목록 한 번에 모든 작업의 그림이 실려 작업이 많은 계정은 편집기를 열 때마다 몇 MB 를 받았다.
 */
export const MAX_ID = 64
/** 이름·영상 파일 이름(편집기의 이름 칸은 80자, 파일 이름은 운영체제가 255자까지) */
export const MAX_NAME = 300
/** 목록 그림(data URL)의 글자 수. 편집기는 긴 변 320px JPEG(보통 1~3만 자)를 만든다. */
export const MAX_THUMB = 100_000
export const MAX_GRAPHICS = 2000
/** 그래픽의 글 한 칸 */
export const MAX_TEXT = 2000
/** 목록·막대의 항목 수(편집기는 5개까지 받는다) */
export const MAX_ITEMS = 50
/** 낱말 하나의 글자 수 */
export const MAX_WORD = 200
const MAX_DURATION = 86_400
const DAY = 86_400_000

const ID = /^[A-Za-z0-9_-]{1,64}$/
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/
const THUMB = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** 길면 자른다. 두 칸짜리 글자(이모지 등)의 앞 반쪽만 남기지 않는다. */
function clip(value: string, max: number): string {
  if (value.length <= max) return value
  const last = value.charCodeAt(max - 1)
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}
const text = (value: unknown, max = MAX_TEXT): string => (typeof value === 'string' ? clip(value, max) : '')
const num = (value: unknown, fallback = 0): number => (isNumber(value) ? value : fallback)
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function cleanWord(value: unknown): Word | null {
  if (!isObject(value) || typeof value.text !== 'string' || !isNumber(value.start) || !isNumber(value.end)) return null
  const word: Word = { text: clip(value.text, MAX_WORD), start: value.start, end: value.end }
  if (typeof value.lineEnd === 'boolean') word.lineEnd = value.lineEnd
  if (typeof value.joinNext === 'boolean') word.joinNext = value.joinNext
  return word
}

function cleanGraphic(value: unknown): Graphic | null {
  if (!isObject(value) || typeof value.id !== 'string' || !ID.test(value.id) || !isNumber(value.start) || !isNumber(value.end)) return null
  const base: { id: string; start: number; end: number; side?: Side; level?: Level } = { id: value.id, start: value.start, end: value.end }
  if (value.side === 'left' || value.side === 'right') base.side = value.side
  if (value.level === 'top' || value.level === 'middle' || value.level === 'bottom') base.level = value.level
  switch (value.kind) {
    case 'title':
      return { ...base, kind: 'title', text: text(value.text), ...(isNumber(value.emphasis) ? { emphasis: value.emphasis } : {}) }
    case 'lowerThird':
      return { ...base, kind: 'lowerThird', name: text(value.name), role: text(value.role) }
    case 'stat':
      // 소수 자리는 편집기가 0~3 을 받는다. 숫자를 그릴 때 자릿수가 크면 오류가 나므로 묶는다.
      return { ...base, kind: 'stat', value: num(value.value), prefix: text(value.prefix, 20), suffix: text(value.suffix, 20), decimals: clamp(Math.round(num(value.decimals)), 0, 6), label: text(value.label) }
    case 'bars':
      return {
        ...base,
        kind: 'bars',
        title: text(value.title),
        unit: text(value.unit, 20),
        items: (Array.isArray(value.items) ? value.items : [])
          .filter(isObject)
          .slice(0, MAX_ITEMS)
          .map((item) => ({ label: text(item.label), value: num(item.value) })),
      }
    case 'list': {
      const items = (Array.isArray(value.items) ? value.items : []).filter((item): item is string => typeof item === 'string').slice(0, MAX_ITEMS)
      const times = Array.isArray(value.itemTimes) && value.itemTimes.every(isNumber) ? { itemTimes: (value.itemTimes as number[]).slice(0, MAX_ITEMS) } : {}
      return { ...base, kind: 'list', title: text(value.title), items: items.map((item) => clip(item, MAX_TEXT)), ...times }
    }
    case 'callout':
      return { ...base, kind: 'callout', text: text(value.text), x: num(value.x, 0.5), y: num(value.y, 0.5) }
    case 'quote':
      return { ...base, kind: 'quote', text: text(value.text), author: text(value.author) }
    case 'captions':
      return { ...base, kind: 'captions', words: (Array.isArray(value.words) ? value.words : []).flatMap((word) => cleanWord(word) ?? []) }
    default:
      return null
  }
}

function cleanSource(source: ProjectSource): ProjectSource {
  if (source.kind === 'sample') return { kind: 'sample', clip: source.clip }
  return { kind: 'file', name: clip(source.name, MAX_NAME), size: clamp(source.size, 0, Number.MAX_SAFE_INTEGER), type: clip(source.type, 100), lastModified: source.lastModified }
}

/** 지금보다 하루 넘게 앞선 시각은 지금으로(기기의 시계가 조금 틀린 것은 그대로 둔다) */
const stamp = (value: number, now: number) => (value > now + DAY ? now : Math.max(0, value))

const cleanThumb = (value: string | null) => (value !== null && value.length <= MAX_THUMB && THUMB.test(value) ? value : null)

/**
 * 계정에 올린 작업을 검사해 저장할 모양으로 돌려준다. 받을 수 없으면 null.
 * 영상은 서버에 없고(hasMedia: false), 주인(owner)은 부르는 쪽이 로그인한 사람으로 채운다.
 */
export function checkProject(value: unknown, now: number): SavedProject | null {
  const parsed = parseProject(value)
  if (!parsed || !ID.test(parsed.id)) return null
  // 브라우저의 parseProject 처럼: 받아 적은 낱말 가운데 틀린 것이 있으면 받아쓰기 전으로 본다
  const recognized = parsed.recognized === null ? null : parsed.recognized.flatMap((word) => cleanWord(word) ?? [])
  return {
    version: PROJECT_VERSION,
    id: parsed.id,
    name: clip(parsed.name, MAX_NAME),
    createdAt: stamp(parsed.createdAt, now),
    updatedAt: stamp(parsed.updatedAt, now),
    source: cleanSource(parsed.source),
    hasMedia: false,
    script: parsed.script,
    recognized,
    graphics: (parsed.graphics as unknown[]).slice(0, MAX_GRAPHICS + 500).flatMap((graphic) => cleanGraphic(graphic) ?? []).slice(0, MAX_GRAPHICS),
    theme: parsed.theme,
    speechLanguage: parsed.speechLanguage === 'auto' || LANGUAGE.test(parsed.speechLanguage) ? parsed.speechLanguage : 'auto',
    duration: clamp(parsed.duration, 0, MAX_DURATION),
    portrait: parsed.portrait,
    thumbnail: cleanThumb(parsed.thumbnail),
    owner: null,
  }
}

/** 목록 한 줄(card: JSON 글)과 그 작업의 작은 그림(thumb: data URL, 없으면 null). 저장할 때 한 번 만들어 둔다. */
export type Card = { card: string; thumb: string | null }

/** 목록이 알려 주는 그림 주소. v 는 서버가 읽지 않는다 — 작업을 고치면 주소가 달라져 브라우저가 새 그림을 받는다. */
export const thumbPath = (id: string, updatedAt: number) => `/api/projects/${encodeURIComponent(id)}/thumb?v=${updatedAt}`

export function cardOf(project: SavedProject): Card {
  const { id, name, updatedAt, createdAt, duration, portrait, source, thumbnail } = project
  return { card: JSON.stringify({ id, name, updatedAt, createdAt, duration, portrait, source, thumbnail: thumbnail === null ? null : thumbPath(id, updatedAt) }), thumb: thumbnail }
}

/** 요약이 없던 때 저장한 줄(data)에서 요약을 만든다(db.ts 의 옮기기). 작업으로 읽을 수 없으면 null — 목록에서 빠진다(전과 같게). */
export function storedCard(data: string, now: number): Card | null {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return null
  }
  const parsed = parseProject(value)
  if (!parsed) return null
  return cardOf({ ...parsed, name: clip(parsed.name, MAX_NAME), createdAt: stamp(parsed.createdAt, now), updatedAt: stamp(parsed.updatedAt, now), source: cleanSource(parsed.source), duration: clamp(parsed.duration, 0, MAX_DURATION), thumbnail: cleanThumb(parsed.thumbnail) })
}

/** GET /api/projects 의 응답 글: 요약을 이어 붙이기만 한다. */
export function listJson(cards: string[]): string {
  return `{"projects":[${cards.join(',')}]}`
}

/** 저장해 둔 그림(data URL)을 그림 파일로: 종류와 내용. 읽을 수 없으면 null. */
export function thumbFile(dataUrl: string): { type: string; bytes: Buffer } | null {
  const match = dataUrl.length <= MAX_THUMB ? THUMB.exec(dataUrl) : null
  return match ? { type: match[1], bytes: Buffer.from(match[2], 'base64') } : null
}
