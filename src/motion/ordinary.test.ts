import { describe, expect, it } from 'vitest'
import { scriptToWords } from '../captions/segment'
import { TITLE_MAX, direct } from './direct'
import { ORDINARY_SCRIPTS } from './ordinary-scripts'
import { scriptOf } from './text'
import type { Graphic } from './types'

/** 대본을 읽는 데 걸릴 시간(초): 짧은 대본은 20초, 긴 대본은 글자 수만큼(영어 1초에 15자, 한국어·일본어 7자쯤) */
const seconds = (script: string) => Math.max(20, Math.round([...script].length / (scriptOf(script) === 'en' ? 15 : 7)))

/** 평범한 대본 하나에서 나온 그래픽(자막 빼고, 시간 빼고) */
function placed(script: string) {
  return direct(scriptToWords(script, seconds(script)))
    .filter((graphic) => graphic.kind !== 'captions')
    .map((graphic) => {
      const rest: Record<string, unknown> = { ...graphic }
      for (const key of ['id', 'start', 'end', 'itemTimes', 'emphasis']) delete rest[key]
      return rest as Record<string, unknown> & { kind: Graphic['kind'] }
    })
}

const all = Object.entries(ORDINARY_SCRIPTS).map(([name, script]) => ({ name, script, graphics: placed(script) }))
const length = (text: string) => [...text].length

describe('평범한 대본 60개로 재는 자동 배치', () => {
  it('제목·자막 말고도 그래픽이 나오는 대본이 52개 이상이다(처음 24개 가운데 22개, 2026-12-03 에 더한 36개 가운데 30개)', () => {
    // 나머지는 숫자·목록·인용·자기소개가 없는 이야기다(강의·책 소개·게임 실황) — 그런 영상은 편집기의 「AI 로 강조할 순간 찾기」가 맡는다
    expect(all).toHaveLength(60)
    const rich = all.filter(({ graphics }) => graphics.some((graphic) => graphic.kind !== 'title'))
    expect(rich.length, `그래픽이 없는 대본: ${all.filter((item) => !rich.includes(item)).map((item) => item.name).join(', ')}`).toBeGreaterThanOrEqual(52)
  })

  it('숫자 설명에 다른 숫자·깨진 조각이 없고, 화면에 들어가는 길이다', () => {
    for (const { name, graphics } of all) {
      for (const graphic of graphics) {
        if (graphic.kind !== 'stat') continue
        const label = String(graphic.label)
        expect(label, `${name}: ${label}`).not.toMatch(/\d/)
        // 숫자를 뺀 자리에 남던 조각들(「원인데」「포인트 내렸」「대를 유지」「정도 가고」, 「円で」「でした」로 시작)
        expect(label, `${name}: ${label}`).not.toMatch(/^(원|만에|대를|포인트|됐|정도|円|でした|になり|dollars?\b)/)
        expect(label, `${name}: ${label}`).not.toMatch(/\s(원|원인데|원은|정도|대를)\s/)
        expect(length(label), `${name}: ${label}`).toBeLessThanOrEqual(scriptOf(label) === 'en' ? 36 : 22)
      }
    }
  })

  it('목록 항목·제목·인용은 화면에서 잘리지 않는 길이다', () => {
    for (const { name, graphics } of all) {
      for (const graphic of graphics) {
        if (graphic.kind === 'list') for (const item of graphic.items as string[]) expect(length(item), `${name}: ${item}`).toBeLessThanOrEqual(scriptOf(item) === 'en' ? 56 : 28)
        if (graphic.kind === 'title') expect(length(String(graphic.text)), name).toBeLessThanOrEqual(scriptOf(String(graphic.text)) === 'en' ? TITLE_MAX.latin : TITLE_MAX.cjk)
        if (graphic.kind === 'bars') for (const item of graphic.items as { label: string }[]) expect(item.label, name).not.toBe('')
      }
    }
  })

  it('인사뿐인 문장·말머리가 제목이 되지 않고, 줄인 제목은 말이 끊긴 낱말로 끝나지 않는다', () => {
    for (const { name, graphics } of all) {
      for (const graphic of graphics) {
        if (graphic.kind !== 'title') continue
        const text = String(graphic.text)
        expect(text, name).not.toMatch(/^(Good morning everyone|여러분 안녕하세요|おはようございます|はい、どうも)[.。]?$/)
        expect(text, name).not.toMatch(/^(So|Okay|All right|자|えー)[,、\s]/)
        expect(text, name).not.toMatch(/\s(the|a|an|of|to|for|my|your|제가|저는)…$/)
      }
    }
  })

  it('이름 띠의 이름은 호칭 조각(Dr)이나 보통 말(散乱)이 아니다', () => {
    const names = all.flatMap(({ graphics }) => graphics.filter((graphic) => graphic.kind === 'lowerThird').map((graphic) => String(graphic.name)))
    expect(names).toEqual(expect.arrayContaining(['Dr. Amara Okafor', 'Priya Nair', 'Marcus', '김도현', '高橋', 'ケンタ', 'ユウト']))
    for (const name of names) expect(name).not.toMatch(/^(Dr|Mr|Ms|Mrs|散乱)$/)
  })

  it('무엇이 나오는지 그대로 적어 둔다 — 규칙을 바꾸면 여기서 달라진 것을 보고 좋아졌는지 판단한다', () => {
    expect(Object.fromEntries(all.map(({ name, graphics }) => [name, graphics]))).toMatchSnapshot()
  })
})
