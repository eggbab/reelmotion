import { appendFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { scriptToWords } from '../../src/captions/segment'
import { HIGHLIGHT_SCHEMA, coveredSentences, maxPicks, toSentences } from '../../src/editor/highlights'
import type { HighlightPick } from '../../src/editor/highlights'
import { direct } from '../../src/motion/direct'
import { ORDINARY_SCRIPTS } from '../../src/motion/ordinary-scripts'
import { scriptOf } from '../../src/motion/text'
import { createLlamaModel } from './assist'
import { highlightMessages, parseHighlights } from './highlights'

/**
 * 실제 모델로 「AI로 강조할 순간 찾기」를 평범한 대본 60개에 돌려 본다(느리다 — CPU 에서는 대본마다 20~60초). ASSIST_URL 이 있을 때만:
 *   ASSIST_URL=http://<assist 주소>:8080 npx vitest run server/app/highlights.live.test.ts
 * HIGHLIGHT_ONLY=ko-vlog,en-cooking 처럼 주면 그 대본만 돈다. HIGHLIGHT_REPORT=<파일> 을 주면 대본마다 한 줄씩(JSON) 적는다 —
 * 고른 것이 쓸 만한지는 사람이 읽어 봐야 안다(여기서는 꼴만 본다: 말·길이·문장 수와 항목 수·베껴 쓴 제목).
 */
const url = process.env.ASSIST_URL
const report = process.env.HIGHLIGHT_REPORT
const only = process.env.HIGHLIGHT_ONLY?.split(',').map((name) => name.trim())
const names = Object.keys(ORDINARY_SCRIPTS).filter((name) => !only || only.includes(name))

/** 대본을 읽는 데 걸릴 시간(초) — 자동 배치 시험(src/motion/ordinary.test.ts)과 같은 어림 */
const seconds = (script: string) => Math.max(20, Math.round([...script].length / (scriptOf(script) === 'en' ? 15 : 7)))
const bare = (text: string) => text.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '')
const length = (text: string) => [...text].length

type Line = { name: string; seconds: number; answered: number; kept: number; limit: number; free: number; problems: string[]; sentences: string[]; picks: HighlightPick[] }
const lines: Line[] = []

describe.skipIf(!url)('AI 로 강조할 순간 찾기 — 실제 모델', () => {
  const model = createLlamaModel(url ?? '')

  afterAll(() => {
    const total = (pick: (line: Line) => number) => lines.reduce((sum, line) => sum + pick(line), 0)
    console.log(
      `AI 강조: 대본 ${lines.length}개 · AI 가 낸 것 ${total((line) => line.answered)}개 가운데 ${total((line) => line.kept)}개를 씀 · 하나도 못 쓴 대본 ${lines.filter((line) => line.kept === 0 && line.free > 1).length}개 · 문제 ${total((line) => line.problems.length)}건 · 대본마다 평균 ${(total((line) => line.seconds) / Math.max(1, lines.length)).toFixed(1)}초`,
    )
    for (const line of lines.filter((item) => item.problems.length > 0)) console.log(`  ✗ ${line.name}: ${line.problems.join(' / ')}`)
  })

  for (const name of names) {
    it(name, { timeout: 400_000 }, async () => {
      const script = ORDINARY_SCRIPTS[name]
      const duration = seconds(script)
      const words = scriptToWords(script, duration)
      const sentences = toSentences(words)
      const covered = coveredSentences(sentences, direct(words))
      const request = { sentences, covered, duration }
      const started = Date.now()
      const content = await model.complete(highlightMessages(request), HIGHLIGHT_SCHEMA)
      const took = (Date.now() - started) / 1000
      const picks = parseHighlights(content, request)
      const answered = ((JSON.parse(content) as { picks?: unknown[] }).picks ?? []).length
      const problems: string[] = []
      const language = scriptOf(script)
      for (const pick of picks ?? []) {
        const texts = pick.kind === 'list' ? [pick.title, ...pick.items].filter(Boolean) : [pick.text]
        // 글은 대본과 같은 말로
        for (const text of texts) if (scriptOf(text) !== language) problems.push(`다른 말로 쓴 글: ${text}`)
        // 줄이다 만 글(말줄임표)은 화면에 올리기 어렵다
        for (const text of texts) if (/…|\.\.\.$/.test(text)) problems.push(`잘린 글: ${text}`)
        if (pick.kind === 'title') {
          const sentence = sentences[pick.at].text
          if (bare(pick.text) === bare(sentence) && length(sentence) > (language === 'en' ? 24 : 12)) problems.push(`문장을 그대로 베낀 제목: ${pick.text}`)
        }
        if (pick.kind === 'list') {
          const span = pick.to - pick.from + 1
          if (pick.items.length !== span) problems.push(`문장 ${span}개에 항목 ${pick.items.length}개: ${pick.items.join(' | ')}`)
          if (new Set(pick.items.map(bare)).size !== pick.items.length) problems.push(`같은 항목이 두 번: ${pick.items.join(' | ')}`)
        }
      }
      const free = covered.filter((value) => !value).length
      const line: Line = { name, seconds: Math.round(took * 10) / 10, answered, kept: picks?.length ?? 0, limit: maxPicks(duration), free, problems, sentences: sentences.map((sentence, i) => `${i}${covered[i] ? '*' : ''} ${sentence.text}`), picks: picks ?? [] }
      lines.push(line)
      if (report) appendFileSync(report, `${JSON.stringify(line)}\n`)
      expect(picks, content).not.toBeNull()
      expect(problems, content).toEqual([])
      // 규칙이 제목 말고는 아무것도 못 낸 이야기에는 적어도 하나를 더한다(비어 있는 문장이 넷 넘게 남아 있을 때)
      if (free >= 4 && covered.every((value, i) => !value || i === 0)) expect(picks?.length ?? 0, content).toBeGreaterThanOrEqual(1)
    })
  }
})
