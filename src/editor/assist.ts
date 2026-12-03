import { THEMES } from '../motion/themes'
import type { Graphic, GraphicKind, ListGraphic, ThemeId } from '../motion/types'
import { createGraphic } from './graphics'

/**
 * 「말로 고치기」: AI(server/app/assist.ts → 우리 서버의 오픈 모델)가 돌려준 고치기를 검사하고 편집기에 적용한다.
 * 서버와 편집기가 같은 검사(validateOps)를 쓴다 — AI 가 무엇을 내놓든 정해진 칸·범위 밖으로는 바꾸지 못한다.
 */
export type GraphicFields = Record<string, unknown>

export type AssistOp =
  | { op: 'update'; id: string; fields: GraphicFields }
  | { op: 'add'; kind: GraphicKind; start: number; end: number; fields: GraphicFields }
  | { op: 'remove'; id: string }
  | { op: 'theme'; theme: ThemeId }
  | { op: 'replace'; find: string; replace: string }

/** AI 에게 보내는 그래픽 요약(자막 낱말·항목 시각 없이) */
export type CompactGraphic = { id: string; kind: GraphicKind; start: number; end: number } & GraphicFields

/** portrait: 세로 영상인가(그래픽 자리를 높이로 고른다). 없으면 모른다 — 쪽·높이를 둘 다 받는다 */
export type AssistState = { duration: number; theme: ThemeId; script: string; graphics: CompactGraphic[]; portrait?: boolean }

export const MAX_OPS = 12
export const MAX_INSTRUCTION = 500
const MAX_TEXT = 120
const MAX_ITEMS = 8
const MIN_LENGTH = 0.3

type FieldKind = 'text' | 'optionalText' | 'number' | 'decimals' | 'ratio' | 'texts' | 'bars' | 'side' | 'level' | 'edge'

/**
 * 그래픽 종류별로 고칠 수 있는 칸. 시간(start·end)은 모두 고칠 수 있다.
 * side 는 가로 영상에서 놓이는 쪽, level 은 세로 영상에서 놓이는 높이(이름표는 위·아래만 — edge). 둘 다 src/faces/track.ts.
 */
export const FIELDS: Record<GraphicKind, Record<string, FieldKind>> = {
  title: { text: 'text', side: 'side', level: 'level' },
  lowerThird: { name: 'text', role: 'optionalText', side: 'side', level: 'edge' },
  stat: { value: 'number', prefix: 'optionalText', suffix: 'optionalText', decimals: 'decimals', label: 'optionalText', side: 'side', level: 'level' },
  bars: { title: 'optionalText', unit: 'optionalText', items: 'bars', side: 'side', level: 'level' },
  list: { title: 'optionalText', items: 'texts', side: 'side', level: 'level' },
  callout: { text: 'text', x: 'ratio', y: 'ratio' },
  quote: { text: 'text', author: 'optionalText', level: 'level' },
  captions: {},
}
/** 영상 모양에 맞지 않아 아무것도 바꾸지 못하는 자리 칸인가(세로 영상의 쪽 · 가로 영상의 높이). 모양을 모르면 둘 다 둔다 */
const wrongShape = (fieldKind: FieldKind, portrait: boolean | undefined) => (portrait === true && fieldKind === 'side') || (portrait === false && (fieldKind === 'level' || fieldKind === 'edge'))

const KINDS = Object.keys(FIELDS) as GraphicKind[]
const THEME_IDS = new Set<string>(THEMES.map((theme) => theme.id))
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const round1 = (value: number) => Math.round(value * 10) / 10
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

export function compactGraphics(graphics: Graphic[]): CompactGraphic[] {
  return graphics.map((graphic) => {
    const compact: CompactGraphic = { id: graphic.id, kind: graphic.kind, start: round1(graphic.start), end: round1(graphic.end) }
    for (const key of Object.keys(FIELDS[graphic.kind])) compact[key] = (graphic as unknown as Record<string, unknown>)[key]
    return compact
  })
}

function cleanText(value: unknown, required: boolean): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
  return required && text === '' ? undefined : text
}

