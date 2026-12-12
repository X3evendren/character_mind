import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { Conductor, Journal, createRecall } from '../src/index.mjs'
function setup(t, opts = {}) {
  const journal = new Journal(),
    jobs = []
  const c = new Conductor({
    journal,
    autonomous: () => true,
    modelLocal: true,
    select: async (t, p) => p,
    listen: async () => 'turn',
    run: (x) => {
      const w = Promise.withResolvers()
      jobs.push({ ...w, x })
      return w.promise
    },
    ...opts,
  })
  t.after(() => {
    c.pauseAll()
    journal.close()
  })
  return { c, jobs }
}
test('scope: opt-in is per cloud note, expiry changes do not erase negative feedback, archive revokes permission', async (t) => {
  const { c, jobs } = setup(t, { mode: 'cloud' })
  const note = () => c.snapshot().memories[0]
  c.editMemory({ kind: 'fact', text: '纸样' })
  c.send('一')
  await tick()
  assert.equal(jobs[0].x.recall.length, 0)
  c.switch('cloud')
  const n = note()
  assert(
    c.editMemory({ id: n.id, kind: n.kind, revision: n.revision, text: n.text, shareCloud: true }),
  )
  c.send('二')
  await tick()
  assert.equal(jobs[1].x.recall.length, 1)
  jobs[1].x.delta('答')
  jobs[1].resolve()
  await tick()
  assert(c.rate(c.items[1].id, n.id, -1))
  assert(
    c.editMemory({
      id: n.id,
      kind: n.kind,
      text: n.text,
      revision: 1,
      planVersion: note().planVersion,
      shareCloud: true,
      validUntil: Date.now() + 60000,
    }),
  )
  assert.equal(note().balance, -1)
  assert(c.editMemory({ ...note(), active: false }))
  assert.equal(note().shareCloud, 0)
  assert(c.editMemory({ ...note(), active: true }))
  assert.equal(note().shareCloud, 0)
})
test('expiry stops publication during inference and excludes its source from later history', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { c, jobs } = setup(t)
  assert(c.editMemory({ kind: 'fact', text: '临时', validUntil: now + 50 }))
  c.send('一')
  await tick()
  jobs[0].x.delta('已发')
  now += 60
  jobs[0].x.delta('过期')
  assert.equal(c.items[1].status, 'paused')
  assert.equal(c.items[1].text, '已发')
  c.send('二')
  await tick()
  assert(!jobs[1].x.history.some((m) => m.text === '已发'))
  assert(!jobs[1].x.recall.length)
})
test('revising a cited task during listening preserves the new foreground request', async (t) => {
  const gate = Promise.withResolvers()
  const { c, jobs } = setup(t, { listen: () => gate.promise })
  c.send('拟计划', true)
  await tick()
  jobs[0].x.delta('第一版')
  jobs[0].resolve()
  await tick()
  c.send('上一份？')
  await tick()
  assert.equal(jobs[1].x.taskResult, '第一版')
  c.send('再细一点')
  await tick()
  assert(c.resume(c.items[1].id, '只写两段', 1))
  gate.resolve('ack')
  await tick()
  const next = jobs.find((j) => j.x.text === '再细一点')
  assert(next)
  assert.equal(next.x.taskResult, null)
  assert(jobs[1].x.signal.aborted)
  assert.equal(c.items[1].version, 2)
})
test('withdrawing experience during recall rejects the obsolete choice', async (t) => {
  const gate = Promise.withResolvers()
  const { c, jobs } = setup(t, {
    select: async (q, p) => {
      if (q === '二') await gate.promise
      return p
    },
  })
  c.editMemory({ kind: 'goal', text: '跑步' })
  c.send('一')
  await tick()
  jobs[0].x.delta('去吧')
  jobs[0].resolve()
  await tick()
  const id = c.snapshot().memories[0].id
  c.outcome(c.items[1].id, id, -1)
  c.send('二')
  await tick()
  c.outcome(c.items[1].id, id, 0)
  gate.resolve()
  await tick()
  assert.deepEqual(jobs[1].x.recall, [])
  assert(c.items.at(-1).selectionMiss)
})
test('slow read-only calendar does not gate input or independent task, old result stays revoked', async (t) => {
  const gate = Promise.withResolvers(),
    seen = []
  const { c, jobs } = setup(t, {
    tool: (day, now, signal) => {
      seen.push({ day, signal })
      return gate.promise
    },
  })
  c.send('独立工作', true)
  c.send('下周五下午三点在东馆看展')
  await tick()
  assert.equal(seen.length, 1)
  const old = c.items[3]
  assert(c.send('改到下周六，地点不变'))
  await tick()
  assert(seen[0].signal.aborted)
  assert.equal(old.status, 'superseded')
  assert(!jobs[0].x.signal.aborted)
  gate.resolve({ date: '1月2日' })
  await tick()
  assert(!old.checkedDate)
  assert.equal(c.items.at(-1).work.filter((w) => w.reused).length, 2)
  c.send('停止')
  assert.equal(c.live.size, 1)
  assert(!jobs[0].x.signal.aborted)
})
test('encoder proposes, only unambiguous model acceptance admits the authentic row', async () => {
  for (const raw of ['能', '能。', '不能', '能，但', '1', '']) {
    let bad = 0
    const s = createRecall(
      () => ({ run: async () => raw, close() {} }),
      async (q, p) => p.reverse(),
    )
    const rows = await s('问题', [{ text: '甲' }, { text: '乙' }], {
      onFailure() {
        bad++
      },
    })
    assert.deepEqual(
      rows.map((r) => r.text),
      ['能', '能。'].includes(raw) ? ['乙'] : [],
    )
    assert.equal(bad, Number(!['能', '能。', '不能'].includes(raw)))
  }
})
