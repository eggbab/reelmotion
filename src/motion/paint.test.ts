import { describe, expect, it } from 'vitest'
import { balanceLines, fitLine, fitLines, phrasesOf, wrapPhrases, wrapText } from './paint'

/** 글자 하나를 10 으로 재는 가짜 붓(실제 글꼴 없이 줄 나누기만 본다) */
const ctx = { measureText: (text: string) => ({ width: [...text].length * 10 }) } as unknown as CanvasRenderingContext2D

describe('줄 나누기', () => {
  it('낱말 사이에서 나눈다', () => {
    expect(wrapText(ctx, 'drink a glass of water', 100)).toEqual(['drink a', 'glass of', 'water'])
  })
})

const widthOf = (line: string) => [...line].length * 10

describe('일본어를 말마디로 나누기', () => {
  it('뜻 있는 낱말에 뒤따르는 조사·어미를 붙여 한 마디로 본다', () => {
    expect(phrasesOf('毎月の食費を12,800円まで下げた、わが家の買い物ルールを3つ紹介します。')).toEqual([
      '毎月の',
      '食費を',
      '12,800円まで',
      '下げた、',
      'わが家の',
      '買い物',
      'ルールを',
      '3つ',
      '紹介します。',
    ])
  })

  it('한자와 가나가 섞인 낱말(買い物·使い方·引っ越し)의 가운데를 경계로 삼지 않는다', () => {
    const phrases = phrasesOf('お金の使い方を見直して、食べ物と飲み物の買い方を変えました。')
    expect(phrases).toEqual(['お金の', '使い方を', '見直して、', '食べ物と', '飲み物の', '買い方を', '変えました。'])
    expect(phrasesOf('引っ越しの後で、取り組みを振り返ります。')).toEqual(['引っ越しの', '後で、', '取り組みを', '振り返ります。'])
  })

  it('높임의 お·ご 를 낱말에서 떼지 않고, 괄호는 안의 말과 함께 둔다', () => {
    expect(phrasesOf('イベントについてお話しします')).toEqual(['イベントについて', 'お話しします'])
    expect(phrasesOf('お客様にお得なプランです')).toEqual(['お客様に', 'お得な', 'プランです'])
    expect(phrasesOf('学び方「ちょっとずつ」のすすめ')).toEqual(['学び方', '「ちょっとずつ」のすすめ'])
  })

  it('한자말과 가타카나말이 맞닿은 곳은 경계다 — 한 글자 한자(뒤에 붙는 말)는 떼지 않는다', () => {
    expect(phrasesOf('ユーザー数が3倍になったコスト削減のコツ')).toEqual(['ユーザー数が', '3倍になった', 'コスト', '削減の', 'コツ'])
    expect(phrasesOf('血圧チェックの健康リスク')).toEqual(['血圧', 'チェックの', '健康', 'リスク'])
  })

  it('글자를 잃거나 더하지 않는다', () => {
    for (const text of ['1日2回、朝と夜に5分ずつストレッチをしてください。', 'ユーザー数が3倍になったコスト削減のコツ', 'これからもよろしくおねがいします']) {
      expect(phrasesOf(text).join('')).toBe(text)
    }
  })
})

describe('띄어 쓰지 않는 글(일본어)의 줄 나누기', () => {
  it('줄 수가 늘지 않으면 말마디 사이에서 줄을 바꾼다', () => {
    expect(wrapText(ctx, '健康診断で血圧が高めだと、言われた方に。', 120)).toEqual(['健康診断で血圧が', '高めだと、言われた方に。'])
    expect(wrapText(ctx, '毎月の食費はだいたい12,800円でした', 120)).toEqual(['毎月の食費はだいたい', '12,800円でした'])
  })

  it('말마디로 나누면 줄이 늘 때는 글자 단위로 채운다 — 제목은 wrapPhrases 로 글자를 줄여서라도 마디를 지킨다', () => {
    const text = '血圧が高めだと言われた'
    expect(wrapText(ctx, text, 60)).toEqual(['血圧が高めだ', 'と言われた'])
    expect(wrapPhrases(ctx, text, 60)).toEqual(['血圧が', '高めだと', '言われた'])
  })

  it('한 줄보다 긴 마디는 글자 단위로 자른다(글을 잃지 않는다)', () => {
    const text = 'これからもよろしくおねがいします'
    const lines = wrapPhrases(ctx, text, 70)
    expect(lines.join('')).toBe(text)
    for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(70)
  })

  it('쉼표·마침표로 줄을 시작하지 않는다 — 앞 글자를 데려와 줄이 폭을 넘지 않게 한다', () => {
    const lines = wrapText(ctx, 'あいうえおかきくけこさし、すせそたちつ。', 120)
    expect(lines).toEqual(['あいうえおかきくけこさ', 'し、すせそたちつ。'])
    for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(120)
  })

  it('마침표와 닫는 괄호가 이어져도 줄 첫머리에 두지 않는다', () => {
    expect(wrapText(ctx, 'あいうえおかきくけこ。」さしす', 100)).toEqual(['あいうえおかきくけ', 'こ。」さしす'])
  })

  it('여는 괄호로 줄을 끝내지 않는다 — 다음 줄로 넘긴다', () => {
    expect(wrapText(ctx, 'あいうえおかきくけ「さしすせそ」です', 100)).toEqual(['あいうえおかきくけ', '「さしすせそ」です'])
  })

  it('긴소리표와 작은 가나로 줄을 시작하지 않는다', () => {
    expect(wrapText(ctx, 'あいうえおかきくけユーザーの声', 100)).toEqual(['あいうえおかきくけ', 'ユーザーの声'])
    expect(wrapText(ctx, 'あいうえおかきくけちょっとまって', 100)).toEqual(['あいうえおかきくけ', 'ちょっとまって'])
  })

  it('숫자를 가운데에서 끊지 않고, 숫자와 단위를 가르지 않는다', () => {
    expect(wrapText(ctx, 'あいうえおかきくけ12,800円でした', 120)).toEqual(['あいうえおかきくけ', '12,800円でした'])
    expect(wrapText(ctx, 'あいうえおかきく135をこえる', 100)).toEqual(['あいうえおかきく', '135をこえる'])
  })

  it('끊을 자리를 못 찾을 만큼 긴 영문·숫자는 원래 자리에서 끊는다(글을 잃지 않는다)', () => {
    const lines = wrapText(ctx, 'あい12345678901234567890うえお', 100)
    expect(lines.join('')).toBe('あい12345678901234567890うえお')
    for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(100)
  })

  it('앞에 짧은 낱말이 있으면 그 줄의 남은 자리부터 채운다', () => {
    expect(wrapText(ctx, 'AI で仕事が変わる時代に何を学ぶべきか', 120)[0]).toMatch(/^AI で仕事が/)
  })

  it('어느 줄도 정한 폭을 넘지 않고, 글자를 잃지 않는다', () => {
    const text = '健康診断で血圧が高めだと言われた方に、まずやってほしいのが、家での血圧測定です。'
    for (const wrap of [wrapText, wrapPhrases]) {
      for (const width of [60, 80, 100, 130, 170, 240]) {
        const lines = wrap(ctx, text, width)
        expect(lines.join('')).toBe(text)
        for (const line of lines) {
          expect(widthOf(line)).toBeLessThanOrEqual(width)
          expect(line).not.toMatch(/^[、。]/)
        }
      }
    }
  })

  it('한글 낱말은 가운데를 끊지 않는다(한 줄보다 긴 낱말만 글자 단위로)', () => {
    expect(wrapText(ctx, '롤 티어가 안 오르는 분들', 80)).toEqual(['롤 티어가 안', '오르는 분들'])
    expect(wrapText(ctx, '안녕 가나다라마바사아자차카타파하', 100)).toEqual(['안녕', '가나다라마바사아자차', '카타파하'])
  })
})

