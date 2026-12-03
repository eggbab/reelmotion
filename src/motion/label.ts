import { looksBareNoun, markedNoun, stripParticle } from './korean'
import type { FoundNumber } from './numbers'
import { joinJapanese, scriptOf, stripSentenceEnd } from './text'

/**
 * 숫자 그래픽의 설명 글: 큰 숫자 아래에 「무엇의 숫자인지」를 짧게 적는다.
 * 예전에는 문장에서 숫자만 뺀 글을 썼는데, 한국어·일본어에서는 깨진 조각이 됐다
 * (「가격은 12만 9천 원인데 저는 만족합니다」 → 「가격은 9천 원인데 저는 만족합니다」).
 * 지금은 말마다 규칙을 따로 두고, 마땅한 말이 없으면 비운다 — 깨진 글을 화면에 올리지 않는다.
 * 사전 없이 하는 어림이라 완전하지 않다. 규칙을 바꿀 때는 label.test.ts 의 문장들로 확인한다.
 */

const hasDigit = (text: string) => /\d/.test(text)
const chars = (text: string) => [...text].length

/** 숫자가 든 마디의 앞·뒤(쉼표·쌍점에서 나눈다. 1,000 처럼 숫자 안의 쉼표는 나누지 않는다) */
function clauseOf(text: string, n: FoundNumber): { before: string; after: string } {
  const breaks = (i: number) => {
    const ch = text[i]
    if (!/[,;:，、；：—–]/.test(ch)) return false
    return !(ch === ',' && /\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? ''))
  }
  let start = 0
  for (let i = n.index - 1; i >= 0; i--) {
    if (breaks(i)) {
      start = i + 1
      break
    }
  }
  const from = n.index + n.raw.length
  let end = text.length
  for (let i = from; i < text.length; i++) {
    if (breaks(i)) {
      end = i
      break
    }
  }
  return { before: text.slice(start, n.index), after: stripSentenceEnd(text.slice(from, end)) }
}

/* ───────────── 한국어 ───────────── */

const KO_LEAD = new Set('그리고 그래서 하지만 그런데 그러나 다만 또 또한 이로써 그러면 그럼 근데 그러니까 즉 특히 사실 솔직히 참고로 그래도 게다가 결국 물론 아무튼 일단 왜냐하면 그렇지만 따라서 그러다 그런데도 덕분에'.split(' '))
const KO_TIME = /^(오늘|어제|내일|지금|요즘|이제|현재|최근|처음|이번|올해|작년|내년|아침|저녁|밤|낮|평소|예전|옛날|나중|당시|그때|이때)(은|는|에|에는|엔|도|부터|까지)?$/
const KO_PRONOUN = /^(저|나|제|내|우리|저희|너|당신|그|그녀|이것|그것|저것|이거|그거|여기|거기|저기|여러분)(은|는|이|가|도|의)?$/
/** 숫자 바로 앞에 와서 숫자를 꾸미는 말(약 3명, 하루 200명, 연 2.75%) — 이름을 찾을 때 건너뛴다 */
const KO_SKIP = new Set(
  '약 총 연 월 하루 하루에 매일 매달 매년 매주 최대 최소 무려 여전히 거의 대략 평균 딱 겨우 벌써 이미 아직 정말 진짜 고작 단 단돈 각각 모두 전부 다 꼭 좀 조금 바로 그냥 계속 다시 한 두 세 네 또 더 덜 각 매번 매회 한꺼번에 합쳐서 합쳐 자그마치 불과 족히 적어도 많아야 최고 최저 대부분 보통 주로 한달에 일주일에 한번에'.split(' '),
)
const KO_STOP_NOUN = new Set('때 중 것 수 등 쪽 번 개 명 지 그중 이중 전체 모두 각각 서로 정도 가량 이상 이하 미만 대부분 일부 나머지'.split(' '))
/** 「고」「며」로 끝나지만 잇는 말이 아닌 이름 */
const KO_NOUN_GO = new Set('최고 광고 창고 사고 재고 보고 경고 참고 신고 예고 권고 충고 냉장고 금고 차고 원고 피고 숙고 기고 회고 중고 정기고'.split(' '))
const KO_APPROX_AFTER = /^\s*(정도|가량|쯤|이상|이하|가까이|넘게|미만|씩)(?=\s|$)/
const KO_COPULA = /(입니다만|이었습니다|이었어요|이랍니다|이거든요|입니다|이에요|였습니다|였어요|인데요|예요|이죠|이야)$/

