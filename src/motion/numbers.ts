import { stripParticle } from './korean'

/** 문장에서 찾은 숫자 하나 */
export type FoundNumber = {
  value: number
  prefix: string
  suffix: string
  decimals: number
  /** 원문에서 숫자가 차지한 부분(단위까지: 「12만 9천 원」, 「349 dollars」) */
  raw: string
  index: number
  /** 숫자 바로 앞 낱말(조사·문장 부호를 뗀 것). 막대 이름표로 쓴다 */
  before: string
  /** 숫자(단위 포함) 바로 뒤에 빈칸 하나 두고 이어지는 낱말. 사이에 쉼표 등이 있으면 비운다 */
  after: string
}

const NUMBER = /([$€£¥₩])?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g

/** 한국어·일본어의 큰 단위 */
const BIG: Record<string, number> = { 조: 1e12, 억: 1e8, 만: 1e4, 천: 1e3, 兆: 1e12, 億: 1e8, 万: 1e4, 千: 1e3 }

// 숫자 바로 뒤에 붙는 세는 말. 긴 것부터 적는다(개월이 개보다 먼저). 화면에 그대로 붙여 보여 준다.
const KO_UNITS =
  '킬로미터 킬로그램 센티미터 퍼센트 칼로리 킬로 미터 그램 리터 개월 년간 주년 개국 인분 스푼 번째 단계 가지 달러 유로 시간 마리 원 명 개 부 건 대 장 권 회 번 점 위 등 층 잔 병 편 곳 컵 평 년 분 초 일 주 살 세 배 끼 쪽 인'.split(' ')
const JA_UNITS =
  'パーセント ポイント リットル メートル グラム ページ キロ ドル 種類 ヶ月間 か月間 ヶ月 か月 カ月 ケ月 週間 時間 日間 年間 分間 秒間 円 人 個 点 年 分 秒 日 回 倍 位 階 冊 杯 本 枚 台 匹 歳 才 件 割 度 名 社 店 校 曲 話 品'.split(' ')
const LATIN_UNITS = ['kcal', 'kg', 'km', 'cm', 'mm', 'ml', 'GB', 'MB', 'TB', 'fps', 'mph', 'x', '×', 'k', 'K', 'M', 'B']
/** 큰 단위 뒤에(빈칸 하나까지 두고) 올 수 있는 세는 말: 3만 명, 12만 원, 25万円 */
const AFTER_BIG_KO = /^\s?(원|명|개|부|건|대|장|권|회|번|가구|달러|마리|곳|편)/
const AFTER_BIG_JA = /^(円|人|個|件|台|部|冊|回|ドル|名|社)/

const WORD_UNITS: [RegExp, string][] = [
  [/^\s*percentage points?\b/i, '%p'],
  [/^\s*(?:percent|per cent)\b/i, '%'],
  [/^\s*million\b/i, 'M'],
  [/^\s*billion\b/i, 'B'],
  [/^\s*thousand\b/i, 'K'],
  [/^\s*times\b/i, 'x'],
]
/** 말로 적은 돈 단위 → 기호(pounds 는 무게일 수 있어 뺐다) */
const CURRENCY_WORDS: [RegExp, string][] = [
  [/^\s+(?:dollars?|bucks|usd)\b/i, '$'],
  [/^\s+euros?\b/i, '€'],
  [/^\s+yen\b/i, '¥'],
]

const PERCENT: [RegExp, string][] = [
  [/^\s?[%％]\s?(?:포인트|ポイント|[pP](?![A-Za-z]))/, '%p'],
  [/^\s?퍼센트\s?포인트/, '%p'],
  [/^\s?[%％]대/, '%대'],
  [/^\s?[%％]台/, '%台'],
  [/^\s?[%％]/, '%'],
  [/^\s?(?:퍼센트|프로(?![가-힣]))/, '%'],
  [/^\s?パーセント/, '%'],
]