function cleanField(kind: FieldKind, value: unknown): unknown {
  switch (kind) {
    case 'text':
      return cleanText(value, true)
    case 'optionalText':
      return cleanText(value, false)
    case 'number':
      return isNumber(value) ? value : undefined
    case 'decimals':
      return isNumber(value) ? clamp(Math.round(value), 0, 3) : undefined
    case 'ratio':
      return isNumber(value) ? clamp(value, 0, 1) : undefined
    case 'side':
      return value === 'left' || value === 'right' ? value : undefined
    case 'level':
      return value === 'top' || value === 'middle' || value === 'bottom' ? value : undefined
    case 'edge':
      return value === 'top' || value === 'bottom' ? value : undefined
    case 'texts': {
      if (!Array.isArray(value)) return undefined
      const items = value.map((item) => cleanText(item, true)).filter((item): item is string => item !== undefined)
      return items.length > 0 ? items.slice(0, MAX_ITEMS) : undefined
    }
    case 'bars': {
      if (!Array.isArray(value)) return undefined
      const items = value.flatMap((item) => {
        if (!isObject(item) || !isNumber(item.value)) return []
        const label = cleanText(item.label, false)
        return label === undefined ? [] : [{ label, value: item.value }]
      })
      return items.length > 0 ? items.slice(0, MAX_ITEMS) : undefined
    }
  }
}

/**
 * 칸 검사: 그 종류가 가진 칸만, 형식이 맞는 값만. 시간은 영상 안으로, 너무 짧으면 버린다.
 * 시작이나 끝 하나만 바꾸면(「2초 늦게」) 다른 하나는 지금 값(current)을 쓴다.
 */
function cleanFields(kind: GraphicKind, raw: unknown, duration: number, portrait: boolean | undefined, current?: { start: number; end: number }): GraphicFields {
  const fields: GraphicFields = {}
  if (!isObject(raw)) return fields
  for (const [key, fieldKind] of Object.entries(FIELDS[kind])) {
    if (!(key in raw) || wrongShape(fieldKind, portrait)) continue
    const value = cleanField(fieldKind, raw[key])
    if (value !== undefined) fields[key] = value
  }
  const start = isNumber(raw.start) ? clamp(raw.start, 0, duration) : current?.start
  const end = isNumber(raw.end) ? clamp(raw.end, 0, duration) : current?.end
  if ((isNumber(raw.start) || isNumber(raw.end)) && start !== undefined && end !== undefined && end - start >= MIN_LENGTH) Object.assign(fields, { start, end })
  return fields
}

export function validateOps(raw: unknown, state: AssistState): AssistOp[] {
  const list = isObject(raw) && Array.isArray(raw.ops) ? raw.ops : Array.isArray(raw) ? raw : []
  const byId = new Map(state.graphics.map((graphic) => [graphic.id, graphic]))
  const ops: AssistOp[] = []
  for (const item of list) {
    if (ops.length >= MAX_OPS) break
    if (!isObject(item)) continue
    if (item.op === 'update' && typeof item.id === 'string' && byId.has(item.id)) {
      const graphic = byId.get(item.id)!
      const fields = isObject(item.fields) ? { ...item.fields } : {}
      // 시간을 바깥(start·end)에 둔 경우도 받는다.
      if (isNumber(item.start) && isNumber(item.end) && !('start' in fields)) Object.assign(fields, { start: item.start, end: item.end })
      const cleaned = cleanFields(graphic.kind, fields, state.duration, state.portrait, graphic)
      // 남은 칸이 없으면 바꿀 것이 없다.
      if (Object.keys(cleaned).length > 0) ops.push({ op: 'update', id: item.id, fields: cleaned })
    } else if (item.op === 'add' && KINDS.includes(item.kind as GraphicKind) && isNumber(item.start) && isNumber(item.end)) {
      const kind = item.kind as GraphicKind
      const start = clamp(item.start, 0, state.duration)
      const end = clamp(item.end, 0, state.duration)
      if (end - start < MIN_LENGTH) continue
      const fields = cleanFields(kind, item.fields, state.duration, state.portrait)
      delete fields.start
      delete fields.end
      ops.push({ op: 'add', kind, start, end, fields })
    } else if (item.op === 'remove' && typeof item.id === 'string' && byId.has(item.id)) {
      ops.push({ op: 'remove', id: item.id })
    } else if (item.op === 'theme' && typeof item.theme === 'string' && THEME_IDS.has(item.theme)) {
      ops.push({ op: 'theme', theme: item.theme as ThemeId })
    } else if (item.op === 'replace' && typeof item.find === 'string' && typeof item.replace === 'string') {
      const find = item.find.slice(0, 80)
      if (find.trim() !== '' && state.script.includes(find)) ops.push({ op: 'replace', find, replace: item.replace.slice(0, 80) })
    }
  }
  return ops
}

