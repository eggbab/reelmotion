import { joinWords } from '../captions/segment'
import type { Word } from '../captions/types'
import { hasBatchim, looksBareNoun } from './korean'
import { itemLabel, statLabel } from './label'
import { findNumbers } from './numbers'
import { spellNumbers } from './spelled'
import type { FoundNumber } from './numbers'
import { clampText, fitText, fitTitle, formatNumber, joinJapanese, scriptOf, stripSentenceEnd } from './text'
import type { Graphic } from './types'

export type Sentence = { words: Word[]; text: string; start: number; end: number }

const SENTENCE_END = /[.!?。！？]$/
/** 마침표로 끝나도 문장 끝이 아닌 말: 호칭과 줄임말(「I'm Dr. Amara Okafor」를 「I'm Dr.」에서 끊지 않는다) */
const ABBREVIATION = /^(?:Dr|Mr|Mrs|Ms|Prof|St|Mt|vs|e\.g|i\.e)\.$/
const GAP_SECONDS = 0.7
/**
 * 한 문장으로 다루는 가장 긴 글(글자)과 낱말 수. 마침표도 쉼도 없이 길게 이어진 말(부호 없는 받아쓰기, 줄글로 붙여 넣은 대본)은
 * 이 안에서 나눈다 — 쉼표가 있으면 쉼표 뒤, 없으면 가장 길게 쉰 곳, 그것도 없으면 그 자리에서.
 * 문장마다 하는 일(숫자·이름·인용 찾기)이 글 길이에 묶이도록 하는 한도이기도 하다: 문장 하나가 끝없이 길면 그 일이
 * 글자 수의 제곱으로 늘어, 일부러 만든 글 한 통이 서버를 멈출 수 있었다(2026-12-03 보안 점검 — worstcase.test.ts 가 잰다).
 */
export const MAX_SENTENCE_CHARS = 400
export const MAX_SENTENCE_WORDS = 80
const CLAUSE_END = /[,，、;；:：]$/

/** 너무 긴 낱말 줄을 어디서 끊을지: 뒤쪽 절반에서 쉼표로 끝나는 낱말 뒤 → 가장 길게 쉰 곳(0.25초 넘게) → 맨 끝 */
function softBreak(words: Word[]): number {
  const half = Math.floor(words.length / 2)
  for (let k = words.length - 1; k >= half; k--) if (CLAUSE_END.test(words[k].text)) return k + 1
  let best = words.length
  let widest = 0.25
  for (let k = half; k < words.length - 1; k++) {
    const gap = words[k + 1].start - words[k].end
    if (gap > widest) {
      widest = gap
      best = k + 1
    }
  }
  return best
}

const joinedLength = (words: Word[]) => words.reduce((sum, word, i) => sum + word.text.length + (i < words.length - 1 && !word.joinNext ? 1 : 0), 0)

export function splitSentences(words: Word[]): Sentence[] {
  const sentences: Sentence[] = []
  let current: Word[] = []
  let chars = 0
  const push = (part: Word[]) => {
    if (part.length === 0) return
    sentences.push({ words: part, text: joinWords(part), start: part[0].start, end: part[part.length - 1].end })
  }
  const flush = () => {
    push(current)
    current = []
    chars = 0
  }
  words.forEach((word, i) => {
    const glue = () => (current.length > 0 && !current[current.length - 1].joinNext ? 1 : 0)
    // 이 낱말을 넣으면 한도를 넘는 동안 앞을 끊어 낸다(끊을 때마다 한 낱말 이상 줄어든다)
    while (current.length > 0 && (current.length >= MAX_SENTENCE_WORDS || chars + glue() + word.text.length > MAX_SENTENCE_CHARS)) {
      const cut = softBreak(current)
      const rest = current.slice(cut)
      push(current.slice(0, cut))
      current = rest
      chars = joinedLength(rest)
    }
    chars += glue() + word.text.length
    current.push(word)
    const next = words[i + 1]
    if ((SENTENCE_END.test(word.text) && !(next && ABBREVIATION.test(word.text))) || word.lineEnd || (next && next.start - word.end > GAP_SECONDS)) flush()
  })
  flush()
  return sentences
}

/* ───────────── 자기소개 → 이름 띠 ───────────── */

type Intro = { name: string; role: string }

