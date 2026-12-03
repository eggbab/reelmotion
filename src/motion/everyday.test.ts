import { describe, expect, it } from 'vitest'
import { scriptToWords } from '../captions/segment'
import { direct } from './direct'
import { itemLabel, statLabel } from './label'
import { findNumbers } from './numbers'
import { spellNumbers } from './spelled'
import type { Graphic } from './types'

/**
 * 새 대본 36개(여행·언박싱·운동·강의·책·이야기·사업·건강·게임·뷰티·육아·커리어 × 한국어·영어·일본어)를 넣어 보고 찾은 약점들
 * (2026-12-03). 틀린 숫자 → 깨진 설명 → 어색한 제목·이름표 순서로 고쳤다. 대본 전체는 ordinary-scripts.ts 에 있다.
 */
const timed = (script: string, seconds = 30) => scriptToWords(script, seconds)
const placed = (script: string) => direct(timed(script)).filter((g) => g.kind !== 'captions')
const byKind = <K extends Graphic['kind']>(graphics: Graphic[], kind: K) => graphics.filter((g): g is Extract<Graphic, { kind: K }> => g.kind === kind)
const one = (text: string) => findNumbers(text)[0]
const label = (sentence: string, value?: number) => {
  const numbers = findNumbers(sentence)
  const n = value === undefined ? numbers[0] : numbers.find((item) => item.value === value)
  if (!n) throw new Error(`숫자를 못 찾음: ${sentence}`)
  return statLabel(sentence, n)
}
const stat = (script: string) => byKind(placed(script), 'stat')[0]
const title = (script: string) => byKind(placed(script), 'title')[0]?.text
const lower = (script: string) => byKind(placed(script), 'lowerThird')[0]

describe('숫자를 틀리게 읽지 않는다', () => {
  it('만·万 뒤에 숫자가 그대로 이어지면 한 수로 읽는다(1万2800円 → 12,800円)', () => {
    expect(one('お値段は1万2800円で、この価格です。')).toMatchObject({ value: 12800, suffix: '円', decimals: 0, raw: '1万2800円' })
    expect(one('가격은 1만 2800원이에요.')).toMatchObject({ value: 12800, suffix: '원', raw: '1만 2800원' })
    expect(one('3万5000人が来ました。')).toMatchObject({ value: 35000, suffix: '人' })
    // 「천」으로 이어진 것은 전처럼 만 단위로
    expect(one('2만 5천 원이에요.')).toMatchObject({ value: 2.5, suffix: '만 원' })
  })

  it('「반·半」은 0.5 다(1ヶ月半 → 1.5ヶ月 · 2년 반 → 2.5년). 「반복」은 반이 아니다', () => {
    expect(one('1時間半かかりました。')).toMatchObject({ value: 1.5, suffix: '時間', decimals: 1 })
    expect(one('1ヶ月半から始めます。')).toMatchObject({ value: 1.5, suffix: 'ヶ月' })
    expect(one('2년 반 동안 일했어요.')).toMatchObject({ value: 2.5, suffix: '년', decimals: 1 })
    expect(one('1시간 반복해서 들었어요.')).toMatchObject({ value: 1, suffix: '시간', decimals: 0 })
  })

  it('몇 번째·며칠째·얼마 전은 단위에 붙여 둔다(6日目 · 2ヶ月前 · 3일째) — 뒤에 깨진 조각이 남지 않게', () => {
    expect(one('今日で6日目になります。')).toMatchObject({ value: 6, suffix: '日目' })
    expect(one('今日の1回目です。')).toMatchObject({ value: 1, suffix: '回目' })
    expect(one('退職の2ヶ月前が目安です。')).toMatchObject({ value: 2, suffix: 'ヶ月前' })
    expect(one('6日間ありがとうございました。')).toMatchObject({ value: 6, suffix: '日間' })
    expect(one('다이어트 3일째입니다.')).toMatchObject({ value: 3, suffix: '일째' })
  })

  it('「3박 5일」「2泊3日」은 한 덩어리다', () => {
    expect(findNumbers('이번에 다낭 3박 5일로 다녀왔는데요.')).toHaveLength(1)
    expect(one('이번에 다낭 3박 5일로 다녀왔는데요.')).toMatchObject({ prefix: '3박 ', value: 5, suffix: '일', raw: '3박 5일' })
    expect(one('京都に2泊3日で行きました。')).toMatchObject({ prefix: '2泊', value: 3, suffix: '日' })
  })

  it('「4096分の1」「4096분의 1」은 분수다(분·分 이 아니다)', () => {
    expect(findNumbers('確率は4096分の1なんです。')).toHaveLength(1)
    expect(one('確率は4096分の1なんです。')).toMatchObject({ prefix: '1/', value: 4096, suffix: '' })
    expect(one('확률은 4096분의 1이에요.')).toMatchObject({ prefix: '1/', value: 4096, suffix: '' })
  })

  it('번호(tram 28 · gate 12 · page 3 · Level 5)는 세는 숫자가 아니다', () => {
    expect(findNumbers('We skipped tram 28 this morning because the line was around the block.')).toEqual([])
    expect(findNumbers('Please go to gate 12.')).toEqual([])
    expect(findNumbers('The answer is on page 3.')).toEqual([])
    expect(findNumbers('Level 5 is really hard.')).toEqual([])
    expect(findNumbers('The city runs 28 trams.').map((n) => n.value)).toEqual([28])
  })

  it('책·영화 이름 속의 수는 숫자로 바꾸지 않는다(Four Thousand Weeks)', () => {
    const text = 'I just finished Four Thousand Weeks by Oliver Burkeman, and I think it kind of broke my brain.'
    expect(spellNumbers(text)).toBe(text)
    expect(byKind(placed(`${text} It is great.`), 'stat')).toEqual([])
    // 문장 맨 앞의 수는 그대로 읽는다
    expect(spellNumbers('Thirty percent of people skip breakfast.')).toBe('30 percent of people skip breakfast.')
  })
})

