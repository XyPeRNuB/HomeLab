// UI checks: every page and every control, at desktop and phone size. Fails on JavaScript errors, dialogs that
// scroll away from their header, text spilling out of buttons, pages wider than the screen, and switches that
// don't switch. Run with tests/ui/run.sh (a throwaway Home Lab in Docker-in-Docker), never against a real server.
const { chromium, devices } = require('playwright')

const BASE = process.env.HL_URL || 'https://hl-ui:8443'
const USER = 't', PASS = 'testpass123'
const SHOTS = process.env.SHOTS || ''
const VIEWS = ['overview', 'apps', 'store', 'actions', 'network', 'logs', 'settings']
const fails = []
let checks = 0

function fail(where, what) { fails.push(`${where}: ${what}`); console.log(`  FAIL ${where}: ${what}`) }

// layout problems on the visible page, measured in the browser
async function layout(pg, where) {
  checks++
  const r = await pg.evaluate(() => {
    const out = []
    const vw = document.documentElement.clientWidth
    if (document.scrollingElement.scrollWidth > vw + 1) out.push(`page is wider than the screen (${document.scrollingElement.scrollWidth} > ${vw})`)
    const visible = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden' }
    for (const el of document.querySelectorAll('.btn, .tabbar a, .tabbar button, .xchip, .cat, .read, .bay, .seg button, .mbar-store, .theme-seg button')) {
      if (!visible(el)) continue
      if (el.scrollWidth > el.clientWidth + 1) out.push(`text spills out of "${el.textContent.trim().slice(0, 30)}" (${el.scrollWidth} > ${el.clientWidth})`)
    }
    for (const d of document.querySelectorAll('dialog[open]')) {
      if (d.scrollTop !== 0) out.push(`dialog #${d.id} scrolled itself (${d.scrollTop}px)`)
      const h = d.querySelector('.modal-h')
      if (h) { const b = h.getBoundingClientRect(); if (b.bottom <= 0 || b.top >= innerHeight) out.push(`dialog #${d.id} header is off screen`) }
      const body = d.querySelector('.modal-b')
      if (body && !body.textContent.trim() && !body.querySelector('input')) out.push(`dialog #${d.id} is empty`)
    }
    return out
  })
  r.forEach((x) => fail(where, x))
}

async function shot(pg, name) { if (SHOTS) await pg.screenshot({ path: `${SHOTS}/${name}.png` }) }

