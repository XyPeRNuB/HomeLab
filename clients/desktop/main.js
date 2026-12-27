// Home Lab desktop app (Windows and Linux): the Home Lab dashboard in its own window.
// - picks the home address on your Wi-Fi and Tailscale when you're away (and switches as you move)
// - signs in for you (password kept encrypted with Windows' own protection)
// - trusts only your server's self-signed certificate (pinned), nothing else
const { app, BrowserWindow, ipcMain, session, shell, safeStorage, powerMonitor } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { connectBest, probe, fingerprintOfPem } = require('./connect')
const { setupDownloads, showDownloads, mainClosed } = require('./downloads')

const VERSION = app.getVersion()
// defaults.json: the addresses and certificate this build starts with (empty in the general build)
const BUILD = JSON.parse(fs.readFileSync(path.join(__dirname, 'defaults.json'), 'utf8'))
const DEFAULTS = { lan: BUILD.lan || '', ts: BUILD.ts || '', user: BUILD.user || '' }
const asset = (f) => path.join(__dirname, 'assets', f)
const SETUP = path.join(__dirname, 'setup.html')
const cfgFile = () => path.join(app.getPath('userData'), 'config.json')

let cfg = {}
let win = null
let current = null // { route: 'home' | 'tailscale', base }
let screen = { kind: 'connecting' } // what the setup page shows
let pendingCert = null
let busy = false

// ------------------------------------------------------------ settings ----
function loadCfg() {
  try { cfg = JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) } catch { cfg = {} }
  cfg = { ...DEFAULTS, ...cfg }
  if (!cfg.pinPem && BUILD.certFile) cfg.pinPem = fs.readFileSync(asset(BUILD.certFile), 'utf8')
}
function saveCfg() {
  fs.mkdirSync(path.dirname(cfgFile()), { recursive: true })
  fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2))
}
function getPass() {
  if (!cfg.pass) return ''
  try {
    return cfg.passEnc ? safeStorage.decryptString(Buffer.from(cfg.pass, 'base64')) : Buffer.from(cfg.pass, 'base64').toString()
  } catch { return '' }
}
function setPass(p) {
  const enc = safeStorage.isEncryptionAvailable()
  cfg.pass = (enc ? safeStorage.encryptString(p) : Buffer.from(p)).toString('base64')
  cfg.passEnc = enc
}
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^\[|\]$/g, '') } catch { return '' } }
const ourHosts = () => new Set([hostOf(cfg.lan), hostOf(cfg.ts)].filter(Boolean))
const originOf = (u) => { try { return new URL(u).origin } catch { return '' } }

// -------------------------------------------------------------- screens ----
function showSetup(kind, extra = {}) {
  screen = { kind, ...extra }
  current = kind === 'settings' ? current : null
  if (!win) return
  if (win.webContents.getURL().startsWith('file:')) win.webContents.reload()
  else win.loadFile(SETUP)
}
function openDashboard(res, keepHash = true) {
  if (!win) return // closed while a download finishes
  let hash = ''
  if (keepHash && win && !win.webContents.getURL().startsWith('file:')) {
    try { hash = new URL(win.webContents.getURL()).hash } catch {}
  }
  current = { route: res.route, base: res.base }
  win.loadURL(res.base.replace(/\/+$/, '') + '/' + hash)
}

async function connect({ quiet = false, keepHash = true } = {}) {
  if (busy || !win) return null
  busy = true
  try {
    if (!quiet) showSetup('connecting')
    const res = await connectBest({ lan: cfg.lan, ts: cfg.ts, user: cfg.user, pass: getPass(), pinPem: cfg.pinPem })
    if (!win) return res
    if (res.ok) {
      if (!current || current.base !== res.base || win.webContents.getURL().startsWith('file:')) openDashboard(res, keepHash)
      return res
    }
    if (res.kind === 'cert') pendingCert = { pem: res.pem, base: res.certBase }
    showSetup(res.kind, res)
    return res
  } finally {
    busy = false
  }
}

