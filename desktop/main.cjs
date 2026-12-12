const { app, BrowserWindow, ipcMain, session, Menu } = require('electron')
// The old window checks require the retired runtime; never fall through to LocalData.
if (['--cm-check', '--cm-window-check', '--cm-flash-plus', '--cm-flash-plus-check'].some(
  (arg) => process.argv.includes(arg),
)) {
  console.error('文字开发版不支持旧窗口检查或 Flash 扩展专项。未运行。')
  app.exit(1)
  return
}
if (process.argv.includes('--cm-flash') || process.argv.includes('--cm-flash-check')) {
  require('./flash.cjs')
  return
}
const { join } = require('node:path')
const { mkdirSync } = require('node:fs')
const { pathToFileURL } = require('node:url')
const root = app.isPackaged ? require('node:path').dirname(process.execPath) : app.getAppPath()
const textCheck = process.argv.includes('--cm-text-check')
const data = join(root, textCheck ? '.qa-text' : 'LocalData')
mkdirSync(data, { recursive: true })
app.setPath('userData', data)
app.setPath('sessionData', data)
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  let win, log, checkStage = 'setup'
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null)
      const { Journal, createTextRuntime, deepseek, checkCloud, compareCloud } =
        await import('./core.mjs')
      log = new Journal(textCheck ? ':memory:' : join(data, 'memory.sqlite'))
      const runtime = createTextRuntime({
        journal: log,
        cloud: textCheck ? undefined : deepseek,
        checkCloud,
        compareCloud,
        focused: () => win.isFocused(),
        notify(payload) {
          if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
            win.webContents.send('update', payload)
        },
      })
      const html = join(__dirname, 'index.html')
      session.defaultSession.setPermissionRequestHandler((_, __, reply) => reply(false))
      win = new BrowserWindow({
        title: 'Character Mind',
        width: 1100,
        height: 802,
        minWidth: 650,
        minHeight: 570,
        show: false,
        backgroundColor: '#f8faf9',
        titleBarStyle: 'hidden',
        titleBarOverlay: { color: '#f8faf9', symbolColor: '#284540', height: 42 },
        webPreferences: {
          offscreen: textCheck,
          preload: join(__dirname, 'bridge.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (e) => e.preventDefault())
      ipcMain.handle('action', (e, a) => {
        if (
          e.sender !== win.webContents ||
          e.senderFrame !== e.sender.mainFrame ||
          e.senderFrame.url !== pathToFileURL(html).href
        )
          return false
        return runtime.action(a)
      })
      win.webContents.on('render-process-gone', () => win.close())
      win.on('close', () => runtime.close())
      win.on('closed', () => {
        win = null
        log.close()
      })
      checkStage = 'load'
      let lastPaint
      if (textCheck) win.webContents.on('paint', (_, rect, image) => {
        if (!image.isEmpty()) lastPaint = image
      })
      await win.loadFile(html)
      if (textCheck) {
        const { setTimeout: wait } = require('node:timers/promises')
        const read = (s) => win.webContents.executeJavaScript(s)
        async function expect(condition) {
          for (let i = 0; i < 100; i++) {
            if (await read(condition)) return
            await wait(50)
          }
          throw Error('text window check')
        }
        checkStage = 'welcome'
        await expect('document.querySelector(".welcome")?.innerText.includes("bot") && !!document.querySelector("textarea[aria-label=离线草稿]")')
        checkStage = 'offline'
        const initial = runtime.action({ type: 'init' })
        if (initial.mode !== 'local' || initial.items.length || runtime.action({ type: 'send', text: '虚构检查', thread: initial.thread })) throw Error('unexpected admission')
        await wait(120)
        checkStage = 'capture'
        lastPaint = null
        win.webContents.invalidate()
        for (let i = 0; i < 60 && !lastPaint; i++) await wait(50)
        const pic = lastPaint
        if (!pic?.getSize().width) throw Error('empty')
        require('node:fs').writeFileSync(join(data, 'CM-Text.png'), pic.toPNG())
        checkStage = 'settings'
        await read('document.querySelector("button[title=设置]").click()')
        await expect('document.body.innerText.includes("角色设定") && !document.body.innerText.includes("语音")')
        if (runtime.action({ type: 'init' }).items.length) throw Error('unexpected write')
        console.log('TEXT_ONLY_OK bot, offline, settings, no sends')
        win.close()
        return
      }
      win.show()
    })
    .catch((error) => {
      if (textCheck) {
        console.error('TEXT_ONLY_FAILED', checkStage, error.name, error.code || '')
        app.exit(1)
        return
      }
      require('electron').dialog.showErrorBox(
        'Character Mind',
        '无法启动。请确认程序目录完整且可以写入。',
      )
      app.exit(1)
    })
  app.on('window-all-closed', () => app.quit())
}
