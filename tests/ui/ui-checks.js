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
    for (const el of document.querySelectorAll('.btn, .tabbar a, .tabbar button, .xchip, .cat, .seg button')) {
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
  // only Home Lab's own page: apps inside windows log their own errors (e.g. a service worker refusing a self-signed certificate)
  // (Home Lab has no service worker, so a service-worker certificate error always comes from an app in a window)
  pg.on('console', (m) => {
    if (m.type() !== 'error' || !(m.location().url || BASE).startsWith(BASE)) return
    if (/Failed to load resource|favicon|SSL certificate error occurred when fetching the script/.test(m.text())) return
    fail(kind, `console: ${m.text()}`)
  })
  const phone = !!opts.isMobile
  // an app page inside a window must load for real, not as an error page
  pg.on('response', (r) => {
    if (r.request().resourceType() === 'document' && r.frame() !== pg.mainFrame() && r.status() >= 400) fail(kind, `window page ${r.url()} answered ${r.status()}`)
  })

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
    for (const t of ['overview', 'apps', 'store', 'network']) {
      await pg.tap(`.tabbar [data-tab="${t}"]`); await pg.waitForTimeout(500)
      checks++
      if (!(await pg.locator(`.tabbar [data-tab="${t}"]`).getAttribute('class') || '').includes('on')) fail(`${kind} tab ${t}`, 'tab not marked')
      if (await pg.locator(`.view[data-view="${t}"]`).isHidden()) fail(`${kind} tab ${t}`, 'page not shown')
    }
    await pg.tap('#tab-more'); await pg.waitForTimeout(500)
    checks++
    if (!(await pg.evaluate(() => document.body.classList.contains('drawer')))) fail(`${kind} More`, 'menu did not open')
    await pg.mouse.click(5, 5); await pg.waitForTimeout(400)
  } else {
    await pg.keyboard.press('Control+k'); await pg.waitForTimeout(400)
    checks++
    if (!(await pg.locator('#palette').evaluate((d) => d.open))) fail(`${kind} search`, 'Ctrl+K did not open search')
    await pg.keyboard.press('Escape')
  }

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
  // ---- app windows: open, minimize to the dock, restore, maximize, move, close ----
  await pg.goto(`${BASE}/#apps`); await pg.waitForTimeout(1500)
  for (const id of ['it-tools', 'qbittorrent']) {
    const w = `${kind} window ${id}`
    await pg.locator(`#apps-list a[data-win="${id}"]`).first().click()
    try {
      await pg.waitForSelector(`.win[data-win-id="${id}"] iframe`, { timeout: 15000 })
    } catch {
      fail(w, 'no app page in the window: ' + ((await pg.locator(`.win[data-win-id="${id}"] .win-b`).textContent()) || '').trim())
    }
    await pg.waitForTimeout(2500)
    let text = ''
    for (const f of pg.frames()) if (f !== pg.mainFrame() && f.url().startsWith('https://')) { try { text += (await f.textContent('body', { timeout: 5000 })) || '' } catch {} }
    checks++
    if (!text.trim()) fail(w, `the app's page is empty in the window (${pg.frames().map((f) => f.url()).join(', ')})`)
    await layout(pg, w)
    await shot(pg, `${kind}-window-${id}`)
    await pg.click(`.win[data-win-id="${id}"] [data-win-act="min"]`)
    checks++
    if (await pg.locator(`.win[data-win-id="${id}"]`).isVisible()) fail(w, 'minimize left it on screen')
    if (!(await pg.locator(`[data-dock="${id}"]`).isVisible())) fail(w, 'no chip in the dock')
    await pg.click(`[data-dock="${id}"]`)
    checks++
    if (!(await pg.locator(`.win[data-win-id="${id}"]`).isVisible())) fail(w, 'the dock chip did not bring it back')
    if (!phone) {
      const box = await pg.locator(`.win[data-win-id="${id}"] .win-h`).boundingBox()
      await pg.mouse.move(box.x + 120, box.y + 20); await pg.mouse.down(); await pg.mouse.move(box.x + 220, box.y + 90, { steps: 5 }); await pg.mouse.up()
      const box2 = await pg.locator(`.win[data-win-id="${id}"]`).boundingBox()
      checks++
      if (Math.abs(box2.x - (box.x + 100)) > 3) fail(w, `drag didn't move it (${box.x} -> ${box2.x})`)
      await pg.click(`.win[data-win-id="${id}"] [data-win-act="max"]`)
      const mb = await pg.locator(`.win[data-win-id="${id}"]`).boundingBox()
      checks++
      if (mb.width < (opts.viewport?.width || 1000) - 40) fail(w, 'maximize did not fill the screen')
      await layout(pg, `${w} maximized`)
    }
    await pg.click(`.win[data-win-id="${id}"] [data-win-act="min"]`) // out of the way of the page for the next one
  }
  for (const id of ['it-tools', 'qbittorrent']) await pg.click(`[data-dock="${id}"]`)
  checks++
  if ((await pg.locator('.win:visible').count()) !== (phone ? 1 : 2)) fail(`${kind} windows`, `${await pg.locator('.win:visible').count()} windows on screen`)
  for (const id of ['it-tools', 'qbittorrent']) await pg.click(`[data-dock-close="${id}"]`)
  checks++
  if (await pg.locator('.win').count()) fail(`${kind} windows`, 'closing left a window')
  if (await pg.locator('#win-dock').isVisible()) fail(`${kind} windows`, 'the dock stayed after the last window closed')
  await b.close()
}

;(async () => {
  await run('desktop', { viewport: { width: 1440, height: 950 } })
  await run('phone', devices['Galaxy S9+'])
  await run('small-phone', devices['iPhone SE'])
  console.log(`${checks} checks, ${fails.length} failures`)
  if (fails.length) { console.log('FAIL ui'); process.exit(1) }
  console.log('PASS ui')
})().catch((e) => { console.error(e); process.exit(1) })
