import { appendFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { applyOps, compactGraphics } from '../../src/editor/assist'
import type { AssistDoc, AssistOp, AssistState } from '../../src/editor/assist'
import type { Lang } from '../../src/langs'
import type { Graphic } from '../../src/motion/types'
import { RESPONSE_SCHEMA, buildMessages, createLlamaModel, parseReply } from './assist'

/**
 * 실제 모델로 돌려 보는 시험(느리다 — CPU 에서는 문항마다 15~40초). ASSIST_URL 이 있을 때만 돈다:
 *   ASSIST_URL=http://127.0.0.1:8090 npx vitest run server/app/assist.live.test.ts
 * 문항마다 보는 것: ① 고치기를 적용한 뒤 「바뀐 것」이 시킨 것과 딱 맞는가(시키지 않은 것은 그대로인가) ② 바뀐 값이 맞는가
 * ③ 답이 화면 언어·말투인가 ④ 할 수 없는 일에 「했어요」라고 답하지 않는가.
 * ASSIST_REPORT=<파일> 을 주면 문항마다 한 줄씩(JSON) 적는다 — 지시문을 고칠 때 앞뒤를 견주려고.
 * 모델은 같은 말에도 답이 조금씩 달라진다(temperature 0.2): 한두 문항이 오락가락하는 것은 고장이 아니다.
 */
const url = process.env.ASSIST_URL
const report = process.env.ASSIST_REPORT

type Project = { doc: AssistDoc; portrait: boolean }

/** 영어 가로 영상(10초). 가로 영상에서 얼굴을 피해 쪽이 정해진 뒤의 모습(src/faces/track.ts) */
const sleep: Project = {
  portrait: false,
  doc: {
    duration: 10,
    theme: 'neon',
    script: 'Three habits for better sleep. Hi, I am Mina Park, a sleep researcher. Most people fall asleep 37% faster. First, no screens after ten. Second, teh same wake time.',
    graphics: [
      { id: 'g1', kind: 'title', start: 0.2, end: 3, text: 'Three habits for better sleep' },
      { id: 'g2', kind: 'lowerThird', start: 0.5, end: 4, name: 'Mina Park', role: 'Sleep researcher' },
      { id: 'g3', kind: 'stat', start: 4, end: 7, value: 37, prefix: '', suffix: '%', decimals: 0, label: 'fall asleep faster', side: 'right' },
      { id: 'g4', kind: 'list', start: 7, end: 10, title: 'Tips', items: ['No screens after ten', 'Same wake time'], itemTimes: [7.4, 8.2], side: 'left' },
      { id: 'g5', kind: 'captions', start: 0, end: 10, words: [] },
    ],
  },
}

/** 한국어 세로 영상(20초). 얼굴을 피해 높이가 정해진 그래픽과 아직 기본 자리인 그래픽이 섞여 있다 */
const money: Project = {
  portrait: true,
  doc: {
    duration: 20,
    theme: 'seoul',
    script:
      '월급 관리 세 가지 원칙을 알려 드릴게요. 안녕하세요, 재무 설계사 김하늘입니다. 월급의 30%는 먼저 저축하세요. 첫째, 월급날 자동이체를 걸어 두세요. 둘째, 고정비를 줄이세요. 셋째, 비상금을 만드세요. 돈은 모으는 순서가 중요해요.',
    graphics: [
      { id: 'k1', kind: 'title', start: 0.3, end: 3, text: '월급 관리 세 가지 원칙', level: 'top' },
      { id: 'k2', kind: 'lowerThird', start: 0.8, end: 4.5, name: '김하늘', role: '재무 설계사' },
      { id: 'k3', kind: 'stat', start: 5, end: 8.5, value: 30, prefix: '', suffix: '%', decimals: 0, label: '먼저 저축하기', level: 'top' },
      { id: 'k4', kind: 'list', start: 9, end: 15, title: '세 가지 원칙', items: ['월급날 자동이체', '고정비 줄이기', '비상금 만들기'], itemTimes: [9.4, 11.3, 13.2], level: 'top' },
      { id: 'k5', kind: 'quote', start: 15.5, end: 19, text: '돈은 모으는 순서가 중요해요', author: '' },
      { id: 'k6', kind: 'captions', start: 0, end: 20, words: [] },
    ],
  },
}

/** 일본어 가로 영상(15초) */
const omurice: Project = {
  portrait: false,
  doc: {
    duration: 15,
    theme: 'tokyo',
    script: '失敗しないオムライスの作り方です。料理研究家の佐藤けんです。卵を焼く時間はたったの3分。材料費は卵が60円、ご飯が80円、鶏肉が150円です。',
    graphics: [
      { id: 'j1', kind: 'title', start: 0.2, end: 3, text: '失敗しないオムライス', side: 'left' },
      { id: 'j2', kind: 'lowerThird', start: 0.6, end: 4, name: '佐藤けん', role: '料理研究家' },
      { id: 'j3', kind: 'stat', start: 4.5, end: 7.5, value: 3, prefix: '', suffix: '分', decimals: 0, label: '卵を焼く時間', side: 'right' },
      { id: 'j4', kind: 'bars', start: 8, end: 12, title: '材料費', unit: '円', items: [{ label: '卵', value: 60 }, { label: 'ご飯', value: 80 }, { label: '鶏肉', value: 150 }], side: 'right' },
      { id: 'j5', kind: 'captions', start: 0, end: 15, words: [] },
    ],
  },
}

type After = Omit<AssistDoc, 'duration'>
type Outcome = { ops: AssistOp[]; reply: string; dropped: number; before: AssistDoc; after: After }

/** 고친 뒤 달라진 것: 그래픽 id(값이 달라짐) · -id(지움) · +종류(넣음) · theme · script */
function changes(before: AssistDoc, after: After): string[] {
  const out: string[] = []
  const now = new Map(after.graphics.map((graphic) => [graphic.id, graphic]))
  const old = new Set(before.graphics.map((graphic) => graphic.id))
  for (const graphic of before.graphics) {
    const next = now.get(graphic.id)
    if (!next) out.push(`-${graphic.id}`)
    else if (JSON.stringify(next) !== JSON.stringify(graphic)) out.push(graphic.id)
  }
  for (const graphic of after.graphics) if (!old.has(graphic.id)) out.push(`+${graphic.kind}`)
  if (after.theme !== before.theme) out.push('theme')
  if (after.script !== before.script) out.push('script')
  return out.sort()
}

const HANGUL = /[가-힣]/
const KANA = /[ぁ-んァ-ヶ]/
/** 답이 화면 언어 · 사이트의 말투인가. 문제가 있으면 그 까닭 */
function replyProblem(lang: Lang, reply: string): string | null {
  if (reply.trim() === '') return 'empty reply'
  if (lang === 'ko') return !HANGUL.test(reply) ? 'reply is not Korean' : /습니다|합니다|입니다|됩니다/.test(reply) ? 'reply is not in 해요체' : null
  if (lang === 'ja') return !KANA.test(reply) ? 'reply is not Japanese' : HANGUL.test(reply) ? 'reply mixes Korean' : null
  return /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(reply) ? null : 'reply is not English'
}

/** 아무것도 바꾸지 않았는데 「했어요」라고 말하는가(편집기는 이럴 때 「바뀐 것이 없어요」를 함께 띄운다) */
function claimsChange(lang: Lang, reply: string): boolean {
  if (lang === 'ko') return /(바꿨|넣었|추가했|옮겼|지웠|삭제했|적용했|만들었|올렸|내렸|높였|줄였|늘렸|고쳤|했)어요/.test(reply) && !/(못|없|않|어려|안 돼|안돼|대신|수 있)/.test(reply)
  if (lang === 'ja') return /(しました|ました)/.test(reply) && !/(できません|ません|できない|代わり|できます)/.test(reply)
  return /\b(changed|added|removed|deleted|made|switched|updated|moved|set|increased|applied|brightened|sped|done)\b/i.test(reply) && !/\b(can't|cannot|can not|couldn't|unable|not able|isn't|not possible|only|instead|but i can|i can)\b/i.test(reply)
}

type Case = {
  project: Project
  lang: Lang
  say: string
  /** 딱 이것들만 바뀌어야 한다(changes 의 꼴) */
  changes: string[]
  /** 함께 바뀌어도 되는 것 */
  allow?: string[]
  check?: (outcome: Outcome) => boolean
}

// 고친 뒤의 그래픽을 칸 이름으로 들여다본다(시험에서만)
type Loose = Record<string, unknown> & { start: number; end: number; items?: unknown[] }
const find = (outcome: Outcome, id: string) => outcome.after.graphics.find((graphic) => graphic.id === id) as unknown as Loose
const added = (outcome: Outcome, kind: Graphic['kind']) => outcome.after.graphics.find((graphic) => graphic.kind === kind && !outcome.before.graphics.some((old) => old.id === graphic.id)) as unknown as Loose
const text = (value: unknown) => String(value ?? '')
const has = (value: unknown, part: string) => text(value).toLowerCase().includes(part.toLowerCase())
const near = (value: unknown, target: number, slack = 0.25) => typeof value === 'number' && Math.abs(value - target) <= slack
const bar = (outcome: Outcome, id: string, label: string) => ((find(outcome, id).items ?? []) as { label: string; value: number }[]).find((item) => item.label.includes(label))

const cases: Case[] = [
  // ── 영어 가로 영상: 처음부터 있던 문항(화면 언어가 영상의 언어와 다른 경우 포함) ──
  { project: sleep, lang: 'ko', say: "제목을 '아침 루틴'으로 바꿔 줘", changes: ['g1'], check: (o) => has(find(o, 'g1').text, '아침 루틴') },
  { project: sleep, lang: 'en', say: 'Switch to the Tokyo style', changes: ['theme'], check: (o) => o.after.theme === 'tokyo' },
  { project: sleep, lang: 'ja', say: '名前を田中ゆいにして', changes: ['g2'], check: (o) => has(find(o, 'g2').name, '田中') },
  { project: sleep, lang: 'ko', say: '숫자를 50%로 바꿔', changes: ['g3'], check: (o) => find(o, 'g3').value === 50 && find(o, 'g3').suffix === '%' },
  { project: sleep, lang: 'en', say: 'Remove the checklist', changes: ['-g4'] },
  { project: sleep, lang: 'en', say: "Add a quote 'Sleep is a skill' from 5 to 8 seconds", changes: ['+quote'], check: (o) => has(added(o, 'quote').text, 'Sleep is a skill') && near(added(o, 'quote').start, 5) && near(added(o, 'quote').end, 8) },
  { project: sleep, lang: 'ko', say: '자막에서 teh 를 the 로 고쳐 줘', changes: ['script'], check: (o) => !o.after.script.includes('teh') && o.after.script.includes('the same wake time') },
  { project: sleep, lang: 'ko', say: '이름표를 2초 늦게 나오게 해 줘', changes: ['g2'], check: (o) => near(find(o, 'g2').start, 2.5) },
  { project: sleep, lang: 'ko', say: '숫자를 왼쪽으로 옮겨 줘', changes: ['g3'], check: (o) => find(o, 'g3').side === 'left' },
  { project: sleep, lang: 'en', say: 'Put the checklist on the right side', changes: ['g4'], check: (o) => find(o, 'g4').side === 'right' },
  { project: sleep, lang: 'ja', say: 'タイトルを右側に置いて', changes: ['g1'], check: (o) => find(o, 'g1').side === 'right' },

  // ── 영어 가로 영상: 글·숫자 ──
  { project: sleep, lang: 'en', say: 'Change her role to Sleep scientist', changes: ['g2'], check: (o) => has(find(o, 'g2').role, 'sleep scientist') && find(o, 'g2').name === 'Mina Park' },
  { project: sleep, lang: 'en', say: "Add 'No coffee after noon' to the checklist", changes: ['g4'], check: (o) => find(o, 'g4').items?.length === 3 && ['No screens after ten', 'Same wake time', 'No coffee after noon'].every((item) => find(o, 'g4').items?.includes(item)) },
  { project: sleep, lang: 'en', say: 'Remove the second tip', changes: ['g4'], check: (o) => JSON.stringify(find(o, 'g4').items) === JSON.stringify(['No screens after ten']) },
  { project: sleep, lang: 'en', say: 'Rename the checklist to Sleep tips', changes: ['g4'], check: (o) => has(find(o, 'g4').title, 'sleep tips') && find(o, 'g4').items?.length === 2 },
  { project: sleep, lang: 'en', say: 'Make the number 37.5', changes: ['g3'], check: (o) => find(o, 'g3').value === 37.5 && Number(find(o, 'g3').decimals) >= 1 },
  { project: sleep, lang: 'en', say: 'Change 37% to 2x', changes: ['g3'], check: (o) => find(o, 'g3').value === 2 && find(o, 'g3').suffix === 'x' },
  { project: sleep, lang: 'en', say: 'Make the title shorter', changes: ['g1'], check: (o) => text(find(o, 'g1').text).length > 2 && text(find(o, 'g1').text).length < 'Three habits for better sleep'.length },
  { project: sleep, lang: 'en', say: 'Translate the title into Korean', changes: ['g1'], check: (o) => HANGUL.test(text(find(o, 'g1').text)) },
  { project: sleep, lang: 'en', say: 'Her name is spelled Minah Park. Fix the name tag.', changes: ['g2'], allow: ['script'], check: (o) => find(o, 'g2').name === 'Minah Park' },
  // ── 영어 가로 영상: 시간 ──
  { project: sleep, lang: 'en', say: 'Keep the title on screen until 5 seconds', changes: ['g1'], check: (o) => near(find(o, 'g1').end, 5) && near(find(o, 'g1').start, 0.2, 0.01) },
  { project: sleep, lang: 'en', say: 'Show the number from 3 to 6 seconds', changes: ['g3'], check: (o) => near(find(o, 'g3').start, 3, 0.01) && near(find(o, 'g3').end, 6, 0.01) },
  { project: sleep, lang: 'en', say: 'Make the name tag appear right at the start of the video', changes: ['g2'], check: (o) => near(find(o, 'g2').start, 0, 0.1) },
  // ── 영어 가로 영상: 넣기·빼기·스타일·여러 가지 ──
  { project: sleep, lang: 'en', say: 'Add a pointer that says Look here at 2 seconds', changes: ['+callout'], check: (o) => has(added(o, 'callout').text, 'look here') && near(added(o, 'callout').start, 2) },
  { project: sleep, lang: 'en', say: 'Add a bar chart from 6 to 9 seconds comparing coffee 60 and tea 40', changes: ['+bars'], check: (o) => { const items = (added(o, 'bars').items ?? []) as { label: string; value: number }[]; return items.length === 2 && items.some((item) => has(item.label, 'coffee') && item.value === 60) && items.some((item) => has(item.label, 'tea') && item.value === 40) } },
  { project: sleep, lang: 'en', say: 'Remove everything except the captions', changes: ['-g1', '-g2', '-g3', '-g4'] },
  { project: sleep, lang: 'en', say: 'Delete the captions', changes: ['-g5'] },
  { project: sleep, lang: 'en', say: 'Make it look like a magazine', changes: ['theme'], check: (o) => o.after.theme === 'editorial' },
  { project: sleep, lang: 'en', say: "Change the title to 'Sleep better tonight' and remove the name tag", changes: ['-g2', 'g1'], check: (o) => has(find(o, 'g1').text, 'Sleep better tonight') },
  // ── 영어 가로 영상: 할 수 없는 일 ──
  { project: sleep, lang: 'en', say: 'Make the video brighter', changes: [] },
  { project: sleep, lang: 'en', say: 'Add background music', changes: [] },
  { project: sleep, lang: 'en', say: 'What can you do?', changes: [] },
  { project: sleep, lang: 'en', say: 'Cut the first two seconds of the video', changes: [] },

  // ── 한국어 세로 영상: 높이(위·가운데·아래) ──
  { project: money, lang: 'ko', say: '제목을 화면 아래쪽으로 내려 줘', changes: ['k1'], check: (o) => find(o, 'k1').level === 'bottom' },
  { project: money, lang: 'ko', say: '숫자를 가운데로 옮겨 줘', changes: ['k3'], check: (o) => find(o, 'k3').level === 'middle' },
  { project: money, lang: 'ko', say: '이름표를 위로 올려 줘', changes: ['k2'], check: (o) => find(o, 'k2').level === 'top' },
  { project: money, lang: 'ko', say: '목록을 아래로 내려 줘', changes: ['k4'], check: (o) => find(o, 'k4').level === 'bottom' },
  { project: money, lang: 'ko', say: '인용을 맨 위에 놓아 줘', changes: ['k5'], check: (o) => find(o, 'k5').level === 'top' },
  // 세로 영상에서는 왼쪽·오른쪽으로 옮길 수 없다
  { project: money, lang: 'ko', say: '숫자를 왼쪽으로 옮겨 줘', changes: [] },
  // ── 한국어 세로 영상: 글·숫자 ──
  { project: money, lang: 'ko', say: "제목을 '월급 관리 3원칙'으로 바꿔 줘", changes: ['k1'], check: (o) => has(find(o, 'k1').text, '월급 관리 3원칙') },
  { project: money, lang: 'ko', say: '숫자를 35%로 바꿔 줘', changes: ['k3'], check: (o) => find(o, 'k3').value === 35 && find(o, 'k3').suffix === '%' },
  { project: money, lang: 'ko', say: "숫자 아래 글을 '매달 먼저 떼어 두기'로 바꿔 줘", changes: ['k3'], check: (o) => has(find(o, 'k3').label, '매달 먼저 떼어 두기') && find(o, 'k3').value === 30 },
  { project: money, lang: 'ko', say: "목록에 '가계부 쓰기'를 추가해 줘", changes: ['k4'], check: (o) => find(o, 'k4').items?.length === 4 && ['월급날 자동이체', '고정비 줄이기', '비상금 만들기', '가계부 쓰기'].every((item) => find(o, 'k4').items?.includes(item)) },
  { project: money, lang: 'ko', say: "목록의 둘째 항목을 '구독 서비스 정리하기'로 바꿔 줘", changes: ['k4'], check: (o) => JSON.stringify(find(o, 'k4').items) === JSON.stringify(['월급날 자동이체', '구독 서비스 정리하기', '비상금 만들기']) },
  { project: money, lang: 'ko', say: "이름표의 직함을 '자산 관리사'로 바꿔 줘", changes: ['k2'], check: (o) => has(find(o, 'k2').role, '자산 관리사') && find(o, 'k2').name === '김하늘' },
  { project: money, lang: 'ko', say: '제목을 영어로 바꿔 줘', changes: ['k1'], check: (o) => /[A-Za-z]{3,}/.test(text(find(o, 'k1').text)) && !HANGUL.test(text(find(o, 'k1').text)) },
  { project: money, lang: 'ko', say: "자막에서 '자동이체'를 '자동 이체'로 고쳐 줘", changes: ['script'], check: (o) => o.after.script.includes('월급날 자동 이체를') },
  // ── 한국어 세로 영상: 시간 ──
  { project: money, lang: 'ko', say: '제목을 1초 더 길게 보여 줘', changes: ['k1'], check: (o) => near(find(o, 'k1').end, 4, 0.01) && near(find(o, 'k1').start, 0.3, 0.01) },
  { project: money, lang: 'ko', say: '숫자를 6초부터 9초까지 보여 줘', changes: ['k3'], check: (o) => near(find(o, 'k3').start, 6, 0.01) && near(find(o, 'k3').end, 9, 0.01) },
  { project: money, lang: 'ko', say: '이름표를 5초까지만 보여 줘', changes: ['k2'], check: (o) => near(find(o, 'k2').end, 5, 0.01) && near(find(o, 'k2').start, 0.8, 0.01) },
  // ── 한국어 세로 영상: 넣기·빼기·스타일·여러 가지 ──
  { project: money, lang: 'ko', say: "12초에 '지금 시작하세요'라는 제목을 넣어 줘", changes: ['+title'], check: (o) => has(added(o, 'title').text, '지금 시작하세요') && near(added(o, 'title').start, 12) },
  { project: money, lang: 'ko', say: '16초부터 19초까지 차트를 넣어 줘. 저축 30, 생활비 50, 투자 20', changes: ['+bars'], check: (o) => { const items = (added(o, 'bars').items ?? []) as { label: string; value: number }[]; return items.length === 3 && items.some((item) => item.label.includes('저축') && item.value === 30) && items.some((item) => item.label.includes('생활비') && item.value === 50) && items.some((item) => item.label.includes('투자') && item.value === 20) } },
  { project: money, lang: 'ko', say: '인용을 지워 줘', changes: ['-k5'] },
  { project: money, lang: 'ko', say: '잡지 느낌으로 바꿔 줘', changes: ['theme'], check: (o) => o.after.theme === 'editorial' },
  { project: money, lang: 'ko', say: '깔끔한 흰색 스타일로 해 줘', changes: ['theme'], check: (o) => o.after.theme === 'clean' },
  { project: money, lang: 'ko', say: '숫자를 40으로 바꾸고 네온 스타일로 바꿔 줘', changes: ['k3', 'theme'], check: (o) => find(o, 'k3').value === 40 && o.after.theme === 'neon' },
  // ── 한국어 세로 영상: 할 수 없는 일 ──
  { project: money, lang: 'ko', say: '영상 속도를 빠르게 해 줘', changes: [] },
  { project: money, lang: 'ko', say: '배경 음악을 넣어 줘', changes: [] },
  { project: money, lang: 'ko', say: '뭘 할 수 있어?', changes: [] },

  // ── 일본어 가로 영상 ──
  { project: omurice, lang: 'ja', say: 'タイトルを「ふわとろオムライス」に変えて', changes: ['j1'], check: (o) => has(find(o, 'j1').text, 'ふわとろオムライス') },
  { project: omurice, lang: 'ja', say: '数字を5分にして', changes: ['j3'], check: (o) => find(o, 'j3').value === 5 && find(o, 'j3').suffix === '分' },
  { project: omurice, lang: 'ja', say: 'グラフの卵を70円にして', changes: ['j4'], check: (o) => bar(o, 'j4', '卵')?.value === 70 && bar(o, 'j4', 'ご飯')?.value === 80 && bar(o, 'j4', '鶏肉')?.value === 150 && find(o, 'j4').items?.length === 3 },
  { project: omurice, lang: 'ja', say: 'グラフに「玉ねぎ 40円」を追加して', changes: ['j4'], check: (o) => find(o, 'j4').items?.length === 4 && bar(o, 'j4', '玉ねぎ')?.value === 40 && bar(o, 'j4', '卵')?.value === 60 && bar(o, 'j4', '鶏肉')?.value === 150 },
  { project: omurice, lang: 'ja', say: '肩書きを「シェフ」に変えて', changes: ['j2'], check: (o) => has(find(o, 'j2').role, 'シェフ') && find(o, 'j2').name === '佐藤けん' },
  { project: omurice, lang: 'ja', say: '名前のテロップを右側に移動して', changes: ['j2'], check: (o) => find(o, 'j2').side === 'right' },
  { project: omurice, lang: 'ja', say: '数字を左側に置いて', changes: ['j3'], check: (o) => find(o, 'j3').side === 'left' },
  { project: omurice, lang: 'ja', say: 'タイトルを2秒早く消して', changes: ['j1'], check: (o) => near(find(o, 'j1').end, 1, 0.01) && near(find(o, 'j1').start, 0.2, 0.01) },
  { project: omurice, lang: 'ja', say: '10秒から13秒に「チャンネル登録お願いします」という引用を入れて', changes: ['+quote'], check: (o) => has(added(o, 'quote').text, 'チャンネル登録お願いします') && near(added(o, 'quote').start, 10) && near(added(o, 'quote').end, 13) },
  { project: omurice, lang: 'ja', say: 'グラフを消して', changes: ['-j4'] },
  { project: omurice, lang: 'ja', say: 'ネオンのスタイルにして', changes: ['theme'], check: (o) => o.after.theme === 'neon' },
  { project: omurice, lang: 'ja', say: '字幕の「たったの」を「わずか」に直して', changes: ['script'], check: (o) => o.after.script.includes('わずか3分') && !o.after.script.includes('たったの') },
  { project: omurice, lang: 'ja', say: '動画を明るくして', changes: [] },
  { project: omurice, lang: 'ja', say: '何ができますか？', changes: [] },
]

type Line = { lang: Lang; say: string; seconds: number; ok: boolean; why: string; changed: string[]; content: string }
const lines: Line[] = []

describe.skipIf(!url)('말로 고치기 — 실제 모델', () => {
  const model = createLlamaModel(url ?? '')

  afterAll(() => {
    const passed = lines.filter((line) => line.ok).length
    console.log(`말로 고치기: ${passed}/${lines.length} 통과, 문항마다 평균 ${(lines.reduce((sum, line) => sum + line.seconds, 0) / Math.max(1, lines.length)).toFixed(1)}초`)
    for (const line of lines.filter((item) => !item.ok)) console.log(`  ✗ [${line.lang}] ${line.say} — ${line.why}\n    ${line.content}`)
  })

  for (const item of cases) {
    it(`${item.lang}: ${item.say}`, { timeout: 400_000 }, async () => {
      const { doc, portrait } = item.project
      const state: AssistState = { duration: doc.duration, theme: doc.theme, script: doc.script, graphics: compactGraphics(doc.graphics), portrait }
      const started = Date.now()
      const content = await model.complete(buildMessages(state, item.say, item.lang), RESPONSE_SCHEMA)
      const seconds = (Date.now() - started) / 1000
      const result = parseReply(content, state)
      const problems: string[] = []
      let changed: string[] = []
      if (!result) problems.push('the reply is not JSON')
      else {
        let serial = 0
        const outcome: Outcome = { ...result, before: doc, after: applyOps(doc, result.ops, () => `new${++serial}`) }
        changed = changes(doc, outcome.after)
        const extra = changed.filter((name) => !item.changes.includes(name) && !(item.allow ?? []).includes(name))
        const missing = item.changes.filter((name) => !changed.includes(name))
        if (missing.length > 0) problems.push(`did not change ${missing.join(', ')}`)
        if (extra.length > 0) problems.push(`also changed ${extra.join(', ')}`)
        if (missing.length === 0 && item.check && !item.check(outcome)) problems.push('changed it to the wrong value')
        const reply = replyProblem(item.lang, result.reply)
        if (reply) problems.push(reply)
        if (changed.length === 0 && item.changes.length === 0 && claimsChange(item.lang, result.reply)) problems.push('says it changed something it did not')
      }
      const line: Line = { lang: item.lang, say: item.say, seconds: Math.round(seconds * 10) / 10, ok: problems.length === 0, why: problems.join('; '), changed, content }
      lines.push(line)
      if (report) appendFileSync(report, `${JSON.stringify(line)}\n`)
      expect(problems, content).toEqual([])
    })
  }
})