describe('범위와 바뀜', () => {
  it('「7 to 10 days」「300원에서 500원 정도」「1、2分」은 범위로 보여 준다(앞 숫자만 띄우지 않는다)', () => {
    expect(stat('Colds are annoying. Most colds clear up on their own in 7 to 10 days.')).toMatchObject({ prefix: '7–', value: 10, suffix: '', label: 'days' })
    expect(stat('두 번째 소식입니다. 다음 달부터 일부 메뉴 가격을 300원에서 500원 정도 올리게 됐습니다.')).toMatchObject({ prefix: '300~', value: 500, suffix: '원' })
    expect(stat('測り方です。椅子に座って1、2分ゆっくりしてから測るのがポイントです。')).toMatchObject({ prefix: '1〜', value: 2, suffix: '分' })
    expect(stat('タイミングの話です。辞めたい日の1ヶ月半から2ヶ月前が目安です。')).toMatchObject({ prefix: '1.5〜', value: 2, suffix: 'ヶ月前' })
    expect(stat('여행 이야기예요. 보통 2~3일 정도 걸려요.')).toMatchObject({ prefix: '2~', value: 3, suffix: '일' })
  })

  it('바뀐 숫자는 전처럼 「앞 → 뒤」, 사이에 세는 말이 끼어도(from 9 people to 16)', () => {
    expect(stat('Some news. The team went from 9 people to 16, and we are still hiring.')).toMatchObject({ prefix: '9 → ', value: 16 })
    expect(stat('저축 이야기예요. 월 저축을 100만 원에서 500만 원으로 늘렸어요.')).toMatchObject({ prefix: '100 → ', value: 500, suffix: '만 원' })
  })

  it('한 문장에 숫자가 여럿이면 「1回·한 번」 같은 하나짜리보다 다른 숫자를 고른다', () => {
    expect(stat('最後に一つ。1回の数字で一喜一憂しないで、まずは2週間続けてみてください。')).toMatchObject({ value: 2, suffix: '週間' })
  })

  it('몇 가운데 몇(1 in 5 · 10명 중 3명 · 5人に1人)은 둘을 함께 보여 준다', () => {
    expect(stat('Here is the thing. About 1 in 5 people never check their settings.')).toMatchObject({ prefix: '1 in ', value: 5, suffix: '', label: 'people never check their settings' })
    expect(stat('놀라운 결과예요. 직장인 10명 중 3명이 번아웃을 겪는다고 해요.')).toMatchObject({ prefix: '10명 중 ', value: 3, suffix: '명', label: '직장인' })
    expect(stat('意外な話です。日本人の5人に1人が花粉症だと言われています。')).toMatchObject({ prefix: '5人に', value: 1, suffix: '人' })
  })

  it('얼마마다 몇 번(1日2回 · 1時間に1回 · 1시간에 2번)은 기간까지 보여 준다', () => {
    expect(stat('測り方の話です。測るタイミングは、朝と夜の1日2回です。')).toMatchObject({ prefix: '1日', value: 2, suffix: '回' })
    expect(stat('簡単です。これを1時間に1回やるだけで、夕方の疲れ方が全然違ってきます。')).toMatchObject({ prefix: '1時間に', value: 1, suffix: '回' })
    expect(stat('쉬는 법이에요. 1시간에 2번은 자리에서 일어나세요.')).toMatchObject({ prefix: '1시간에 ', value: 2, suffix: '번' })
  })
})

