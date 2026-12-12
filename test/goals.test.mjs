import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as tick } from 'node:timers/promises'
import { Conductor, Journal } from '../src/engine.mjs'
import { local } from '../src/local.mjs'
import { recallFor, requestFor, focusBoost } from '../src/mind.mjs'

function rig(t, run = local, mode = 'local') {
  const j = new Journal(),
    c = new Conductor({ journal: j, run, mode })
  t.after(() => {
    c.pauseAll()
    j.close()
  })
  const find = (text) => j.memories(mode).find((n) => n.text === text)
  const add = (text, nextStep) => {
    assert(c.editMemory({ kind: 'goal', text, nextStep }))
    return find(text)
  }
  const act = (m, action) =>
    c.editMemory({ id: m.id, revision: m.revision, planVersion: m.planVersion, action })
  return { j, c, find, add, act }
}
test('v0.2 notes keep revisions and evidence on additive migration, including second open', () => {
  const path = mkdtempSync('.qa-db-') + '/old.db'
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE memories(id TEXT PRIMARY KEY,mode TEXT,kind TEXT,text TEXT,active INTEGER,revision INTEGER,created INTEGER,updated INTEGER,cues TEXT);
 INSERT INTO memories VALUES('a','local','goal','散步',1,3,0,0,'锻炼');
 CREATE TABLE feedback(item TEXT,memory TEXT,revision INTEGER,value INTEGER,at INTEGER,PRIMARY KEY(item,memory,revision));
 INSERT INTO feedback VALUES('i','a',3,-1,0);`)
  db.close()
  for (let n = 0; n < 2; n++) {
    const j = new Journal(path),
      [m] = j.memories('local')
    assert.deepEqual(
      [m.stage, m.nextStep, m.planVersion, m.focused, m.cues, m.balance, m.revision],
      ['open', '', 1, 0, '锻炼', -1, 3],
    )
    j.close()
  }
})
test('switching goal is atomic per channel and stale controls cannot bring the previous one back', (t) => {
  const { c, j, find, act, add } = rig(t)
  const a = add('东馆', '带票'),
    b = add('西馆', '预约')
  assert(act(a, 'focus'))
  assert(!act(a, 'pause'))
  const old = find('东馆')
  assert(act(b, 'focus'))
  assert(!act(old, 'focus'))
  assert.equal(find('东馆').focused, 0)
  assert.equal(find('西馆').focused, 1)
  assert.equal(j.changeMemory('cloud', { ...find('西馆'), action: 'complete' }), false)
  assert(!c.editMemory({ ...old, active: undefined, text: '旧内容' }))
  assert(!c.editMemory({ kind: 'goal', text: '无效', nextStep: 'a'.repeat(241) }))
  assert(!c.editMemory({ kind: 'goal', text: '无效', nextStep: null }))
  assert(act(find('西馆'), 'complete'))
  assert(!act(find('西馆'), 'pause'))
  assert(act(find('西馆'), 'reopen'))
  assert.equal(find('西馆').focused, 0)
  assert(act(find('西馆'), 'focus'))
  assert(c.editMemory({ ...find('西馆'), kind: 'fact' }))
  assert.equal(find('西馆').nextStep, '')
  assert.equal(find('西馆').focused, 0)
})
test('focus transfer rolls back if the destination cannot be saved', (t) => {
  const { add, act, find, j } = rig(t)
  const a = add('甲'),
    b = add('乙')
  act(a, 'focus')
  j.db.exec(
    "CREATE TRIGGER fail BEFORE UPDATE ON memories WHEN NEW.text='乙' BEGIN SELECT RAISE(ABORT,'interrupted'); END;",
  )
  assert.throws(() => act(b, 'focus'), /interrupted/)
  assert.equal(find('甲').focused, 1)
})
test('next step across threads, opt-out and completion; no generated commitment', async (t) => {
  const { add, act, c, find } = rig(t)
  act(add('画册', '定稿后发印厂'), 'focus')
  c.switch('local')
  c.send('下一步做什么？')
  await tick()
  const msg = c.items.at(-1)
  assert.match(msg.text, /定稿后发印厂/)
  assert.equal(msg.refs[0].reason, '当前目标')
  assert.equal(find('画册').votes, 0)
  assert.equal(recallFor('下一步做什么，不使用记忆', [find('画册')]).length, 0)
  assert.equal(recallFor('无关内容', [find('画册')]).length, 0)
  assert(act(find('画册'), 'complete'))
  assert(!c.rate(msg.id, find('画册').id, 1))
  c.send('下一步做什么')
  await tick()
  assert.doesNotMatch(c.items.at(-1).text, /印厂/)
  assert.equal(recallFor('我的目标', [find('画册')]).length, 0)
})
test('explicit negative feedback survives focus and pause, review and amendment are distinct', async (t) => {
  const { add, act, c, find } = rig(t)
  const a = add('园艺', '买花盆')
  act(a, 'focus')
  c.send('下一步')
  await tick()
  assert(c.rate(c.items.at(-1).id, a.id, -1))
  assert.equal(recallFor('下一步', [find('园艺')]).length, 0)
  for (const move of ['pause', 'reopen', 'focus']) assert(act(find('园艺'), move))
  const now = find('园艺')
  assert.equal(now.balance, -1)
  assert.equal(recallFor('园艺', [now]).length, 0)
  assert.equal(recallFor('我的目标', [now]).length, 1)
  assert(c.editMemory({ ...now, nextStep: '换土' }))
  assert.equal(find('园艺').balance, 0)
})
test('withdrawal cancels a stream, late deltas cannot win; resuming uses a fresh plan', async (t) => {
  const jobs = []
  const { c, add, act, find } = rig(
    t,
    (x) => new Promise((done) => jobs.push({ ...x, done })),
    'cloud',
  )
  act(add('旅行', '带护照'), 'focus')
  c.send('下一步')
  await tick()
  const old = jobs[0],
    m = c.items.at(-1)
  old.delta('旧资料')
  assert.match(requestFor(old), /带护照/)
  act(find('旅行'), 'pause')
  assert(old.signal.aborted)
  old.delta('迟到')
  old.done()
  await tick()
  assert.equal(m.text, '旧资料')
  assert.equal(m.status, 'paused')
  act(add('睡眠', '关灯'), 'focus')
  assert(c.resume(m.id))
  await tick()
  assert.equal(m.text, '')
  assert.equal(jobs[1].continuation, false)
  assert.match(requestFor(jobs[1]), /关灯/)
  jobs[1].delta('新内容')
  jobs[1].done()
  await tick()
  assert.equal(m.text, '新内容')
  act(find('睡眠'), 'complete')
  c.send('后来呢')
  await tick()
  assert(!jobs[2].history.some((r) => r.text === '新内容'))
})
test('old task is blocked from fresh context after closing the plan; unrelated work continues', async (t) => {
  const jobs = []
  const { c, add, act, find } = rig(
    t,
    (x) => new Promise((done) => jobs.push({ ...x, done })),
    'cloud',
  )
  act(add('听课', '读书'), 'focus')
  c.send('听课', true)
  c.send('烘焙', true)
  await tick()
  jobs[0].delta('材料')
  jobs[0].done()
  await tick()
  act(find('听课'), 'complete')
  assert(!jobs[1].signal.aborted)
  c.send('最新任务')
  await tick()
  assert.equal(jobs[2].taskResult, null)
})
test('invalid thread cannot switch mode or accidentally route another channel', (t) => {
  const { c } = rig(t)
  const id = c.id
  assert.equal(c.switch('cloud', id), false)
  assert.equal(c.mode, 'local')
  assert.equal(c.id, id)
  assert.equal(c.open('missing'), false)
  assert.equal(c.switch('bad'), false)
})
for (const action of ['withdraw-before-read', 'withdraw-after-read', 'revision'])
  test('lazy task source: ' + action, async (t) => {
    const jobs = []
    const { add, act, c, find } = rig(
      t,
      (x) => new Promise((done) => jobs.push({ x, done })),
      'cloud',
    )
    act(add('图册', '选择封面'), 'focus')
    c.send('图册', true)
    await tick()
    const source = c.items.at(-1)
    jobs[0].x.delta('版本甲')
    jobs[0].done()
    await tick()
    c.send('最新任务')
    await tick()
    const q = jobs[1].x
    if (action === 'withdraw-before-read') {
      act(find('图册'), 'complete')
      assert.equal(q.taskResult, null)
      assert(!q.signal.aborted)
    } else {
      assert.equal(q.taskResult, '版本甲')
      if (action === 'revision') assert(c.resume(source.id, '改为横版', 1))
      else act(find('图册'), 'complete')
      assert(q.signal.aborted)
      q.delta('过期')
      jobs[1].done()
      await tick()
      assert.equal(c.items.at(-1).text, '')
    }
  })
test('next step constraints survive a cloud continuation', async (t) => {
  const jobs = []
  const { c } = rig(t, (x) => new Promise((done) => jobs.push({ x, done })), 'cloud')
  c.send('下一步')
  await tick()
  const m = c.items.at(-1)
  jobs[0].x.delta('确认')
  c.stop(m.id)
  c.resume(m.id)
  await tick()
  assert.match(requestFor(jobs[1].x), /不要从旧对话猜测/)
})
test('time boost is bounded and cannot manufacture relevance, votes or external actions', (t) => {
  const { act, add, find } = rig(t)
  act(add('诗集', '排版'), 'focus')
  const m = find('诗集')
  assert.equal(focusBoost(m, m.focusedAt - 5000), 1)
  assert.equal(focusBoost(m, m.focusedAt + 86400000), 0.75)
  assert.equal(recallFor('下雨', [m]).length, 0)
  assert.match(requestFor({ text: '下一步', recall: recallFor('下一步', [m]) }), /不能假定已执行/)
  assert.equal(m.votes, 0)
})
