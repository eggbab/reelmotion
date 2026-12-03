/**
 * 글 다듬기 가운데 화면(캔버스) 없이 되는 것. 자동 배치(direct.ts)가 쓰는데, 그 규칙은 앱 서버의 커넥터도 쓰므로
 * 브라우저 전용 코드(paint.ts)와 떼어 둔다.
 */

/** 그래픽 안에 들어갈 수 없을 만큼 긴 글은 줄여서 끝에 … 을 붙인다 */
export function clampText(text: string, max: number): string {
  const chars = [...text.trim()]
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text.trim()
}

/** 문장 끝 부호 */
const END_MARKS = '.!?…。！？~'

/**
 * 글 끝에 붙은 문장 부호(와 그 뒤의 빈칸)를 뗀다. 끝에 부호가 없으면 그대로 돌려준다.
 * 정규식 `[.!?…]+\s*$` 로 하면 부호가 길게 이어진 글(「~~~~…x」)에서 글자 수의 제곱만큼 걸린다 —
 * 커넥터는 누구나 부를 수 있어서, 그런 글 한 통이 서버를 20초 멈출 수 있었다(2026-12-03 보안 점검). 그래서 끝에서부터 손으로 센다.
 */
export function stripSentenceEnd(text: string, marks: string = END_MARKS): string {
  let end = text.length
  while (end > 0 && /\s/.test(text[end - 1])) end--
  let cut = end
  while (cut > 0 && marks.includes(text[cut - 1])) cut--
  return cut === end ? text : text.slice(0, cut)
}

export type Script = 'en' | 'ko' | 'ja'

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const HANGUL = /\p{Script=Hangul}/u
const HAN = /\p{Script=Han}/u

/** 글자를 보고 어느 말인지 어림한다: 가나가 있으면 일본어, 한글이 있으면 한국어, 한자만 있으면 일본어, 아니면 영어 */
export function scriptOf(text: string): Script {
  if (KANA.test(text)) return 'ja'
  if (HANGUL.test(text)) return 'ko'
  if (HAN.test(text)) return 'ja'
  return 'en'
}

const SPACED = /\s/

/** 긴 글을 max 글자 안으로 줄인다. 띄어 쓰는 말은 낱말 사이에서 자르고 … 을 붙인다(낱말 가운데서 자르지 않는다). */
export function fitText(text: string, max: number): string {
  const trimmed = text.trim()
  const all = [...trimmed]
  if (all.length <= max) return trimmed
  const head = all.slice(0, max - 1).join('')
  // 잘린 곳이 낱말 가운데면 앞 낱말 끝으로 물러난다(너무 많이 물러나면 그대로 자른다)
  if (SPACED.test(trimmed) && !SPACED.test(all[max - 1])) {
    const space = head.lastIndexOf(' ')
    if (space >= Math.floor(max * 0.5)) return `${head.slice(0, space).replace(/[,;:，、\s]+$/, '')}…`
  }
  return `${head.trimEnd().replace(/[,;:，、]+$/, '')}…`
}

/** 뒤에 올 말을 기다리는 낱말: 줄인 글이 여기서 끝나면 말이 끊겨 보인다(「…for the…」) */
const EN_DANGLING = new Set(
  'the a an of to for in on at by with from and or but so that which who as is are was were be my your our their his her its this these those every each whole very just only into over about than then if when while because how what why where up out off'.split(
    ' ',
  ),
)
/** 한국어에서 뒤를 꾸미거나 받는 말: 「제가」「추천하는」「소설이」「무조건」 */
const KO_DANGLING = /(?:는|은|던|을|를|이|가|의|할|한|된|될|운|인|런|떤)$/
const KO_DANGLING_WORD = new Set('무조건 정말 진짜 너무 아주 가장 제일 더 꼭 다 잘 안 못 막 좀 딱 또 왜 그냥 바로 이 그 저 제 내 한 두 세'.split(' '))

/** 「…」으로 줄인 글의 끝을 말이 끊기지 않는 낱말로 물린다(절반보다 짧아지면 그대로 둔다) */
function settle(text: string): string {
  if (!text.endsWith('…') || !SPACED.test(text)) return text
  const words = text.slice(0, -1).trim().split(/\s+/)
  const least = Math.ceil([...text].length / 2)
  const english = scriptOf(text) === 'en'
  const dangling = (word: string) => {
    const bare = word.replace(/[,;:，、]+$/, '')
    return english ? EN_DANGLING.has(bare.toLowerCase()) : KO_DANGLING_WORD.has(bare) || KO_DANGLING.test(bare)
  }
  let keep = words.length
  while (keep > 1 && dangling(words[keep - 1])) keep--
  const kept = words.slice(0, keep).join(' ').replace(/[,;:，、\s]+$/, '')
  return keep < words.length && [...kept].length >= least ? `${kept}…` : text
}

/** 마디에서 끊은 글이 말을 잇는 꼴인가(If … · …는데요 · …ので): 그러면 끝에 … 을 붙여 이어지는 말임을 알린다 */
const CONTINUES = {
  en: /^(?:if|when|while|because|although|though|since|after|before|as|once|unless|whenever|until)\b/i,
  ko: /(?:데요?|서|니까|지만|면|다가|려고|고요?|거든요|때)$/,
  ja: /(?:ので|から|けど|けれど|ですが|ますが|たら|れば|ながら|のに|て|で|し)$/,
}

/**
 * 제목으로 쓸 글: 길면 쉼표 같은 마디에서 끊고, 마디가 없으면 낱말 사이에서 끊어 … 을 붙인다.
 * 끊은 마디가 너무 짧으면(영어 10자·한글 5자 미만) 마디로 치지 않는다. 마디가 말을 잇는 꼴이면(…는데요) … 을 붙인다.
 * … 으로 줄일 때는 말이 끊긴 자리(the · 제가)에서 끝내지 않는다.
 */
export function fitTitle(text: string, max: number): string {
  const trimmed = text.trim()
  if ([...trimmed].length <= max) return trimmed
  const head = [...trimmed].slice(0, max).join('')
  const breakAt = Math.max(head.lastIndexOf(','), head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf(';'), head.lastIndexOf(' — '), head.lastIndexOf(' – '))
  const clause = head.slice(0, Math.max(0, breakAt)).trim()
  const script = scriptOf(trimmed)
  if ([...clause].length >= (script === 'en' ? 10 : 5)) return CONTINUES[script].test(clause) ? `${clause}…` : clause
  return settle(fitText(trimmed, max))
}

/** 숫자를 화면에 적는 꼴: 세 자리마다 쉼표, 정한 자릿수의 소수 */
export function formatNumber(value: number, decimals: number): string {
  const fixed = value.toFixed(decimals)
  const [whole, part] = fixed.split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return part ? `${grouped}.${part}` : grouped
}

const JA_CHAR = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー々'
const JA_GAP = new RegExp(`(?<=[${JA_CHAR}、。「」])\\s+(?=[${JA_CHAR}0-9「」])|(?<=[0-9%])\\s+(?=[${JA_CHAR}])`, 'gu')

/**
 * 일본어 글에서 낱말 사이의 빈칸을 없앤다. 일본어 대본은 자막이 끊길 자리를 빈칸으로 적곤 하는데(「多くの人が 37% 早く」),
 * 그래픽의 글에는 그 빈칸이 어색하다. 영어·한국어 글은 그대로 둔다.
 */
export function joinJapanese(text: string): string {
  return scriptOf(text) === 'ja' ? text.replace(JA_GAP, '') : text
}
