// 그래픽이 얼굴을 가리지 않게(src/faces): 실제 크롬에서 예시 영상의 얼굴을 찾아(브라우저 안 UltraFace) 그래픽의 자리(가로 영상은 쪽, 세로 영상은 높이)를 정하는지.
//  1. 사람이 오른쪽에 앉은 영상(podcast-a): 오른쪽에 놓이던 숫자가 왼쪽으로, 왼쪽의 제목·이름표·목록은 그대로 — 그리는 그림도 왼쪽
//  1b. 같은 때 보이는 이름표와 5칸 차트: 차트가 왼쪽으로 가면서 이름표가 오른쪽 아래로 비켜 선다(겹치지 않게)
//  2. 「위치」에서 오른쪽으로 바꾸면 그대로(다시 옮기지 않는다)
//  3. 사람이 가운데인 영상(explainer): 숫자는 오른쪽 그대로
//  4. 세로 영상(shorts-a, 얼굴이 화면 위쪽): 숫자·제목·목록이 얼굴 아래(가슴 높이)로 내려가고 이름표는 맨 아래 그대로 — 그리는 그림도.
//     「위치」는 위·가운데·아래(이름표는 위·아래)이고, 손으로 「위」를 고르면 그대로 둔다
//  5. 한국어 화면의 「위치」 이름(가로: 왼쪽·오른쪽, 세로: 위·가운데·아래)
//  6. 예시 영상은 얼굴 자리를 정한 뒤 저절로 재생한다(멈춘 0초에는 그래픽이 아직 들어오기 전이다) — 먼저 재생·정지를 누르면,
//     「움직임 줄이기」면 틀지 않는다
const { chromium } = require('playwright')
const { BASE, OUT } = require('../env.cjs')

/** 예시 영상 단추의 차례(src/media/clips.ts 의 CLIPS 차례) */
const SAMPLE = { explainer: 0, 'shorts-a': 2, 'podcast-a': 4 }

