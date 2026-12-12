import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createTextRuntime, Journal } from '../src/text-runtime.mjs'
import { submitDraft } from '../ui/draft.mjs'

// In-memory journal, injected call counters only. No provider, network, or Electron process.
const enable = { type: 'model', mode: 'cloud', key: 'fixture-only', confirmed: true }
function setup(t, options = {}) {
  const journal = new Journal(':memory:')
  const offline = journal.create('local')
  const old = [
    { id: 'u', kind: 'user', text: '旧离线内容' },
    { id: 'r', kind: 'reply', source: 'u', text: '未完成', status: 'paused' },
    { id: 't', kind: 'task', source: 'u', request: '旧任务', text: '', status: 'error', version: 1 },
    { id: 'a', kind: 'user', text: '嗯', listener: true },
  ]
  for (const item of old) journal.save({ ...item, at: 0, thread: offline })
  const calls = [], checks = [], updates = []
  const check = async (...args) => { checks.push(args) }
  const runtime = createTextRuntime({
    journal,
    focused: () => true,
    notify: (event) => updates.push(event),
    cloud(input, key) {
      calls.push({ input, key })
      return new Promise((done) => input.signal.addEventListener('abort', () => done()))
    },
    checkCloud: check,
    compareCloud: check,
    ...options,
  })
  t.after(() => {
    runtime.close()
    journal.close()
  })
  const state = () => runtime.action({ type: 'init' })
  const act = (args) => runtime.action({ thread: state().thread, ...args })
  return { state, act, calls, checks, offline, journal, updates, runtime }
}

test('offline rejects every generation path before mutation, including old items and diagnostics', async (t) => {
  const { state, act, calls, checks, journal, offline } = setup(t)
  const before = journal.load(offline)
  assert.equal(state().mode, 'local')
  for (const a of [
    { type: 'send', text: '继续' },
    { type: 'send', text: '任务', task: true },
    { type: 'resume', id: 'r' },
    { type: 'resume', id: 't', extra: '补充' },
    { type: 'respond', id: 'a' },
    { type: 'voice', enabled: true, confirmed: true },
  ]) assert.equal(act(a), false)
  for (const type of ['checkCloud', 'compareCloud'])
    assert.equal((await act({ ...enable, type })).ok, false)
  assert.deepEqual(state().items, before)
  assert.deepEqual(journal.load(offline), before)
  assert(act({ type: 'memory', op: { kind: 'fact', text: '手动整理', sourceItem: 'u' } }))
  assert.equal(state().memories.length, 1)
  assert.equal(act({ type: 'origin', id: state().memories[0].id }).text, before[0].text)
  await tick()
  assert.equal(calls.length + checks.length, 0)
})

test('no key, no explicit consent, background window, or missing transport: fail closed', (t) => {
  let focus = true
  const { act, state } = setup(t, { focused: () => focus })
  for (const key of [undefined, null, '  ', 'x'.repeat(513)]) assert.equal(act({ ...enable, key }), false)
  assert.equal(act({ ...enable, confirmed: false }), false)
  focus = false
  assert.equal(act(enable), false)
  assert.equal(state().mode, 'local')
  const missing = setup(t, { cloud: undefined })
  assert.equal(missing.act(enable), false)
  assert.equal(missing.act({ type: 'send', text: '草稿' }), false)
  assert.equal(missing.state().mode, 'local')
})