describe('숫자 설명에 깨진 조각을 올리지 않는다', () => {
  it('한국어: 숫자에 붙은 조사·끝말(…도 안 돼서 · …이에요)로 시작하는 조각은 쓰지 않는다', () => {
    expect(label('그러면 5분도 안 돼서 숨이 차고, 재미가 없으니까 일주일도 못 가서 그만두시거든요.')).toBe('')
    expect(label('그러면 딱 24분이에요.')).toBe('')
    expect(label('이번에 다낭 3박 5일로 다녀왔는데요, 경비가 얼마나 들었는지 정리해 봤습니다.')).toBe('다낭')
  })

  it('한국어: 이름이 아닌 말(할인받아서 · 거기에 · 이렇게 · 쇼핑까지)은 설명으로 쓰지 않는다', () => {
    expect(label('내돈내산이고요, 할인받아서 54만 9천 원에 샀어요.')).toBe('')
    expect(label('그러면 회사는 거기에 10% 정도 얹어서 제안하고 끝납니다.')).not.toBe('거기에')
    expect(label('이렇게 2개월만 하시면 30분을 안 쉬고 뛰는 날이 진짜 옵니다.', 2)).toBe('')
    // 끝의 「걸」은 「것」으로 적어 이름으로 만든다
    expect(label('스킬 안 쓰고 평타로만 막타 치는 걸 하루에 10분씩만 해 보세요.')).toBe('평타로만 막타 치는 것')
    expect(label('그래서 쇼핑까지 다 합쳐서 총 78만 원 들었어요.')).toBe('총')
  })

  it('한국어: 「한 그릇에」「한 시간에」는 건너뛰고 그 앞의 이름을 쓴다', () => {
    expect(label('쌀국수 한 그릇에 3천 원, 반미는 1,500원 정도라서 하루 종일 먹어도 2만 원을 못 써요.', 3)).toBe('쌀국수')
    const bars = '바나힐 입장권이 5만 원대로 제일 비쌌고, 마사지는 한 시간에 1만 5천 원이었습니다.'
    expect(findNumbers(bars).map((n) => itemLabel(bars, n))).toEqual(['입장권', '마사지'])
  })

  it('일본어: 꾸미는 말(ちょうど · ゆっくり · ところ)과 풀이말 조각(…いただいて · …使ってから)은 쓰지 않는다', () => {
    expect(label('会社を辞めて自分のコーヒー屋を始めてから、今日でちょうど1年になりました。')).toBe('')
    expect(label('そのまま肘で大きな円を描くように、後ろにゆっくり10回まわします。')).not.toBe('ゆっくり')
    expect(label('確率は低いんですけど、今のところ3200回ぐらいリセットしていて、まだ出ていません。')).toBe('')
    expect(label('皆さん、6日間お付き合いいただいて、ありがとうございました。')).toBe('')
    expect(label('音質とノイキャンについては、1週間しっかり使ってから、また正直にレビューします。')).toBe('')
    expect(label('はい、じゃあ今日の1回目。')).toBe('')
    expect(label('えー、色違い厳選を始めて、今日で6日目になります。')).not.toMatch(/^(目|に)/)
  })

  it('일본어: 화제(…は)가 있으면 화제만(重さは片耳で5グラム → 重さ), 분수는 무엇의 것인지', () => {
    expect(label('重さは片耳で5グラムぐらいなので、つけていてもほとんど気になりません。')).toBe('重さ')
    expect(label('確率は4096分の1なんですけど、まだ出ていません。')).toBe('確率')
  })

  it('영어: 앞말이 길면 끝 다섯 낱말이 아니라 마디의 머리(누가 무엇을)를 쓴다', () => {
    expect(label('We got lost twice, found this tiny bakery, and I had the best custard tart of my life for less than 2 euros.')).toBe('I had the best custard tart')
    expect(label('The headline is that revenue grew 42% over last quarter, and we passed 1,200 paying customers for the first time.', 42)).toBe('revenue grew')
    expect(label("Let's say you put $1,000 into an account that earns 7% a year.", 1000)).toBe('you put')
  })

  it('영어: 「went up to 4%」의 up 을 잃지 않고, 「10-step」의 붙임표를 남기지 않는다', () => {
    expect(label('Churn went up to 4% in August, mostly from smaller accounts.')).toBe('Churn went up in August')
    expect(label('I used to do a 10-step routine and my skin was honestly worse.')).toBe('step routine')
  })
})

