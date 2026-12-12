// Synthetic scheduling tests, not a model benchmark. Gate completions to force ordering.
import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { Journal, Conductor, createRouter } from '../src/index.mjs'
import { modelRequest } from '../src/brain.mjs'
function rig(t, opts = {}) {
  const log = new Journal(),
    events = [],
    jobs = [],
    judges = [],
    floor = []
  const gate = (a, input) => {
    const w = Promise.withResolvers()
    a.push({ ...w, input })
    return w.promise
  }
  const c = new Conductor({
    modelLocal: true,
    journal: log,
    autonomous: () => true,
    notify: (e) => events.push(e),
    onFloor: (d) => floor.push(d),
    run: (x) => gate(jobs, x),
    listen: (text, x) => gate(judges, { ...x, text }),
    ...opts,
  })
  t.after(() => {
    c.pauseAll()
    log.close()
  })
  return { c, jobs, judges, floor, events, log }
}
test('overlap: hold until ack even if the generator finished; one reply with durable user input', async (t) => {
  const { c, jobs, judges, log, floor } = rig(t)
  c.send('讲讲树')
  await tick()
  const a = c.items[1]
  jobs[0].input.delta('已发')
  c.send('我在听呢')
  await tick()
  jobs[0].input.delta('未发')
  jobs[0].resolve()
  await tick()
  assert.equal(log.load(c.id).at(-1).text, '我在听呢')
  assert.equal(a.text, '已发')
  assert.equal(a.status, 'running')
  judges[0].resolve('ack')
  await tick()
  assert.equal(a.text, '已发未发')
  assert.equal(a.status, 'done')
  assert.equal(c.items.length, 3)
  assert(c.items[2].listener)
  assert.deepEqual(floor, ['hold', 'ack'])
  assert(c.respond(c.items[2].id))
  assert(!c.respond(c.items[2].id))
  await tick()
  assert.equal(jobs[1].input.text, '我在听呢')
  assert.equal(log.load(c.id).length, 4)
})
test('complex turn: no rewriting, even for a plan; a held suffix never becomes history', async (t) => {
  const { c, jobs, judges } = rig(t)
  c.send('周五下午三点在东馆看展')
  await tick()
  const a = c.items[1]
  jobs[0].input.delta('已经可见')
  const q = '嗯，继续，不过改到周六，地点不变，别忘带伞'
  c.send(q)
  await tick()
  jobs[0].input.delta('不得送入')
  jobs[0].resolve()
  await tick()
  judges[0].resolve('turn')
  await tick()
  const x = jobs[1].input
  assert.equal(a.status, 'superseded')
  assert.equal(a.text, '已经可见')
  assert.equal(modelRequest(x), q)
  assert.equal(x.history[0].text, '周五下午三点在东馆看展')
  assert.equal(x.history.at(-1).text, '已经可见')
  assert(!JSON.stringify(x.history).includes('不得送入'))
  assert.equal(c.items.filter((i) => i.text === q).length, 1)
})
for (const kind of ['stop', 'switch', 'archive', 'promote'])
  test(kind + ' invalidates a pending judgement and buffered output', async (t) => {
    const { c, jobs, judges, log } = rig(t)
    c.send('开始')
    await tick()
    const a = c.items[1]
    jobs[0].input.delta('前')
    c.send('换到周六')
    await tick()
    jobs[0].input.delta('后')
    const thread = c.id
    if (kind === 'stop') c.send('停止')
    if (kind === 'switch') c.switch('local')
    if (kind === 'archive') assert(c.archive(c.id, 0, true))
    if (kind === 'promote')
      assert(c.editMemory({ text: '新的日期', kind: 'fact', sourceItem: c.items.at(-1).id }))
    assert(judges[0].input.signal.aborted)
    judges[0].resolve('turn')
    jobs[0].resolve()
    await tick()
    assert(!c.live.size)
    assert.equal(log.load(thread)[1].status, 'paused')
    assert.equal(log.load(thread)[1].text, '前')
    assert.equal(jobs.length, 1)
  })
