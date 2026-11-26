// 소개 페이지가 세 언어에서 끝까지 내려도 오류 없이 그려지는지(그림은 모두 우리 엔진이 영상 위에 그린다). 한국어 맨 위 화면을 한 장 찍는다.
const { chromium } = require('playwright')
const { BASE, OUT } = require('../env.cjs')
;(async () => {
  const browser = await chromium.launch()
  const results = []
  const ok = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
  for (const path of ['/', '/ko', '/ja']) {
    const errors = []
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })).newPage()
    page.on('pageerror', (e) => errors.push(`pageerror ${String(e).slice(0, 200)}`))
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(`console ${m.text().slice(0, 200)}`))
    const response = await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' })
    ok(`${path} opens`, response.status() === 200, String(response.status()))
    await page.waitForTimeout(2000)
    for (let y = 0; y < 9000; y += 900) {
      await page.mouse.wheel(0, 900)
      await page.waitForTimeout(250)
    }
    ok(`${path} has a main heading and the pricing section`, (await page.locator('h1').count()) >= 1 && (await page.locator('#pricing, [id*=pricing]').count()) >= 1)
    ok(`${path} no page errors while scrolling to the bottom`, errors.length === 0, errors.join(' || '))
    // 글자 간격: 영어 대문자 작은 제목은 넓게, 한국어·일본어는 거의 붙여(넓히면 「만 들 수 있 는 것」처럼 흩어져 보였다)
    const spacing = await page.evaluate(() => {
      const eyebrow = document.querySelector('.eyebrow')
      return eyebrow ? parseFloat(getComputedStyle(eyebrow).letterSpacing) / parseFloat(getComputedStyle(eyebrow).fontSize) : null
    })
    ok(`${path} eyebrow letter-spacing ${path === '/' ? 'wide' : 'tight'}`, spacing !== null && (path === '/' ? spacing > 0.15 : spacing < 0.05), `${spacing?.toFixed(3)}em`)
    if (path === '/ko') {
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.waitForTimeout(1500)
      await page.screenshot({ path: `${OUT}/landing-ko.png` })
    }
    await page.context().close()
  }
  // 휴대폰 폭: 맨 위 베타 띠는 한 줄(넘치면 …), BETA 표시가 갈라지지 않는다 — 줄바꿈 설정이 한 줄 설정을 덮어쓴 적이 있다
  for (const path of ['/', '/ko', '/ja']) {
    const phone = await (await browser.newContext({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true })).newPage()
    await phone.goto(`${BASE}${path}`, { waitUntil: 'networkidle' })
    // 글이 차지한 줄 수(줄마다 상자 하나)
    const bar = await phone.evaluate(() => {
      const lines = (element) => {
        if (!element) return null
        const range = document.createRange()
        range.selectNodeContents(element)
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
      }
      return { text: lines(document.querySelector('.site-header .announce span')), badge: lines(document.querySelector('.site-header .announce__badge')) }
    })
    ok(`${path} phone: beta strip stays on one line`, bar.text === 1 && bar.badge === 1, JSON.stringify(bar))
    await phone.context().close()
  }
  console.log(results.join('\n'))
  await browser.close()
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