async function run(kind, opts) {
  console.log(`== ${kind}`)
  const b = await chromium.launch()
  const ctx = await b.newContext({ ignoreHTTPSErrors: true, ...opts })
  const pg = await ctx.newPage()
  pg.on('pageerror', (e) => fail(kind, `JavaScript error: ${e.message}`))
  pg.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) fail(kind, `console: ${m.text()}`) })
  const phone = !!opts.isMobile

  await pg.goto(BASE + '/login')
  await layout(pg, `${kind} login`)
  await pg.fill('#user', USER); await pg.fill('#pass', PASS); await pg.click('#go')
  await pg.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 })

  for (const v of VIEWS) {
    await pg.goto(`${BASE}/#${v}`); await pg.waitForTimeout(1500)
    const title = (await pg.textContent('#page-title')).trim()
    checks++
    if (!title) fail(`${kind} ${v}`, 'no page title')
    if (await pg.locator(`.view[data-view="${v}"]`).isHidden()) fail(`${kind} ${v}`, 'its view is hidden')
    await layout(pg, `${kind} ${v}`)
    await shot(pg, `${kind}-${v}`)
  }

  if (phone) {
    for (const t of ['overview', 'apps', 'network', 'actions']) {
      await pg.tap(`.tabbar [data-tab="${t}"]`); await pg.waitForTimeout(500)
      checks++
      if (!(await pg.locator(`.tabbar [data-tab="${t}"]`).getAttribute('class') || '').includes('on')) fail(`${kind} tab ${t}`, 'tab not marked')
      if (await pg.locator(`.view[data-view="${t}"]`).isHidden()) fail(`${kind} tab ${t}`, 'page not shown')
    }
    await pg.tap('.mbar-store'); await pg.waitForTimeout(500)
    checks++
    if (await pg.locator('.view[data-view="store"]').isHidden()) fail(`${kind} top-bar Store`, 'the App Store did not open')
    await pg.tap('#tab-more'); await pg.waitForTimeout(500)
    checks++
    if (!(await pg.evaluate(() => document.body.classList.contains('drawer')))) fail(`${kind} More`, 'menu did not open')
    await pg.mouse.click(5, 5); await pg.waitForTimeout(400)
  } else {
    await pg.click('.nav [data-nav="store"]'); await pg.waitForTimeout(500)
    checks++
    if (await pg.locator('.view[data-view="store"]').isHidden()) fail(`${kind} sidebar App Store`, 'the App Store did not open')
    await pg.keyboard.press('Control+k'); await pg.waitForTimeout(400)
    checks++
    if (!(await pg.locator('#palette').evaluate((d) => d.open))) fail(`${kind} search`, 'Ctrl+K did not open search')
    await pg.keyboard.press('Escape')
  }

  // ---- overview: each reading charts itself, the chart answers to the pointer, disks and apps are links ----
  await pg.goto(`${BASE}/#overview`); await pg.waitForTimeout(1200)
  for (const [m, title] of [['mem', 'Memory'], ['temp', 'Temperature'], ['net', 'Network'], ['cpu', 'CPU']]) {
    await pg.locator(`[data-metric="${m}"]`).click(); await pg.waitForTimeout(150)
    checks++
    if ((await pg.textContent('#perf-title')) !== title) fail(`${kind} reading ${m}`, 'the chart did not follow')
    await layout(pg, `${kind} reading ${m}`)
  }
  checks++
  const nApps = await pg.evaluate(async () => (await (await fetch('/api/apps')).json()).length)
  if ((await pg.locator('#rk-keys .key:not(.more)').count()) !== Math.min(nApps, 24)) fail(`${kind} server drawing`, 'not one key per app')
  if (!(await pg.locator('#rk-bays .bay:not(.blank)').count())) fail(`${kind} server drawing`, 'no disk bays')
  if (!phone) {
    // the hover box needs three readings; a page open for 15 s with the shortest range may not have them yet
    await pg.locator('[data-hours="1"]').click(); await pg.waitForTimeout(400)
    if (!(await pg.locator('#ch-main').getAttribute('class')).includes('waiting')) {
      await pg.locator('#ch-main').hover(); await pg.waitForTimeout(150)
      checks++
      if (await pg.locator('#ch-main .chart-tip').isHidden()) fail(`${kind} chart`, 'no values on hover')
    }
  }
  await pg.locator('#rk-keys .key').first().click(); await pg.waitForTimeout(500)
  checks++
  if (await pg.locator('#app-view').isHidden()) fail(`${kind} server drawing`, 'a key did not open its app')

  // ---- theme switch ----
  await pg.goto(`${BASE}/#settings`); await pg.waitForTimeout(1200)
  for (const t of ['light', 'dark', 'system']) {
    await pg.locator(`.kv-theme [data-theme-set="${t}"]`).click()
    const want = t === 'system' ? (opts.colorScheme === 'light' ? 'light' : 'dark') : t
    checks++
    if ((await pg.evaluate(() => document.documentElement.dataset.theme)) !== want) fail(`${kind} theme ${t}`, 'did not switch')
  }
  await pg.locator('.kv-theme [data-theme-set="light"]').click(); await pg.reload(); await pg.waitForTimeout(800)
  checks++
  if ((await pg.evaluate(() => document.documentElement.dataset.theme)) !== 'light') fail(`${kind} theme`, 'the choice was not kept after a reload')
  await pg.evaluate(() => localStorage.removeItem('homelab.theme')); await pg.reload(); await pg.waitForTimeout(500)

  // ---- App Store window for Jellyfin: every theme, style, icon pack, plugin and preset ----
  await pg.goto(`${BASE}/#store`); await pg.waitForTimeout(800)
  await pg.click('[data-store-open="jellyfin"]')
  await pg.waitForSelector('.tcards .tcard', { timeout: 15000 }); await pg.waitForTimeout(500)
  await layout(pg, `${kind} jellyfin window`)
  const where = `${kind} jellyfin`
  const themes = await pg.$$eval('[data-ext-theme]', (els) => els.map((e) => e.dataset.extTheme))
  for (const t of themes) {
    await pg.locator(`[data-ext-theme="${t}"]`).click()
    checks++
    if ((await pg.locator(`[data-ext-theme="${t}"]`).getAttribute('aria-checked')) !== 'true') fail(where, `theme ${t || 'default'} not selected after a tap`)
    for (const v of await pg.$$eval('[data-ext-variant]', (els) => els.map((e) => e.dataset.extVariant))) {
      await pg.locator(`[data-ext-variant="${v}"]`).click()
      checks++
      if ((await pg.locator(`[data-ext-variant="${v}"]`).getAttribute('aria-checked')) !== 'true') fail(where, `style ${t}/${v} not selected`)
    }
    await layout(pg, `${where} theme ${t || 'default'}`)
  }
  for (const kindSel of ['addon', 'plugin']) {
    const ids = await pg.$$eval(`[data-ext-${kindSel}]`, (els, k) => els.map((e) => e.dataset[k === 'addon' ? 'extAddon' : 'extPlugin']), kindSel)
    for (const id of ids) {
      const sel = `[data-ext-${kindSel}="${id}"]`
      const before = await pg.locator(sel).isChecked()
      const bar = pg.locator('label.xbar', { has: pg.locator(sel) })
      await bar.scrollIntoViewIfNeeded()
      if (phone) await bar.tap(); else await bar.click({ position: { x: 20, y: 12 } })
      await pg.waitForTimeout(120)
      checks++
      if ((await pg.locator(sel).isChecked()) === before) fail(where, `${kindSel} ${id} didn't switch`)
      await layout(pg, `${where} ${kindSel} ${id}`)
    }
  }
  await pg.click('[data-ext-preset="none"]')
  checks++
  if (await pg.locator('[data-ext-plugin]:checked').count()) fail(where, 'Clear left plugins on')
  await pg.click('[data-ext-preset="recommended"]')
  checks++
  if ((await pg.locator('[data-ext-plugin]:checked').count()) < 3) fail(where, 'Recommended turned on too few plugins')
  await layout(pg, `${where} presets`)
  await shot(pg, `${kind}-jellyfin-window`)
  await pg.click('#sd-close')

  // a store tool and an installed app's store window
  for (const id of ['ffmpeg', 'it-tools']) {
    await pg.click(`[data-store-open="${id}"]`); await pg.waitForTimeout(800)
    await layout(pg, `${kind} store window ${id}`)
    await pg.click('#sd-close')
  }

  // ---- installed app pages and the uninstall window (cancelled, nothing is removed) ----
  const appIds = await pg.evaluate(async () => (await (await fetch('/api/apps')).json()).map((a) => a.id))
  for (const id of appIds) {
    await pg.goto(`${BASE}/#app-${id}`); await pg.waitForTimeout(1500)
    await layout(pg, `${kind} app ${id}`)
    await shot(pg, `${kind}-app-${id}`)
    const un = pg.locator(`[data-uninstall="${id}"]`)
    if (!(await un.count())) continue
    await un.click(); await pg.waitForSelector('#un-body .un-opt, #un-body .msg', { timeout: 30000 })
    await layout(pg, `${kind} uninstall ${id}`)
    if (await pg.locator('.un-opt.danger').count()) {
      await pg.locator('.un-opt.danger').click(); await pg.waitForTimeout(200)
      checks++
      if (!(await pg.locator('#un-word').count())) fail(`${kind} uninstall ${id}`, 'clean mode has no confirm box')
      await pg.click('[data-un="go"]'); await pg.waitForTimeout(300)
      checks++
      if (await pg.locator('#un-body .job').count()) fail(`${kind} uninstall ${id}`, 'clean uninstall started without typing the name')
      await layout(pg, `${kind} uninstall ${id} clean`)
      await shot(pg, `${kind}-uninstall-${id}`)
    }
    await pg.click('[data-un="cancel"]').catch(() => pg.click('#un-close'))
  }
  await b.close()
}

;(async () => {
  await run('desktop', { viewport: { width: 1440, height: 950 }, colorScheme: 'dark' })
  await run('desktop-light', { viewport: { width: 1440, height: 950 }, colorScheme: 'light' })
  await run('phone', { ...devices['Galaxy S9+'], colorScheme: 'dark' })
  await run('phone-light', { ...devices['Galaxy S9+'], colorScheme: 'light' })
  await run('small-phone', { ...devices['iPhone SE'], colorScheme: 'light' })
  console.log(`${checks} checks, ${fails.length} failures`)
  if (fails.length) { console.log('FAIL ui'); process.exit(1) }
  console.log('PASS ui')
})().catch((e) => { console.error(e); process.exit(1) })
