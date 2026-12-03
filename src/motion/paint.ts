import type { Stroke, Theme } from './types'

/**
 * 그리는 판. u 는 크기의 기본 단위(짧은 변의 1.3%). 모든 크기를 u 로 적어 세로·가로 영상에서 같은 비율로 보이게 한다.
 * 1.3 은 실제 영상 위에 얹어 보고 정한 값이다(1% 는 작아 보였다).
 */
export const UNIT = 0.013
export type Frame = { ctx: CanvasRenderingContext2D; w: number; h: number; u: number; portrait: boolean }

/** 세로 영상인가(그래픽을 가운데에 놓는다). 거의 정사각형인 영상은 가로로 본다 — 편집기의 「위치」 고르기도 이것을 쓴다. */
export const isPortrait = (w: number, h: number) => h > w * 1.05

export function makeFrame(ctx: CanvasRenderingContext2D, w: number, h: number): Frame {
  return { ctx, w, h, u: Math.min(w, h) * UNIT, portrait: isPortrait(w, h) }
}

export function fontString(family: string, size: number, weight: number, italic = false): string {
  return `${italic ? 'italic ' : ''}${weight} ${Math.max(1, Math.round(size))}px ${family}`
}

const CJK = /[぀-ヿ㐀-鿿가-힯]/

/** 줄 첫머리에 오면 안 되는 글자: 닫는 문장 부호·닫는 괄호·긴소리표·작은 가나 */
const NO_LINE_START = /^[、。，．,.!?！？:;：；)\]}）］｝」』】〉》〕…‥ー〜～・%％々ゝゞぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ]$/u
/** 줄 끝에 남으면 안 되는 글자: 여는 괄호 */
const NO_LINE_END = /^[([{（［｛「『【〈《〔]$/u
/** 사이를 끊지 않는 글자: 숫자·영문과 그 안의 쉼표·점 (「12,800」「3.5」「iPhone」) */
const LATIN_RUN = /^[0-9A-Za-z.,]$/
const DIGIT = /^[0-9]$/
/** 줄 바꿀 자리를 찾느라 앞줄에서 데려올 수 있는 글자 수. 이보다 긴 숫자·영문은 원래 자리에서 끊는다. */
const CARRY_MAX = 8

/**
 * 띄어 쓰지 않는 글(일본어)을 글자 단위로 자를 때 자리를 고른다: [이 줄에 남길 글, 다음 줄로 데려갈 글].
 * 쉼표·마침표·닫는 괄호로 줄을 시작하지 않고, 여는 괄호로 줄을 끝내지 않으며, 숫자와 그 단위(「12,800円」)를 가르지 않는다.
 * 넘치는 글자를 줄 끝에 매달지 않고 앞 글자를 다음 줄로 데려간다 — 줄이 정한 폭을 넘지 않아야 얼굴을 피하는 계산이 맞는다.
 */
function settleBreak(chunk: string, next: string): [string, string] {
  const chars = [...chunk]
  const carried: string[] = []
  let first = next
  while (chars.length > 0) {
    const last = chars[chars.length - 1]
    const glued =
      NO_LINE_START.test(first) ||
      NO_LINE_END.test(last) ||
      (LATIN_RUN.test(last) && LATIN_RUN.test(first)) ||
      (DIGIT.test(last) && CJK.test(first))
    if (!glued) return [chars.join(''), carried.join('')]
    if (chars.length === 1 || carried.length >= CARRY_MAX) break
    carried.unshift(last)
    first = last
    chars.pop()
  }
  return [chunk, '']
}

/** 가나·한자가 든 글: 띄어 쓰지 않아 어디서든 줄을 바꿀 수 있다(한글 낱말은 가운데를 끊지 않는다) */
const FLOWING = /[぀-ヿ㐀-鿿]/
const HIRAGANA = /^[ぁ-ゖゝゞ]+$/
const HIRAGANA_FIRST = /^[ぁ-ゖゝゞ]/
/** 「お話し」「ご利用」처럼 높임의 お·ご 로 시작하는 낱말은 히라가나로 시작해도 새 마디다 */
const HONORIFIC_WORD = /^[おご][㐀-鿿]/
const PREFIX = /^[おご]$/
const HAN_LAST = /[㐀-鿿]$/
const HAN_WORD = /^[㐀-鿿]{2,}$/
const KATAKANA_WORD = /^[ァ-ヺー]{2,}$/
const HAN_FIRST = /^[㐀-鿿]/
const SENTENCE_MARK = /[、。，．！？!?…]$/
const CLOSING_BRACKET = /[)\]}）］｝」』】〉》〕]$/

type WordSegmenter = { segment(text: string): Iterable<{ segment: string }> }
let segmenter: WordSegmenter | null | undefined

/** 브라우저에 든 낱말 나누기(일본어 사전). 없으면(아주 오래된 브라우저) 글자 하나를 낱말로 본다. */
function wordsOf(run: string): string[] {
  if (segmenter === undefined) {
    const maker = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: 'word' }) => WordSegmenter }).Segmenter
    segmenter = maker ? new maker('ja', { granularity: 'word' }) : null
  }
  return segmenter ? [...segmenter.segment(run)].map((part) => part.segment) : [...run]
}