;(async () => {
  const browser = await chromium.launch()
  const results = []
  const errors = []
  const ok = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
  const watch = (page, tag) => {
    page.on('pageerror', (e) => errors.push(`${tag} pageerror ${String(e).slice(0, 160)}`))
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(`${tag} console ${m.text().slice(0, 160)}`))
  }

  async function openSample(page, clip, path = '/app') {
    const asked = []
    page.on('request', (request) => /faces\.worker|ultraface|ort-wasm-simd-threaded-/.test(request.url()) && asked.push(request.url().split('/').pop()))
    await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' })
    await page.locator('.samples button').nth(SAMPLE[clip]).click()
    await page.waitForSelector('.block')
    return asked
  }

  /** 그래픽 종류(타임라인 블록 이름의 앞)를 골라 「위치」 칸의 값. 칸이 없으면 null */
  async function sideOf(page, kind) {
    await page.locator(`.block[aria-label^="${kind}"]`).first().click()
    const field = page.locator('[data-testid=graphic-side]')
    return (await field.count()) > 0 ? field.inputValue() : null
  }

  /** 얼굴 찾기가 끝나 숫자의 쪽이 바뀔 때까지(최대 30초) */
  async function waitSide(page, kind, want) {
    const until = Date.now() + 30000
    let side = null
    while (Date.now() < until) {
      side = await sideOf(page, kind)
      if (side === want) return side
      await page.waitForTimeout(400)
    }
    return side
  }

  /** 그래픽 판(영상 위 캔버스)의 위쪽 60%에 그려진 점들의 가로 가운데(0~1). 자막·이름표(아래쪽)는 빼고 숫자만 본다 */
  async function inkCenter(page, time) {
    await page.evaluate((t) => {
      const video = document.querySelector('video')
      video.pause()
      video.currentTime = t
    }, time)
    await page.waitForTimeout(700)
    return page.evaluate(() => {
      const canvas = document.querySelector('.ed-frame canvas')
      const { width, height } = canvas
      const data = canvas.getContext('2d').getImageData(0, 0, width, Math.round(height * 0.6)).data
      let sum = 0
      let count = 0
      for (let i = 3; i < data.length; i += 4 * 3) {
        if (data[i] > 40) {
          sum += ((i - 3) / 4) % width
          count++
        }
      }
      return count === 0 ? null : sum / count / width
    })
  }

  /** 그래픽 판에서 높이 from~to(0~1) 띠에 그려진 점의 수 */
  async function inkInBand(page, time, from, to) {
    await page.evaluate((t) => {
      const video = document.querySelector('video')
      video.pause()
      video.currentTime = t
    }, time)
    await page.waitForTimeout(700)
    return page.evaluate(
      ([a, b]) => {
        const canvas = document.querySelector('.ed-frame canvas')
        const { width, height } = canvas
        const top = Math.round(height * a)
        const data = canvas.getContext('2d').getImageData(0, top, width, Math.round(height * b) - top).data
        let count = 0
        for (let i = 3; i < data.length; i += 4) if (data[i] > 40) count++
        return count
      },
      [from, to],
    )
  }

  // ── 1. 사람이 오른쪽(podcast-a) ──
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })).newPage()
  watch(page, 'podcast-a')
  const started = Date.now()
  const asked = await openSample(page, 'podcast-a')
  const statSide = await waitSide(page, 'Counter', 'left')
  ok('1 face on the right: the counter moves left', statSide === 'left', `${statSide} after ${((Date.now() - started) / 1000).toFixed(1)}s`)
  const others = [await sideOf(page, 'Title'), await sideOf(page, 'Name tag'), await sideOf(page, 'Checklist')]
  ok('1 title, name tag and checklist stay on the left', others.every((side) => side === 'left'), others.join(','))
  ok('1 captions have no position choice', (await sideOf(page, 'Captions')) === null)
  ok('1 face model, runtime and worker come from this site', ['faces.worker', 'ultraface-rfb-320', 'ort-wasm-simd-threaded-'].every((name) => asked.some((file) => file.startsWith(name))), asked.join(' '))
  const counter = await page.locator('.block[aria-label^="Counter"]').first().getAttribute('aria-label')
  const counterAt = Number(/(\d+\.\d)–/.exec(counter)[1]) + 0.9
  const leftInk = await inkCenter(page, counterAt)
  ok('1 the counter is drawn on the left half', leftInk !== null && leftInk < 0.45, `ink centre ${leftInk?.toFixed(2)}`)
  await page.locator('.ed-frame').screenshot({ path: `${OUT}/podcast-a-left.png` })

  // ── 1b. 옮길 쪽에 같은 때 보이는 그래픽이 있으면 부딪히지 않게(실제로 그려 본 크기로 잰다) ──
  // 이름표(왼쪽 아래)가 떠 있는 동안 5칸짜리 차트가 나온다 — 차트를 왼쪽으로 옮기면 이름표와 겹친다
  await page.getByRole('tab', { name: 'Transcript' }).click()
  await page.locator('.transcript-panel textarea').fill("Hi, I'm Mina Park.\nWe sold 30 apples, 50 bananas, 20 cherries, 40 pears and 10 plums.\nThanks for watching.")
  await page.getByRole('button', { name: /Make graphics|Remake/ }).click()
  await page.waitForSelector('.block[aria-label^="Chart"]')
  const chartSide = await sideOf(page, 'Chart')
  const tagSide = await sideOf(page, 'Name tag')
  // 차트는 머리를 피해 왼쪽으로, 그 자리의 이름표는 오른쪽 아래로 비켜 선다(머리는 위에 있어 이름표가 가리지 않는다)
  ok('1b the chart moves off the face and the name tag steps aside', chartSide === 'left' && tagSide === 'right', `chart ${chartSide}, name tag ${tagSide}`)
  const chartLabel = await page.locator('.block[aria-label^="Chart"]').first().getAttribute('aria-label')
  const tagLabel = await page.locator('.block[aria-label^="Name tag"]').first().getAttribute('aria-label')
  const span = (label) => /(\d+\.\d)–(\d+\.\d)/.exec(label).slice(1).map(Number)
  const [c0] = span(chartLabel)
  const [, t1] = span(tagLabel)
  ok('1b they really are on screen at the same time', c0 < t1 - 0.2, `${chartLabel} / ${tagLabel}`)
  await page.evaluate((t) => {
    const video = document.querySelector('video')
    video.pause()
    video.currentTime = t
  }, (c0 + t1) / 2 + 0.3)
  await page.waitForTimeout(800)
  await page.locator('.ed-frame').screenshot({ path: `${OUT}/podcast-a-chart-and-tag.png` })
  await page.keyboard.press('Control+z')

  // ── 2. 사람이 고르면 그대로 ──
  await page.locator('.block[aria-label^="Counter"]').first().click()
  await page.locator('[data-testid=graphic-side]').selectOption('right')
  await page.waitForTimeout(1500)
  ok('2 choosing right keeps it right', (await sideOf(page, 'Counter')) === 'right')
  const rightInk = await inkCenter(page, counterAt)
  ok('2 the counter is drawn on the right half', rightInk !== null && rightInk > 0.55, `ink centre ${rightInk?.toFixed(2)}`)
  const hint = await page.locator('[data-testid=graphic-side]').locator('xpath=..').locator('small').innerText()
  ok('2 the hint says it is set automatically', /keeps the speaker’s face clear/.test(hint), hint)

  // ── 3. 사람이 가운데(explainer) ──
  const middle = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })).newPage()
  watch(middle, 'explainer')
  await openSample(middle, 'explainer')
  // 얼굴 찾기가 끝나면(편집기가 .ed-frame 에 data-faces="done") 쪽이 정해진다 — 끝날 때까지 기다린 뒤 본다
  await middle.waitForSelector('.ed-frame[data-faces=done]', { timeout: 30000 })
  ok('3 face in the middle: the counter stays right', (await sideOf(middle, 'Counter')) === 'right')

  // ── 4. 세로 영상(shorts-a): 얼굴이 화면 위쪽(높이의 12~39%)에 있다 ──
  const tall = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })).newPage()
  watch(tall, 'shorts-a')
  const tallStarted = Date.now()
  const tallAsked = await openSample(tall, 'shorts-a')
  const tallStat = await waitSide(tall, 'Counter', 'bottom')
  ok('4 portrait video: the counter drops below the face', tallStat === 'bottom', `${tallStat} after ${((Date.now() - tallStarted) / 1000).toFixed(1)}s`)
  const tallOthers = [await sideOf(tall, 'Title'), await sideOf(tall, 'Checklist'), await sideOf(tall, 'Name tag')]
  ok('4 title and checklist too; the name tag stays at the bottom', tallOthers.join(',') === 'bottom,bottom,bottom', tallOthers.join(','))
  ok('4 portrait video: face files come from this site', ['faces.worker', 'ultraface-rfb-320', 'ort-wasm-simd-threaded-'].every((name) => tallAsked.some((file) => file.startsWith(name))), tallAsked.join(' '))
  await tall.locator('.block[aria-label^="Counter"]').first().click()
  const levels = await tall.locator('[data-testid=graphic-side] option').allInnerTexts()
  await tall.locator('.block[aria-label^="Name tag"]').first().click()
  const tagLevels = await tall.locator('[data-testid=graphic-side] option').allInnerTexts()
  ok('4 position is Top / Middle / Bottom (a name tag: Top / Bottom)', levels.join(',') === 'Top,Middle,Bottom' && tagLevels.join(',') === 'Top,Bottom', `${levels} | ${tagLevels}`)
  const tallCounter = await tall.locator('.block[aria-label^="Counter"]').first().getAttribute('aria-label')
  const tallAt = Number(/(\d+\.\d)–/.exec(tallCounter)[1]) + 0.9
  const onFace = await inkInBand(tall, tallAt, 0.1, 0.4)
  const onChest = await inkInBand(tall, tallAt, 0.42, 0.69)
  ok('4 nothing is drawn at face height; the counter is drawn at chest height', onFace === 0 && onChest > 500, `face band ${onFace}, chest band ${onChest}`)
  await tall.locator('.ed-frame').screenshot({ path: `${OUT}/shorts-a-below-face.png` })
  await tall.locator('.block[aria-label^="Counter"]').first().click()
  const tallHint = await tall.locator('[data-testid=graphic-side]').locator('xpath=..').locator('small').innerText()
  ok('4 the hint talks about the height', /height that keeps the speaker’s face clear/.test(tallHint), tallHint)
  await tall.locator('[data-testid=graphic-side]').selectOption('top')
  await tall.waitForTimeout(1500)
  const chosenTop = await inkInBand(tall, tallAt, 0.1, 0.32)
  ok('4 choosing Top keeps it at the top', (await sideOf(tall, 'Counter')) === 'top' && chosenTop > 500, `top band ${chosenTop}`)

  // ── 5. 한국어 ──
  const ko = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' })).newPage()
  watch(ko, 'ko')
  await openSample(ko, 'podcast-a', '/ko/app')
  const koSide = await waitSide(ko, '숫자', 'left')
  const label = await ko.locator('[data-testid=graphic-side]').locator('xpath=..').locator('span').first().innerText()
  const options = await ko.locator('[data-testid=graphic-side] option').allInnerTexts()
  ok('5 Korean: 위치 · 왼쪽/오른쪽', koSide === 'left' && label === '위치' && options.join(',') === '왼쪽,오른쪽', `${koSide} ${label} ${options}`)
  const koTall = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' })).newPage()
  watch(koTall, 'ko-tall')
  await openSample(koTall, 'shorts-a', '/ko/app')
  const koLevel = await waitSide(koTall, '숫자', 'bottom')
  const koLevels = await koTall.locator('[data-testid=graphic-side] option').allInnerTexts()
  ok('5 Korean portrait: 위/가운데/아래', koLevel === 'bottom' && koLevels.join(',') === '위,가운데,아래', `${koLevel} ${koLevels}`)

  // 6. 저절로 재생: 처음 재생될 때 얼굴 자리가 이미 정해져 있었는지 적어 둔다(재생 사건은 위로 올라가지 않아 잡는 단계에서 듣는다)
  const firstPlay = () => {
    document.addEventListener(
      'play',
      () => {
        window.__firstPlay ??= { faces: document.querySelector('.ed-frame')?.dataset.faces ?? null }
      },
      true,
    )
  }
  const auto = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  watch(auto, 'autoplay')
  await auto.addInitScript(firstPlay)
  await openSample(auto, 'podcast-a')
  await auto.waitForFunction(() => window.__firstPlay, null, { timeout: 15000 }).catch(() => null)
  const first = await auto.evaluate(() => window.__firstPlay ?? null)
  ok('6 a sample starts playing by itself, after its graphics are placed', first?.faces === 'done', JSON.stringify(first))
  await auto.waitForFunction(() => document.querySelector('.ed-frame video').currentTime > 1, null, { timeout: 10000 }).catch(() => null)
  ok('6 it keeps playing', await auto.evaluate(() => !document.querySelector('.ed-frame video').paused && document.querySelector('.ed-frame video').currentTime > 1))
  const pressed = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  watch(pressed, 'pressed')
  await openSample(pressed, 'explainer')
  // 저절로 틀기 전에 사람이 재생했다가 멈춘다
  await pressed.locator('.ed-controls .round-btn').first().click()
  await pressed.locator('.ed-controls .round-btn').first().click()
  await pressed.waitForTimeout(6500)
  ok('6 pressing play/pause first stops the autoplay', await pressed.evaluate(() => document.querySelector('.ed-frame video').paused))
  const still = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage()
  watch(still, 'still')
  await openSample(still, 'explainer')
  await still.waitForTimeout(6500)
  ok('6 reduced motion: no autoplay', await still.evaluate(() => document.querySelector('.ed-frame video').paused && document.querySelector('.ed-frame video').currentTime === 0))

  console.log(results.join('\n'))
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors')
  await browser.close()
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
