import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { mkdtempSync } from 'node:fs'
import { Journal, Conductor } from '../src/engine.mjs'
import { local } from '../src/local.mjs'
import { cases, allowedInput, checkCloud, diagnosticReport } from '../src/diagnostic.mjs'

function setup(t, run = local, mode = 'local') {
  const j = new Journal(),
    c = new Conductor({ journal: j, mode, run })
  t.after(() => {
    c.pauseAll()
    j.close()
  })
  return { c, j, get: () => j.memories(mode)[0] }
}
async function seed(c) {
  c.send('周五核对纸样')
  await tick()
  assert(
    c.editMemory({ sourceItem: c.items[0].id, kind: 'goal', text: '纸样', nextStep: '周五核对' }),
  )
  return c.id
}
test('provenance requires a user message of this active thread and a single confirmation', async (t) => {
  const { c, j, get } = setup(t)
  const id = await seed(c)
  const m = get()
  assert.equal(j.origin('local', m.id).text, '周五核对纸样')
  assert(!j.origin('cloud', m.id))
  assert(!c.editMemory({ kind: 'fact', text: '再次保存', sourceItem: c.items[0].id }))
  assert(!c.editMemory({ kind: 'fact', text: '模型消息', sourceItem: c.items[1].id }))
  assert(!c.editMemory({ kind: 'fact', text: '不存在', sourceItem: 'missing' }))
  c.switch('cloud')
  assert(!c.archive(id, 0, true))
  assert(!c.editMemory({ kind: 'fact', text: '串线', sourceItem: m.sourceItem }))
})
test('archiving a source is transactional and never silently reactivates a goal', async (t) => {
  const { c, get, j } = setup(t)
  const id = await seed(c)
  assert(c.editMemory({ ...get(), action: 'focus' }))
  assert.equal(c.snapshot().threads[0].linked, 1)
  assert(c.archive(id, 0, true))
  assert.equal(get().focused, 0)
  assert.equal(get().active, 0)
  assert(!c.switch('local', id))
  assert(!c.archive(id, 0, false))
  assert(!c.editMemory({ ...get(), active: true }))
  assert.equal(j.preview('local', id)[0].text, '周五核对纸样')
  assert(!j.preview('cloud', id))
  assert(c.archive(id, 1, false))
  assert(!j.preview('local', id))
  assert.equal(get().active, 0)
  assert(c.editMemory({ ...get(), active: true }))
  assert.equal(get().focused, 0)
})
test('rollback keeps the active job and memory eligible if a cascade fails', async (t) => {
  const { c, j, get } = setup(t)
  const id = await seed(c)
  c.run = () => new Promise(() => {})
  c.send('纸样')
  await tick()
  j.db.exec(
    "CREATE TRIGGER reject BEFORE UPDATE ON memories BEGIN SELECT RAISE(ABORT,'rollback');END;",
  )
  assert.throws(() => c.archive(id, 0, true), /rollback/)
  assert.equal(c.id, id)
  assert.equal(c.live.size, 1)
  assert.equal(get().active, 1)
  assert.equal(j.list('local', true).length, 0)
})
test('archive cancels only dependent work in a different open thread', async (t) => {
  const { c } = setup(t, (x) => x.delta('入库'), 'cloud')
  const id = await seed(c)
  c.switch('cloud')
  const jobs = []
  c.run = (x) => new Promise((done) => jobs.push({ x, done }))
  c.send('纸样', true)
  c.send('午饭', true)
  await tick()
  assert(c.archive(id, 0, true))
  assert(jobs[0].x.signal.aborted)
  assert(!jobs[1].x.signal.aborted)
  for (const job of jobs) {
    job.x.delta('已返回')
    job.done()
  }
  await tick()
  assert.equal(c.items[1].text, '')
  assert.equal(c.items[3].text, '已返回')
})
test('opening after process restart sees no archived context and keeps an exact partial record', async () => {
  const path = mkdtempSync('.qa-db-') + '/archive.db'

  const db = new Journal(path)
  const c = new Conductor({ journal: db, run: local })
  const id = await seed(c)
  c.run = (x) => {
    x.delta('仅显示一次')
    return new Promise(() => {})
  }
  c.send('纸样')
  await tick()
  c.archive(id, 0, true)
  db.close()
  const copy = new Journal(path)
  try {
    const after = new Conductor({ journal: copy, run: local })
    assert.notEqual(after.id, id)
    assert.equal(copy.load(id).at(-1).status, 'paused')
    assert.equal(copy.load(id).at(-1).text, '仅显示一次')
    assert.equal(copy.memories('local', true).length, 0)
  } finally {
    copy.close()
  }
})
test('explicit opt-out withholds memory-bearing answers and the latest task tool', async (t) => {
  let last
  const { c } = setup(
    t,
    (x) => {
      last = x
      x.delta('资料内容')
    },
    'cloud',
  )
  c.editMemory({ kind: 'fact', text: '东馆展览' })
  c.send('东馆')
  await tick()
  c.send('东馆', true)
  await tick()
  c.run = (x) => {
    last = { history: x.history, result: x.taskResult, recall: x.recall }
  }
  c.send('本次不使用记忆，继续。')
  await tick()
  assert.equal(last.result, null)
  assert.equal(last.recall.length, 0)
  assert(!last.history.some((x) => x.text === '资料内容'))
})
test('late promotion retires exposed answers and task output, not independent requests', async (t) => {
  let input
  const { c, j } = setup(
    t,
    (x) => {
      input = x
      x.delta(x.history.some((h) => h.text.includes('旧标识F31')) ? '转述旧标识F31' : '独立答复')
    },
    'cloud',
  )
  for (const text of ['开始', '纸样用旧标识F31', '重复一次', '不使用记忆，单独处理']) {
    c.send(text)
    await tick()
  }
  c.send('核对一下', true)
  await tick()
  const root = c.id
  assert.match(c.items.at(-1).text, /旧标识F31/)
  assert(c.editMemory({ sourceItem: c.items[2].id, kind: 'fact', text: '纸样用新版G92' }))
  c.switch('cloud')
  c.open(root)
  c.run = (x) => {
    input = { history: x.history, task: x.taskResult, notes: x.recall }
    x.delta('新一轮')
  }
  c.send('纸样')
  await tick()
  assert(!JSON.stringify(input).includes('旧标识F31'))
  assert(input.notes.some((n) => n.text.includes('G92')))
  assert(input.history.some((h) => h.text === '开始'))
  assert.equal(input.history.filter((h) => h.text === '独立答复').length, 2)
  assert.equal(input.task, null)
  assert(j.load(root).some((m) => m.text === '转述旧标识F31'))
  c.send('接着说')
  await tick()
  assert(input.history.some((h) => h.text === '新一轮'))
})
test('a saved source cannot silently resend the raw request via resume or amendment', async (t) => {
  let calls = 0
  const { c, get } = setup(
    t,
    () => {
      calls++
      return new Promise(() => {})
    },
    'cloud',
  )
  for (const task of [false, true]) {
    c.send('旧要求' + task, task)
    await tick()
    const m = c.items.at(-1)
    assert(c.editMemory({ sourceItem: m.source, kind: 'fact', text: '修订' + task }))
    assert.equal(m.status, 'paused')
    assert(!c.resume(m.id))
    if (task) assert(!c.resume(m.id, '补充', 1))
    assert(c.editMemory({ ...get(), active: false }))
    assert(!c.resume(m.id))
  }
  assert.equal(calls, 2)
})
test('identical save and archive cycle cannot erase feedback or revive stale controls', async (t) => {
  const { c, get } = setup(t)
  c.editMemory({ kind: 'fact', text: '画框木质', cues: '画框' })
  c.send('你记得什么')
  await tick()
  const old = get(),
    reply = c.items.at(-1)
  assert(c.rate(reply.id, old.id, -1))
  assert(c.editMemory({ ...old, text: ' 画框木质 ' }))
  assert.equal(get().balance, -1)
  assert.equal(get().revision, old.revision)
  assert(c.editMemory({ ...get(), active: false }))
  assert(c.editMemory({ ...get(), active: true }))
  assert(!c.rate(reply.id, old.id, 1))
  assert(!c.editMemory({ ...old, text: '画框铝制' }))
})
test('new thread failure rolls back an archive and leaves work live', async (t) => {
  const { c, j, get } = setup(t)
  const id = await seed(c)
  c.run = () => new Promise(() => {})
  c.send('纸样')
  await tick()
  j.db.exec(
    "CREATE TRIGGER no_create BEFORE INSERT ON threads BEGIN SELECT RAISE(ABORT,'no new thread');END;",
  )
  assert.throws(() => c.archive(id, 0, true), /no new thread/)
  assert.equal(c.live.size, 1)
  assert.equal(get().active, 1)
  assert.equal(j.list('local', true).length, 0)
  assert.equal(j.load(id).at(-1).status, 'running')
})
test('a negative note read on explicit review cannot become automatic history', async (t) => {
  let last
  const { c, get } = setup(
    t,
    (x) => {
      last = x
      x.delta('内容甲')
    },
    'cloud',
  )
  c.editMemory({ kind: 'fact', text: '资料甲' })
  c.send('你记得什么')
  await tick()
  assert(c.rate(c.items.at(-1).id, get().id, -1))
  c.send('你记得什么')
  await tick()
  assert.equal(last.recall.length, 1)
  c.send('这是不同话题')
  await tick()
  assert(!last.history.some((h) => h.text === '内容甲'))
})
test('continuation retains old evidence even if new top three replace every reference', async (t) => {
  const jobs = []
  const { c, get } = setup(t, (x) => new Promise((done) => jobs.push({ x, done })), 'cloud')
  c.editMemory({ kind: 'fact', text: '纸样旧值' })
  const old = get()
  c.send('纸样')
  await tick()
  const m = c.items.at(-1)
  jobs[0].x.delta('旧前缀')
  c.stop(m.id)
  for (const n of [1, 2, 3]) c.editMemory({ kind: 'fact', text: '纸样' + n, cues: '纸样' })
  assert(c.resume(m.id))
  await tick()
  assert.equal(jobs[1].x.partial, '旧前缀')
  assert(!m.refs.some((r) => r.id === old.id))
  assert(c.editMemory({ ...old, active: false }))
  assert(jobs[1].x.signal.aborted)
  assert(c.resume(m.id))
  await tick()
  assert.equal(jobs[2].x.partial, '')
})
test('explicit review exemption cannot transfer to a running ordinary answer', async (t) => {
  const { c, get } = setup(t, (x) => x.delta('查到的内容'), 'cloud')
  c.editMemory({ kind: 'fact', text: '纸样旧值' })
  c.send('你记得什么')
  await tick()
  const lookup = c.items.at(-1)
  let work
  c.run = (x) => {
    work = x
    x.delta('依据上文')
    return new Promise(() => {})
  }
  c.send('换个话题')
  await tick()
  assert(work.history.some((h) => h.text === '查到的内容'))
  assert(c.rate(lookup.id, get().id, -1))
  assert(work.signal.aborted)
  assert(c.resume(c.items.at(-1).id))
  await tick()
  assert.equal(work.partial, '')
  assert(!work.history.some((h) => h.text === '查到的内容'))
})
test('a local list consumes its own input, not a memory with overlapping words', async (t) => {
  const { c, get } = setup(t)
  c.editMemory({ kind: 'fact', text: '纸样从东馆取' })
  c.send('纸样、色卡', true)
  await tick()
  const task = c.items.at(-1)
  assert.deepEqual(task.refs, [])
  assert(c.editMemory({ ...get(), active: false }))
  c.send('最近任务')
  await tick()
  assert.equal(c.items.at(-1).text, task.text)
})
test('usage accounting distinguishes absent values, partial coverage and cancellation', () => {
  const start = Date.now()
  assert.equal(diagnosticReport([{ tokens: null }], start).tokens, null)
  const r = diagnosticReport([{ tokens: 21 }, { tokens: null }], start, '未完成')
  assert.equal(r.ok, false)
  assert.equal(r.reported, 1)
  assert.equal(r.tokens, 21)
  assert.equal(r.tests.length, 2)
})
test('diagnostic admission: three fresh prompts, no service calls or generated replies', async () => {
  const { db, question, steps } = cases()
  try {
    for (const step of steps) {
      assert(step.change())
      let observed
      const c = new Conductor({
        journal: db,
        mode: 'cloud',
        run: (input) => {
          observed = input
        },
      })
      c.switch('cloud')
      c.send(question)
      await tick()
      assert(allowedInput(observed, step.expected))
      assert(!allowedInput({ ...observed, text: observed.text + 'extra' }, step.expected))
      assert(
        !allowedInput(
          { ...observed, profile: { name: 'bot', prompt: 'non-default' } },
          step.expected,
        ),
      )
      assert(!allowedInput({ ...observed, history: [{ text: 'private' }] }, step.expected))
      c.pauseAll()
    }
    assert.equal((await checkCloud('', new AbortController().signal)).ok, false)
  } finally {
    db.close()
  }
})