/** 목록 항목이 나타나는 시각: 시작 0.4초 뒤부터 끝 0.4초 전까지 고르게. */
function spreadTimes(start: number, end: number, count: number): number[] {
  const first = start + 0.4
  const last = Math.max(first, end - 0.8)
  return Array.from({ length: count }, (_, i) => round1(count === 1 ? first : first + ((last - first) * i) / (count - 1)))
}

/** 새 항목은 앞 항목 이만큼 뒤에 */
const ITEM_GAP = 0.8
/** 항목은 그래픽이 끝나기 이만큼 전에는 나타나야 읽을 틈이 있다 */
const ITEM_TAIL = 0.3
const round3 = (value: number) => Math.round(value * 1000) / 1000
const sameList = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((value, i) => value === b[i])

/**
 * 목록을 고친 뒤 항목이 나타나는 시각. 자동 배치는 항목을 그 말을 하는 때에 맞춰 두므로(direct.ts) 되도록 지킨다:
 * 글이 같은 항목은 제 시각을, 글만 바뀐 항목은 그 자리의 시각을 쓰고, 새 항목만 사이나 뒤에 놓는다.
 * 그래픽을 통째로 옮기면 함께 옮기고, 길이를 바꿔 항목이 밖으로 나가면 같은 비율로 다시 놓는다.
 */
function listTimes(old: ListGraphic, next: ListGraphic): number[] | undefined {
  const moved = old.start !== next.start || old.end !== next.end
  if (!moved && sameList(old.items, next.items)) return old.itemTimes
  // 시각이 없던 목록(직접 넣은 것)은 고르게
  if (!old.itemTimes || old.itemTimes.length !== old.items.length) return spreadTimes(next.start, next.end, next.items.length)
  const before = old.itemTimes
  const used = new Set<number>()
  const times: (number | null)[] = next.items.map((item) => {
    const from = old.items.findIndex((text, index) => text === item && !used.has(index))
    if (from < 0) return null
    used.add(from)
    return before[from]
  })
  next.items.forEach((_, index) => {
    if (times[index] !== null || index >= before.length || used.has(index)) return
    used.add(index)
    times[index] = before[index]
  })
  if (times.every((value) => value === null)) return spreadTimes(next.start, next.end, next.items.length)
  // 새 항목: 앞뒤 항목의 가운데, 맨 뒤면 앞 항목 뒤, 맨 앞이면 뒤 항목 앞
  const filled: number[] = []
  times.forEach((value, index) => {
    if (value !== null) return void filled.push(value)
    const previous = index > 0 ? filled[index - 1] : null
    const following = times.slice(index + 1).find((later): later is number => later !== null) ?? null
    if (previous !== null && following !== null) filled.push((previous + following) / 2)
    else if (previous !== null) filled.push(Math.min(previous + ITEM_GAP, Math.max(previous, old.end - ITEM_TAIL)))
    else filled.push(Math.max(old.start, (following ?? old.start + ITEM_GAP) - ITEM_GAP))
  })
  filled.sort((a, b) => a - b)
  const last = Math.max(next.start, next.end - ITEM_TAIL)
  const oldLength = old.end - old.start
  const newLength = next.end - next.start
  let placed = filled
  if (moved && Math.abs(newLength - oldLength) < 0.05) placed = filled.map((time) => time + (next.start - old.start))
  else if (moved && filled.some((time) => time < next.start || time > last)) placed = filled.map((time) => next.start + ((time - old.start) * newLength) / Math.max(0.1, oldLength))
  if (placed !== filled) placed = placed.map(round1)
  return placed.map((time) => round3(clamp(time, next.start, last)))
}

/** 소수 몇 자리까지 적힌 숫자인가(셋째 자리까지만 본다) */
function fractionDigits(value: number): number {
  const text = String(round3(Math.abs(value)))
  const dot = text.indexOf('.')
  return dot < 0 || text.includes('e') ? 0 : Math.min(3, text.length - dot - 1)
}

