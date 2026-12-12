import test from 'node:test'
import assert from 'node:assert/strict'
import { Journal, Conductor } from '../src/engine.mjs'
import { deepseek, digest, context, systemFor } from '../src/brain.mjs'
import { setImmediate as tick } from 'node:timers/promises'
import { mkdtempSync } from 'node:fs'
test('neutral defaults, persistent profile and reset without transcript changes', () => {
  const db = mkdtempSync('.qa-db-') + '/profile.db'
  const j = new Journal(db)
  const id = j.create('local')
  j.save({ id: 'one', thread: id, text: 'old' })
  assert.deepEqual({ ...j.profile() }, { name: 'bot', prompt: '' })
  assert.equal(systemFor(j.profile()), '名称：bot')
  assert.equal(j.saveProfile('Test', ' line1\nline2 '), true)
  j.close()
  const next = new Journal(db)
  assert.equal(systemFor(next.profile()), '名称：Test\n\nline1\nline2')
  assert.equal(next.saveProfile('x'.repeat(33), ''), false)
  assert.equal(next.profile().name, 'Test')
  assert.equal(next.saveProfile('  ', ''), true)
  assert.deepEqual({ ...next.profile() }, { name: 'bot', prompt: '' })
  assert.equal(next.load(id)[0].text, 'old')
  next.close()
})
test('jobs keep their own profile snapshot; new turns use the new profile', async () => {
  const { c, jobs } = setup()
  c.send('A', true)
  await tick()
  c.log.saveProfile('Z', 'custom')
  c.send('B')
  await tick()
  assert.equal(jobs[0].profile.name, 'bot')
  assert.equal(jobs[1].profile.name, 'Z')
  assert.equal(c.snapshot().profile.prompt, 'custom')
  c.pauseAll()
  c.log.close()
})
const setup = () => {
  const jobs = []
  const c = new Conductor({
    journal: new Journal(),
    run: (j) => new Promise((done) => jobs.push({ ...j, done })),
  })
  return { jobs, c }
}
test('correction owns public output, even if provider ignores abort', async () => {
  const { jobs, c } = setup()
  c.send('old')
  await tick()
  jobs[0].delta('一半')
  c.send('改成 B')
  await tick()
  jobs[1].delta('B')
  jobs[1].done()
  jobs[0].delta('late')
  jobs[0].done()
  await tick()
  assert(jobs[0].signal.aborted)
  assert.equal(c.items[1].text, '一半')
  assert.equal(c.items[1].status, 'superseded')
  assert.equal(c.items.at(-1).text, 'B')
  assert.equal(c.live.size, 0)
})
test('background revision isolates stale results from the speaker', async () => {
  const { jobs, c } = setup()
  c.send('清单', true)
  await tick()
  const task = c.items[1]
  c.send('话题')
  await tick()
  c.resume(task.id, '改为两项')
  await tick()
  jobs[2].delta('new')
  jobs[2].done()
  jobs[0].delta('stale')
  jobs[0].done()
  await tick()
  assert.equal(task.text, 'new')
  assert.equal(task.version, 2)
  assert.equal(c.items.at(-1).status, 'running')
  assert.equal(jobs[1].history.length, 0)
  c.pauseAll()
})
test('stop and continue, separate cloud and local transcripts', async () => {
  const { jobs, c } = setup()
  c.send('A')
  await tick()
  jobs[0].delta('123')
  c.stop(c.items[1].id)
  c.resume(c.items[1].id)
  await tick()
  assert.equal(jobs[1].partial, '123')
  jobs[1].delta('4')
  jobs[1].done()
  await tick()
  assert.equal(c.items[1].text, '1234')
  let home = c.id
  c.switch('cloud')
  assert.equal(c.items.length, 0)
  c.open(home)
  assert.notEqual(c.id, home)
  c.switch('local', home)
  assert.equal(c.items[1].text, '1234')
})
test('on restart do not restart interrupted work automatically', () => {
  const db = mkdtempSync('.qa-db-') + '/session.db'
  const j = new Journal(db)
  const id = j.create('local')
  j.save({ thread: id, id: 'job', status: 'running', text: '已显示' })
  j.close()
  const next = new Journal(db)
  assert.equal(next.load(id)[0].status, 'paused')
  assert.equal(next.load(id)[0].text, '已显示')
  next.close()
})
test('latest task is a read-only snapshot, not an unsolicited reply', async () => {
  const { jobs, c } = setup()
  c.send('事项', true)
  await tick()
  c.send('第一问')
  await tick()
  jobs[0].delta('结果')
  jobs[0].done()
  await tick()
  assert.equal(jobs[1].taskResult, null)
  assert.equal(c.items.length, 4)
  c.send('追问')
  await tick()
  assert.equal(jobs[2].taskResult, '结果')
  c.pauseAll()
})
test('a newer task cannot hide the paused foreground turn', async () => {
  const { jobs, c } = setup()
  c.send('主线')
  await tick()
  c.send('清单', true)
  await tick()
  const id = c.items[1].id
  c.stop(id)
  c.resume(id)
  await tick()
  assert.equal(jobs[2].text, '主线')
  assert(c.live.has(id))
  c.pauseAll()
})
test('list, context and prefix stability', () => {
  assert.match(digest('整理清单：A、B、A'), /共 2 项/)
  const h = [
    { kind: 'user', text: 'A', at: 1 },
    { kind: 'reply', at: 2, text: 'B' },
  ]
  assert.deepEqual(context([...h, ...h]).slice(0, 2), context(h))
})
test('DeepSeek via Pi with fake transport: tool call, text delta and cache billing', async () => {
  const orig = globalThis.fetch
  const bodies = []
  let text = '',
    tool = ''
  globalThis.fetch = async (url, opt) => {
    assert(String(url).startsWith('https://api.deepseek.com/'))
    bodies.push(JSON.parse(opt.body))
    const first = bodies.length === 1
    const delta = first
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'calldate',
              type: 'function',
              function: { name: 'local_time', arguments: '{}' },
            },
          ],
        }
      : { role: 'assistant', content: '下午好' }
    const chunk = {
      id: 'check',
      model: 'deepseek-flash',
      created: 1,
      object: 'chat.completion.chunk',
    }
    const frames = [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      {
        choices: [{ index: 0, delta: {}, finish_reason: first ? 'tool_calls' : 'stop' }],
        usage: {
          prompt_tokens: 100,
          prompt_cache_hit_tokens: 80,
          prompt_cache_miss_tokens: 20,
          completion_tokens: 8,
        },
      },
    ]
    return new Response(
      frames.map((e) => 'data: ' + JSON.stringify({ ...chunk, ...e }) + '\n\n').join('') +
        'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
  }
  try {
    const u = await deepseek(
      {
        history: [],
        profile: { name: 'Sample', prompt: 'test instruction' },
        text: '几点',
        task: false,
        delta: (x) => (text += x),
        phase: (s) => (tool = s),
        signal: AbortSignal.timeout(5000),
      },
      'test-only-not-a-key',
    )
    assert.equal(text, '下午好')
    assert.equal(tool, '正在核对时间')
    assert.equal(bodies.length, 2)
    assert.equal(bodies[0].model, 'deepseek-flash')
    assert.equal(bodies[0].messages[0].content, '名称：Sample\n\ntest instruction')
    assert.equal(bodies[1].messages.at(-1).role, 'tool')
    assert.equal(u.hit, 160)
    assert.equal(u.miss, 40)
  } finally {
    globalThis.fetch = orig
  }
})
