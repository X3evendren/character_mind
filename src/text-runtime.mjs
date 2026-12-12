import { Conductor } from './engine.mjs'
export { Journal } from './journal.mjs'
export { deepseek } from './brain.mjs'
export { checkCloud } from './diagnostic.mjs'
export { compareCloud, flashStudy } from './compare.mjs'

const validKey = (s) => typeof s === 'string' && s.length <= 512 && !!s.trim()

// This is the desktop admission boundary. Never give the renderer a raw Conductor or key.
export function createTextRuntime({
  journal,
  notify = () => {},
  focused = () => false,
  cloud,
  checkCloud,
  compareCloud,
}) {
  let key = '',
    checking,
    offlineThread,
    closed = false
  const ready = () => !closed && c.mode === 'cloud' && !!key && typeof cloud === 'function'
  const c = new Conductor({
    journal,
    notify,
    interval: 28,
    // No listener, no picker. Only explicitly bound agreements, never arbitrary notes.
    agreements: true,
    autonomous: () => true,
    offlineTools: false,
    run(input) {
      if (!ready() || input.mode !== 'cloud' || input.recall.length > 3 ||
          input.recall.some((r) => input.task || r.reason !== '本对话固定约定' || r.kind !== 'fact'))
        throw Object.assign(Error('unavailable'), { publicMessage: '未发送，请检查 DeepSeek 设置。' })
      return cloud(input, key)
    },
  })

  function configure(a) {
    if (a.mode === 'local') {
      key = ''
      if (c.mode === 'local') return true
      const threads = journal.list('local')
      return c.switch('local', threads.find((t) => t.id === offlineThread)?.id ?? threads[0]?.id)
    }
    if (
      a.mode !== 'cloud' || !validKey(a.key) || a.confirmed !== true ||
      !focused() || typeof cloud !== 'function'
    ) return false
    if (c.mode === 'local') {
      offlineThread = c.id
      if (!c.switch('cloud', journal.list('cloud')[0]?.id)) return false
    } else c.pauseAll()
    key = a.key.trim()
    return true
  }

  async function diagnostic(a) {
    const execute = a.type === 'compareCloud' ? compareCloud : checkCloud
    if (!ready() || !validKey(a.key) || a.confirmed !== true || !focused() || typeof execute !== 'function')
      return { ok: false, message: '未测试。请先启用 DeepSeek，再由本人填写密钥并确认。' }
    if (c.live.size || c.pending) return { ok: false, message: '请先结束或暂停当前工作。' }
    checking = new AbortController()
    try {
      return await execute(a.key, checking.signal, true)
    } catch {
      return { ok: false, message: '测试未完成。已发出的请求可能计费。' }
    } finally {
      checking = null
    }
  }

  function action(a) {
    if (closed || !a || typeof a !== 'object') return false
    if (a.type === 'init') return c.snapshot()
    if (a.type === 'cancelCheck') {
      checking?.abort()
      return true
    }
    if (a.thread !== c.id || (checking && a.type !== 'stop')) return false
    switch (a.type) {
      case 'profile':
        if (!journal.saveProfile(a.name, a.prompt)) return false
        c.pauseAll()
        notify({ type: 'profile', profile: journal.profile() })
        return true
      case 'model':
        return configure(a)
      case 'checkCloud':
      case 'compareCloud':
        return diagnostic(a)
      case 'send':
        return ready() && focused() && c.send(a.text, a.task === true)
      case 'respond':
        return ready() && focused() && c.respond(a.id)
      case 'resume':
        return ready() && focused() && c.resume(a.id, a.extra, a.version)
      case 'stop':
        return c.stop(a.id, 'paused', a.version)
      case 'outcome':
        return c.outcome(a.item, a.id, a.value)
      case 'agreement':
        if (!ready() || !focused() || !journal.bindAgreement(c.id, a)) return false
        c.memoryUpdate()
        return true
      case 'memory':
        return c.editMemory(a.op)
      case 'rate':
        return c.rate(a.item, a.id, a.value)
      case 'search':
        return journal.search(c.mode, a.query, a.archived === true)
      case 'archive':
        return c.archive(a.id, a.epoch, a.archived)
      case 'origin':
        return journal.origin(c.mode, a.id)
      case 'preview':
        return journal.preview(c.mode, a.id)
      case 'new':
        return !c.items.length || c.switch(c.mode)
      case 'open':
        return typeof a.id === 'string' && c.open(a.id)
      default:
        return false
    }
  }
  return {
    action,
    close() {
      if (closed) return
      closed = true
      key = ''
      checking?.abort()
      c.pauseAll()
    },
  }
}
