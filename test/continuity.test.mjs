import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as tick } from 'node:timers/promises'
import { Conductor, Journal } from '../src/engine.mjs'
import { requestFor, recallFor } from '../src/mind.mjs'
import { local } from '../src/local.mjs'
import { systemFor, context } from '../src/brain.mjs'

function rig(t, mode = 'local') {
  const jobs = [],
    updates = [],
    journal = new Journal()
  const c = new Conductor({
    journal,
    mode,
    notify: (d) => updates.push(structuredClone(d)),
    run: (x) => new Promise((done) => jobs.push({ ...x, done })),
  })
  t.after(() => {
    c.pauseAll()
    journal.close()
  })
  return { c, jobs, updates, journal }
}
test('existing thread schema gains empty memory without rewriting historical text', () => {
  const db = mkdtempSync('.qa-db-') + '/legacy.db',
    raw = new DatabaseSync(db)
  raw.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,mode TEXT,title TEXT,updated INTEGER);CREATE TABLE items(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,thread TEXT,payload TEXT);INSERT INTO threads VALUES('t','local','先前',1)",
  )
  raw
    .prepare("INSERT INTO items(id,thread,payload) VALUES('u','t',?)")
    .run(JSON.stringify({ kind: 'user', id: 'u', text: '保留原话', thread: 't' }))
  raw.close()
  const j = new Journal(db)
  assert.equal(j.load('t')[0].text, '保留原话')
  assert.deepEqual(j.memories('local'), [])
  assert.equal(j.profile().name, 'bot')
  j.close()
})
test('a partial turn and its title roll back on failed admission', (t) => {
  const { journal, c } = rig(t)
  const before = journal.list('local')[0].title
  journal.db.exec(
    "CREATE TRIGGER test_fail BEFORE INSERT ON items WHEN json_extract(NEW.payload,'$.kind')='reply' BEGIN SELECT RAISE(ABORT,'test fail'); END;",
  )
  assert.throws(() => c.send('不能只留下这一行'), /test fail/)
  assert.equal(journal.list('local')[0].title, before)
  assert.equal(c.items.length, 0)
  assert.equal(journal.load(c.id).length, 0)
})
test('feedback is reversible, scoped to a revision and survives restart', async () => {
  const db = mkdtempSync('.qa-db-') + '/turn.db'
  let j = new Journal(db),
    c = new Conductor({ journal: j, run: local })
  assert(c.editMemory({ kind: 'fact', text: '看展去东馆' }))
  assert(!c.editMemory({ kind: 'fact', text: '看展去东馆' }))
  c.send('你记得什么？')
  await tick()
  const m = c.items.at(-1),
    note = j.memories('local')[0]
  assert.match(m.text, /东馆/)
  assert(c.rate(m.id, note.id, 1))
  assert(c.rate(m.id, note.id, 1))
  assert.equal(j.memories('local')[0].votes, 1)
  assert(c.rate(m.id, note.id, 0))
  assert.equal(j.memories('local')[0].votes, 0)
  assert(c.rate(m.id, note.id, -1))
  j.close()
  j = new Journal(db)
  c = new Conductor({ journal: j, run: local })
  assert.equal(recallFor('周末看展', j.memories('local')).length, 0)
  assert.equal(recallFor('你记得什么', j.memories('local')).length, 1)
  assert(c.editMemory({ ...note, active: undefined, text: '看展去西馆' }))
  assert(!c.rate(m.id, note.id, 1))
  assert(!c.editMemory({ ...note, active: false }))
  assert.equal(j.memories('local')[0].votes, 0)
  assert.equal(recallFor('周末看展', j.memories('local'))[0].text, '看展去西馆')
  assert.match(j.load(c.id).at(-1).text, /东馆/)
  j.close()
})
test('local and cloud: no cross-mode search, recall, or update', async (t) => {
  const { journal, c, jobs } = rig(t)
  c.editMemory({ kind: 'fact', text: '西湖边喝茶' })
  const note = journal.memories('local')[0]
  c.send('西湖')
  await tick()
  assert.equal(jobs[0].recall[0].id, note.id)
  c.switch('cloud')
  assert.deepEqual(journal.search('cloud', '西湖'), [])
  assert.equal(journal.search('local', '西湖').length, 1)
  assert(!c.editMemory({ ...note, active: false }))
  c.send('西湖')
  await tick()
  assert.deepEqual(jobs[1].recall, [])
  jobs[0].delta('stale')
  jobs[0].done()
  await tick()
  assert.equal(c.items.at(-1).text, '')
})
test('topic match, negative evidence, abstention, limit and explicit opt-out', () => {
  const entries = Array.from({ length: 12 }, (_, i) => ({
    kind: 'fact',
    id: i,
    revision: 1,
    active: true,
    updated: 0,
    text: '咖啡店' + i,
  }))
  entries[4].balance = 1
  entries[4].votes = 1
  assert.equal(recallFor('咖啡', entries).length, 3)
  assert.equal(recallFor('咖啡', entries)[0].id, 4)
  assert.deepEqual(recallFor('水彩', entries), [])
  assert.deepEqual(recallFor('咖啡，不使用记忆', entries), [])
  assert.deepEqual(recallFor('我的目标', entries), [])
  assert.equal(recallFor('你记得什么', entries).length, 6)
})
test('confirmed records go to current input only; edits do not change admitted work', async (t) => {
  const { c, jobs, journal } = rig(t, 'cloud')
  c.editMemory({ kind: 'goal', text: '阅读：剧本' })
  c.send('阅读')
  await tick()
  const ref = journal.memories('cloud')[0]
  c.editMemory({ id: ref.id, revision: ref.revision, text: '阅读：传记', kind: 'goal' })
  c.send('阅读')
  await tick()
  assert.match(requestFor(jobs[0]), /剧本/)
  assert.doesNotMatch(requestFor(jobs[1]), /剧本/)
  assert.match(requestFor(jobs[1]), /传记/)
  assert.equal(systemFor(jobs[0].profile), systemFor(jobs[1].profile))
  assert.equal(jobs[1].correction, true)
  assert.equal(jobs[1].history[0].text, '阅读')
  assert.equal(requestFor({ text: 'hello' }), 'hello')
})
test('one speaker, two tasks, no double acceptance of stale amendments', async (t) => {
  const { c, jobs } = rig(t)
  c.send('甲', true)
  const a = c.items.at(-1)
  c.send('乙', true)
  const b = c.items.at(-1)
  await tick()
  assert.equal(c.send('丙', true), false)
  assert(c.send('主线'))
  await tick()
  assert.equal(c.live.size, 3)
  assert(c.resume(a.id, '新的甲', 1))
  assert.equal(c.resume(a.id, '过期的甲', 1), false)
  assert.equal(a.version, 2)
  assert.deepEqual(a.corrections, ['新的甲'])
  assert.equal(jobs[0].signal.aborted, true)
  assert(c.stop(b.id))
  assert(c.send('丙', true))
  assert(!c.resume(b.id))
  assert.equal(c.live.size, 3)
})
test('resuming cloud partial text keeps one bubble and does not invent a user turn', async (t) => {
  const { c, jobs } = rig(t, 'cloud')
  c.send('问题')
  await tick()
  const id = c.items[1].id
  jobs[0].delta('前段')
  c.stop(id)
  assert(c.resume(id))
  await tick()
  assert(jobs[1].continuation)
  assert.equal(jobs[1].history.at(-1).text, '前段')
  assert.equal(jobs[1].history[0].text, '问题')
  jobs[0].delta('迟到的旧字')
  jobs[1].delta('后段')
  jobs[1].done()
  await tick()
  assert.equal(c.items.length, 2)
  assert.equal(c.items[1].text, '前段后段')
  assert.equal(c.items[1].id, id)
})
test('rapid preemption suppresses released results and never resends full history', async (t) => {
  const { c, jobs, updates } = rig(t)
  for (let i = 0; i < 80; i++) {
    c.send('新消息' + i)
    await tick()
  }
  for (let i = 79; i >= 0; i--) {
    jobs[i].delta(String(i))
    jobs[i].done()
  }
  await tick()
  assert.equal(c.live.size, 0)
  assert.equal(c.items.at(-1).text, '79')
  assert.equal(c.items.filter((m) => m.kind === 'reply' && m.text).length, 1)
  assert(updates.every((e) => e.type !== 'snapshot'))
  assert(updates.filter((e) => e.type === 'append').every((e) => e.items.length === 2))
})
test('bounded context keeps complete user/reply pairs and latest authoritative turn', () => {
  const history = Array.from({ length: 200 }, (_, i) => ({
    at: i,
    kind: i % 2 ? 'reply' : 'user',
    text: String(i) + '字'.repeat(500),
  }))
  const ctx = context(history)
  assert(ctx.length < 200)
  assert.equal(ctx[0].role, 'user')
  assert.equal(ctx.at(-1).content[0].text, history[199].text)
})

