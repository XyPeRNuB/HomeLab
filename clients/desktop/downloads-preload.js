// The downloads window only gets its list and these buttons.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('dl', {
  onList: (fn) => ipcRenderer.on('dl:list', (_e, list) => fn(list)),
  cancel: (id) => ipcRenderer.send('dl:cancel', id),
  resume: (id) => ipcRenderer.send('dl:resume', id),
  show: (id) => ipcRenderer.send('dl:show', id),
  clear: () => ipcRenderer.send('dl:clear'),
})