const koClean = (word: string) => word.replace(/[,.!?…'"“”‘’()]+$/, '')
/** 「한 그릇에 3천 원」「한 시간에 1만 원」의 「한 ○○에」: 값을 매기는 단위라 무엇의 숫자인지가 아니다 */
const KO_NATIVE_COUNT = /^(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|반)$/
/** 이름이 아닌 꾸미는 말·가리키는 말(설명 글의 끝에 오면 뗀다) */
const KO_ADVERB = new Set(
  '이렇게 그렇게 저렇게 어떻게 이런 그런 저런 얼마나 너무 아주 매우 많이 조금만 빨리 천천히 다시 계속 먼저 같이 함께 바로 그대로 일단 아마 제일 가장 더욱 훨씬 자주 가끔 항상 늘 금방 이미 벌써 아직 드디어 결국 역시 혹시 만약 특히 오히려 차라리 그나마 게다가 심지어 무조건 절대로 절대 반드시'.split(
    ' ',
  ),
)
const KO_POINTER = /^(거기|여기|저기|이거|그거|저거|이것|그것|저것|이쪽|그쪽|저쪽|이때|그때)(에|에서|에다|에는|서|로|으로|까지|부터|도|만)?$/
/** 설명 글의 끝 낱말로 쓸 수 없는 말: 잇는 풀이말(할인받아서) · 꾸미는 말(이렇게) · 가리키는 말(거기에) · 범위 조사(쇼핑까지) */
function koWeak(word: string): boolean {
  const w = koClean(word)
  if (koConnective(w) || KO_ADVERB.has(w) || KO_POINTER.test(w)) return true
  return /(까지|부터|마다|한테|에게|보다|처럼|대로|밖에|조차|마저)$/.test(w) && w.length >= 3
}

function koConnective(word: string): boolean {
  const w = koClean(word)
  if (/(면서|지만|는데|은데|인데|어서|아서|해서|니까|다가|거나|고서)$/.test(w)) return true
  return /(고|며)$/.test(w) && w.length >= 2 && !KO_NOUN_GO.has(w)
}

/** 숫자 앞의 낱말들: 잇는 말·다른 숫자 뒤만 남기고, 앞의 이음말·때·나를 가리키는 말을 뺀다 */
function koBeforeWords(before: string, keepTrail = false): string[] {
  let words = before.trim().split(/\s+/).filter(Boolean)
  for (let i = words.length - 2; i >= 0; i--) {
    if (koConnective(words[i])) {
      words = words.slice(i + 1)
      break
    }
  }
  for (let i = words.length - 1; i >= 0; i--) {
    if (hasDigit(words[i])) {
      words = words.slice(i + 1)
      break
    }
  }
  while (words.length > 0 && (KO_LEAD.has(koClean(words[0])) || KO_TIME.test(koClean(words[0])) || KO_PRONOUN.test(koClean(words[0])))) words.shift()
  if (!keepTrail) {
    for (;;) {
      const last = words[words.length - 1]
      if (last === undefined) break
      if (KO_SKIP.has(koClean(last))) words.pop()
      // 「쌀국수 한 그릇에」→ 쌀국수: 값을 매기는 단위(한 ○○에)는 건너뛴다
      else if (/에$/.test(koClean(last)) && KO_NATIVE_COUNT.test(words[words.length - 2] ?? '')) words.splice(-2)
      else break
    }
  }
  return words
}

/** 숫자 바로 앞에서 「합계」를 알리는 말(총 78만 원 · 다 합쳐서 78만 원) */
const KO_THING = /^(걸|것을|거를|거|게|것이|것은|것도)$/
const KO_TOTAL = /(?:^|\s)(?:총|합쳐서|합쳐|합계|합계는)\s*$/

/** 풀이말이 「○○입니다·○○이에요」일 때의 ○○(앞에 꾸미는 이름이 하나 있으면 함께) */
function koPredicateNoun(sentence: string, from = 0): string {
  const text = stripSentenceEnd(sentence).trim()
  const copula = text.match(KO_COPULA)
  if (!copula) return ''
  const body = text.slice(0, text.length - copula[0].length)
  if (body.length <= from) return ''
  const words = body.slice(from).trim().split(/\s+/).filter(Boolean)
  const last = words[words.length - 1] ?? ''
  if (chars(last) < 2 || hasDigit(last) || KO_STOP_NOUN.has(last)) return ''
  const prev = words[words.length - 2]
  return prev && looksBareNoun(prev) && !KO_SKIP.has(prev) ? `${prev} ${last}` : last
}

/** 숫자 뒤의 「의 ○○」: 3개의 계정 → 계정, 3명의 작은 회사예요 → 작은 회사 */
function koNounAfter(after: string): string {
  const rest = after.replace(KO_APPROX_AFTER, '')
  if (!rest.startsWith('의')) return ''
  const words = rest.slice(1).trim().split(/\s+/).filter(Boolean).slice(0, 3)
  const picked: string[] = []
  for (const word of words) {
    const w = koClean(word)
    const marked = markedNoun(w)
    const copula = w.match(KO_COPULA)
    if (marked !== null) return [...picked, marked].join(' ')
    if (copula && w.length > copula[0].length) return [...picked, w.slice(0, w.length - copula[0].length)].join(' ')
    if (hasDigit(w)) return ''
    picked.push(w)
    if (looksBareNoun(w) && picked.length === words.length) return picked.join(' ')
  }
  return ''
}

/** 낱말 하나가 이름이면 그 이름(조사를 뗀 것), 아니면 '' */
function koNounOf(word: string, particles: 'topic' | 'any'): string {
  const w = koClean(word)
  if (hasDigit(w)) return ''
  const marked = markedNoun(w)
  if (marked !== null) return KO_STOP_NOUN.has(marked) || KO_TIME.test(marked) || KO_PRONOUN.test(marked) ? '' : marked
  const bare = particles === 'any' ? stripParticle(w) : w
  if (!looksBareNoun(bare) || KO_STOP_NOUN.has(bare) || KO_SKIP.has(bare) || KO_TIME.test(bare) || KO_PRONOUN.test(bare)) return ''
  return bare
}

const fitWords = (words: string[], max: number) => {
  const kept = [...words]
  while (kept.length > 1 && chars(kept.join(' ')) > max) kept.shift()
  const joined = kept.join(' ')
  return chars(joined) <= max ? joined : ''
}

function koStatLabel(sentence: string, n: FoundNumber): string {
  const { before, after } = clauseOf(sentence, n)
  const next = sentence[n.index + n.raw.length] ?? ''
  const afterText = after.replace(KO_APPROX_AFTER, '').trim()

  // 퍼센트·배수가 풀이말을 꾸밀 때(37% 더 빨리, 42% 늘었어요): 숫자만 빼도 말이 된다
  if (['%', '%p', '배', 'x'].includes(n.suffix) && (next === '' || /\s/.test(next)) && afterText) {
    const whole = `${koBeforeWords(before, true).join(' ')} ${afterText}`.trim()
    if (!hasDigit(whole) && chars(whole) <= 20 && whole.includes(' ')) return whole
  }

  const words = koBeforeWords(before)
  // 끝에 남은 「할인받아서」「거기에」「쇼핑까지」는 이름이 아니다 — 떼고 그 앞을 본다
  while (words.length > 0 && koWeak(words[words.length - 1])) words.pop()
  const last = words[words.length - 1]
  if (last) {
    const noun = koNounOf(last, 'topic')
    if (noun) return noun
  }
  if (words.length === 0 && KO_TOTAL.test(before)) return '총'

  // 숫자가 주어일 때(15만 원은 비상금입니다 · 80%가 재구매합니다): 풀이말이 설명이다
  const subject = /^(은|는|이|가)(?=\s|$)/.test(after)
  if (subject) {
    const noun = koPredicateNoun(sentence, n.index + n.raw.length)
    if (noun) return noun
    const rest = stripSentenceEnd(sentence.slice(n.index + n.raw.length + 1)).trim()
    if (rest && !hasDigit(rest) && chars(rest) <= 12 && !/[,，]/.test(rest)) return rest
  }

  const counted = koNounAfter(after)
  if (counted) return counted

  // 앞말이 「배터리는 한 번 충전하면」처럼 화제로 시작하면 화제만
  const first = words[0] ? koClean(words[0]) : ''
  if (words.length > 1 && /[은는]$/.test(first)) {
    const topic = koNounOf(first, 'topic')
    if (topic) return topic
  }
  // 「…막타 치는 걸 (하루에 10분씩)」: 끝의 「걸·것을」은 「것」으로 적어야 이름이 된다. 그 말뿐이면 이름이 아니다
  if (words.length > 0 && KO_THING.test(words[words.length - 1])) {
    if (words.length === 1) words.pop()
    else words[words.length - 1] = '것'
  }
  if (words.length > 0) {
    const phrase = fitWords(words.map((word, i) => (i === words.length - 1 ? koClean(word) : word)), 18)
    if (phrase && !KO_STOP_NOUN.has(phrase)) return words.length === 1 ? stripParticle(phrase) : phrase
  }
  const predicate = subject ? '' : koPredicateNoun(sentence, n.index + n.raw.length)
  if (predicate) return predicate
  // 기간(30분 정도 책을 읽어요 · 하루 12시간 일해요): 그동안 하는 일 — 숫자 뒤의 짧은 풀이말을 그대로 쓴다
  if (KO_DURATION.test(n.suffix)) {
    // 숫자에 바로 붙은 조사·끝말(5분도 안 돼서 · 24분이에요)은 하는 일이 아니다 — 띄어 쓴 풀이말만
    const rest = after.replace(KO_APPROX_AFTER, '').replace(/^\s*(동안|만에|째)(?=\s|$)/, '')
    const doing = /^\s/.test(rest) ? stripSentenceEnd(rest).trim() : ''
    if (doing && !hasDigit(doing) && chars(doing) <= 14 && !/[,，]/.test(doing)) return doing
  }
  return ''
}

const KO_DURATION = /^(초|분|시간|일|주|주일|개월|년|년간)$/

function koItemLabel(sentence: string, n: FoundNumber): string {
  const words = koBeforeWords(clauseOf(sentence, n).before)
  while (words.length > 0 && koWeak(words[words.length - 1])) words.pop()
  const last = words[words.length - 1]
  return last ? koNounOf(last, 'any') : ''
}

/* ───────────── 일본어 ───────────── */

type Token = { text: string; word: boolean }
let segmenter: Intl.Segmenter | null = null
function jaTokens(text: string): Token[] {
  segmenter ??= new Intl.Segmenter('ja', { granularity: 'word' })
  return [...segmenter.segment(text)].filter((part) => part.segment.trim() !== '').map((part) => ({ text: part.segment, word: part.isWordLike === true }))
}

const JA_PARTICLE = new Set('は が を に で と も へ や の から まで より って には では とは にも でも とも'.split(' '))
const JA_LEAD = /^(これだけで|それだけで|これで|それで|それから|そのあと|その後|そして|しかし|ただし|ただ|一方で|一方|でも|また|さらに|つまり|実は|正直|ちなみに|なお|なので|だから|すると|そのため|そのうち|このうち|今では|今は|今日は|最近は|現在は|現在|最初は|まずは|まず|次に|最後に)[、,]?/
const JA_TRAIL = /(約|およそ|ほぼ|毎日|毎月|毎年|毎週|年間|月間|月に|年に|週に|一日に|一日|1日|最大|最低|最高|合計|平均|わずか|たった|もう|すでに|なんと|実に|計|月|年)$/
const JA_APPROX_AFTER = new Set('くらい ぐらい ほど 程度 以上 以下 近く 余り 前後'.split(' '))
const JA_STOP = new Set(
  'これ それ あれ ここ そこ こう そう いる ある する なる です ます した して ください 私 僕 俺 今 今日 最近 現在 時 中 こと もの ため よう うち ところ あたり まま じゃあ では ちょうど ゆっくり しっかり だいたい ずっと もっと かなり とても すごく たぶん やっぱり そのまま いつも とりあえず だいぶ ほとんど まだ もう すぐ さっき あと 結構 全然 本当に 本当 実際 一応 多分 絶対 必ず 大体 大抵 時々 たまに いきなり そろそろ ようやく やっと ついに ちょっと 少し たくさん いっぱい きちんと ちゃんと のんびり はっきり すっかり'.split(
    ' ',
  ),
)
/** 설명으로 쓰기에는 뜻이 없는 한 글자(세는 말·때를 가리키는 말): 辞めたい日の1ヶ月 → 「日」 */
const JA_THIN = new Set([...'日時年月週分秒回度目方中間頃際所'])
/** 문장을 끝맺지 않고 잇는 꼴(…いただいて · …使ってから · …ので): 하는 일로 쓰면 말이 끊겨 보인다 */
const JA_UNFINISHED = /(て|で|から|ので|けど|けれど|し|たら|れば|ながら|のに|まま|ように)$/
const JA_COPULA = /(でしょう|でした|である|です|だ)$/
const HAS_KANJI_KATA = /[\p{Script=Han}\p{Script=Katakana}A-Za-z々ー]/u

/** 이름의 조각으로 볼 수 있는 낱말인가(한자·가타카나·영문이 들었거나, 세 글자 이상의 히라가나 이름) */
function jaNounPiece(token: Token | undefined): boolean {
  if (!token || !token.word || JA_PARTICLE.has(token.text) || JA_STOP.has(token.text) || hasDigit(token.text)) return false
  if (HAS_KANJI_KATA.test(token.text)) return !/[にでとへ]$/.test(token.text) || chars(token.text) === 1
  return chars(token.text) >= 3 || ['さん', 'たち', 'ちゃん', 'くん', 'さま'].includes(token.text)
}

/** tokens[end] 에서 왼쪽으로 이어지는 이름 덩어리(物価の上昇率 · 家賃と固定費 · 政策金利) */
function jaNounEndingAt(tokens: Token[], end: number): string {
  if (!jaNounPiece(tokens[end])) return ''
  let start = end
  for (;;) {
    if (jaNounPiece(tokens[start - 1])) start -= 1
    else if (['の', 'と', '・'].includes(tokens[start - 1]?.text ?? '') && jaNounPiece(tokens[start - 2])) start -= 2
    else break
  }
  let parts = tokens.slice(start, end + 1)
  while (chars(parts.map((token) => token.text).join('')) > 12 && parts.length > 1) parts = parts.slice(1)
  while (parts.length > 0 && ['の', 'と', '・'].includes(parts[0].text)) parts = parts.slice(1)
  const noun = parts.map((token) => token.text).join('')
  return JA_THIN.has(noun) ? '' : noun
}

/** 앞말에서 앞의 이음말과, 숫자를 꾸미는 끝말(約·毎月)을 뗀다. 다른 숫자가 있으면 그 뒤만 */
function jaBefore(before: string, keepTrail = false): string {
  let text = before.trim().replace(/^.*\d[^\s、,]*/u, '')
  for (let previous = ''; previous !== text; ) {
    previous = text
    text = text.replace(JA_LEAD, '')
  }
  if (!keepTrail) {
    for (let previous = ''; previous !== text; ) {
      previous = text
      text = text.replace(JA_TRAIL, '')
    }
  }
  return text
}

function jaAdjacentNoun(before: string, particles: string[]): string {
  const tokens = jaTokens(before)
  const last = tokens[tokens.length - 1]
  if (!last) return ''
  if (particles.includes(last.text)) return jaNounEndingAt(tokens, tokens.length - 2)
  return jaNounEndingAt(tokens, tokens.length - 1)
}

function jaPredicateNoun(sentence: string, from: number): string {
  const text = stripSentenceEnd(sentence).trim()
  const copula = text.match(JA_COPULA)
  if (!copula) return ''
  const body = text.slice(from, text.length - copula[0].length)
  const tokens = jaTokens(body)
  return jaNounEndingAt(tokens, tokens.length - 1)
}

function jaStatLabel(sentence: string, n: FoundNumber): string {
  const { before, after } = clauseOf(sentence, n)
  const afterTokens = jaTokens(after)
  const first = afterTokens[0]?.text ?? ''

  // 퍼센트·배수가 풀이말을 꾸밀 때(0.25%引き上げました): 숫자만 빼도 말이 된다
  if (['%', '%p', '倍', '割'].includes(n.suffix) && first && !JA_PARTICLE.has(first) && !JA_APPROX_AFTER.has(first) && !/^(です|だ|でし)/.test(first)) {
    const whole = `${jaBefore(before, true)}${after.trim()}`
    if (!hasDigit(whole) && chars(whole) <= 22 && chars(whole) > chars(after.trim())) return whole
  }

  const head = jaBefore(before)
  const adjacent = jaAdjacentNoun(head, ['は', 'が', 'を', 'も', 'の'])
  if (adjacent) return adjacent

  // 숫자가 주어일 때(80%がリピーターです)
  if (first === 'は' || first === 'が') {
    const noun = jaPredicateNoun(sentence, n.index + n.raw.length + 1)
    if (noun) return noun
  }

  // 숫자 뒤의 「の○○」(7000の島々 · 200人くらいのお客さん)
  let at = 0
  while (JA_APPROX_AFTER.has(afterTokens[at]?.text ?? '')) at += 1
  if (afterTokens[at]?.text === 'の') {
    // 「の」 뒤만 본다(앞의 くらい·ほど 까지 이어 붙이지 않게)
    const rest = afterTokens.slice(at + 1)
    let end = 0
    while (jaNounPiece(rest[end + 1])) end += 1
    const noun = jaNounEndingAt(rest, end)
    if (noun) return noun
  }

  // 앞말의 화제(バッテリーは一回の充電で → バッテリー)
  const tokens = jaTokens(head)
  const topicAt = tokens.findIndex((token, i) => token.text === 'は' && i > 0)
  if (topicAt > 0) {
    const topic = jaNounEndingAt(tokens, topicAt - 1)
    if (topic) return topic
    // 낱말 나누기가 이름을 쪼갠 때(重さ → 重·さ): 「は」 앞의 짧은 글을 그대로
    const raw = tokens.slice(0, topicAt).map((token) => token.text).join('')
    if (chars(raw) >= 2 && chars(raw) <= 8 && HAS_KANJI_KATA.test(raw) && !/[をにでがと、,]/.test(raw) && !JA_STOP.has(raw)) return raw
  }
  const phrase = head.replace(/(には|では|とは|からは|までは|は|が|を|に|で|と|も|へ|の)+$/u, '')
  // 이름으로 끝나는 말만(今のところ · じゃあ今日 · ゆっくり 로 끝나면 설명이 아니다)
  const phraseTokens = jaTokens(phrase)
  if (phrase && !hasDigit(phrase) && chars(phrase) <= 14 && !JA_STOP.has(phrase) && jaNounPiece(phraseTokens[phraseTokens.length - 1])) return phrase
  const predicate = jaPredicateNoun(sentence, n.index + n.raw.length)
  if (predicate) return predicate
  // 期間(30分くらい本を読みます · 12時間働きます): その間にすること — 数字の後ろの短い述語をそのまま使う
  if (JA_DURATION.test(n.suffix)) {
    let at = 0
    while (JA_APPROX_AFTER.has(afterTokens[at]?.text ?? '') || ['間', 'も', 'ずつ'].includes(afterTokens[at]?.text ?? '')) at += 1
    const doing = stripSentenceEnd(afterTokens.slice(at).map((token) => token.text).join(''))
    if (doing && !hasDigit(doing) && chars(doing) <= 14 && !/^(は|が|を|に|で|の|と|も|です|だ|でし|なん|目)/.test(doing) && !JA_UNFINISHED.test(doing)) return doing
  }
  return ''
}

const JA_DURATION = /^(秒|分|時間|日|日間|週間|か月|ヶ月|カ月|ケ月|年|年間)$/

function jaItemLabel(sentence: string, n: FoundNumber): string {
  return jaAdjacentNoun(jaBefore(clauseOf(sentence, n).before), ['は', 'が', 'を', 'も', 'の', 'で', 'に', 'と', 'や'])
}

/* ───────────── 영어 ───────────── */

const EN_FILLER =
  /^(?:and|but|so|well|now|then|also|plus|honestly|basically|actually|literally|okay|ok|yes|yeah|look|listen|see|here's how|here’s how|here is how|this is how|that's how|that’s how|that's why|that’s why|which is why|it turns out|turns out|i think|i mean|you know|in fact|the truth is|let's say|let’s say|say|suppose|imagine)[,\s]+/i
/** 숫자 앞에서 크기를 견주는 말(for less than 2 euros · up to 4%) — 설명 끝에 남으면 뗀다 */
const EN_COMPARE = new Set('less more fewer under over about around nearly almost just only least most up down roughly approximately'.split(' '))
/** 새 마디를 여는 말: 그 뒤가 숫자의 마디다(The headline is that revenue grew 42%) */
const EN_OPENER = new Set('that because and but so which when if while where although though since'.split(' '))
/** 숫자 바로 앞에 와도 설명에서 빼는 낱말(by 8% → 8%), 설명 끝에 홀로 남으면 떼는 낱말 */
const EN_TRAIL = new Set('a an the of in on at by to for from with about over under than just only nearly almost around roughly up down per is are was were be been it its and or but that which who as into onto off out some my your our their his her this these those'.split(' '))
/** 뒤 구절을 여기서 끊는다 */
const EN_BREAK = new Set('in on at by for from to into over with during since per than and but or which that while when because so as until before after through within across'.split(' '))
/** 숫자 뒤 첫 낱말이 이것이면 숫자가 「세는 것」이 아니라 꾸미는 말이다(37% faster, 42% last year) */
const EN_ADVERBIAL = new Set(
  [...EN_BREAK, ...'faster slower more less fewer higher lower better worse bigger smaller longer shorter cheaper quicker earlier later off ago last next this every each is are was were will would can could has have had do does did not i we you they he she it'.split(' ')],
)
const EN_PRONOUN = new Set('i we you they he she it my our your their his her its me us them'.split(' '))

const enWords = (text: string) =>
  stripSentenceEnd(text)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
const enKey = (word: string) => word.toLowerCase().replace(/[^a-z'’]/g, '')

function enStripFiller(text: string): string {
  let out = text.trim()
  for (let previous = ''; previous !== out; ) {
    previous = out
    out = out.replace(EN_FILLER, '')
  }
  return out
}

function enTrimTrail(words: string[]): string[] {
  const kept = [...words]
  while (kept.length > 0 && EN_TRAIL.has(enKey(kept[kept.length - 1]))) kept.pop()
  return kept
}

function enStatLabel(sentence: string, n: FoundNumber): string {
  const { before, after } = clauseOf(sentence, n)
  // 「10-step routine」: 붙임표로 이은 말은 숫자가 세는 것이다(붙임표는 떼고 읽는다)
  const afterWords = enWords(after.replace(/^-(?=\p{L})/u, ''))
  const allBefore = enWords(before)
  const beforeWords = enTrimTrail(allBefore)
  // 「went up to 4%」: 떼어 낸 끝말에 up·down 이 있었으면 되살린다(뜻이 그 낱말에 있다)
  const direction = allBefore.slice(beforeWords.length).find((word) => ['up', 'down'].includes(enKey(word)))
  const first = afterWords[0] ? enKey(afterWords[0]) : ''

  // 숫자가 세는 것이 뒤에 올 때(5 nights a week · 40 miles of protected lanes · 20% of every paycheck)
  if (first && (first === 'of' || !EN_ADVERBIAL.has(first))) {
    // 마디가 다섯 낱말 안에서 끝나면 끝까지(people never check their settings), 길면 앞의 네 낱말
    const run: string[] = []
    for (const word of afterWords) {
      if ((run.length > 0 && EN_BREAK.has(enKey(word))) || hasDigit(word) || run.length > 5) break
      run.push(word)
    }
    const picked = run.length <= 5 ? run : run.slice(0, 4)
    const phrase = enTrimTrail(picked).join(' ')
    if (phrase && !hasDigit(phrase) && (first !== 'of' || picked.length > 1)) return phrase
  }

  // 숫자가 꾸미는 말일 때(Our revenue grew 42% last year): 숫자만 빼도 말이 된다
  const whole = enTrimTrail(enWords(enStripFiller([...beforeWords, ...(direction ? [direction] : []), ...afterWords].join(' ')))).join(' ')
  if (whole && !hasDigit(whole) && whole.includes(' ') && whole.length <= 36) return whole

  // 그러면 다른 숫자가 남거나 너무 길 때: 앞말만 — 견주는 말(for less than)을 떼고, 새 마디를 여는 말(that·because) 뒤만 본다
  let head = enTrimTrail(enWords(enStripFiller(beforeWords.join(' '))))
  while (head.length > 0 && (EN_COMPARE.has(enKey(head[head.length - 1])) || EN_TRAIL.has(enKey(head[head.length - 1])))) head.pop()
  for (let i = head.length - 2; i >= 0; i--) {
    if (EN_OPENER.has(enKey(head[i]))) {
      head = head.slice(i + 1)
      break
    }
  }
  // 길면 끝 낱말들이 아니라 마디의 머리(누가 무엇을): 「I had the best custard tart | of my life」
  if (head.length > 5) {
    let cut = Math.min(head.length, 6)
    for (let i = 3; i < Math.min(head.length, 7); i++) {
      const key = enKey(head[i])
      if (EN_BREAK.has(key) || key === 'of') {
        cut = i
        break
      }
    }
    head = enTrimTrail(head.slice(0, cut))
  }
  if (head.length > 0 && !hasDigit(head.join(' ')) && head.some((word) => !EN_PRONOUN.has(enKey(word)) && !EN_TRAIL.has(enKey(word)))) return head.join(' ')
  return ''
}

function enItemLabel(_sentence: string, n: FoundNumber): string {
  const ok = (word: string) => word !== '' && !hasDigit(word) && !EN_TRAIL.has(enKey(word)) && !EN_ADVERBIAL.has(enKey(word)) && !EN_PRONOUN.has(enKey(word))
  // 「Apple 30%」처럼 이름이 앞에 오면 앞 낱말, 「30 apples」처럼 단위 없는 숫자 뒤에 오면 뒤 낱말
  if (n.after && !n.suffix && !n.prefix && ok(n.after)) return n.after
  return ok(n.before) ? n.before : ''
}

/* ───────────── 고르기 ───────────── */

const tidy = (text: string) =>
  text
    .replace(/\s+([,.!?。、])/g, '$1')
    .replace(/[,\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[,.\s]+/, '')
    .trim()

/** 숫자 그래픽의 설명 글. 마땅한 말이 없으면 '' */
export function statLabel(sentence: string, n: FoundNumber): string {
  const script = scriptOf(sentence)
  const label = script === 'ko' ? koStatLabel(sentence, n) : script === 'ja' ? jaStatLabel(sentence, n) : enStatLabel(sentence, n)
  return joinJapanese(tidy(label))
}

/** 막대 하나의 이름표(짧은 이름). 마땅한 말이 없으면 '' */
export function itemLabel(sentence: string, n: FoundNumber): string {
  const script = scriptOf(sentence)
  const label = script === 'ko' ? koItemLabel(sentence, n) : script === 'ja' ? jaItemLabel(sentence, n) : enItemLabel(sentence, n)
  return joinJapanese(tidy(label))
}