/** 그래픽의 칸을 바꾼다. 딸린 값도 함께 맞춘다: 목록 항목이 나타나는 시각, 숫자의 소수 자리 */
function withFields(graphic: Graphic, fields: GraphicFields): Graphic {
  const next = { ...graphic, ...fields } as Graphic
  if (next.kind === 'list' && graphic.kind === 'list') {
    const itemTimes = listTimes(graphic, next)
    return itemTimes === undefined ? next : { ...next, itemTimes }
  }
  // 숫자를 바꾸면서 소수 자리를 말하지 않았으면 새 숫자에 맞춘다 — 37.5 가 38 로, 3 이 3.0 으로 보이지 않게
  if (next.kind === 'stat' && graphic.kind === 'stat' && next.value !== graphic.value && !('decimals' in fields)) return { ...next, decimals: fractionDigits(next.value) }
  return next
}

export type AssistDoc = { graphics: Graphic[]; theme: ThemeId; script: string; duration: number }

export function applyOps(doc: AssistDoc, ops: AssistOp[], newId: () => string): Omit<AssistDoc, 'duration'> {
  let { graphics, theme, script } = doc
  for (const op of ops) {
    if (op.op === 'update') graphics = graphics.map((graphic) => (graphic.id === op.id ? withFields(graphic, op.fields) : graphic))
    else if (op.op === 'remove') graphics = graphics.filter((graphic) => graphic.id !== op.id)
    else if (op.op === 'theme') theme = op.theme
    else if (op.op === 'replace') script = script.split(op.find).join(op.replace)
    else {
      const base = createGraphic(op.kind, op.start, Math.max(doc.duration, op.end), newId())
      const made = withFields(base, { ...op.fields, start: op.start, end: op.end })
      // 새로 넣는 목록은 맞출 말이 없다: 항목을 고르게 놓는다
      graphics = [...graphics, made.kind === 'list' ? { ...made, itemTimes: spreadTimes(made.start, made.end, made.items.length) } : made]
    }
  }
  return { graphics, theme, script }
}

/**
 * 고치기를 적용해도 그대로인가(같은 값으로 바꾸기 등). 그러면 편집기는 「바꿨어요」 대신 바뀐 것이 없다고 알린다 —
 * AI 의 답 문장은 믿을 수 없어서(할 수 없는 일에도 「했어요」라고 답할 때가 있다), 바뀌었는지는 결과를 견주어 정한다.
 */
export function sameDoc(a: Pick<AssistDoc, 'graphics' | 'theme' | 'script'>, b: Pick<AssistDoc, 'graphics' | 'theme' | 'script'>): boolean {
  return a.theme === b.theme && a.script === b.script && (a.graphics === b.graphics || JSON.stringify(a.graphics) === JSON.stringify(b.graphics))
}

const MAX_GRAPHICS = 60
const MAX_SCRIPT = 6000

/** 편집기가 보낸 작업 요약 검사(서버). 형식이 틀리면 null. 긴 글·많은 그래픽은 자른다. */
export function parseAssistState(raw: unknown): AssistState | null {
  if (!isObject(raw) || !isNumber(raw.duration) || raw.duration <= 0 || typeof raw.script !== 'string' || !Array.isArray(raw.graphics)) return null
  if (typeof raw.theme !== 'string' || !THEME_IDS.has(raw.theme)) return null
  const duration = Math.min(raw.duration, 4 * 60 * 60)
  const portrait = typeof raw.portrait === 'boolean' ? raw.portrait : undefined
  const graphics: CompactGraphic[] = []
  for (const item of raw.graphics.slice(0, MAX_GRAPHICS)) {
    if (!isObject(item) || typeof item.id !== 'string' || !KINDS.includes(item.kind as GraphicKind) || !isNumber(item.start) || !isNumber(item.end)) continue
    const kind = item.kind as GraphicKind
    const fields = cleanFields(kind, item, duration, portrait)
    graphics.push({ ...fields, id: item.id.slice(0, 40), kind, start: round1(clamp(item.start, 0, duration)), end: round1(clamp(item.end, 0, duration)) })
  }
  return { duration, theme: raw.theme as ThemeId, script: raw.script.slice(0, MAX_SCRIPT), graphics, ...(portrait === undefined ? {} : { portrait }) }
}
