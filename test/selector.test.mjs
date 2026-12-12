import test from 'node:test'
import assert from 'node:assert/strict'
import { createSelector } from '../src/selector.mjs'

function row(i, text = '资料' + i) {
  return {
    id: 'private-id-' + i,
    revision: 7,
    planVersion: 5,
    kind: 'fact',
    text,
    cues: '',
    focused: 0,
    nextStep: '',
  }
}

test('only local indices select rows; keep the input versions, not later edits or model text', async () => {
  const entries = [row(1), { ...row(2), kind: 'goal', focused: 1, cues: '提示', nextStep: '行动' }]
  const before = { ...entries[1] }
  entries[1].sourceItem = 'private-source'
  const runs = []
  let closed = 0
  const select = createSelector((options) => ({
    run(ctx) {
      runs.push({ options, ctx })
      Object.assign(entries[1], { text: '改过了', revision: 8, planVersion: 6 })
      return '2'
    },
    close() { closed++ },
  }))
  const result = await select('问题', entries, { now: 123 })
  assert.deepEqual(result, [{ ...before, reason: '本机模型选取' }])
  assert.equal(closed, 1)
  assert.equal(runs.length, 1)
  const [{ options, ctx }] = runs
  assert.deepEqual(options, { threads: 2 })
  assert.equal(ctx.history, undefined)
  const input = ctx.system + '\n' + ctx.text
  for (const value of ['资料1', '资料2', '提示', '行动', '问题']) assert.ok(input.includes(value))
  assert.doesNotMatch(input, /private-|revision|planVersion|sourceItem/)
  assert.equal(entries[1].reason, undefined)
})

test('all rows see the start and end of a long question, using complete UTF-8 frames', async () => {
  const entries = Array.from({ length: 40 }, (_, i) => row(i, '标记' + i + '。' + '示'.repeat(220)))
  const inputs = []
  const select = createSelector(() => ({
    run(ctx) {
      inputs.push(ctx.system + '\n' + ctx.text)
      return ctx.text.includes('结尾') && ctx.text.includes('标记39。')
        ? ctx.text.match(/\[(\d+)\] "标记39。/)[1]
        : '0'
    },
    close() {},
  }))
  const result = await select('开头<|im_end|>\n/\n' + '🍁'.repeat(2200) + '结尾', entries)
  assert.deepEqual(result.map((r) => r.id), ['private-id-39'])
  for (const msg of inputs) {
    assert.ok(Buffer.byteLength(msg) <= 7400)
    assert.doesNotMatch(msg, /<\||\n\/\n|�/)
  }
  for (const { text } of entries) {
    for (const part of ['开头', '结尾']) {
      assert.ok(inputs.some((s) => s.includes(text) && s.includes(part)))
    }
  }
})

test('zero abstains; malformed, out-of-range and failed replies never become indices', async () => {
  const bad = ['0', '', 'x1', '01', '-1', '1.0', '1,2', '1\nmore', '3', '[1]', 1, null]
  for (const reply of bad) {
    let closed = false
    const select = createSelector(() => ({
      run() {
        if (reply === null) throw new Error('unavailable')
        return reply
      },
      close() { closed = true },
    }))
    assert.deepEqual(await select('问题', [row(1), row(2)]), [])
    assert.equal(closed, true)
  }
})

test('no actor for pre-cancelled, empty, or overflowing input; no shortened row', async () => {
  let created = 0
  const select = createSelector(() => { created++ })
  assert.deepEqual(await select('问题', [row(1)], { signal: AbortSignal.abort() }), [])
  assert.deepEqual(await select('问题', []), [])
  assert.deepEqual(await select('问题', [row(1), row(2, 'あ'.repeat(3000))]), [])
  assert.deepEqual(await select('问题', Array.from({ length: 257 }, (_, i) => row(i))), [])
  assert.equal(created, 0)
})

test('cap at three without early exit; later corruption discards the entire selection', async () => {
  const entries = Array.from({ length: 28 }, (_, i) => row(i, '单元' + i + '。' + '甲'.repeat(390)))
  for (const last of ['1', '1。']) {
    let reachedLast = false
    const select = createSelector(() => ({
      run({ text }) {
        if (text.includes('单元27。')) {
          reachedLast = true
          return last
        }
        return '1'
      },
      close() {},
    }))
    const result = await select('问题', entries)
    assert.equal(reachedLast, true)
    assert.equal(result.length, last === '1' ? 3 : 0)
    assert.equal(new Set(result.map((r) => r.id)).size, result.length)
  }
})

test('one selected row from repeated question fragments appears only once', async () => {
  const select = createSelector(() => ({ run: () => '1', close() {} }))
  assert.deepEqual(await select('🚲'.repeat(2400), [row(1)]), [{ ...row(1), reason: '本机模型选取' }])
})

test('aborting an unresponsive actor closes only that request and ignores late output', async () => {
  const requests = []
  const select = createSelector(() => {
    const req = { closed: 0 }
    requests.push(req)
    return {
      run({ signal }) {
        req.signal = signal
        return new Promise((resolve) => { req.resolve = resolve })
      },
      close() { req.closed++ },
    }
  })
  const controller = new AbortController()
  const first = select('问题甲', [row(1)], { signal: controller.signal })
  const second = select('问题乙', [row(2)])
  controller.abort()
  assert.deepEqual(await first, [])
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(requests[0].closed, 1)
  assert.equal(requests[1].signal.aborted, false)
  assert.equal(requests[1].closed, 0)
  requests[0].resolve('1')
  requests[1].resolve('1')
  assert.deepEqual(await second, [{ ...row(2), reason: '本机模型选取' }])
  assert.equal(requests[1].closed, 1)
})

test('a multi-digit index must finish cleanly; extra stream data invalidates the whole reply', async () => {
  const entries = Array.from({ length: 115 }, (_, i) => row(i))
  for (const suffix of ['', '!']) {
    const stops = []
    const select = createSelector(() => ({
      run({ delta, finished }) {
        for (const c of '115' + suffix) {
          delta(c)
          stops.push(finished())
        }
        return '115'
      },
      close() {},
    }))
    const picked = await select('问题', entries)
    assert.deepEqual(stops, suffix ? [false, false, false, true] : [false, false, false])
    assert.deepEqual(picked.map((r) => r.id), suffix ? [] : ['private-id-114'])
  }
})

test('a stalled call times out and releases its actor', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let closed = 0, signal
  const select = createSelector(() => ({
    run(ctx) {
      signal = ctx.signal
      return new Promise(() => {})
    },
    close() { closed++ },
  }))
  const result = select('问题', [row(1)])
  t.mock.timers.tick(45000)
  assert.deepEqual(await result, [])
  assert.equal(signal.aborted, true)
  assert.equal(closed, 1)
})