test('manual enable opens only cloud history, stale requests fail, switching back revokes access', async (t) => {
  const { act, state, calls, updates, offline } = setup(t)
  assert(act(enable))
  assert.equal(state().mode, 'cloud')
  assert.deepEqual(state().items, [])
  assert.equal(act({ type: 'open', id: offline }), false)
  assert.equal(act({ type: 'send', thread: offline, text: '旧草稿' }), false)
  assert.equal(act({ type: 'resume', id: 'r' }), false)
  assert.equal(act({ type: 'respond', id: 'a' }), false)
  await tick()
  assert.equal(calls.length, 0)
  assert(act({ type: 'send', text: '后台资料', task: true }))
  await tick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].key, enable.key)
  assert.deepEqual(calls[0].input.history, [])
  assert(!JSON.stringify([state(), updates]).includes(enable.key))
  const cloudThread = state().thread
  assert(act({ type: 'model', mode: 'local' }))
  assert(calls[0].input.signal.aborted)
  assert.equal(state().thread, offline)
  assert.equal(act({ type: 'send', thread: cloudThread, text: '草稿' }), false)
  assert.equal(act({ type: 'resume', id: 't' }), false)
  assert(act(enable))
  await tick()
  assert.equal(calls.length, 1)
  assert.equal(state().items.at(-1).status, 'paused')
})

test('no picker or listener: opted-in notes are not injected; a short interruption takes a new turn', async (t) => {
  const { act, calls, state } = setup(t)
  assert(act(enable))
  assert(act({ type: 'memory', op: { kind: 'goal', text: '保密条目', shareCloud: true } }))
  assert(act({ type: 'send', text: '先做什么？' }))
  await tick()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].input.recall, [])
  assert.equal(calls[0].input.text, '先做什么？')
  assert(act({ type: 'send', text: '嗯' }))
  await tick()
  assert(calls[0].input.signal.aborted)
  assert.equal(state().items[1].status, 'superseded')
  assert.equal(state().items[2].act, 'turn')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].input.text, '嗯')
  assert.deepEqual(calls[1].input.recall, [])
  assert(act({ type: 'send', text: '停止' }))
  assert(calls[1].input.signal.aborted)
  assert.equal(calls.length, 2)
})

test('explicit diagnostic consent and key are independent; revoke before dispatch prevents any call', async (t) => {
  const { act, checks, calls } = setup(t)
  assert(act(enable))
  for (const type of ['checkCloud', 'compareCloud']) {
    assert.equal((await act({ ...enable, type, confirmed: false })).ok, false)
    assert.equal((await act({ ...enable, type, key: '' })).ok, false)
  }
  assert.equal(checks.length, 0)
  assert(act({ type: 'send', text: '待处理' }))
  assert(act({ type: 'model', mode: 'local' }))
  await tick()
  assert.equal(calls.length, 0)
})

test('offline, IPC refusal/failure, edit, switch or unmount never clear the draft', async () => {
  const args = { mode: 'cloud', thread: 'A', text: '草稿' }
  const box = { current: { value: args.text, dataset: { draft: 'A' } } }
  const never = () => assert.fail('unexpected dispatch')
  assert.match((await submitDraft({ ...args, mode: 'local' }, never, box)).problem, /离线/)
  for (const call of [() => false, () => Promise.reject(Error()), () => { throw Error() }])
    assert.match((await submitDraft(args, call, box)).problem, /保留/)
  const accept = async () => true
  assert((await submitDraft(args, accept, box)).clear)
  assert(!(await submitDraft({ ...args, target: 'B' }, accept, box)).clear)
  const pending = submitDraft(args, accept, box)
  box.current.value = '改动'
  assert(!(await pending).clear)
  box.current = null
  assert(!(await submitDraft(args, accept, box)).clear)
})

test('retired flags report failure without loading a window, smoke, or journal', async () => {
  const source = await readFile(new URL('../desktop/main.cjs', import.meta.url), 'utf8')
  for (const flag of ['--cm-check', '--cm-window-check', '--cm-flash-plus', '--cm-flash-plus-check']) {
    let code, message
    runInNewContext('(function () {\n' + source + '\n})()', {
      process: { argv: [flag] },
      console: { error: (s) => { message = s } },
      require(name) {
        assert.equal(name, 'electron')
        return { app: { exit: (n) => { code = n } } }
      },
    })
    assert.equal(code, 1)
    assert.match(message, /未运行/)
  }
})