// --------------------------------------------------------------- window ----
// Pages of the Home Lab itself (e.g. /jellyfin) open in the app, anything else in the browser. The same goes for
// every window opened from such a window: File Browser starts its downloads in a new one.
function ownLinks(w) {
  const wc = w.webContents
  wc.setWindowOpenHandler(({ url }) => {
    if (current && originOf(url) === originOf(current.base)) {
      // stays hidden until a page arrives: one that turns out to be a download never shows
      return { action: 'allow', overrideBrowserWindowOptions: { show: false, autoHideMenuBar: true, backgroundColor: '#0f1011', icon: asset('icon.png') } }
    }
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith('file:') || (current && originOf(url) === originOf(current.base))) return
    e.preventDefault()
    if (/^https?:/i.test(url)) shell.openExternal(url)
  })
  wc.on('did-create-window', (child) => {
    child.removeMenu()
    child.webContents.once('did-navigate', () => child.show())
    child.webContents.on('did-fail-load', (_e, code, _d, _u, isMain) => { if (isMain && code !== -3) child.show() })
    ownLinks(child)
  })
}

function createWindow() {
  const b = cfg.bounds || {}
  win = new BrowserWindow({
    width: b.width || 1360, height: b.height || 880, x: b.x, y: b.y, minWidth: 420, minHeight: 560,
    show: false, backgroundColor: '#0f1011', title: 'Home Lab', icon: asset('icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  if (b.maximized) win.maximize()
  win.removeMenu()
  win.webContents.setUserAgent(win.webContents.getUserAgent() + ` HomeLabDesktop/${VERSION}`)
  win.once('ready-to-show', () => win.show())
  win.on('close', () => {
    cfg.bounds = { ...win.getNormalBounds(), maximized: win.isMaximized() }
    try { saveCfg() } catch {}
  })
  win.on('closed', () => { win = null; mainClosed() })

  ownLinks(win)
  win.webContents.on('did-fail-load', (_e, code, _d, url, isMain) => {
    if (isMain && code !== -3 && !url.startsWith('file:')) connect()
  })
  win.webContents.on('render-process-gone', () => connect())
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return
    const ctrl = input.control || input.meta
    const k = input.key.toLowerCase()
    if (k === 'f5' || (ctrl && k === 'r' && !input.shift)) { e.preventDefault(); win.webContents.reload() }
    else if (ctrl && input.shift && k === 'r') { e.preventDefault(); connect() }
    else if (ctrl && k === ',') { e.preventDefault(); showSetup('settings', { canCancel: !!current }) }
    else if (ctrl && k === 'j') { e.preventDefault(); showDownloads() }
    else if (k === 'f11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()) }
    else if (ctrl && (k === '=' || k === '+')) { e.preventDefault(); win.webContents.setZoomLevel(Math.min(3, win.webContents.getZoomLevel() + 0.5)) }
    else if (ctrl && k === '-') { e.preventDefault(); win.webContents.setZoomLevel(Math.max(-3, win.webContents.getZoomLevel() - 0.5)) }
    else if (ctrl && k === '0') { e.preventDefault(); win.webContents.setZoomLevel(0) }
  })
}

// --------------------------------------------- certificate pin + login ----
function trustFor(hostname, pem) {
  if (!ourHosts().has(hostname)) return -3 // not ours: normal checks
  try { return cfg.pinPem && fingerprintOfPem(pem) === fingerprintOfPem(cfg.pinPem) ? 0 : -2 } catch { return -2 }
}
let lastAuth = 0, authTries = 0
app.on('login', (e, _wc, _details, authInfo, callback) => {
  if (authInfo.isProxy || !ourHosts().has(authInfo.host)) return
  e.preventDefault()
  const now = Date.now()
  authTries = now - lastAuth < 8000 ? authTries + 1 : 1
  lastAuth = now
  if (authTries > 2) { callback(); showSetup('auth') } else callback(cfg.user, getPass())
})

// ------------------------------------------------------------------ IPC ----
const fromSetup = (e) => (e.senderFrame?.url || '').startsWith('file:')
const fromDashboard = (e) => !!current && originOf(e.senderFrame?.url || '') === originOf(current.base)

ipcMain.handle('hl:getConfig', (e) => {
  if (!fromSetup(e)) return null
  return {
    ...screen, lan: cfg.lan, ts: cfg.ts, user: cfg.user, hasPassword: !!getPass(),
    version: VERSION, platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux',
    firstTime: !cfg.pinPem, pem: undefined,
  }
})
ipcMain.handle('hl:connect', async (e, c) => {
  if (!fromSetup(e) || !c) return null
  const next = { lan: String(c.lan || ''), ts: String(c.ts || ''), user: String(c.user || '') }
  const pass = c.pass ? String(c.pass) : getPass()
  const res = await connectBest({ ...next, pass, pinPem: cfg.pinPem })
  // keep what was typed in the form either way, but only store the password once it worked
  Object.assign(cfg, next)
  if (res.ok || res.kind !== 'auth') { if (c.pass) setPass(pass) }
  saveCfg()
  if (res.ok) { openDashboard(res, false); return { ok: true } }
  if (res.kind === 'cert') pendingCert = { pem: res.pem, base: res.certBase }
  screen = { kind: res.kind, ...res, pem: undefined }
  return { ...screen }
})
ipcMain.handle('hl:trust', async (e) => {
  if (!fromSetup(e) || !pendingCert) return null
  cfg.pinPem = pendingCert.pem
  pendingCert = null
  saveCfg()
  const res = await connectBest({ lan: cfg.lan, ts: cfg.ts, user: cfg.user, pass: getPass(), pinPem: cfg.pinPem })
  if (res.ok) { openDashboard(res, false); return { ok: true } }
  screen = { kind: res.kind, ...res, pem: undefined }
  return { ...screen }
})
ipcMain.handle('hl:cancel', (e) => {
  if (!fromSetup(e)) return
  connect({ keepHash: false })
})
ipcMain.on('hl:route', (e) => { e.returnValue = fromDashboard(e) ? current.route : '' })
ipcMain.on('hl:settings', (e) => { if (fromDashboard(e)) showSetup('settings', { canCancel: true }) })

// ------------------------------------------------- keep the best route ----
// Every 30 s: on Tailscale, check whether home is reachable again; on any route, check it still works.
setInterval(async () => {
  if (!current || busy || !win) return
  const pass = getPass()
  if (current.route === 'tailscale' && cfg.lan) {
    const h = await probe(cfg.lan, { user: cfg.user, pass, pinPem: cfg.pinPem, timeout: 2500 })
    if (h.result === 'ok') return openDashboard({ route: 'home', base: cfg.lan })
  }
  const r = await probe(current.base, { user: cfg.user, pass, pinPem: cfg.pinPem, timeout: 6000 })
  if (r.result !== 'ok') connect({ quiet: true })
}, 30000)

// --------------------------------------------------------------- start ----
if (!app.requestSingleInstanceLock()) app.quit()
else app.on('second-instance', () => {
  if (!win) { if (app.isReady()) { createWindow(); getPass() ? connect() : showSetup('first') } return }
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
})
app.setAppUserModelId(BUILD.appId || 'app.homelab.client')

app.whenReady().then(() => {
  loadCfg()
  session.defaultSession.setCertificateVerifyProc((req, cb) => cb(trustFor(req.hostname, req.certificate.data)))
  setupDownloads(session.defaultSession, () => win, asset('icon.png'))
  createWindow()
  powerMonitor.on('resume', () => setTimeout(() => connect({ quiet: true }), 3000))
  if (!getPass()) showSetup('first')
  else connect()
})
app.on('window-all-closed', () => app.quit())