describe('이름 띠', () => {
  it('영어: Dr. 같은 호칭을 이름으로 잘라 읽지 않고, 관사 없는 직함(co-founder and CEO of …)도 읽는다', () => {
    expect(lower("Why won't your doctor just give you antibiotics for a cold? I'm Dr. Amara Okafor, I'm a family physician, and I get asked this every single week.")).toMatchObject({ name: 'Dr. Amara Okafor', role: 'family physician' })
    expect(lower("Hi everyone, I'm Priya Nair, co-founder and CEO of Loopwell, and this is our update for the third quarter.")).toMatchObject({ name: 'Priya Nair', role: 'co-founder and CEO of Loopwell' })
    // 직함이 아닌 말은 하는 일로 읽지 않는다
    expect(lower("Hi, I'm Mina Park, welcome back to the channel. Today we talk color.")).toMatchObject({ name: 'Mina Park', role: '' })
  })

  it("영어: 인사 뒤의 「it's Marcus」는 자기소개다. 요일·날은 아니다", () => {
    expect(lower("What's up, everybody, it's Marcus, and this showed up at my door yesterday.")).toMatchObject({ name: 'Marcus' })
    expect(lower("Hey guys, it's Friday and we are back. Let's go.")).toBeUndefined()
    expect(lower("It's Marcus who called me yesterday. I was surprised.")).toBeUndefined()
  })

  it('한국어: 연차가 붙은 직함(10년 차 헤드헌터)', () => {
    expect(lower('이직할 때 연봉 협상, 이것만 알아도 달라집니다. 안녕하세요, 10년 차 헤드헌터 김도현입니다.')).toMatchObject({ name: '김도현', role: '10년 차 헤드헌터' })
  })

  it('일본어: 인사 뒤의 「…の高橋です」「ユウトです」', () => {
    expect(lower('どうも、パーソナルトレーナーのケンタです。今日は肩を動かします。')).toMatchObject({ name: 'ケンタ', role: 'パーソナルトレーナー' })
    expect(lower('こんにちは、内科医の高橋です。今日は血圧の話です。')).toMatchObject({ name: '高橋', role: '内科医' })
    expect(lower('どうも、ユウトです。今日もやっていきます。')).toMatchObject({ name: 'ユウト', role: '' })
  })

  it('일본어: 이름이 아닌 것을 이름으로 읽지 않는다(これを散乱と言います · 今日の天気です)', () => {
    expect(lower('光が散らばります。これを散乱と言います。大事な言葉です。')).toBeUndefined()
    expect(lower('こんにちは、今日の天気です。東京は晴れです。')).toBeUndefined()
    expect(lower('こんにちは、元気です。今日も頑張ります。')).toBeUndefined()
  })
})