/** 이름 앞에 붙는 호칭: 호칭까지가 이름이다(「I'm Dr. Amara Okafor」를 「Dr」로 자르지 않는다) */
const EN_HONORIFIC = "(?:(?:Dr|Mr|Mrs|Ms|Prof|Professor|Coach|Chef)\\.?\\s+)?"
const EN_NAME = new RegExp(`\\b(?:[Ii]['’]m|[Ii] am|[Mm]y name is|[Mm]y name['’]s|[Tt]his is)\\s+(${EN_HONORIFIC}\\p{Lu}[\\p{L}'-]+(?:\\s+\\p{Lu}[\\p{L}'-]+)?)`, 'u')
/** 이름 바로 뒤에 이어지는 하는 일: 「, a product designer」「 and I'm a product designer at a small startup」 */
const EN_ROLE = /^,?\s*(?:and\s+)?(?:(?:i'm|i’m|i am)\s+)?(?:a|an)\s+([\p{L}\s-]{2,40}?)(?:[.,!?]|$)/iu
/** 관사 없이 붙인 직함(「, co-founder and CEO of Loopwell,」): 직함 낱말이 들어 있을 때만 하는 일로 읽는다(「, welcome back」은 아니다) */
const EN_BARE_ROLE = /^,\s*(?:(?:the|your)\s+)?([\p{L}\s-]{2,48}?)(?:[.,!?]|$)/u
const EN_ROLE_NOUN =
  /\b(?:founder|co-?founder|ceo|cto|cfo|coo|owner|director|manager|designer|developer|engineer|physician|doctor|nurse|teacher|professor|coach|trainer|author|writer|editor|host|creator|chef|photographer|consultant|analyst|researcher|scientist|lawyer|attorney|accountant|therapist|dentist|pharmacist|architect|artist|producer|president|partner|lead|head|chief|officer|recruiter|headhunter|instructor|specialist|strategist|marketer|stylist|nutritionist|dietitian|psychologist|pediatrician|surgeon|journalist|reporter|filmmaker|musician|streamer|youtuber|podcaster|entrepreneur|investor|advisor|adviser|tutor|mentor)\b/i
/** 인사 뒤의 「it's Marcus」: 인사로 시작한 문장에서만, 요일·달·흔한 말은 이름이 아니다 */
const EN_GREETING = /^(?:hey|hi|hello|yo|howdy|what['’]?s up|good (?:morning|afternoon|evening)|welcome back|welcome)\b/i
const EN_ITS = /^[^.!?]{0,36}?\bit['’]s\s+(?:your (?:girl|boy|host),?\s+)?(\p{Lu}\p{Ll}+(?:\s+\p{Lu}\p{Ll}+)?)(?=\s*(?:[,.!]|$)|\s+(?:and|here|again|back)\b)/u
const EN_NOT_NAME =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|Christmas|Halloween|Thanksgiving|Easter|Day|Time|Part|Episode|Week|Me|Us|Your|My|The|A|An|So|Not|Just|Really|Finally|Almost|Still|Been|Going|Good|Great|Hot|Cold|Late|Early|Game|Story|Review|Giveaway|Launch|Moving|Race|Summer|Winter|Spring|Fall|Autumn|New|Black|Cyber|Super|Valentine|Mother|Father|Here|Back|Now|Official|Happening|True|Over|Done|Live)\b/

function enRole(rest: string): string {
  const withArticle = rest.match(EN_ROLE)
  if (withArticle) return withArticle[1].trim()
  const bare = rest.match(EN_BARE_ROLE)
  return bare && EN_ROLE_NOUN.test(bare[1]) ? bare[1].trim() : ''
}

function enIntro(text: string): Intro | null {
  const match = text.match(EN_NAME)
  if (match) return { name: match[1].replace(/\s+/g, ' ').trim(), role: enRole(text.slice((match.index ?? 0) + match[0].length)) }
  if (!EN_GREETING.test(text)) return null
  const its = text.match(EN_ITS)
  if (!its || EN_NOT_NAME.test(its[1])) return null
  return { name: its[1].trim(), role: enRole(text.slice((its.index ?? 0) + its[0].length)) }
}

/** 한국 성씨의 첫 글자(흔한 것). 「…입니다」만으로는 이름인지 알 수 없어, 성으로 시작하는 2~4글자만 이름으로 본다. */
const KO_SURNAME = new Set([...'김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용'])
/** 성씨 글자로 시작하지만 이름이 아닌 흔한 말(직업·호칭·보통 말) */
const KO_NOT_NAME = new Set(
  '주부 유튜버 선생님 이사 조종사 기자 성우 배우 변호사 원장 강사 연구원 공무원 은행원 소방관 모델 마케터 기획자 고등학생 중학생 신입 인턴 주임 이모 고모 이번 이것 이거 여기 이제 오늘 정말 지금 우리 하나 이름 안녕 여러분 구독자 이상 이하 최고 한국 서울 주인공 고객 성공 전문가 정도 조금 이런 이렇게 한번 한편 모두 모든 이유 이후 이전 이미 이웃 유명 유일 전부 전체 정답 정보 정리 조건 조사 주제 주말 주로 지난 진짜 차이 하루 한국인 현재 강아지 고양이 기회 기본 기분 기억 남자 여자 남편 노력 문제 방법 배경 변화 서비스 선택 설명 성장 소개 손님 신청 안내 양쪽 여행 연습 영상 오래 원래 유지 인기 인생 임신 장점 전공 제목 제품 주문 지원 채널 천천히 추천 편집 하지만 한국어 현실 이야기 마지막 마음 마찬가지 문의 민원 반대 방송 방식 배달 백수 선배 선수 성격 성적 소식 소리 손해 송금 신랑 신부 신입생 심리 안전 양보 어른 엄마 여름 연락 연애 오후 오전 용기 우리나라 우선 유학 은퇴 이동 이득 이력서 이메일 이벤트 인사 인터뷰 임원 장사 전화 정신 정치 제안 조언 주식 주인 지식 진심 차례 천재 추억 편지 표현 하늘 한계 한숨 함께 허락 현장 홍보 황당'.split(
    ' ',
  ),
)
for (const word of '금요일 선물 장소 신제품 신상 한정판 연휴 명절 설날 추석 공지 유치원생 공대생 문과생 이과생 신입사원 편집자 설계사 한의사 임산부 주린이 장인 선장 기사 기관사 기술자 정비사 조리사 제빵사 안경사 변리사 노무사 마술사 배달원 유학생 전업주부 조교 조수 선임 연구자 연습생 지망생 지원자 전공자 전문의 원어민 여행자 여행가 연주자 연기자 방송인 이용자 소비자 주인장 정직원 임직원 구독 구매 주문서 소문 소원 소중 신기 신선 안심 유용 유익 정성 정직 조심 진행 최선 최신 최초 편리 한가 황금 성공적 인기템 추천템 꿀팁 한정 고민 고생 공감 공부 기대 기쁨 남다 노하우 도전 마감 명작 명품 모험 문화 민감 반전 배움 변신'.split(' ')) KO_NOT_NAME.add(word)
const KO_NAME_END = '(?:이라고 합니다|라고 합니다|이라고 해요|라고 해요|이라고 하는데요|라고 하는데요|입니다|이에요|예요|이고요|이구요)'
const KO_GREETING = /^(?:여러분[,\s]*)?(?:안녕하세요|안녕하십니까|반갑습니다|반가워요)(?:\s*여러분)?[,.!~\s]*/
const KO_SELF = /^(?:저는|전|제 이름은|제이름은|내 이름은)\s*/
/** 이름 앞의 꾸미는 말에서 하는 일을 짧게: 「카페를 운영하고 있는」 → 카페 운영, 「요리 유튜버」 → 그대로 */
function koRole(before: string): string {
  const text = before.replace(/[,\s]+$/, '').trim()
  if (!text) return ''
  const doing = text.match(/^(.+?)[을를]\s*(\S+?)(?:하고 있는|하고있는|하는)$/)
  if (doing && [...doing[1]].length <= 10) return `${doing[1]} ${doing[2]}`
  const asJob = text.match(/^(?:(.+?)에서\s*)?(.+?)(?:으로|로)\s*일하(?:고 있는|는)$/)
  if (asJob) return [asJob[1], asJob[2]].filter(Boolean).join(' ')
  const atPlace = text.match(/^(.+?)에서\s*일하(?:고 있는|는)$/)
  if (atPlace) return atPlace[1]
  // 「10년 차 헤드헌터」: 연차는 직함 앞에 그대로 붙인다
  const years = text.match(/^(\d{1,2}년\s?차)\s+(.+)$/)
  if (years) {
    const job = koRole(years[2])
    return job ? `${years[1]} ${job}` : ''
  }
  const words = text.split(/\s+/)
  return words.length <= 3 && [...text].length <= 16 && words.every((word) => looksBareNoun(word)) ? text : ''
}

function koIntro(text: string): Intro | null {
  const sentence = stripSentenceEnd(text, '.!?~').trim()
  const greeted = KO_GREETING.test(sentence)
  const body = sentence.replace(KO_GREETING, '')
  const self = KO_SELF.test(body)
  const rest = body.replace(KO_SELF, '')
  // 이름은 낱말 하나로 서 있어야 한다(「디자이너입니다」의 「이너」를 이름으로 읽지 않게)
  // 짧은 쪽부터 맞춘다(「이서연이라고」를 「이서연이 + 라고」로 읽지 않게)
  const match = rest.match(new RegExp(`(?:^|\\s)([가-힣]{2,4}?)(${KO_NAME_END})$`))
  if (!match) return null
  const [, name, ending] = match
  const explicit = /라고/.test(ending)
  if (!greeted && !self && !explicit) return null
  const lead = rest.slice(0, match.index ?? 0)
  // 「오늘의 주제는 ○○입니다」처럼 앞에 화제(…은·는)가 서 있으면 ○○은 이야깃거리지 이름이 아니다
  if (!explicit && lead.split(/\s+/).some((word) => /[가-힣][은는]$/.test(word) && !/(있는|하는|되는|같은|없는)$/.test(word))) return null
  if (!KO_SURNAME.has(name[0]) || KO_NOT_NAME.has(name)) return null
  // 받침 규칙: 「이라고·이에요」는 받침 있는 이름 뒤, 「라고·예요」는 받침 없는 이름 뒤에 온다
  const batchim = hasBatchim(name[name.length - 1])
  if (/^(이라고|이에요|이고요|이구요)/.test(ending) && !batchim) return null
  if (/^(라고|예요)/.test(ending) && batchim) return null
  return { name, role: koRole(lead) }
}

const JA_NOT_NAME = new Set('学生 会社員 主婦 医者 教師 先生 看護師 大学生 高校生 社会人 日本人 韓国人 初心者 素人 専門家 担当 代表 店長 社長 部長 課長 一人 自分 本当 最高 大丈夫 以上 今日 最後'.split(' '))
const JA_GREETING = /^(?:皆さん|みなさん)?[、,\s]*(?:こんにちは|こんばんは|おはようございます|はじめまして|どうも)[、。！!,\s]*/
const JA_SELF = /^(?:私は|僕は|わたしは|私の名前は|名前は)\s*/
function jaRole(before: string): string {
  const text = before.replace(/[、,\s]+$/, '').trim()
  const doing = text.match(/^(.+?)を(経営|運営|担当|開発|研究|勉強|制作|運用|販売)している$/)
  if (doing) return `${doing[1]}${doing[2]}`
  const at = text.match(/^(.+?)(?:で働いている|に勤めている|をしている)$/)
  if (at) return at[1]
  const of = text.match(/^(.+?)の$/)
  return of && [...of[1]].length <= 14 ? of[1] : ''
}

/** 흔한 성(「こんにちは、高橋です」처럼 내 이야기라는 말 없이 인사 뒤에 성만 말할 때 알아본다) */
const JA_SURNAME = new Set(
  '佐藤 鈴木 高橋 田中 伊藤 渡辺 山本 中村 小林 加藤 吉田 山田 佐々木 山口 松本 井上 木村 林 斎藤 斉藤 清水 山崎 森 池田 橋本 阿部 石川 山下 中島 石井 小川 前田 岡田 長谷川 藤田 後藤 近藤 村上 遠藤 青木 坂本 福田 太田 西村 藤井 金子 岡本 藤原 三浦 中野 中川 原田 松田 竹内 小野 田村 中山 和田 石田 森田 上田 原 内田 柴田 酒井 宮崎 横山 高木 安藤 宮本 大野 小島 工藤 谷口 今井 高田 増田 丸山 杉山 村田 大塚 新井 小山 平野 藤本 河野 上野 野口 武田 松井 千葉 岩崎 菅原 木下 久保 佐野 野村 松尾 市川 菊地 杉本 古川 大西 島田 水野 桜井 高野 渡部 吉川 山内 西田 飯田 菊池 西川 小松 北村 安田 五十嵐 川口 平田 関 中田 久保田 服部 東 岩田 土屋 川崎 福島 本田 辻 樋口 秋山 田口 永井 山中 中西 吉村 川上 石原 大橋 松岡 浜田 馬場 森本 矢野 星野 浅野 大久保 松下 吉岡 小池 野田 荒木 大谷 内藤 松浦 熊谷 黒田 尾崎 永田 川村 望月 田辺 松村 荒井 堀 大島 平井 早川 西山 広瀬 岡崎 栗原 片山 横田 須藤 萩原 関口 伊東 宮田 石橋 高山 小西 成田 奥村 篠原 内山 黒木 沢田 榎本 本間 須田 岡 足立 富田 鎌田 児玉 八木 小泉 青山 戸田 白石 相馬 根本 稲垣 大石 小沢 小澤 桑原 坂口 町田 南 松永 吉野 三宅 福井 奥田 土井 大川 北川 神田 平山 塚本 天野 河合 川島 飯塚 堀内 岩本 西尾 大森 落合 細川 村井 及川 森山 杉浦 泉 荻野 津田 田代 石塚 宮下 江口 中尾 西 寺田 小田 岸 大竹 堀田 西岡 滝沢 安部 川田 稲葉 浅井 川端 高井 椎名 宇野 梅田'.split(
    ' ',
  ),
)
/** 가타카나로 적는 흔한 말(이름이 아니다): 「どうも、ニュースです」 */
const JA_KATAKANA_NOUN = new Set(
  'ポイント コツ ルール テーマ ニュース レビュー ランキング タイトル チャンネル ビデオ レシピ メニュー スタート テスト サービス イベント プレゼント チャレンジ ルーティン トレーニング ストレッチ レッスン コーナー シリーズ パート エピソード ツール アプリ ゲーム ヒント メリット デメリット トピック ガイド クイズ リスト データ グラフ ゴール プラン スケジュール アイデア コメント ライブ マッサージ ダイエット ランニング ヨガ メイク スキンケア コーデ ファッション カフェ ランチ ディナー ホテル ツアー キャンプ ドライブ モーニング オープン セール キャンペーン アップデート リリース プロジェクト ミーティング インタビュー ストーリー エンディング オープニング クリスマス ハロウィン バレンタイン スペシャル ボーナス サプライズ ラスト ファイナル チェック トライ リベンジ スタジオ オフィス キッチン ショップ ストア マーケット'.split(
    ' ',
  ),
)
/** 하는 일을 가리키는 말의 끝: 内科医 · 美容師 · 会社員 · 研究者 · 写真家 · 店長 · 運転手 · パーソナルトレーナー */
const JA_JOB_END =
  /(?:医|医師|師|士|員|者|家|長|手|官|職人|担当|代表|教授|店主|屋|トレーナー|デザイナー|エンジニア|ライター|クリエイター|プログラマー|インストラクター|コーチ|シェフ|ドクター|マネージャー|ディレクター|プロデューサー|カメラマン|アナウンサー|スタイリスト|ナース|バリスタ|パティシエ|エディター|コンサルタント|アドバイザー|プランナー|カウンセラー|セラピスト|オーナー|ユーチューバー|YouTuber|ブロガー|ストリーマー|ゲーマー|アーティスト|ミュージシャン|ヘッドハンター|リクルーター|マーケター|アナリスト|フリーランス)$/
const JA_KATAKANA_NAME = /^[\p{Script=Katakana}ー・]{3,8}$/u

function jaIntro(text: string): Intro | null {
  const sentence = stripSentenceEnd(text, '。！!？?').trim()
  const greeted = JA_GREETING.test(sentence)
  const body = sentence.replace(JA_GREETING, '')
  const self = JA_SELF.test(body)
  const rest = body.replace(JA_SELF, '')
  const named = rest.match(/([\p{Script=Han}]{2,5}|[\p{Script=Katakana}ー・]{2,12})(と申します|といいます|と言います)$/u)
  if (named && !JA_NOT_NAME.has(named[1])) {
    const lead = rest.slice(0, named.index ?? 0)
    const role = jaRole(lead)
    // 「と申します」는 늘 자기소개다. 「と言います」는 뜻풀이에도 쓴다(これを散乱と言います) — 앞말이 없거나 하는 일일 때만 이름으로 읽는다
    if (named[2] === 'と申します' || lead.replace(/[、,\s]+$/, '') === '' || role) return { name: named[1], role }
  }
  // 「私は田中です」: 내 이야기라고 밝힌 문장에서만
  const plain = self ? rest.match(/^([\p{Script=Han}]{1,4}[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{0,4}?|[\p{Script=Katakana}ー・]{2,12})です$/u) : null
  if (plain && !JA_NOT_NAME.has(plain[1])) return { name: plain[1], role: '' }
  // 인사 뒤의 「高橋です」「ユウトです」「内科医の高橋です」: 흔한 성이거나 가타카나 이름이거나, 앞에 하는 일이 붙었을 때만
  if (!greeted && !self) return null
  const short = rest.match(/^(?:(.+)の)?([\p{Script=Han}]{1,4}|[\p{Script=Katakana}ー・]{2,10})です$/u)
  if (!short) return null
  const [, lead = '', name] = short
  if (JA_NOT_NAME.has(name) || JA_KATAKANA_NOUN.has(name)) return null
  const surname = JA_SURNAME.has(name)
  const job = JA_JOB_END.test(lead) && [...lead].length <= 14 && !/[はがをにで]/.test(lead.replace(JA_JOB_END, ''))
  if (lead === '') return surname || JA_KATAKANA_NAME.test(name) ? { name, role: '' } : null
  if (job && (surname || [...name].length >= 2)) return { name, role: lead }
  return surname && [...lead].length <= 10 && !/[はがをにでと、]/.test(lead) ? { name, role: lead } : null
}

function findIntro(text: string): Intro | null {
  const script = scriptOf(text)
  return script === 'ko' ? koIntro(text) : script === 'ja' ? jaIntro(text) : enIntro(text)
}

/* ───────────── 순서 말 → 목록 ───────────── */

// 「Next week」「Last year」는 순서 말이 아니다 — next·last 는 쉼표·쌍점이 따라올 때만.
const LIST_MARKERS: RegExp[] = [
  /^(?:and\s+|then\s+)?(?:first of all|first(?:ly)?|second(?:ly)?|third(?:ly)?|fourth|fifth|then|after that|finally|lastly|to start|(?:(?:i|we)\s+(?:always\s+|usually\s+)?)?(?:start|begin|finish|end)(?:\s+off)?\s+(?:by|with)|number (?:one|two|three|four|five)|next(?=\s*[,:])|last(?=\s*[,:]))\b\s*[,:]?\s*/i,
  /^\d+[.)]\s*/,
  /^(?:그리고\s+)?(?:첫째|둘째|셋째|넷째|다섯째|첫 번째(?:는|로)?|두 번째(?:는|로)?|세 번째(?:는|로)?|네 번째(?:는|로)?|마지막으로|마지막은|끝으로|다음으로|그다음(?:에는|에|은|으로|엔)?|그 다음(?:에는|에|은|으로|엔)?|먼저|우선)\s*[,:]?\s*/,
  /^(?:そして)?(?:まずは|まず|最初に|次に|それから|続いて|最後に|一つ目(?:は)?|二つ目(?:は)?|三つ目(?:は)?|四つ目(?:は)?|第一に|第二に|第三に)\s*[、,:]?\s*/,
]

function stripMarker(text: string): string | null {
  for (const marker of LIST_MARKERS) {
    if (marker.test(text)) return stripSentenceEnd(text.replace(marker, ''), '.!?。！？').trim()
  }
  return null
}

const ITEM_CLAUSE = /[,，、;；]|\s[—–]\s/
const ITEM_RELATIVE = /\s(?:that|which|who|because|so that|when|while|if|where)\s/gi

/**
 * 목록 한 줄에 실을 글. 길면 「…」으로 자르지 않고 첫 마디만 싣는다
 * (「a vitamin C serum, I'm using a 15% one, and …」 → a vitamin C serum). 쉼표가 없으면 풀이하는 말(that·because) 앞까지.
 */
function listItem(item: string): string {
  const text = joinJapanese(item)
  const english = scriptOf(text) === 'en'
  const max = english ? 56 : 28
  if ([...text].length <= max) return text
  const least = english ? 4 : 2
  const clause = text.search(ITEM_CLAUSE)
  if (clause >= least && [...text.slice(0, clause)].length <= max) return text.slice(0, clause).trim()
  if (english) {
    let cut = -1
    for (const match of text.matchAll(ITEM_RELATIVE)) {
      const at = match.index ?? 0
      if (at >= 12 && at <= max) cut = at
    }
    if (cut > 0) return text.slice(0, cut).trim()
  }
  return fitText(text, max)
}

/* ───────────── 인용 ───────────── */

const QUOTE = /["“「『]([^"”」』]{4,120})["”」』]/
/** 따옴표 없이 누가 한 말인지 알리는 문장: As Maya Angelou said, … */
const SAID_EN = /^(?:[Aa]nd\s+|[Bb]ut\s+|[Ss]o\s+)?(?:[Aa]s\s+)?((?:\p{Lu}[\p{L}.'’-]*)(?:\s+\p{Lu}[\p{L}.'’-]*){0,2})\s+(?:once\s+|famously\s+|always\s+)?(?:said|says|wrote|put it)[,:]?\s+(?:that\s+)?(.{8,140}?)[.!?]*$/u
const NOT_AUTHOR = /^(?:I|He|She|They|We|You|It|The|This|That|My|Our|Someone|Everyone|People|Nobody|Mom|Dad|As|And|But|So)$/
/** 다음 문장이 그 사람의 말: 스티브 잡스는 이렇게 말했죠. / イチローはこう言いました。 */
const SAYS_NEXT_KO = /^(.{2,14}?)(?:은|는|이|가)\s*(?:이렇게|이런 말을|이런 말씀을)\s*(?:말했|얘기했|이야기했|말씀하셨|썼|남겼)/
const SAYS_NEXT_JA = /^(.{2,14}?)(?:は|が)(?:こう|このように|こんなふうに)(?:言いました|言っています|語りました|述べました|言った|語った)/
/** 누구의 말인지 없는 말: 시작이 반이라는 말이 있죠. */
const SAYING_KO = /^(.{4,60}?)(?:이라는|라는)\s*(?:말|속담|명언|격언)이\s*있/
const SAYING_JA = /^(.{4,60}?)という(?:言葉|ことわざ|名言)があります/

const unquote = (text: string) =>
  stripSentenceEnd(text, '.!?。！？')
    .replace(/^["“「『]\s*/, '')
    .replace(/\s*["”」』]$/, '')
    .trim()

const CENTER: Graphic['kind'][] = ['title', 'stat', 'bars', 'list', 'quote']

/* ───────────── 숫자 ───────────── */

const MONEY_OR_RATE = /^(?:%|%p|%대|%台|x|배|倍|割|M|B|K)$|^[조억만천兆億万千]|(?:원|円|달러|ドル|유로)$/
const COUNT_UNIT = /^(?:명|개|회|번|건|점|위|등|곳|가지|마리|편|권|잔|병|人|個|件|点|位|回|名|社|店|冊|本|枚|台|匹)$/

/** 단위가 섞인 문장에서 하나만 고를 때: 돈·퍼센트·배수 → 사람·개수 → 나머지(기간 등) 순서로, 같으면 먼저 나온 것 */
function pickNumber(numbers: FoundNumber[]): FoundNumber {
  // 「1回の数字で…まずは2週間」「한 번에 30분」: 하나를 가리키는 1 은 내세울 숫자가 아니다 — 다른 숫자가 있으면 그쪽을 고른다
  const single = (n: FoundNumber) => n.value === 1 && n.decimals === 0 && !n.prefix && !MONEY_OR_RATE.test(n.suffix)
  const tier = (n: FoundNumber) => (single(n) ? 3 : n.prefix || MONEY_OR_RATE.test(n.suffix) ? 0 : COUNT_UNIT.test(n.suffix) || (!n.suffix && n.after) ? 1 : 2)
  return [...numbers].sort((a, b) => tier(a) - tier(b))[0]
}

/** 두 숫자가 같은 것을 세는가: 단위가 같거나 앞 숫자에 단위가 없다(7 to 10 days · 1、2分). loose 면 뒤 단위가 앞 단위에 말을 덧붙인 것도(1ヶ月半から2ヶ月前) */
const sameKind = (from: FoundNumber, to: FoundNumber, loose = false) =>
  (from.suffix === to.suffix || from.suffix === '' || (loose && to.suffix.startsWith(from.suffix))) && (from.prefix === to.prefix || from.prefix === '')

const EN_FROM = /\bfrom\s*(?:about\s+|around\s+|just\s+|roughly\s+)?$/i
/** 「takes anywhere from 7 to 10 days」: from 이 있어도 바뀐 것이 아니라 범위다 */
const EN_RANGE_FROM = /\b(?:anywhere|ranges?|ranging|ranged|varies|vary|varying|takes?|took|lasts?|lasted|costs?)\s+from\s*(?:about\s+|around\s+|roughly\s+)?$/i
/** from 9 [people] to 16: 숫자와 to 사이에 세는 말이 한두 낱말 낄 수 있다(시각을 가리키는 am·in the morning 은 아니다) */
const EN_TO = /^\s*(?:(?!(?:am|pm|a\.m\.?|p\.m\.?|o['’]clock|in|at|on|of|per|a|an|the)\b)[\p{L}'’-]+\s+){0,2}?(?:all the way\s+)?(?:down\s+|up\s+)?to\s+(?:just\s+|only\s+|about\s+|over\s+|around\s+|nearly\s+|almost\s+)?$/iu
const KO_CHANGE_TAIL = /^\s?(?:으로|로|이 됐|가 됐|이 되|가 되|까지\s*(?:[가-힣]+\s+)?(?:올|늘|뛰|증가|상승|떨어|내려|내렸|줄|감소|하락|커졌|불어|치솟|급등|급락|성장|확대|축소))/
const JA_CHANGE_TAIL = /^(?:へ|となり|になり|になっ|に(?![\d一二三四五六七八九十])|まで(?:増|減|上が|下が|伸|落|成長|拡大|アップ|ダウン))/

/**
 * 「from 9 down to 3」「100만 원에서 500만 원으로」「80kgから65kgに」: 앞 숫자에서 뒤 숫자로 바뀌었다는 말.
 * 앞 숫자만 크게 띄우면 뜻이 뒤집히므로 「9 → 3」으로 보여 준다. 단위가 같거나 앞 숫자에 단위가 없을 때만.
 */
function findChange(text: string, numbers: FoundNumber[]): { from: FoundNumber; to: FoundNumber } | null {
  for (let i = 0; i < numbers.length - 1; i++) {
    const from = numbers[i]
    const to = numbers[i + 1]
    if (!sameKind(from, to)) continue
    const head = text.slice(0, from.index)
    const gap = text.slice(from.index + from.raw.length, to.index)
    const tail = text.slice(to.index + to.raw.length)
    const english = EN_FROM.test(head) && !EN_RANGE_FROM.test(head) && EN_TO.test(gap)
    const korean = /^\s?(?:에서|부터)\s*$/.test(gap) && KO_CHANGE_TAIL.test(tail)
    const japanese = /^(?:から|より)$/.test(gap) && JA_CHANGE_TAIL.test(tail)
    if (english || korean || japanese) return { from, to }
  }
  return null
}

type Pair = { from: FoundNumber; to: FoundNumber; prefix: string }

/**
 * 「7 to 10 days」「2~3일」「300원에서 500원 정도」「1、2分」「1ヶ月半から2ヶ月前」: 앞 숫자부터 뒤 숫자까지라는 말.
 * 앞 숫자만 띄우면 틀린 숫자가 된다 — 「7–10」으로 보여 준다. 바뀐 숫자(findChange)를 먼저 가려낸 뒤에 부른다.
 */
function findRange(text: string, numbers: FoundNumber[]): Pair | null {
  const script = scriptOf(text)
  const mark = script === 'en' ? '–' : script === 'ko' ? '~' : '〜'
  for (let i = 0; i < numbers.length - 1; i++) {
    const from = numbers[i]
    const to = numbers[i + 1]
    if (!sameKind(from, to, true) || to.value <= from.value) continue
    const head = text.slice(0, from.index)
    const gap = text.slice(from.index + from.raw.length, to.index)
    const tail = text.slice(to.index + to.raw.length)
    const next = to.value === from.value + 1 && from.decimals === 0 && to.decimals === 0
    // 물결표·줄표: 붙임표(-)는 전화번호·날짜에도 쓰이므로 작은 수 둘만 있을 때
    const symbol = /^\s?[~〜～–—]\s?$/.test(gap) || (/^\s?-\s?$/.test(gap) && from.value < 10000 && to.value < 10000 && !/[-\d]$/.test(head) && !/^[-\d]/.test(tail))
    const english = (/^\s+to\s+$/i.test(gap) && (!EN_FROM.test(head) || EN_RANGE_FROM.test(head))) || (/^\s+or\s+$/i.test(gap) && next) || (/^\s+and\s+$/i.test(gap) && /\bbetween\s*$/i.test(head))
    const korean = /^\s?(?:에서|부터|내지)\s*$/.test(gap) || (/^,\s?$/.test(gap) && next && from.suffix === '' && to.suffix !== '')
    const japanese = /^(?:から|より|ないし)$/.test(gap) || (/^、$/.test(gap) && next && from.suffix === '' && to.suffix !== '' && !/^、\d/.test(tail))
    if (symbol || (script === 'en' && english) || (script === 'ko' && korean) || (script === 'ja' && japanese)) {
      return { from, to, prefix: `${from.prefix}${formatNumber(from.value, from.decimals)}${mark}${to.prefix === from.prefix ? '' : to.prefix}` }
    }
  }
  return null
}

/**
 * 「1 in 5 people」「10명 중 3명」「5人に1人」: 몇 가운데 몇이라는 말. 한쪽만 띄우면 뜻이 사라진다 — 둘을 함께 보여 준다.
 */
function findRatio(text: string, numbers: FoundNumber[]): Pair | null {
  for (let i = 0; i < numbers.length - 1; i++) {
    const from = numbers[i]
    const to = numbers[i + 1]
    if (from.prefix || to.prefix || from.decimals || to.decimals) continue
    const gap = text.slice(from.index + from.raw.length, to.index)
    if (from.suffix === '' && to.suffix === '' && from.value < to.value && /^\s+(?:in|out of)\s+(?:every\s+)?$/i.test(gap)) return { from, to, prefix: `${formatNumber(from.value, 0)} in ` }
    // 얼마마다 몇 번(1日2回 · 1時間に1回 · 1시간에 2번): 앞의 기간까지 보여 줘야 뜻이 선다
    if (/^(?:時間|日|週間|ヶ月|か月|カ月|ケ月|年|分)$/.test(from.suffix) && /^(?:回|度)$/.test(to.suffix) && /^に?$/.test(gap)) return { from, to, prefix: `${from.raw}${gap}` }
    if (/^(?:시간|일|주|개월|년|분)$/.test(from.suffix) && /^(?:번|회)$/.test(to.suffix) && /^에?\s?$/.test(gap)) return { from, to, prefix: `${from.raw}${gap.trim()} ` }
    if (from.suffix === '' || from.suffix !== to.suffix || to.value >= from.value) continue
    if (/^\s?(?:중|중에|중에서|가운데)\s?$/.test(gap)) return { from, to, prefix: `${from.raw} 중 ` }
    if (/^(?:に|中|のうち)$/.test(gap) && /^(?:人|名|回|個|件|社|本|台|匹|日|年)$/.test(to.suffix)) return { from, to, prefix: `${from.raw}${gap}` }
  }
  return null
}

/** 두 숫자를 하나로 보여 줄 때의 설명: 앞 숫자부터 뒤 숫자 앞까지를 걷어 낸 문장에서 고른다(「…가격을 500원 정도 올리게…」) */
function pairLabel(text: string, from: FoundNumber, to: FoundNumber): string {
  const merged = text.slice(0, from.index) + text.slice(to.index)
  return statLabel(merged, { ...to, index: from.index, before: from.before })
}

/** 숫자들이 쉼표·and·그리고·、로 나란히 놓였는가(「30 apples, 50 bananas and 20 cherries」). 나란히 놓인 것만 차트로 견줄 수 있다. */
function parallel(text: string, numbers: FoundNumber[]): boolean {
  for (let i = 0; i < numbers.length - 1; i++) {
    const gap = text.slice(numbers[i].index + numbers[i].raw.length, numbers[i + 1].index)
    if ([...gap].length > 28) return false
    if (!/[,，、;]|\b(?:and|vs\.?|versus)\b|&|그리고|및|\S(?:와|과|랑|하고)\s|[とや]/i.test(gap)) return false
  }
  return true
}

const tidy = (text: string) =>
  text
    .replace(/\s+([,.!?。、])/g, '$1')
    .replace(/[,\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[,.\s]+/, '')
    .trim()

/** 띄어 쓰지 않는 말(한국어·일본어 글자)은 같은 폭에 절반쯤만 들어간다 */
const widthLimit = (text: string, latin: number, cjk: number) => (scriptOf(text) === 'en' ? latin : cjk)

/* ───────────── 제목 ───────────── */

const EN_GREETING_WORDS = new Set("hey hi hello yo howdy welcome back good morning afternoon evening everyone everybody guys folks friends all y'all yall there again to the my our channel what's whats up and you team fam".split(' '))

/** 인사뿐인 문장인가(「Good morning everyone.」「여러분 안녕하세요.」「はい、どうも、こんにちは。」): 제목으로 쓰지 않는다 */
function greetingOnly(text: string): boolean {
  const script = scriptOf(text)
  const bare = stripSentenceEnd(text).trim()
  if (script === 'ko') {
    let rest = bare
    for (let k = 0; k < 3 && KO_GREETING.test(rest); k++) rest = rest.replace(KO_GREETING, '')
    return rest !== bare && rest.replace(/[\s,.!~]|여러분|모두|다들/g, '') === ''
  }
  if (script === 'ja') {
    let rest = bare.replace(/^(?:はい|えー+|えっと|さて|それでは|では)[、,\s]*/, '')
    let greeted = false
    for (let k = 0; k < 3 && JA_GREETING.test(rest); k++) {
      rest = rest.replace(JA_GREETING, '')
      greeted = true
    }
    return greeted && rest.replace(/[\s、。！!]|皆さん|みなさん/g, '') === ''
  }
  if (!EN_GREETING.test(bare)) return false
  const words = bare.toLowerCase().replace(/’/g, "'").split(/[\s,!.]+/).filter(Boolean)
  return words.length <= 8 && words.every((word) => EN_GREETING_WORDS.has(word))
}

/** 말머리: 뜻 없이 말을 여는 소리(So · Okay · 자 · えー). 제목에서는 뗀다. 쉼표 없이는 다른 말일 수 있는 것(now · 네 · では)은 쉼표가 있을 때만 */
const FILLER_LEAD = {
  en: /^(?:(?:(?:so|okay|ok|all right|alright)\b[,\s]*)|(?:(?:well|now|right|anyway|anyways|um|uh|yeah|look|listen),\s*))+/i,
  ko: /^(?:(?:(?:자|음+|어+),?\s+)|(?:(?:네|아|예|그럼|그러면|일단),\s*))+/,
  ja: /^(?:(?:(?:えー+と?|えっと|はい|さて)[、,\s]*)|(?:(?:では|じゃあ|それでは|まあ|あの|ということで)[、,]\s*))+/,
}
/** 지난 이야기 뒤에 오는 오늘 이야기(「…, and today we're going to …」「…, 오늘은 …」「…、今日は…」): 제목은 오늘 이야기다 */
const TODAY_CLAUSE = {
  en: /[,;]\s+(?:(?:and|but|so)\s+)?((?:today|in this video|in today['’]s video|this time|this week|in this episode)\b[^]*)$/i,
  ko: /(?:,\s*|(?:는데|는데요|고|고요|지만)\s+)((?:오늘은|이번 영상에서는|이번 영상은|이번에는|이번 시간에는)\s[^]*)$/,
  ja: /[、,]\s*((?:今日は|今回は|この動画では|本日は)[^]*)$/,
}
/** 제목에 싣는 글자 수: 이보다 긴 문장은 마디에서 끊는다. 이 길이까지는 글자 크기를 줄여 세 줄 안에 그린다(templates.ts 의 drawTitle) */
export const TITLE_MAX = { latin: 80, cjk: 40 }

/** 문장을 제목으로 다듬는다: 말머리를 떼고, 오늘 이야기가 뒤에 있으면 그 마디를, 길면 마디에서 끊는다 */
export function titleText(sentence: string): string {
  const script = scriptOf(sentence)
  const least = script === 'en' ? 10 : 5
  let text = joinJapanese(sentence).trim()
  const bare = text.replace(FILLER_LEAD[script], '')
  if ([...bare].length >= least) text = bare
  const today = text.match(TODAY_CLAUSE[script])
  if (today && [...today[1]].length >= least) text = stripSentenceEnd(today[1], '.。').trim()
  text = text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())
  return fitTitle(text, script === 'en' ? TITLE_MAX.latin : TITLE_MAX.cjk)
}

/**
 * 받아 적은 말(어절과 시간)에서 모션그래픽을 고른다.
 * 규칙 기반이다: 자기소개 → 이름 띠, 숫자 하나 → 큰 숫자, 나란히 놓인 같은 단위의 숫자 → 막대 차트,
 * 첫째·둘째(먼저·그다음) → 목록, 따옴표나 「…는 이렇게 말했죠」 → 인용, 첫 문장 → 제목, 말 전체 → 자막.
 * 화면에 깨진 글을 올리지 않는다: 숫자의 설명은 label.ts 가 고르고, 마땅한 말이 없으면 비운다.
 * 규칙을 바꾸면 평범한 대본 24개로 다시 잰다(ordinary.test.ts — 달라진 결과를 보고 좋아졌는지 판단한다).
 */
export function direct(words: Word[]): Graphic[] {
  if (words.length === 0) return []
  const sentences = splitSentences(words)
  const graphics: Graphic[] = []
  let serial = 0
  const id = () => `g${++serial}`
  const used = new Set<number>()
  const last = words[words.length - 1].end

  graphics.push({ id: id(), kind: 'captions', start: words[0].start, end: last, words })

  // 빈칸 없이 터무니없이 긴 글자 덩어리(낱말 하나가 한도를 넘는 것)는 말이 아니다 — 그 「문장」에서는 그래픽을 찾지 않는다(자막에는 그대로 나온다)
  const unreadable = new Set<number>()
  sentences.forEach((sentence, i) => {
    if (sentence.text.length > MAX_SENTENCE_CHARS) {
      unreadable.add(i)
      used.add(i)
    }
  })

  // 맨 앞의 인사뿐인 문장(둘까지)은 제목 자리가 아니다 — 그다음 문장이 여는 말이다
  let opening = 0
  while (opening < 2 && opening < sentences.length - 1 && !unreadable.has(opening) && greetingOnly(sentences[opening].text)) opening++

  const introAt = new Set<number>()
  sentences.forEach((sentence, i) => {
    if (unreadable.has(i)) return
    const intro = findIntro(sentence.text)
    if (intro) {
      graphics.push({ id: id(), kind: 'lowerThird', start: sentence.start, end: Math.min(last, Math.max(sentence.end, sentence.start + 3.6)), ...intro })
      used.add(i)
      introAt.add(i)
    }
  })

  // 목록: 표시가 붙은 문장이 둘 이상 이어지면
  for (let i = 0; i < sentences.length; i++) {
    const items: { text: string; at: number }[] = []
    let j = i
    while (j < sentences.length && !unreadable.has(j)) {
      const item = stripMarker(sentences[j].text)
      if (item === null) break
      items.push({ text: listItem(item), at: sentences[j].start })
      j++
    }
    if (items.length >= 2) {
      const prev = i > 0 ? sentences[i - 1] : null
      // 앞 문장이 숫자·인용·자기소개를 담고 있으면 그 그래픽을 살리고, 목록 머리글로 쓰지 않는다.
      // 머리글 자리에 들어가지 않는 긴 문장은 욱여넣지 않는다(그 문장은 제목으로 쓰일 수 있다).
      const leadText = prev ? joinJapanese(tidy(prev.text.replace(/[.:!?。]+$/, ''))) : ''
      const lead = prev && !used.has(i - 1) && findNumbers(prev.text).length === 0 && !QUOTE.test(prev.text) && [...leadText].length <= widthLimit(leadText, 48, 24) ? prev : null
      graphics.push({
        id: id(),
        kind: 'list',
        start: Math.max(0, items[0].at - 0.5),
        end: Math.min(last + 1.5, sentences[j - 1].end + 1.6),
        title: lead ? leadText : '',
        items: items.map((item) => item.text),
        itemTimes: items.map((item) => item.at),
      })
      if (lead) used.add(i - 1)
      for (let k = i; k < j; k++) used.add(k)
      i = j - 1
    }
  }

  const addQuote = (text: string, author: string, from: Sentence) => {
    // 따옴표 안의 끝 쉼표("Go to bed right now," I said)는 화면에 싣지 않는다
    const said = joinJapanese(text).replace(/[,，、]\s*$/, '')
    graphics.push({ id: id(), kind: 'quote', start: from.start, end: Math.max(from.end + 0.8, from.start + 3.2), text: fitText(said, widthLimit(text, 120, 64)), author: joinJapanese(author) })
  }
  // 「…는 이렇게 말했죠.」 다음 문장이 그 사람의 말이다
  sentences.forEach((sentence, i) => {
    if (used.has(i)) return
    const says = sentence.text.match(SAYS_NEXT_KO) ?? sentence.text.match(SAYS_NEXT_JA)
    if (!says) return
    // 같은 문장에 따옴표가 있으면 그 속의 말이 인용이다(일본어는 「。「」로 이어 적어 한 문장이 되곤 한다)
    const inline = sentence.text.match(QUOTE)
    if (inline) {
      addQuote(inline[1].trim(), says[1].trim(), sentence)
      used.add(i)
      return
    }
    const next = sentences[i + 1]
    if (!next || used.has(i + 1)) return
    const said = unquote(next.text)
    if ([...said].length < 4) return
    addQuote(said, says[1].trim(), next)
    used.add(i)
    used.add(i + 1)
  })

  sentences.forEach((sentence, i) => {
    if (used.has(i)) return
    const quote = sentence.text.match(QUOTE)
    if (quote) {
      addQuote(quote[1].trim(), '', sentence)
      used.add(i)
      return
    }
    const said = sentence.text.match(SAID_EN)
    if (said && !NOT_AUTHOR.test(said[1].split(/\s+/)[0])) {
      addQuote(said[2].trim(), said[1].trim(), sentence)
      used.add(i)
      return
    }
    const saying = sentence.text.match(SAYING_KO) ?? sentence.text.match(SAYING_JA)
    if (saying) {
      addQuote(unquote(saying[1]), '', sentence)
      used.add(i)
      return
    }
    // 글로 적은 수도 숫자로 읽는다(spelled.ts — 「thirty percent」「삼십 분」「三割」). 첫 문장(제목 자리)의 작은 기간은 그대로 둔다.
    const text = spellNumbers(sentence.text, i <= opening || (i === opening + 1 && introAt.has(opening)))
    const numbers = findNumbers(text)
    if (numbers.length === 0) return
    const change = findChange(text, numbers)
    if (change) {
      const { from, to } = change
      graphics.push({
        id: id(),
        kind: 'stat',
        start: sentence.start,
        end: Math.max(sentence.end + 0.8, sentence.start + 3),
        value: to.value,
        prefix: `${from.prefix}${formatNumber(from.value, from.decimals)} → ${to.prefix === from.prefix ? '' : to.prefix}`,
        suffix: to.suffix,
        decimals: to.decimals,
        label: statLabel(text, from),
      })
      used.add(i)
      return
    }
    const pair = findRange(text, numbers) ?? findRatio(text, numbers)
    if (pair) {
      graphics.push({
        id: id(),
        kind: 'stat',
        start: sentence.start,
        end: Math.max(sentence.end + 0.8, sentence.start + 3),
        value: pair.to.value,
        prefix: pair.prefix,
        suffix: pair.to.suffix,
        decimals: pair.to.decimals,
        label: pairLabel(text, pair.from, pair.to),
      })
      used.add(i)
      return
    }
    // 같은 단위끼리 묶어 가장 큰 묶음이 둘 이상이면 차트를 생각해 본다
    const groups = new Map<string, FoundNumber[]>()
    for (const n of numbers) groups.set(`${n.prefix}|${n.suffix}`, [...(groups.get(`${n.prefix}|${n.suffix}`) ?? []), n])
    const biggest = [...groups.values()].sort((a, b) => b.length - a.length)[0]
    const labeled = biggest.map((n) => ({ n, label: itemLabel(text, n) })).filter((item) => item.label !== '')
    const distinct = new Set(labeled.map((item) => item.label)).size === labeled.length
    // 이름표가 붙은 숫자가 둘 이상이고, 쉼표·and 로 나란히 놓였을 때만 차트로 만든다
    // (「3명이 … 그들 중 1명」「40 miles … over 3 years」는 견줄 수 있는 숫자가 아니다).
    if (labeled.length >= 2 && distinct && parallel(text, biggest)) {
      graphics.push({
        id: id(),
        kind: 'bars',
        start: sentence.start,
        end: Math.max(sentence.end + 1, sentence.start + 3.6),
        title: '',
        unit: biggest[0].suffix,
        items: labeled.slice(0, 5).map(({ n, label }) => ({ label: clampText(label, 14), value: n.value })),
      })
    } else {
      const n = pickNumber(numbers)
      graphics.push({
        id: id(),
        kind: 'stat',
        start: sentence.start,
        end: Math.max(sentence.end + 0.8, sentence.start + 3),
        value: n.value,
        prefix: n.prefix,
        suffix: n.suffix,
        decimals: n.decimals,
        label: statLabel(text, n),
      })
    }
    used.add(i)
  })

  // 제목: 여는 문장(인사뿐인 문장은 건너뛴다). 그 문장이 자기소개였으면 그다음 문장(「오늘은 색 이야기를 해요」).
  // 여는 문장을 숫자·목록이 썼을 때는 그다음 문장을 끌어오지 않는다 — 그저 이어지는 말이 큰 제목이 되면 어색하다.
  const titleIndex = !used.has(opening) ? opening : introAt.has(opening) && sentences.length > opening + 1 && !used.has(opening + 1) ? opening + 1 : undefined
  if (titleIndex !== undefined) {
    const sentence = sentences[titleIndex]
    const text = titleText(sentence.text)
    const tokens = text.split(/\s+/)
    let emphasis = 0
    tokens.forEach((token, k) => {
      if (token.replace(/[^\p{L}\p{N}]/gu, '').length > tokens[emphasis].replace(/[^\p{L}\p{N}]/gu, '').length) emphasis = k
    })
    graphics.push({
      id: id(),
      kind: 'title',
      start: sentence.start,
      end: Math.min(last + 0.5, Math.max(sentence.start + 2.4, Math.min(sentence.end + 0.6, sentence.start + 4.5))),
      text,
      emphasis: tokens.length > 1 ? emphasis : undefined,
    })
  }

  return resolveOverlaps(graphics)
}

/** 화면 가운데를 쓰는 그래픽이 겹치면 앞의 것을 뒤의 것이 시작하기 전에 끝낸다 */
export function resolveOverlaps(graphics: Graphic[]): Graphic[] {
  const center = graphics.filter((g) => CENTER.includes(g.kind)).sort((a, b) => a.start - b.start)
  for (let i = 0; i < center.length - 1; i++) {
    const current = center[i]
    const next = center[i + 1]
    if (current.end > next.start) {
      if (next.start - current.start >= 1) current.end = next.start
      else next.start = current.end
    }
  }
  return graphics.filter((g) => g.end - g.start > 0.4).sort((a, b) => a.start - b.start)
}
