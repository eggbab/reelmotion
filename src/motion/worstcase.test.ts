import { describe, expect, it } from 'vitest'
import { scriptToWords } from '../captions/segment'
import { MAX_SCRIPT, planFromScript } from '../connect/plan'
import { MAX_SENTENCE_CHARS, MAX_SENTENCE_WORDS, direct, splitSentences } from './direct'
import { stripSentenceEnd } from './text'

/**
 * 일부러 만든 고약한 글에도 자동 배치가 금방 끝나는지 잰다.
 * 커넥터(server/app/connect.ts)는 로그인 없이 누구나 부를 수 있고 앱 서버는 한 줄로 일한다 — 글 한 통이 오래 걸리면 그동안 로그인·저장이 모두 멈춘다.
 * 2026-12-03 보안 점검에서 6,000자 글 한 통이 20초(「~」가 이어진 글), 6초(숫자가 이어진 글)를 잡아먹었다. 고친 뒤에는 0.02초.
 * 한도(LIMIT_MS)는 느린 기계에서도 넘지 않게 넉넉히 잡았다 — 넘으면 글자 수의 제곱으로 느려지는 규칙이 다시 생긴 것이다.
 */
const LIMIT_MS = 1500

const timed = (script: string) => {
  const started = performance.now()
  const plan = planFromScript(script, {})
  return { ms: performance.now() - started, plan }
}

const fill = (parts: string[]) => {
  const each = Math.floor(MAX_SCRIPT / parts.length)
  return parts
    .map((part) => part.repeat(Math.max(1, Math.floor(each / part.length))))
    .join('')
    .slice(0, MAX_SCRIPT)
}

/** 점검에서 실제로 서버를 멈춘 글과, 그 뒤에 훑어본 2만 4천 가지 모양에서 가장 느렸던 것들 */
const KNOWN: [string, string][] = [
  ['숫자 999개 + 「~」 3,999개 (점검: 20.9초)', `가 ${'1 '.repeat(999)}${'~'.repeat(3999)}x`],
  ['같은 글, 일본어', `が ${'1 '.repeat(999)}${'~'.repeat(3999)}x`],
  ['같은 글, 영어', `a ${'1 '.repeat(999)}${'~'.repeat(3999)}x`],
  ['숫자 3,999자 + 「2일」 1,000번 (점검: 5.9초)', `${'1'.repeat(3999)}가${'2일'.repeat(1000)}`],
  ['숫자 3,999자 + 「2분」 1,000번', `${'1'.repeat(3999)}가${'2분'.repeat(1000)}`],
  ['숫자만 3,000개', '1 '.repeat(3000)],
  ['한국어 낱말과 숫자 1,500쌍', '가 1 '.repeat(1500)],
  ['일본어 숫자와 조사 3,000쌍', '1が'.repeat(3000)],
  ['조사 「을」 5,900자 + 자기소개', `안녕하세요 ${'을'.repeat(5900)} 김철이라고 합니다`],
  ['마침표 5,990개', `${'.'.repeat(5990)}a`],
  ['여는 따옴표 6,000개', '"'.repeat(6000)],
  ['짧은 문장 2,000개', 'a. '.repeat(2000)],
  ['목록 표시 2,000개', '1. '.repeat(2000)],
  ['숫자 문장 1,000개', '가 5개. '.repeat(1000)],
  ['글로 적은 수 500개', 'two percent '.repeat(500)],
  ['가나 6,000자', 'あ'.repeat(6000)],
  ['숫자와 가나', fill(['1 あ'])],
  ['순서 말과 조사', fill(['첫째 の'])],
]