describe('제목', () => {
  it('인사만 한 첫 문장은 제목이 아니다 — 다음 문장이 제목', () => {
    expect(title("Good morning everyone. Today I'm taking you along for a day in my life as a nurse. Coffee first, always.")).toBe("Today I'm taking you along for a day in my life as a nurse.")
    expect(title('여러분 안녕하세요. 오늘은 제주도 맛집을 소개할게요. 정말 맛있어요.')).toBe('오늘은 제주도 맛집을 소개할게요.')
    expect(title('おはようございます。今日は朝活の話をします。楽しいですよ。')).toBe('今日は朝活の話をします。')
    expect(title('はい、どうも、こんにちは。今日は新しいイヤホンを開けていきます。楽しみです。')).toBe('今日は新しいイヤホンを開けていきます。')
  })

  it('인사 다음 문장을 숫자가 썼으면 제목을 만들지 않는다(인사가 제목이 되지 않는다)', () => {
    expect(title('여러분 안녕하세요. 이번에 다낭 3박 5일로 다녀왔는데요, 경비를 정리해 봤습니다. 일단 항공권은 왕복 31만 원에 끊었고요.')).toBeUndefined()
  })

  it('말머리(So · Okay · 자 · えー)는 뗀다', () => {
    expect(title("So I've been using this standing desk for about three months now. Honestly, it changed how I work.")).toBe("I've been using this standing desk for about three months now.")
    expect(title('자, 오늘은 관성에 대해서 배워볼 건데요. 버스를 타 봅시다.')).toBe('오늘은 관성에 대해서 배워볼 건데요.')
    expect(title('えー、今、九份に着いたんですけど、見ての通り、めちゃくちゃ雨です。 正直ちょっと酔いました。')).toBe('今、九份に着いたんですけど、見ての通り、めちゃくちゃ雨です。')
    expect(title('Okay, we are back, and I want it on the record that I did not want to come into this cave. Let us go left.')).toBe('We are back')
  })

  it('지난 이야기와 오늘 이야기가 한 문장이면 오늘 이야기를 제목으로', () => {
    expect(title("All right, last time we talked about simple interest, and today we're going to see why compound interest is such a big deal. Let's go.")).toBe("Today we're going to see why compound interest is such a big deal")
  })

  it('긴 문장은 80자(한글·일본어 40자)까지 그대로 싣는다 — 줄이 넘치면 글자를 줄여 그린다(templates.ts)', () => {
    expect(title('The city council voted last night to expand the bike lane network. Supporters say it will cut traffic.')).toBe('The city council voted last night to expand the bike lane network.')
    expect(title('러닝 처음 시작하시는 분들이 제일 많이 하는 실수가 뭔지 아세요? 처음부터 너무 빨리 뛰는 거예요.')).toBe('러닝 처음 시작하시는 분들이 제일 많이 하는 실수가 뭔지 아세요?')
  })

  it('마디에서 끊은 제목이 말을 잇는 꼴이면(…ので · …는데요 · If …) 말줄임표를 붙인다', () => {
    expect(title('はい、どうも、こんにちは。今日は、ずっと気になっていたワイヤレスイヤホンが届いたので、早速開けていきたいと思います。')).toBe('今日は、ずっと気になっていたワイヤレスイヤホンが届いたので…')
    expect(title('제가 대학교 때 편의점에서 야간 알바를 했었는데요, 새벽 세 시쯤 되면 매일 오시는 할아버지가 계셨어요.')).toBe('제가 대학교 때 편의점에서 야간 알바를 했었는데요…')
    expect(title('If you really want to get better at speaking a new language this year, you have to stop memorizing lists and start talking to people.')).toBe('If you really want to get better at speaking a new language this year…')
  })

  it('그래도 넘쳐서 줄일 때는 말이 끊긴 자리(…제가… · …the…)에서 끝내지 않는다', () => {
    expect(title('요즘 책이 손에 안 잡힌다 하시는 분들한테 제가 무조건 추천하는 소설이 있어요. 아몬드라는 책인데요.')).toBe('요즘 책이 손에 안 잡힌다 하시는 분들한테…')
    const long = title('This is the story of how a tiny bakery in a small coastal town ended up selling out every single morning for the whole summer. It started small.')
    expect(long).not.toMatch(/\b(the|a|an|of|to|for|in|on|at|and|or|every|whole|my|your)…$/)
  })
})

describe('인용', () => {
  it('따옴표 안의 끝 쉼표는 싣지 않는다("Go to bed right now," I said)', () => {
    const quote = byKind(placed('I used to say "Go to bed right now," and it never worked. So I changed one thing.'), 'quote')[0]
    expect(quote.text).toBe('Go to bed right now')
  })
})

describe('목록', () => {
  it('긴 항목은 … 으로 자르지 않고 첫 마디만 싣는다. 「I start with」「And finish with」도 순서 말이다', () => {
    const beauty = byKind(
      placed(
        "This is my morning routine. I start with just water, no cleanser, because washing twice a day was drying me out. Then a vitamin C serum, I'm using a 15% one, and I let that sink in while I make coffee. After that, a basic moisturizer, nothing fancy, this one's from the drugstore and it's $12. And then sunscreen, SPF 50, every single day, even when it's cloudy.",
      ),
      'list',
    )[0]
    expect(beauty.items).toEqual(['just water', 'a vitamin C serum', 'a basic moisturizer', 'sunscreen'])
    const career = byKind(
      placed(
        "The answers that work all have the same shape. Start with where you are now, one or two sentences about your current role. Then go back and pick the one or two experiences that explain how you got here. And finish with why you're excited about this job specifically.",
      ),
      'list',
    )[0]
    expect(career.items).toEqual(['where you are now', 'go back and pick the one or two experiences', "why you're excited about this job specifically"])
  })
})