/** 숫자에 바로 붙어도 세는 말이 아닌 것(조사·잇는 말): 90을, 120に, 7000の → 단위 없는 숫자 */
const KO_PARTICLE = /^(은|는|이|가|을|를|의|도|에|로|으로|과|와|만|보다|부터|까지|처럼|씩|쯤|밖에|조차|마저|라고|이라고|라는|이라는|입니다|이에요|예요|이다|이고|이며|이면|이죠|이야|인\s|나\s|다\.?$|요\.?$)/
const JA_PARTICLE = /^(は|が|を|に|の|で|と|も|へ|や|から|まで|より|だ|です|でした|くらい|ぐらい|ほど|以上|以下)/
const CJK = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

const toNumber = (digits: string) => Number(digits.replace(/,/g, ''))

/**
 * 뒤에 번호가 붙는 이름(tram 28 · gate 12 · page 3 · Level 5 · iPhone 15): 세는 숫자가 아니라 이름의 일부다.
 * 단위도 돈 기호도 없는 숫자 앞에 이 말이 오면 숫자 그래픽으로 만들지 않는다.
 */
const ID_NOUN =
  /\b(?:tram|bus|line|route|room|gate|page|chapter|episode|season|level|platform|track|flight|highway|interstate|exit|version|number|no\.?|apartment|apt\.?|suite|terminal|pier|seat|booth|studio|iphone|ipad|galaxy|pixel|windows|ios|android|playstation|ps|xbox|fifa|formula|covid|section|article|act|scene|lesson|volume|vol\.?|ep\.?|ch\.?|rule|tip|step|stage|phase|round|grade|zone|area|model|series|channel|district|ward)\s*#?\s*$/i

/** 「半」「반」을 붙일 수 있는 단위(1時間半 · 2년 반) */
const JA_HALF_UNIT = /^(?:時間|ヶ月|か月|カ月|ケ月|年|日|分|週間|倍)$/
const KO_HALF_UNIT = /^(?:시간|개월|년|주|배|일|분)$/
const KO_HALF = /^\s?반(?:(?=이나|만에|정도|동안|쯤|씩|이|을|은|도)|(?![가-힣]))/
/** 단위 뒤에 붙어 뜻을 바꾸는 말: 6日目(몇 번째) · 2ヶ月前 · 3年後 · 3일째 */
const JA_ORDINAL_UNIT = /^(?:回|日|年|人|個|本|件|位|度|冊|枚|台|話|曲|ヶ月|か月|カ月|ケ月|週間)$/
const JA_TIME_UNIT = /^(?:年|ヶ月|か月|カ月|ケ月|日|時間|分|秒|週間)$/
const KO_ORDINAL_UNIT = /^(?:일|주|개월|년|번|회|시간)$/

/** 숫자 앞에서 보는 글자 수: 앞 낱말(막대 이름표)과 「3월 15일」「6시 30분」의 앞쪽을 알아보는 데 쓴다 */
const HEAD_WINDOW = 48

/** 큰 단위가 이어진 수를 읽는다: 12만 9천 → 129,000 (만 단위로 12.9), 3억 5천만 → 3.5억, 1億2000万 → 1.2億 */
function readBig(n: number, tail: string): { total: number; unit: string; used: number; plain: boolean } | null {
  const head = tail.match(/^(조|억|천만|만|천|兆|億|千万|万|千)/)
  if (!head) return null
  let used = head[0].length
  let total: number
  let unit: string
  /** 큰 단위 뒤에 숫자가 그대로 이어졌는가(1万2800 · 1만 2800): 그러면 만 단위로 줄이지 않고 다 적는다 */
  let plain = false
  const more = (pattern: RegExp, scale: number) => {
    const m = tail.slice(used).match(pattern)
    if (!m) return false
    total += toNumber(m[1]) * scale
    used += m[0].length
    return true
  }
  switch (head[0]) {
    case '조':
    case '兆':
      unit = head[0]
      total = n * 1e12
      void more(head[0] === '조' ? /^\s?(\d[\d,]*)억/ : /^(\d[\d,]*)億/, 1e8)
      break
    case '억':
      unit = '억'
      total = n * 1e8
      // 「1억 2천」은 흔히 1억 2천만을 뜻한다
      void (more(/^\s?(\d[\d,]*)천만/, 1e7) || more(/^\s?(\d[\d,]*)만/, 1e4) || more(/^\s?(\d[\d,]*)천(?!\s?만)/, 1e7))
      break
    case '億':
      unit = '億'
      total = n * 1e8
      void (more(/^(\d[\d,]*)千万/, 1e7) || more(/^(\d[\d,]*)万/, 1e4))
      break
    case '천만':
      unit = '만'
      total = n * 1e7
      break
    case '千万':
      unit = '万'
      total = n * 1e7
      break
    case '만':
      unit = '만'
      total = n * 1e4
      if (!more(/^\s?(\d[\d,]*)천(?!\s?만)/, 1e3)) plain = more(/^\s?(\d{3,4}|\d,\d{3})(?![\d,.])/, 1)
      break
    case '万':
      unit = '万'
      total = n * 1e4
      if (!more(/^(\d[\d,]*)千/, 1e3)) plain = more(/^(\d{3,4}|\d,\d{3})(?![\d,.])/, 1)
      break
    default:
      unit = head[0]
      total = n * 1e3
  }
  return { total, unit, used, plain }
}

