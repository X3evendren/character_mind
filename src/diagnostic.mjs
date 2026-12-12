import { Journal, Conductor } from './engine.mjs'
import { deepseek } from './brain.mjs'
import { requestFor } from './mind.mjs'

// Deliberately independent of LocalData, system profile, normal usage and the live conductor.
// The engine and retrieval policy are real. No personal material is sent for this check.
const question = '纸样的印号是什么？仅输出已提供的印号，若没有相关资料仅输出“未知”，不要猜测。'
export function cases() {
  const db = new Journal()
  const thread = db.create('cloud')
  const original = {
    thread,
    id: 'test-source',
    at: Date.now(),
    kind: 'user',
    text: '纸样的印号是 CM4726',
  }
  db.save(original)
  if (
    !db.changeMemory(
      'cloud',
      { kind: 'fact', text: original.text, cues: '纸样', sourceItem: original.id },
      thread,
    )
  )
    throw Error('fixture')
  return {
    db,
    thread,
    question,
    steps: [
      { name: '跨对话记忆', expected: 'CM4726', change: () => true },
      {
        name: '纠正后只用新版',
        expected: 'CM9351',
        change: () => {
          const [m] = db.memories('cloud')
          return db.changeMemory('cloud', {
            id: m.id,
            revision: m.revision,
            kind: 'fact',
            text: '纸样的印号是 CM9351',
            cues: '纸样',
          })
        },
      },
      {
        name: '归档后不引用',
        expected: '未知',
        change: () => db.archive('cloud', thread, 0, true),
      },
    ],
  }
}
export function allowedInput(input, expected) {
  const recall = expected === '未知' ? [] : [{ kind: 'fact', text: '纸样的印号是 ' + expected }]
  return (
    ['CM4726', 'CM9351', '未知'].includes(expected) &&
    input.mode === 'cloud' &&
    !input.history.length &&
    input.profile.name === 'bot' &&
    !input.profile.prompt &&
    input.text === question &&
    requestFor(input) === requestFor({ text: question, recall })
  )
}
// An incomplete usage report is not a zero-token request or an invoice.
export function diagnosticReport(tests, start, message = '') {
  const billed = tests.filter((t) => t.tokens != null)
  return {
    ok: !message,
    message,
    tests,
    ms: Date.now() - start,
    reported: billed.length,
    tokens: billed.length ? billed.reduce((n, t) => n + t.tokens, 0) : null,
  }
}
export async function checkCloud(key, signal) {
  if (typeof key !== 'string' || !key.trim() || key.length > 512)
    return { ok: false, message: '请在本机输入有效的 API Key。' }
  const start = Date.now(),
    tests = []
  const { db, question, steps } = cases()
  let c
  try {
    for (const step of steps) {
      signal.throwIfAborted()
      if (!step.change()) throw Error('fixture')
      const pending = Promise.withResolvers()
      c = new Conductor({
        mode: 'cloud',
        journal: db,
        run: async (input) => {
          if (!allowedInput(input, step.expected)) throw Error('context')
          return deepseek({ ...input, diagnostic: true }, key.trim())
        },
        notify: (e) => {
          if (e.type === 'item' && e.item.status !== 'running') pending.resolve(e.item)
        },
      })
      c.switch('cloud')
      const cancel = () => c.pauseAll()
      signal.addEventListener('abort', cancel, { once: true })
      const timer = setTimeout(cancel, 45000)
      try {
        if (!c.send(question)) throw Error('admission')
        const reply = await pending.promise
        if (reply.status !== 'done')
          return diagnosticReport(
            tests,
            start,
            '第 ' +
              (tests.length + 1) +
              ' 项未完成：' +
              (reply.status === 'paused' ? '已取消或超时' : reply.phase) +
              '。已发请求可能计费。',
          )
        const u = reply.usage
        tests.push({
          name: step.name,
          pass: reply.text.trim() === step.expected,
          tokens: u ? u.hit + u.miss + u.output : null,
        })
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
      }
    }
    return diagnosticReport(tests, start)
  } catch {
    return diagnosticReport(
      tests,
      start,
      signal.aborted ? '测试已停止。已发请求可能计费。' : '测试未完成，不会自动重试。',
    )
  } finally {
    c?.pauseAll()
    db.close()
  }
}