describe('줄 길이 고르게 하기 — 마지막 줄에 한두 글자만 남기지 않는다', () => {
  it('줄 수는 그대로 두고 줄 길이를 비슷하게 맞춘다', () => {
    const text = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみ'
    const plain = wrapText(ctx, text, 150)
    const even = balanceLines(ctx, text, 150)
    expect(plain).toEqual(['あいうえおかきくけこさしすせそ', 'たちつてとなにぬねのはひふへほ', 'まみ'])
    expect(even).toHaveLength(3)
    expect(even.join('')).toBe(text)
    expect(Math.min(...even.map((line) => [...line].length))).toBeGreaterThanOrEqual(10)
    for (const line of even) expect(widthOf(line)).toBeLessThanOrEqual(150)
  })

  it('말마디를 지키는 나누기에도 쓸 수 있다', () => {
    const text = '毎月の食費を12,800円まで下げた、わが家の買い物ルールを3つ紹介します。'
    const even = balanceLines(ctx, text, 170, wrapPhrases)
    expect(even.join('')).toBe(text)
    expect(even).toHaveLength(wrapPhrases(ctx, text, 170).length)
    for (const line of even) {
      expect(widthOf(line)).toBeLessThanOrEqual(170)
      expect(phrasesOf(text).some((phrase) => line.startsWith(phrase))).toBe(true)
    }
  })

  it('띄어 쓰는 글도 마찬가지다 — 낱말 하나만 남는 마지막 줄이 없다', () => {
    const text = 'This is the morning routine that finally stopped my skin from freaking out'
    const plain = wrapText(ctx, text, 380)
    const even = balanceLines(ctx, text, 380)
    expect(plain).toEqual(['This is the morning routine that', 'finally stopped my skin from freaking', 'out'])
    expect(even).toHaveLength(3)
    expect(even.join(' ')).toBe(text)
    expect(even[2].length).toBeGreaterThanOrEqual(15)
    for (const line of even) expect(widthOf(line)).toBeLessThanOrEqual(380)
  })

  it('한 줄짜리는 그대로 둔다', () => {
    expect(balanceLines(ctx, 'Today we talk color.', 400)).toEqual(['Today we talk color.'])
  })

  it('한 줄보다 긴 낱말이 있어도 줄 수를 늘리지 않는다', () => {
    const text = 'Supercalifragilisticexpialidocious is a word'
    expect(balanceLines(ctx, text, 200).length).toBe(wrapText(ctx, text, 200).length)
  })
})

describe('정한 줄 수에 맞추기 — 넘치는 글을 말없이 버리지 않는다', () => {
  it('줄 수 안에 들어가면 그대로', () => {
    expect(fitLines(ctx, 'drink a glass of water', 100, 3)).toEqual(['drink a', 'glass of', 'water'])
  })

  it('넘치면 마지막 줄 끝에 … 을 붙여 잘렸음을 알린다', () => {
    const lines = fitLines(ctx, '계획을 너무 빡빡하게 세우지 마세요 그리고 꼭 쉬세요', 100, 2)
    expect(lines).toHaveLength(2)
    expect(lines[1].endsWith('…')).toBe(true)
    for (const line of lines) expect([...line].length * 10).toBeLessThanOrEqual(100)
  })

  it('한 줄에 맞추기: 넘치면 … 으로 줄인다', () => {
    expect(fitLine(ctx, '고정비', 100)).toBe('고정비')
    const cut = fitLine(ctx, '아주 긴 이름표가 들어온 경우입니다', 100)
    expect(cut.endsWith('…')).toBe(true)
    expect([...cut].length * 10).toBeLessThanOrEqual(100)
  })
})
