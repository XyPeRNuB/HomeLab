// Downloads: files go to the Downloads folder, and a small window shows how far along each one is.
// Also fills the taskbar button, and tells you when a file is done.
const { app, BrowserWindow, Notification, dialog, ipcMain, shell } = require('electron')
const path = require('path')
const fs = require('fs')

let dl = null // the downloads window
let mainWin = () => null
let icon = null
let nextId = 1
let timer = null
const items = [] // newest first: { id, name, path, got, total, speed, state, item }

const active = () => items.filter((i) => i.state === 'active' || i.state === 'paused')
const view = () => items.map(({ id, name, got, total, speed, state }) => ({ id, name, got, total, speed, state }))

// "report.pdf" -> "report (1).pdf" when it's taken, by a file or by a download still running
function freePath(dir, name) {
  const safe = path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'download'
  const { name: stem, ext } = path.parse(safe)
  const taken = (p) => fs.existsSync(p) || active().some((i) => i.path === p)
  let p = path.join(dir, safe)
  for (let n = 1; taken(p); n++) p = path.join(dir, `${stem} (${n})${ext}`)
  return p
}

function push() {
  if (dl && !dl.isDestroyed()) dl.webContents.send('dl:list', view())
  const w = mainWin(), run = active()
  if (w && !w.isDestroyed()) {
    const known = run.filter((i) => i.total > 0)
    // 2 = "busy, length unknown" (a folder zipped while it's sent has no size)
    w.setProgressBar(!run.length ? -1 : known.length < run.length ? 2 : known.reduce((a, i) => a + i.got, 0) / known.reduce((a, i) => a + i.total, 0))
  }
  if (!run.length) { clearInterval(timer); timer = null }
}

function sample() {
  const now = Date.now()
  for (const i of active()) {
    i.got = i.item.getReceivedBytes()
    i.total = i.item.getTotalBytes()
    // average of the last 5 seconds, so the time left doesn't jump about
    i.marks.push([now, i.got])
    while (i.marks.length > 2 && now - i.marks[0][0] > 5000) i.marks.shift()
    const [t0, b0] = i.marks[0]
    i.speed = now > t0 ? ((i.got - b0) * 1000) / (now - t0) : 0
  }
  push()
}

function showDownloads() {
  if (dl && !dl.isDestroyed()) { dl.isVisible() ? dl.moveTop() : dl.showInactive(); return }
  const w = mainWin(), b = w && !w.isDestroyed() ? w.getBounds() : null
  const width = 420, height = 320
  dl = new BrowserWindow({
    width, height, minWidth: 340, minHeight: 200, show: false, title: 'Downloads', backgroundColor: '#0f1011', icon, autoHideMenuBar: true,
    maximizable: false, fullscreenable: false,
    ...(b ? { x: Math.round(b.x + b.width - width - 24), y: Math.round(b.y + b.height - height - 24) } : {}),
    webPreferences: { preload: path.join(__dirname, 'downloads-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  dl.removeMenu()
  dl.loadFile(path.join(__dirname, 'downloads.html'))
  dl.once('ready-to-show', () => dl.showInactive())
  dl.webContents.on('did-finish-load', push)
  dl.on('close', (e) => {
    if (!active().length) return
    const w2 = mainWin()
    if (w2 && !w2.isDestroyed()) { e.preventDefault(); dl.hide(); return } // the downloads go on; Ctrl+J brings it back
    const stop = dialog.showMessageBoxSync(dl, { type: 'question', message: 'A download is still running', detail: 'Closing this window stops it.',
      buttons: ['Keep downloading', 'Stop and close'], defaultId: 0, cancelId: 0 })
    if (stop !== 1) e.preventDefault()
  })
  dl.on('closed', () => (dl = null))
}

function onDownload(_e, item, wc) {
  const file = freePath(app.getPath('downloads'), item.getFilename())
  item.setSavePath(file)
  const d = { id: nextId++, name: path.basename(file), path: file, got: 0, total: item.getTotalBytes(), speed: 0, state: 'active', item, marks: [[Date.now(), 0]] }
  items.unshift(d)
  while (items.length > 30 && !['active', 'paused'].includes(items[items.length - 1].state)) items.pop()
  item.on('updated', (_ev, state) => { d.state = state === 'interrupted' ? 'paused' : 'active' })
  item.once('done', (_ev, state) => {
    d.got = item.getReceivedBytes()
    d.total = state === 'completed' ? d.got : item.getTotalBytes()
    d.speed = 0
    d.state = state === 'completed' ? 'done' : state === 'cancelled' ? 'cancelled' : 'failed'
    push()
    if (d.state !== 'cancelled' && Notification.isSupported()) {
      const n = new Notification({ title: d.state === 'done' ? 'Download finished' : 'Download failed', body: d.name, icon })
      if (d.state === 'done') n.on('click', () => shell.showItemInFolder(d.path))
      n.show()
    }
  })
  if (!timer) timer = setInterval(sample, 500)
  showDownloads(); push()
  // a tab that was only opened to start this download would stay behind empty
  const from = wc && !wc.isDestroyed() ? BrowserWindow.fromWebContents(wc) : null
  if (from && from !== mainWin() && from !== dl && ['', 'about:blank'].includes(wc.getURL())) from.close()
}

function setupDownloads(session, getMain, iconPath) {
  mainWin = getMain
  icon = iconPath
  session.on('will-download', onDownload)
  const ours = (e) => dl && !dl.isDestroyed() && e.sender === dl.webContents
  const find = (id) => items.find((i) => i.id === id)
  ipcMain.on('dl:cancel', (e, id) => { const i = ours(e) && find(id); if (i && active().includes(i)) i.item.cancel() })
  ipcMain.on('dl:resume', (e, id) => { const i = ours(e) && find(id); if (i && i.state === 'paused' && i.item.canResume()) i.item.resume() })
  ipcMain.on('dl:show', (e, id) => { const i = ours(e) && find(id); if (i && i.state === 'done') shell.showItemInFolder(i.path) })
  ipcMain.on('dl:clear', (e) => {
    if (!ours(e)) return
    for (let k = items.length - 1; k >= 0; k--) if (!active().includes(items[k])) items.splice(k, 1)
    push()
  })
}
// the main window closed: a finished list goes with it, a running download stays in view
function mainClosed() {
  if (!dl || dl.isDestroyed()) return
  if (active().length) dl.show()
  else dl.close()
}

module.exports = { setupDownloads, showDownloads, mainClosed }