const phraseCache = new Map<string, string[]>()

/**
 * 띄어 쓰지 않는 글(일본어)을 말마디로 나눈다 — 줄은 마디 사이에서 바꾼다(「ま/ず」「買い/物」처럼 낱말 가운데를 끊지 않는다).
 * 마디는 「뜻 있는 낱말 + 뒤따르는 조사·어미」다: 조사·어미(히라가나 낱말) 다음에 한자·가타카나·숫자·영문으로 시작하는
 * 낱말이 오면 거기가 마디의 경계이고, 쉼표·마침표 뒤와 한자말·가타카나말이 맞닿은 곳도 경계다.
 * 품사를 모르고 글자 종류만 보는 어림이라, 확실한 자리만 경계로 삼는다
 * (「学び|方」「振り|返り」처럼 한자와 가나가 섞인 낱말 뒤는 붙여 둔다).
 */
export function phrasesOf(run: string): string[] {
  const cached = phraseCache.get(run)
  if (cached) return cached
  const words = wordsOf(run)
  const phrases: string[] = []
  let phrase = ''
  let last = ''
  for (const [index, word] of words.entries()) {
    const first = [...word][0] ?? ''
    const tail = [...last].pop() ?? ''
    // 사전이 「お|得」처럼 높임말을 떼어 놓기도 한다: 혼자 선 お·ご 다음이 한자면 거기서 낱말이 시작한다
    const honorific = HONORIFIC_WORD.test(word) || (PREFIX.test(word) && HAN_FIRST.test(words[index + 1] ?? ''))
    const starts =
      phrase !== '' &&
      !NO_LINE_START.test(first) &&
      !NO_LINE_END.test(tail) &&
      (SENTENCE_MARK.test(last) ||
        NO_LINE_END.test(first) ||
        ((HIRAGANA.test(last) || CLOSING_BRACKET.test(last)) && !PREFIX.test(last) && (!HIRAGANA_FIRST.test(word) || honorific)) ||
        // 한자말과 가타카나말이 이어진 곳(「買い物|ルール」「コスト|削減」). 한 글자 한자는 뒤에 붙는 말(「ユーザー数」)이라 떼지 않는다.
        (HAN_LAST.test(last) && KATAKANA_WORD.test(word)) ||
        (KATAKANA_WORD.test(last) && HAN_WORD.test(word)))
    if (starts) {
      phrases.push(phrase)
      phrase = ''
    }
    phrase += word
    last = word
  }
  if (phrase) phrases.push(phrase)
  if (phraseCache.size > 400) phraseCache.clear()
  phraseCache.set(run, phrases)
  return phrases
}

function wrapWith(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, phrased: boolean): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  const lines: string[] = []
  const fits = (value: string) => ctx.measureText(value).width <= maxWidth
  let line = ''
  for (const word of words) {
    const joined = line ? `${line} ${word}` : word
    if (fits(joined)) {
      line = joined
      continue
    }
    const flowing = FLOWING.test(word)
    if (!flowing && (!CJK.test(word) || fits(word))) {
      if (line) lines.push(line)
      line = word
      continue
    }
    // 한 줄보다 긴 한글 낱말은 새 줄에서 글자 단위로, 일본어는 지금 줄의 남은 자리부터 채운다
    if (!flowing && line) {
      lines.push(line)
      line = ''
    }
    let lead = line ? `${line} ` : ''
    let chunk = ''
    for (const unit of phrased && flowing ? phrasesOf(word) : [word]) {
      if (fits(lead + chunk + unit)) {
        chunk += unit
        continue
      }
      if (phrased && (lead || chunk) && fits(unit)) {
        lines.push((lead + chunk).trimEnd())
        lead = ''
        chunk = unit
        continue
      }
      for (const char of unit) {
        if ((lead || chunk) && !fits(lead + chunk + char)) {
          if (!chunk) {
            lines.push(lead.trimEnd())
          } else {
            const [kept, carried] = settleBreak(chunk, char)
            lines.push(lead + kept)
            chunk = carried
          }
          lead = ''
        }
        chunk += char
      }
    }
    line = lead + chunk
  }
  if (line) lines.push(line)
  return lines
}

/**
 * 띄어쓰기 단위로 줄을 나눈다. 띄어 쓰지 않는 글(일본어)은 지금 줄의 남은 자리부터 채우고(「AI で仕事が…」의 「AI」가
 * 혼자 한 줄을 차지하지 않는다), 줄 수가 늘지 않으면 말마디 사이에서 줄을 바꾼다. 줄 수가 늘면 글자 단위로 채운다.
 */
export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const tight = wrapWith(ctx, text, maxWidth, false)
  if (!FLOWING.test(text)) return tight
  const phrased = wrapWith(ctx, text, maxWidth, true)
  return phrased.length <= tight.length ? phrased : tight
}

/** 줄 수가 늘더라도 말마디 사이에서만 줄을 바꾼다(한 줄보다 긴 마디만 글자 단위로). 제목이 글자를 줄여서라도 깔끔하게 나눌 때 쓴다. */
export function wrapPhrases(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  return wrapWith(ctx, text, maxWidth, true)
}

