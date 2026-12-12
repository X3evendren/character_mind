// Standalone, explicitly launched study. No access to the ordinary journal or audio.
const { app, BrowserWindow, ipcMain, Menu } = require('electron')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { mkdirSync } = require('node:fs')
const root = app.isPackaged ? require('node:path').dirname(process.execPath) : app.getAppPath()
const plus =
  process.argv.includes('--cm-flash-plus') || process.argv.includes('--cm-flash-plus-check')
const data = join(root, plus ? '.qa-flash-plus' : '.qa-flash')
mkdirSync(data, { recursive: true })
app.setPath('userData', data)
app.setPath('sessionData', data)
const dry =
  process.argv.includes('--cm-flash-check') || process.argv.includes('--cm-flash-plus-check')
if (!app.requestSingleInstanceLock()) app.quit()
else
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null)
      const { flashStudy, extendedStudy } = await import('./core.mjs')
      const win = new BrowserWindow({
        width: 740,
        height: 750,
        minWidth: 590,
        minHeight: 560,
        show: false,
        title: 'Character Mind · Flash 专项',
        backgroundColor: '#f7faf8',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          devTools: false,
          spellcheck: false,
          partition: 'flash-study',
          preload: join(__dirname, 'bridge.cjs'),
        },
      })
      const page = join(__dirname, 'flash.html')
      const wc = win.webContents
      wc.session.setPermissionRequestHandler((e, p, done) => done(false))
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.on('will-navigate', (e) => e.preventDefault())
      let ctrl,
        report,
        used = false
      win.on('close', () => ctrl?.abort())
      win.on('closed', () => app.quit())
      wc.on('render-process-gone', () => {
        ctrl?.abort()
        app.quit()
      })
      ipcMain.handle('action', async (e, a) => {
        if (
          e.sender !== wc ||
          e.senderFrame !== wc.mainFrame ||
          e.senderFrame.url !== pathToFileURL(page).href + (plus ? '#extended' : '') ||
          !a ||
          dry
        )
          return false
        if (a.type === 'cancel') {
          ctrl?.abort()
          return true
        }
        if (!win.isFocused()) return false
        if (a.type === 'share' && report && a.confirmed === true) {
          // The owner can preview the exact result before handing it to this task.
          console.log('FLASH_STUDY ' + JSON.stringify(report))
          report = null
          setTimeout(() => app.quit(), 100)
          return true
        }
        if (
          a.type !== 'run' ||
          a.plus !== plus ||
          used ||
          a.confirmed !== true ||
          typeof a.key !== 'string' ||
          !a.key.trim() ||
          a.key.length > 512
        )
          return false
        used = true
        ctrl = new AbortController()
        try {
          const result = plus
            ? await extendedStudy(a.key, ctrl.signal, true, (n) => {
                if (!wc.isDestroyed()) wc.send('update', { current: n })
              })
            : await flashStudy(a.key, ctrl.signal, true)
          if (JSON.stringify(result).includes(a.key.trim())) return false
          report = result
          return report
        } catch {
          return false
        } finally {
          a.key = ''
          ctrl = null
        }
      })
      await win.loadFile(page, plus ? { hash: 'extended' } : {})
      if (dry) {
        const ok = await wc.executeJavaScript(
          '(async()=>{const b=document.querySelector("#go");const k=document.querySelector("#key");return b.disabled&&k.type==="password"&&!k.value&&document.querySelector("#share").hidden&&document.body.scrollWidth<=innerWidth&&!(await window.mind.call({type:"run",confirmed:true,key:""}))})()',
        )
        if (
          plus &&
          !(await wc.executeJavaScript('document.querySelector("#go").textContent.includes("47")'))
        )
          throw Error('no preview')
        console.log('Flash isolated empty input, no charge, no sharing', ok)
        app.exit(ok ? 0 : 1)
      } else {
        win.show()
        console.log('FLASH_WINDOW_READY')
      }
    })
    .catch(() => {
      console.error('Flash window unavailable')
      app.exit(1)
    })
