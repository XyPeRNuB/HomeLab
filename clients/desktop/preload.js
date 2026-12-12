// The connect screen (a local file) gets the setup calls; the Home Lab page gets
// window.HomeLabApp (how we're connected + open settings). Nothing else is exposed.
const { contextBridge, ipcRenderer } = require('electron')

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('homelabSetup', {
    getConfig: () => ipcRenderer.invoke('hl:getConfig'),
    connect: (c) => ipcRenderer.invoke('hl:connect', c),
    trustNewCert: () => ipcRenderer.invoke('hl:trust'),
    cancel: () => ipcRenderer.invoke('hl:cancel'),
  })
} else {
  contextBridge.exposeInMainWorld('HomeLabApp', {
    platform: process.platform === 'win32' ? 'windows' : 'linux',
    route: () => ipcRenderer.sendSync('hl:route'),
    openSettings: () => ipcRenderer.send('hl:settings'),
  })
}