/**
 * 여러 줄인 글의 줄 길이를 고르게 한다(제목용). 줄 수는 그대로 두고, 그 줄 수가 나오는 가장 좁은 폭으로 다시 나눈다 —
 * 폭에 맞춰 차례로 채우기만 하면 마지막 줄에 「す。」나 「out」 하나만 남는다.
 */
export function balanceLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, wrap: typeof wrapText = wrapText): string[] {
  const lines = wrap(ctx, text, maxWidth)
  if (lines.length < 2) return lines
  const widest = (rows: string[]) => Math.max(...rows.map((row) => ctx.measureText(row).width))
  // 한 줄보다 긴 낱말이 있으면 처음부터 폭을 넘는다. 고르게 한 결과가 그보다 더 넘치지만 않으면 된다.
  const limit = Math.max(maxWidth, widest(lines))
  let best = lines
  let low = maxWidth / (lines.length + 1)
  let high = maxWidth
  for (let step = 0; step < 7; step++) {
    const width = (low + high) / 2
    const tried = wrap(ctx, text, width)
    if (tried.length <= lines.length && widest(tried) <= limit) {
      best = tried
      high = width
    } else {
      low = width
    }
  }
  return best
}

/**
 * 줄을 나누되 maxLines 를 넘으면 마지막 줄 끝을 … 로 줄인다.
 * 예전에는 넘친 줄을 그냥 버려서 「세우지 마세요」의 「마세요」가 사라지는 식으로 뜻이 바뀌었다.
 */
export function fitLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const lines = wrapText(ctx, text, maxWidth)
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  kept[maxLines - 1] = fitLine(ctx, `${kept[maxLines - 1]}…`, maxWidth, true)
  return kept
}

/** 한 줄에 맞춘다: 넘치면 끝을 … 로 줄인다 */
export function fitLine(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, ellipsis = false): string {
  if (!ellipsis && ctx.measureText(text).width <= maxWidth) return text
  let chars = [...text.replace(/…$/, '')]
  let out = `${chars.join('').trimEnd()}…`
  while (chars.length > 1 && ctx.measureText(out).width > maxWidth) {
    chars = chars.slice(0, -1)
    out = `${chars.join('').trimEnd()}…`
  }
  return out
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, Math.max(0, w), Math.max(0, h), Math.max(0, Math.min(r, w / 2, h / 2)))
}

/** 디자인 묶음에 맞는 판을 깐다. none 이면 아무것도 깔지 않는다. */
export function fillPanel(f: Frame, theme: Theme, x: number, y: number, w: number, h: number, radius = theme.radius * f.u) {
  const { ctx } = f
  if (theme.panel === 'none' || w <= 0 || h <= 0) return
  ctx.save()
  if (theme.panel === 'glass') {
    ctx.shadowColor = 'rgba(0,0,0,0.35)'
    ctx.shadowBlur = 3 * f.u
    ctx.shadowOffsetY = 0.8 * f.u
  } else {
    ctx.shadowColor = 'rgba(0,0,0,0.18)'
    ctx.shadowBlur = 2 * f.u
    ctx.shadowOffsetY = 0.4 * f.u
  }
  roundRect(ctx, x, y, w, h, radius)
  ctx.fillStyle = theme.paper
  ctx.fill()
  ctx.shadowColor = 'transparent'
  if (theme.panel === 'glass') {
    ctx.lineWidth = Math.max(1, 0.12 * f.u)
    ctx.strokeStyle = 'rgba(255,255,255,0.14)'
    ctx.stroke()
  }
  ctx.restore()
}

/** 글자 색: 판이 있으면 판 위 색, 없으면 영상 위 색 */
export function textColor(theme: Theme): string {
  return theme.panel === 'none' ? theme.onVideo : theme.ink
}

/**
 * 테두리(바깥부터) → 채우기 순서로 글자를 그린다.
 * 판이 없는 묶음에서 테두리도 없으면 영상 위에서 읽히도록 그림자를 준다.
 */
export function drawText(
  f: Frame,
  text: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  outline: Stroke[],
  shadow: boolean,
) {
  const { ctx } = f
  ctx.save()
  ctx.lineJoin = 'round'
  for (const stroke of outline) {
    ctx.strokeStyle = stroke.color
    ctx.lineWidth = stroke.width * size
    ctx.strokeText(text, x, y)
  }
  if (shadow && outline.length === 0) {
    ctx.shadowColor = 'rgba(0,0,0,0.6)'
    ctx.shadowBlur = size * 0.4
    ctx.shadowOffsetY = size * 0.04
  }
  ctx.fillStyle = fill
  ctx.fillText(text, x, y)
  ctx.restore()
}

/** 판이 없는 묶음이면 영상 위 글자로 본다(그림자나 테두리가 필요) */
export const needsShadow = (theme: Theme) => theme.panel === 'none'

export function caseFor(theme: Theme, text: string): string {
  return theme.upper ? text.toUpperCase() : text
}

export { clampText } from './text'