test('a paused background task resumes the same version and retains its partial output', async (t) => {
  const { c, jobs } = rig(t, 'cloud')
  c.send('最初', true)
  await tick()
  const m = c.items[1]
  jobs[0].delta('开头')
  assert(c.stop(m.id, 'paused', 1))
  assert(c.resume(m.id, '', 1))
  await tick()
  assert.equal(jobs[1].partial, '开头')
  assert.equal(jobs[1].continuation, true)
  assert.equal(jobs[1].history.at(-1).text, '开头')
  assert(c.resume(m.id, '第二版', 1))
  await tick()
  assert.equal(m.text, '')
  assert.equal(m.version, 2)
  assert(!c.stop(m.id, 'paused', 1))
  assert(c.live.has(m.id))
  jobs[1].delta('旧字')
  jobs[2].delta('新的结果')
  jobs[2].done()
  await tick()
  assert.equal(m.text, '新的结果')
})
test('explicit recall filters category before applying the size limit', async (t) => {
  const j = new Journal(),
    c = new Conductor({ journal: j, run: local })
  t.after(() => j.close())
  c.editMemory({ kind: 'fact', text: '只喝温水' })
  for (let i = 0; i < 8; i++) c.editMemory({ kind: 'goal', text: '读书' + i })
  for (const q of ['你记住了哪些内容？', '你还记得什么？', '我的记忆']) {
    c.send(q)
    await tick()
    assert.match(c.items.at(-1).text, /温水/)
    assert.equal(c.items.at(-1).refs.length, 1)
  }
  c.send('我有哪些持续目标？')
  await tick()
  assert.doesNotMatch(c.items.at(-1).text, /温水/)
  assert.equal(c.items.at(-1).refs.length, 6)
})
test('rejected offline edit cannot poison a later valid correction', async (t) => {
  const j = new Journal(),
    c = new Conductor({ journal: j, run: local })
  t.after(() => j.close())
  c.send('甲、乙', true)
  await tick()
  const m = c.items.at(-1)
  c.resume(m.id, '删除第3项')
  await tick()
  assert.match(m.text, /没有找到/)
  c.resume(m.id, '删除甲')
  await tick()
  assert.match(m.text, /1. 乙/)
  assert.doesNotMatch(m.text, /甲|没有找到/)
})

test('custom triggers narrow automatic recall and do not leak tag lists into prompts', (t) => {
  const { c, journal } = rig(t)
  assert(c.editMemory({ kind: 'fact', text: '周六到南站', cues: '高铁, 车票、Train' }))
  let entries = journal.memories('local')
  assert.equal(entries[0].cues, '高铁，车票，Train')
  assert.deepEqual(recallFor('周六聚餐', entries), [])
  const recall = recallFor('TRAIN', entries)
  assert.equal(recall[0].text, '周六到南站')
  assert.doesNotMatch(requestFor({ text: 'TRAIN', recall }), /高铁|车票/)
  assert(
    c.editMemory({
      id: entries[0].id,
      revision: 1,
      kind: 'fact',
      text: '周六到北站',
      cues: '火车',
    }),
  )
  entries = journal.memories('local')
  assert.deepEqual(recallFor('高铁', entries), [])
  assert.equal(recallFor('火车', entries)[0].text, '周六到北站')
})
