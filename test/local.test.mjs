import test from 'node:test'
import assert from 'node:assert/strict'
import { demoText, digest, local } from '../src/local.mjs'

const ask = (text, options) => demoText({ text, history: [], task: false, ...options })
const user = (text) => ({ kind: 'user', text })
const reply = (text) => ({ kind: 'reply', text })

test('foreground changes only replay the current list, not replies or unrelated chat', () => {
  const history = [user('整理清单：甲、甲、乙、丙'), reply('别的文字')]
  for (const text of ['改为只整理前两项', '只保留前2项']) {
    assert.equal(ask(text, { history }), digest('甲、乙'))
  }
  history.push(user('改成：红、蓝、黄'), reply('未完成的回复'))
  assert.equal(ask('只保留前2项', { history }), digest('红、蓝'))
  assert.equal(ask('改成：丁、戊、丁', { history }), digest('丁、戊'))
  history.push(user('天气如何'))
  assert.match(ask('只保留前两项', { history }), /没有.*清单/)
})

test('task edits apply once in order to the original, including legacy requests', () => {
  const original = '整理清单：甲、乙、乙、丙、甲2'
  const corrections = ['追加条目：乙、丁', '删除甲', '把第二项改为戊', '只保留前 3 项']
  const prompt = [original, ...corrections].join('\n补充或更正（以此为准）：')
  const options = { task: true, original, corrections }
  for (const input of [{ task: true }, options]) {
    assert.equal(ask(prompt, input), digest('乙、戊、甲2'))
  }
  const revise = (...corrections) => ask('无关', { ...options, corrections })
  assert.equal(revise('替换为：A、B', '再加一项：C'), digest('A、B、C'))
  assert.equal(revise('删除第2项', '追加：丁'), digest('甲、丙、甲2、丁'))
  assert.equal(revise('替换甲为乙'), digest('乙、丙、甲2'))
  assert.equal(ask('几点', { task: true }), digest('几点'))
})

test('invalid task edits return explanations rather than invented list entries', () => {
  const revise = (edit) => ask('甲、乙', { task: true, corrections: [edit] })
  assert.match(revise('删除第3项'), /没有找到/)
  for (const edit of ['追加：', '改为只保留前X项', '把它写得有趣些']) {
    assert.match(revise(edit), /离线.*无法识别/)
    assert.doesNotMatch(revise(edit), /1\. /)
  }
})

test('explicit lookups use the local clock, user quotes and the latest task snapshot', () => {
  const history = [user('早些时候'), reply('回复'), user('我的\n原话'), reply('另一条回复')]
  assert.match(ask('现在几点了？'), /\d+:\d+.*本地时间/)
  assert.match(ask('我上一条说了什么？', { history }), /“我的\n原话”/)
  assert.match(ask('我刚才说了什么？'), /没有.*消息/)
  assert.equal(ask('最近的后台任务结果是什么？', { taskResult: '只保留前两项' }), '只保留前两项')
  assert.match(ask('最新任务结果', { taskResult: null, history }), /没有.*任务结果/)
})

test('recall answers come only from requested records; ordinary chat stays offline', () => {
  const recall = [
    { id: 'id-1', kind: 'fact', text: '偏好乙' },
    { id: 'id-2', kind: 'goal', text: '完成丙' },
  ]
  const history = [user('记住甲')]
  const facts = ask('你记住了什么？', { recall, history })
  assert.match(facts, /偏好乙/)
  assert.doesNotMatch(facts, /甲|完成丙|id-/)
  const goals = ask('我的持续目标有哪些？', { recall, history })
  assert.match(goals, /完成丙/)
  assert.doesNotMatch(goals, /甲|偏好乙|id-/)
  assert.match(ask('你还记得什么？', { history }), /没有.*记住/)
  assert.match(ask('我有哪些持续目标？', { recall: recall.slice(0, 1) }), /没有.*目标/)
  assert.equal(ask('你记住了哪些内容？', { recall }), facts)
  const chats = [
    '你好',
    '加油',
    '总结人生的意义',
    '写个时间旅行故事',
    '我刚才看了后台',
    '我认为很好',
  ]
  for (const text of chats) {
    assert.match(ask(text, { recall, history, taskResult: '任务' }), /^当前离线/)
  }
})

test('lists remove labels and duplicate items without merging similar text', () => {
  const out = digest('请帮我整理一下以下任务清单：\n1. A\n- B；A、• C，B\n2、A2。')
  assert.match(out, /\n1\. A\n2\. B\n3\. C\n4\. A2\n\n共 4 项/)
  assert.match(digest('整理清单：；、，'), /没有.*条目/)
  const many = digest(Array.from({ length: 1000 }, (_, i) => '条目' + i).join('\n'))
  assert.match(many, /60\. 条目59\n\n仅列出前 60 项/)
  assert.doesNotMatch(many, /条目60/)
})

test('stopping a long task and replaying the partial output never repeats a character', async () => {
  const controller = new AbortController()
  const text = '整理清单：' + '汉🔎'.repeat(5000)
  const chunks = []
  const input = {
    text,
    task: true,
    history: [],
    partial: '',
    signal: controller.signal,
    delta: (s) => chunks.push(s),
    phase: () => {},
  }
  await assert.rejects(
    local({
      ...input,
      delta(s) {
        chunks.push(s)
        controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(chunks.length, 1)
  const partial = chunks[0]
  assert(partial.length > 0 && partial.length < text.length)
  const resumed = { ...input, signal: new AbortController().signal, partial }
  await local(resumed)
  assert(chunks.every((s) => s.isWellFormed()))
  const complete = chunks.join('')
  assert.equal(complete, digest(text))
  await local({ ...resumed, partial: complete })
  assert.equal(chunks.join(''), complete)
})

test('aborted and incompatible replays do not emit; short text arrives in one chunk', async () => {
  const chunks = []
  const input = {
    text: '你好',
    task: false,
    history: [],
    partial: '',
    signal: new AbortController().signal,
    delta: (s) => chunks.push(s),
    phase: () => assert.fail('unexpected phase'),
  }
  await assert.rejects(local({ ...input, signal: AbortSignal.abort() }), { name: 'AbortError' })
  await assert.rejects(local({ ...input, partial: '不相符' }), { publicMessage: /不一致/ })
  assert.deepEqual(chunks, [])
  await local(input)
  assert.deepEqual(chunks, ['当前离线。请在模型设置中启用 DeepSeek。'])
})
