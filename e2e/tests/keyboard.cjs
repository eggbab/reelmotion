// 키보드만으로 쓰기·화면 낭독기가 듣는 것(자동 검사 axe 가 못 보는 것):
//  1. 소개 페이지: 첫 Tab 은 「본문으로 건너뛰기」, 누르면 본문으로
//  2. 쪽을 옮기면: 새 쪽의 제목을 알리고, 초점이 맨 위로 가서 다음 Tab 이 다시 「본문으로 건너뛰기」
//  3. 「내 작업」 창: 열리면 초점이 창으로, Tab 이 창 안에서 돌고, Esc 로 닫히면 연 단추로 돌아온다. 창이 떠 있는 동안 Delete 는 그래픽을 지우지 않는다
//  4. 타임라인 블록: 이름과 키보드 쓰는 법을 읽어 주고, 화살표 키로 옮긴다
//  5. 내보내기 창: 내보내는 중에는 Esc 로 닫히지 않고, 끝나면 결과를 알리고, Esc 로 닫히면 「내보내기」 단추로 돌아온다
const { chromium } = require('playwright')
const { BASE } = require('../env.cjs')

;(async () => {
  const browser = await chromium.launch()
  const results = []
  const errors = []
  const ok = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', acceptDownloads: true })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(`pageerror ${String(e).slice(0, 160)}`))
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(`console ${m.text().slice(0, 160)}`))
  const active = () =>
    page.evaluate(() => {
      const el = document.activeElement
      return { tag: el?.tagName ?? null, cls: el?.className?.toString() ?? '', text: (el?.textContent ?? '').trim().slice(0, 40), testid: el?.getAttribute('data-testid') ?? null, label: el?.getAttribute('aria-label') ?? null, inDialog: !!el?.closest('[role=dialog]') }
    })

  // 1. 건너뛰기 링크
  await page.goto(BASE + '/ko', { waitUntil: 'networkidle' })
  await page.keyboard.press('Tab')
  let at = await active()
  ok('1 first Tab lands on the skip link', at.cls.includes('skip') && at.text === '본문으로 건너뛰기', JSON.stringify(at))
  ok('1 skip link is visible when focused', await page.evaluate(() => document.activeElement.getBoundingClientRect().top >= 0))
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  ok('1 skip link jumps to the main content', await page.evaluate(() => location.hash === '#main'))

  // 2. 쪽 옮기기: 바닥글의 도움말로(키보드)
  await page.locator('.site-footer a', { hasText: '도움말' }).focus()
  await page.keyboard.press('Enter')
  await page.waitForURL('**/ko/help')
  await page.waitForFunction(() => document.querySelector('[data-testid=route-announcer]')?.textContent !== '', null, { timeout: 5000 }).catch(() => null)
  at = await active()
  ok('2 focus moves to the top after navigation', at.testid === 'route-announcer', JSON.stringify(at))
  const announced = await page.locator('[data-testid=route-announcer]').innerText()
  ok('2 the new page title is announced', announced === '도움말 — ReelMotion', announced)
  await page.keyboard.press('Tab')
  at = await active()
  ok('2 next Tab is the skip link again', at.cls.includes('skip'), JSON.stringify(at))
  // 따로 받는 쪽(약관)도 제목이 바뀐 뒤에 읽는다
  await page.locator('.site-footer a', { hasText: '이용약관' }).focus()
  await page.keyboard.press('Enter')
  await page.waitForURL('**/ko/terms')
  await page.waitForFunction(() => document.querySelector('[data-testid=route-announcer]')?.textContent === '이용약관 — ReelMotion', null, { timeout: 5000 }).catch(() => null)
  ok('2 a lazily loaded page is announced with its own title', (await page.locator('[data-testid=route-announcer]').innerText()) === '이용약관 — ReelMotion', await page.locator('[data-testid=route-announcer]').innerText())

  // 3. 「내 작업」 창
  await page.goto(BASE + '/ko/app', { waitUntil: 'networkidle' })
  await page.locator('.samples button').first().click()
  await page.waitForSelector('.block')
  await page.waitForTimeout(600)
  const blocksBefore = await page.locator('.block').count()
  await page.locator('.block').nth(1).click()
  await page.locator('.ed-projects').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('[role=dialog]')
  at = await active()
  ok('3 focus moves into the dialog when it opens', at.inDialog && at.cls.includes('dialog'), JSON.stringify(at))
  const name = await page.evaluate(() => {
    const dialog = document.querySelector('[role=dialog]')
    return document.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent
  })
  ok('3 the dialog is named by its title', name === '내 작업', name)
  let stayed = true
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    if (!(await active()).inDialog) stayed = false
  }
  ok('3 Tab stays inside the dialog', stayed)
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Shift+Tab')
    if (!(await active()).inDialog) stayed = false
  }
  ok('3 Shift+Tab stays inside the dialog', stayed)
  await page.keyboard.press('Delete')
  await page.waitForTimeout(200)
  ok('3 Delete does not remove the selected graphic behind the dialog', (await page.locator('.block').count()) === blocksBefore, `${await page.locator('.block').count()} of ${blocksBefore}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  at = await active()
  ok('3 Escape closes it and focus returns to the button that opened it', (await page.locator('[role=dialog]').count()) === 0 && at.cls.includes('ed-projects'), JSON.stringify(at))

  // 4. 타임라인 블록
  const block = page.locator('.block').nth(1)
  await block.focus()
  const label = await block.getAttribute('aria-label')
  const hint = await page.evaluate((id) => document.getElementById(id)?.textContent, await block.getAttribute('aria-describedby'))
  ok('4 block has a name and keyboard instructions', /^(제목|이름표|숫자|차트|목록|자막) .+, [\d.]+–[\d.]+s$/.test(label) && hint.includes('화살표 키'), `${label} / ${hint}`)
  const start = (text) => Number(/, ([\d.]+)–/.exec(text)[1])
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  const moved = await block.getAttribute('aria-label')
  ok('4 arrow keys move it by 0.1s', Math.abs(start(moved) - start(label) - 0.2) < 0.001, `${label} → ${moved}`)
  await page.keyboard.press('Shift+ArrowRight')
  ok('4 Shift+arrow moves it by 1s', Math.abs(start(await block.getAttribute('aria-label')) - start(moved) - 1) < 0.001, await block.getAttribute('aria-label'))
  await page.keyboard.press('Shift+ArrowLeft')

  // 5. 내보내기 창
  await page.locator('.ed-export').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('[role=dialog]')
  at = await active()
  ok('5 focus moves into the export dialog', at.inDialog, JSON.stringify(at))
  const running = await page.locator('[role=dialog] .bar').count()
  if (running) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    ok('5 Escape does not cancel a running export', (await page.locator('[role=dialog]').count()) === 1)
  } else ok('5 Escape does not cancel a running export', false, 'the export finished before the check')
  await page.waitForFunction(() => document.querySelector('[data-testid=export-status]')?.textContent === '영상이 준비됐어요.', null, { timeout: 120000 }).catch(() => null)
  ok('5 the result is announced', (await page.locator('[data-testid=export-status]').innerText().catch(() => '')) === '영상이 준비됐어요.', await page.locator('[data-testid=export-status]').innerText().catch(() => 'none'))
  let inside = true
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    if (!(await active()).inDialog) inside = false
  }
  ok('5 Tab stays inside the export dialog', inside)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  at = await active()
  ok('5 Escape closes it and focus returns to the export button', (await page.locator('[role=dialog]').count()) === 0 && at.cls.includes('ed-export'), JSON.stringify(at))

  console.log(results.join('\n'))
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors')
  await browser.close()
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
