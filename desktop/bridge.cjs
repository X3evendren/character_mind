const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('mind', {
  call: (payload) => ipcRenderer.invoke('action', payload),
  listen: (fn) => {
    const listener = (_, payload) => fn(payload)
    ipcRenderer.on('update', listener)
    return () => ipcRenderer.off('update', listener)
  },
})