/** 씨앗이 정해진 난수(시험이 날마다 같은 글을 만든다) */
function seeded(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const ATOMS = ['1', '1 ', '12,345 ', '$', '%', '~', '.', '. ', ', ', '、', '。', ' ', '\n', 'a ', 'I am Bob ', 'the ', 'first, ', 'twenty ', 'percent ', 'point ', '"', '「', '」', '가 ', '을', '는 ', '만', '억', '2일', '3월', '2분', '6시', '개 ', '입니다 ', '라고 합니다 ', '안녕하세요 ', 'は', 'の', 'です', 'と申します', 'あ', 'ア', '漢', '万', '円', '5人', '3割', '에서 ', 'から', 'from 9 to 3 ', '첫째 ', 'まず', ':', '—', '😀']

describe('고약한 글에도 자동 배치는 금방 끝난다', () => {
  it.each(KNOWN)('%s', (_name, script) => {
    expect(script.length).toBeLessThanOrEqual(MAX_SCRIPT)
    timed('warm up 42% of it.')
    const { ms, plan } = timed(script)
    expect(plan.ok).toBe(true)
    expect(ms).toBeLessThan(LIMIT_MS)
  })

  it('조각을 아무렇게나 이어 붙인 글 300개', () => {
    const random = seeded(20261203)
    let worst = { ms: 0, script: '' }
    for (let n = 0; n < 300; n++) {
      let script = ''
      while (script.length < MAX_SCRIPT) {
        const atom = ATOMS[Math.floor(random() * ATOMS.length)]
        // 대부분 조금씩, 가끔 아주 길게 되풀이한다(긴 줄이 느린 규칙을 드러낸다)
        const times = random() < 0.15 ? 200 + Math.floor(random() * 3000) : 1 + Math.floor(random() * 6)
        script += atom.repeat(times)
      }
      script = script.slice(0, MAX_SCRIPT)
      const { ms } = timed(script)
      if (ms > worst.ms) worst = { ms, script }
    }
    expect(worst.ms, `가장 느린 글: ${JSON.stringify(worst.script.slice(0, 120))}…`).toBeLessThan(LIMIT_MS)
  })
})

describe('편집기에 붙여 넣는 아주 긴 글(커넥터의 6,000자 한도가 없는 곳)', () => {
  // 고치기 전: 히라가나 20만 자에 7.4초, 80만 자에 2분(낱말 나누기가 글자 수의 제곱으로 느려졌다)
  it.each([
    ['히라가나만 20만 자', 'あ'.repeat(200_000)],
    ['숫자와 조사 10만 쌍', '1が'.repeat(100_000)],
    ['「~」 10만 자가 든 글', `가 ${'1 '.repeat(50_000)}${'~'.repeat(100_000)}x`],
  ])('%s', (_name, script) => {
    const started = performance.now()
    direct(scriptToWords(script, 1800))
    expect(performance.now() - started).toBeLessThan(4000)
  })
})

describe('문장 나누기 — 끝없이 긴 문장은 없다', () => {
  const words = (script: string) => scriptToWords(script, 600)

  it('부호도 쉼도 없는 긴 말을 한도 안에서 나눈다(낱말은 하나도 잃지 않는다)', () => {
    const script = Array.from({ length: 500 }, (_, i) => `word${i}`).join(' ')
    const sentences = splitSentences(words(script))
    expect(sentences.length).toBeGreaterThan(1)
    for (const sentence of sentences) {
      expect(sentence.words.length).toBeLessThanOrEqual(MAX_SENTENCE_WORDS)
      expect(sentence.text.length).toBeLessThanOrEqual(MAX_SENTENCE_CHARS)
    }
    expect(sentences.map((sentence) => sentence.text).join(' ')).toBe(script)
  })

  it('쉼표가 있으면 쉼표 뒤에서 끊는다', () => {
    const script = [...Array.from({ length: 60 }, (_, i) => `a${i}`), 'here,', ...Array.from({ length: 60 }, (_, i) => `b${i}`)].join(' ')
    const sentences = splitSentences(words(script))
    expect(sentences[0].text.endsWith('here,')).toBe(true)
    expect(sentences[1].text.startsWith('b0')).toBe(true)
  })

  it('쉼표가 없으면 가장 길게 쉰 곳에서 끊는다', () => {
    const list = Array.from({ length: 100 }, (_, i) => ({ text: `w${i}`, start: i * 0.3 + (i >= 70 ? 0.4 : 0), end: i * 0.3 + 0.25 + (i >= 70 ? 0.4 : 0) }))
    const sentences = splitSentences(list)
    expect(sentences[0].words.length).toBe(70)
  })

  it('일본어처럼 붙여 쓰는 말도 글자 수 한도 안에서 나눈다', () => {
    const script = '今日は天気がいいので散歩に行きます'.repeat(60)
    const sentences = splitSentences(words(script))
    for (const sentence of sentences) expect(sentence.text.length).toBeLessThanOrEqual(MAX_SENTENCE_CHARS)
    expect(sentences.map((sentence) => sentence.text).join('')).toBe(script)
  })

  it('보통 길이의 문장은 그대로 둔다', () => {
    const script = 'This is a perfectly ordinary sentence with a few words, and a comma. Here is another one.'
    expect(splitSentences(words(script)).map((sentence) => sentence.text)).toEqual(['This is a perfectly ordinary sentence with a few words, and a comma.', 'Here is another one.'])
  })

  it('빈칸 없는 글자 덩어리(낱말 하나가 한도를 넘는 것)에서는 그래픽을 찾지 않는다 — 자막만 남는다', () => {
    const graphics = direct(words(`${'5개'.repeat(400)} 그리고 매출이 42% 늘었습니다.`))
    expect(graphics.filter((graphic) => graphic.kind !== 'captions').every((graphic) => graphic.kind === 'stat')).toBe(true)
    expect(direct(words('"'.repeat(3000))).map((graphic) => graphic.kind)).toEqual(['captions'])
  })
})

describe('문장 끝 부호 떼기', () => {
  it('끝의 부호와 그 뒤 빈칸을 뗀다', () => {
    expect(stripSentenceEnd('정말요?! ')).toBe('정말요')
    expect(stripSentenceEnd('そうです。')).toBe('そうです')
    expect(stripSentenceEnd('Wait…')).toBe('Wait')
  })
  it('부호가 없으면 그대로(끝의 빈칸도)', () => {
    expect(stripSentenceEnd('hello ')).toBe('hello ')
    expect(stripSentenceEnd('')).toBe('')
  })
  it('가운데 부호는 두고, 고른 부호만 뗀다', () => {
    expect(stripSentenceEnd('a.b.c.')).toBe('a.b.c')
    expect(stripSentenceEnd('좋아요~', '.!?')).toBe('좋아요~')
  })
  it('부호가 길게 이어져도 금방 끝난다', () => {
    const started = performance.now()
    for (let i = 0; i < 200; i++) stripSentenceEnd(`${'~'.repeat(100_000)}x`)
    expect(performance.now() - started).toBeLessThan(500)
  })
})