test('a second interruption cannot revive a stale acknowledgement or skip the correction', async (t) => {
  const { c, jobs, judges } = rig(t)
  c.send('介绍茶')
  await tick()
  c.send('介绍咖啡')
  await tick()
  c.send('只说一段')
  await tick()
  judges[0].resolve('ack')
  judges[1].resolve('turn')
  await tick()
  assert.equal(jobs.at(-1).input.text, '只说一段')
  assert(jobs.at(-1).input.history.some((x) => x.text === '介绍咖啡'))
  assert.equal(c.live.size, 1)
  assert(!c.items.some((m) => m.listener))
})
test('listen starts while selecting; no old selection survives a revision', async (t) => {
  const gate = Promise.withResolvers()
  let pool
  const { c, jobs, judges } = rig(t, {
    select(q, p) {
      pool = p
      return gate.promise
    },
  })
  c.editMemory({ kind: 'fact', text: '第一版' })
  c.send('哪版？')
  await tick()
  c.send('嗯')
  await tick()
  assert.equal(judges.length, 1)
  const n = pool[0]
  assert(c.editMemory({ kind: n.kind, id: n.id, revision: n.revision, text: '第二版' }))
  gate.resolve(pool)
  judges[0].resolve('ack')
  await tick()
  assert.deepEqual(jobs[0].input.recall, [])
})
test('invalidated recall stops old job but does not swallow pending new words', async (t) => {
  const { c, jobs, judges } = rig(t, { select: async (q, p) => p })
  c.editMemory({ kind: 'fact', text: '一' })
  c.send('旧话')
  await tick()
  c.send('换个话题')
  await tick()
  const n = c.snapshot().memories[0]
  c.editMemory({ ...n, active: false })
  judges[0].resolve('ack')
  await tick()
  assert.equal(jobs.at(-1).input.text, '换个话题')
  assert.deepEqual(jobs.at(-1).input.recall, [])
  assert.equal(c.items[1].status, 'paused')
})
test('selected goal carries actual outcome; withdrawal invalidates dependent outputs, not a vote', async (t) => {
  const { c, jobs } = rig(t, { select: async (q, p) => p })
  c.editMemory({ kind: 'goal', text: '计划', nextStep: '出发' })
  c.send('先做什么？')
  await tick()
  jobs[0].input.delta('试试')
  jobs[0].resolve()
  await tick()
  const n = c.snapshot().memories[0],
    a = c.items[1]
  assert(c.outcome(a.id, n.id, -1))
  c.send('卡住了')
  await tick()
  assert.match(modelRequest(jobs[1].input), /卡住/)
  assert.equal(jobs[1].input.recall[0].outcomes, '-1')
  assert(c.outcome(a.id, n.id, 0))
  assert.equal(c.items.at(-1).status, 'paused')
  assert.equal(c.snapshot().memories[0].balance, 0)
})
test('late archived source cannot enter a request; failed selection is not reported as an abstention', async (t) => {
  const w = Promise.withResolvers()
  const { c, jobs } = rig(t, {
    select: async (q, p, o) => {
      if (q === '问') {
        await w.promise
        return p
      }
      o.onFailure()
      return []
    },
  })
  c.send('小屋')
  await tick()
  const id = c.id
  c.editMemory({ kind: 'fact', text: '屋', sourceItem: c.items[0].id })
  c.switch('local')
  c.send('问')
  await tick()
  assert(c.archive(id, 0, true))
  w.resolve()
  await tick()
  assert.deepEqual(jobs.at(-1).input.recall, [])
  c.switch('local')
  c.editMemory({ kind: 'fact', text: '雨' })
  c.send('现在呢')
  await tick()
  assert(c.items.at(-1).selectionMiss)
})
test('local route never replaces the request with a quotation, list or one-sentence slice', async () => {
  const seen = []
  const r = createRouter({
    createEdge: () => ({
      close() {},
      async run(x) {
        seen.push(x)
        x.delta('甲。乙。')
        return '甲。乙。'
      },
    }),
  })
  for (const text of [
    '只写一句。',
    '更正：我说的是松林。请只写一句。',
    '我家的猫叫什么？',
    '整理：咖啡，茶',
  ]) {
    let out = ''
    await r.run({
      autonomous: true,
      mode: 'local',
      text,
      history: [{ kind: 'user', text: '之前' }],
      partial: '',
      profile: {},
      recall: [{ text: '猫叫团子' }],
      signal: new AbortController().signal,
      delta: (x) => (out += x),
    })
    assert.equal(out, '甲。乙。')
    assert(seen.at(-1).text.endsWith(text))
    assert.equal(seen.at(-1).history.length, 1)
  }
  r.close()
})