/** 보여 줄 자릿수: 정수면 0, 아니면 소수 둘째 자리까지 필요한 만큼 */
function neededDecimals(value: number): number {
  const rounded = Math.round(value * 100) / 100
  if (Number.isInteger(rounded)) return 0
  return Number.isInteger(Math.round(rounded * 100) / 10) ? 1 : 2
}

export function findNumbers(text: string): FoundNumber[] {
  const found: FoundNumber[] = []
  let consumed = 0
  for (const match of text.matchAll(NUMBER)) {
    const [whole, currency = '', digits] = match
    const index = match.index ?? 0
    // 앞 숫자의 일부(12만 9천 의 9)거나, 이름에 붙은 숫자(MP3·H264)면 건너뛴다
    if (index < consumed) continue
    const digitsAt = index + whole.length - digits.length
    if (/[A-Za-z]/.test(text[digitsAt - 1] ?? '')) continue

    const tail = text.slice(index + whole.length)
    let value = toNumber(digits)
    let decimals = digits.includes('.') ? digits.split('.')[1].length : 0
    let prefix = currency
    let suffix = ''
    let used = 0

    // 「3박 5일」「2泊3日」은 한 덩어리, 「4096分の1」「4096분의 1」은 분수다 — 뒤 숫자까지 함께 읽는다
    const nights = currency ? null : (tail.match(/^박\s?(\d{1,2})일/) ?? tail.match(/^泊(\d{1,2})日/))
    const fraction = currency || nights ? null : (tail.match(/^分の(\d{1,4})(?!\d)/) ?? tail.match(/^분의\s?(\d{1,4})(?!\d)/))
    const big = nights || fraction ? null : readBig(value, tail)
    const percent = big || nights || fraction ? undefined : PERCENT.find(([pattern]) => pattern.test(tail))
    if (nights) {
      const korean = tail.startsWith('박')
      prefix = `${digits}${korean ? '박 ' : '泊'}`
      value = toNumber(nights[1])
      decimals = 0
      suffix = korean ? '일' : '日'
      used = nights[0].length
    } else if (fraction) {
      prefix = `${fraction[1]}/`
      used = fraction[0].length
    } else if (big) {
      used = big.used
      const japanese = '兆億万千'.includes(big.unit)
      const small = tail.slice(used).match(japanese ? AFTER_BIG_JA : AFTER_BIG_KO)
      if (big.plain) {
        // 1万2800円 → 12,800円: 만 단위로 줄이면 소수 둘째 자리에서 잘려 틀린 수가 된다
        value = big.total
        decimals = 0
        suffix = small ? small[1] : ''
      } else {
        value = big.total / BIG[big.unit]
        decimals = neededDecimals(value)
        value = Math.round(value * 100) / 100
        suffix = small ? `${big.unit}${japanese ? '' : ' '}${small[1]}` : big.unit
      }
      if (small) used += small[0].length
    } else if (percent) {
      suffix = percent[1]
      used = tail.match(percent[0])![0].length
    } else {
      const unit = [...KO_UNITS, ...JA_UNITS].find((item) => tail.startsWith(item)) ?? LATIN_UNITS.find((item) => tail.startsWith(item) && !/[A-Za-z]/.test(tail[item.length] ?? ''))
      if (unit) {
        suffix = unit === '×' ? 'x' : unit
        used = unit.length
        const rest = tail.slice(used)
        if (decimals === 0 && JA_HALF_UNIT.test(unit) && rest.startsWith('半') && !/^半(?:分|額|年|日|数|端|袖|径|島|角|熟|永久)/.test(rest)) {
          value += 0.5
          decimals = 1
          used += 1
        } else if (decimals === 0 && KO_HALF_UNIT.test(unit) && KO_HALF.test(rest)) {
          value += 0.5
          decimals = 1
          used += rest.match(KO_HALF)![0].length
        }
        const more = tail.slice(used)
        if (JA_ORDINAL_UNIT.test(unit) && more.startsWith('目')) {
          suffix += '目'
          used += 1
        } else if (JA_TIME_UNIT.test(unit) && /^[前後](?![半期者方向])/.test(more)) {
          suffix += more[0]
          used += 1
        } else if (KO_ORDINAL_UNIT.test(unit) && more.startsWith('째')) {
          suffix += '째'
          used += 1
        }
      } else {
        for (const [pattern, symbol] of WORD_UNITS) {
          const word = tail.match(pattern)
          if (word) {
            suffix = symbol
            used = word[0].length
            break
          }
        }
      }
      // 세는 말도 조사도 아닌 글자가 바로 붙어 있으면 시각·날짜·번호다(10시, 3월, 2호선, 5G, 4th) — 숫자 그래픽으로 만들지 않는다
      if (!suffix) {
        const next = tail[0] ?? ''
        if (/[A-Za-z]/.test(next)) continue
        if (CJK.test(next) && !KO_PARTICLE.test(tail) && !JA_PARTICLE.test(tail)) continue
      }
    }
    // 말로 적은 돈 단위(349 dollars, 85 million dollar)
    if (!prefix) {
      for (const [pattern, symbol] of CURRENCY_WORDS) {
        const word = tail.slice(used).match(pattern)
        if (word) {
          prefix = symbol
          used += word[0].length
          break
        }
      }
    }

    // 숫자가 시작하는 곳(돈 기호가 있으면 기호부터). 정규식은 앞의 빈칸 하나까지 물기 때문에 따로 센다.
    const at = currency ? index : digitsAt
    // 숫자 바로 앞의 글만 본다(HEAD_WINDOW 글자). 글 전체를 숫자마다 다시 훑으면 숫자가 많은 긴 글에서 글자 수의 제곱만큼 걸린다
    // — 「1111…(4,000자)가2일2일2일…」 한 통이 서버를 6초 멈췄다(2026-12-03 보안 점검).
    const headText = text.slice(Math.max(0, at - HEAD_WINDOW), at)
    const looksLikeYear = !prefix && (suffix === '' || suffix === '년' || suffix === '年') && /^(19|20)\d{2}$/.test(digits)
    const identifier = !prefix && suffix === '' && decimals === 0 && ID_NOUN.test(headText)
    // 3월 15일, 6시 30분, 3月10日, 6時30分 — 날짜와 시각
    const dateOrTime = (suffix === '일' && /\d+월\s*$/.test(headText)) || (suffix === '분' && /\d+시\s*$/.test(headText)) || (suffix === '日' && /\d+月$/.test(headText)) || (suffix === '分' && /\d+時$/.test(headText))
    consumed = index + whole.length + used
    if (!Number.isFinite(value) || looksLikeYear || dateOrTime || identifier) continue

    const head = headText.trim().split(/\s+/)
    const before = stripParticle((head[head.length - 1] ?? '').replace(/[,.:;!?、。]+$/, '')).replace(/(は|が|の|を|も)$/, '')
    const rest = text.slice(consumed)
    const after = rest.match(/^\s+(\p{L}[\p{L}'’-]*)/u)?.[1] ?? ''
    found.push({ value, prefix, suffix, decimals, raw: text.slice(at, consumed), index: at, before, after })
  }
  return found
}
