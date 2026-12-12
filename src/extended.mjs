// Optional separate, bounded same-model study. The only human input is authorization.
import { Journal, Conductor } from './engine.mjs'
import { createRouter } from './route.mjs'
import { deepseek, stance } from './brain.mjs'
import { comparisonPlan, flashJudgments } from './fixtures.mjs'
import { flashStudy } from './compare.mjs'
import { confirmSet, confirmLines, conversations } from './study-set.mjs'
import { propose } from './suggest.mjs'
export const limit = 47
function check(ok) {
  if (!ok) throw Error('outside fixed study')
}
function verify(model, ctx, system, history, text) {
  check(
    model.id === comparisonPlan.model &&
      model.baseUrl === 'https://api.deepseek.com' &&
      model.provider === 'deepseek',
  )
  check(!ctx.systemPrompt && !ctx.tools?.length && ctx.messages.length === history.length + 2)
  const wanted = [['system', system], ...history, ['user', text]]
  for (const [i, m] of ctx.messages.entries()) {
    const [role, expected] = wanted[i]
    const content =
      typeof m.content === 'string'
        ? m.content
        : m.content
            .map((x) => {
              check(x.type === 'text')
              return x.text
            })
            .join('')
    check(m.role === role && expected === content)
  }
}
export async function extendedStudy(key, signal, confirmed, progress = () => {}) {
  const deadline = AbortSignal.timeout(600000)
  const stop = AbortSignal.any([signal, deadline])
  const r = await flashStudy(key, stop, confirmed)
  if (!r.ok) return r
  key = key.trim()
  r.ok = false
  r.additional = []
  r.extended = true
  let stage = '准备'
  async function invoke(input, system, history, question, judge, extra = {}) {
    stop.throwIfAborted()
    check(input.text === question && !input.task && !input.partial && !input.recall?.length)
    const t = performance.now(),
      part = { stage, question, ...extra }
    let sent = false,
      text = ''
    const comparison = {
      direct: judge != null,
      judge,
      beforeRequest(model, ctx) {
        stop.throwIfAborted()
        check(!sent && r.calls < limit)
        verify(model, ctx, system, history, question)
        sent = true
        r.calls++
        progress(r.calls)
      },
    }
    const usage = await deepseek(
      {
        ...input,
        comparison,
        delta(chunk) {
          if (chunk) part.firstMs ??= Math.round(performance.now() - t)
          text += chunk
          input.delta?.(chunk)
        },
      },
      key,
    )
    stop.throwIfAborted()
    check(sent && text.trim() && !text.includes(key))
    r.additional.push({
      ...part,
      answer: text,
      ms: Math.round(performance.now() - t),
      usage,
      truncated: !!comparison.truncated,
    })
    check(!comparison.truncated)
    return usage
  }
  async function dialogue(sequence, group) {
    const db = new Journal(':memory:'),
      history = []
    let pending, active, inFlight
    const router = createRouter({
      createEdge: () => ({
        close() {},
        run() {
          throw Error('local disabled')
        },
      }),
      cloud: (input) => {
        check(
          input.mode === 'cloud' &&
            input.autonomous &&
            input.profile.name === 'bot' &&
            !input.profile.prompt,
        )
        return (inFlight = invoke(input, '名称：bot\n' + stance, history, active, undefined, {
          group,
        }))
      },
    })
    const c = new Conductor({
      mode: 'cloud',
      journal: db,
      modelLocal: true,
      offlineTools: true,
      interval: 28,
      pace: 88,
      autonomous: () => true,
      run: router.run,
      notify(e) {
        if (e.type === 'item' && e.item.status !== 'running') pending?.resolve(e.item)
      },
    })
    function cancel() {
      c.pauseAll()
    }
    stop.addEventListener('abort', cancel, { once: true })
    try {
      for (const question of sequence) {
        stage = group
        active = question
        stop.throwIfAborted()
        pending = Promise.withResolvers()
        const before = r.calls,
          start = performance.now()
        check(c.send(question))
        const reply = await pending.promise
        stop.throwIfAborted()
        check(
          reply.status === 'done' &&
            r.calls === before + 1 &&
            reply.text === r.additional.at(-1).answer,
        )
        r.additional.at(-1).totalMs = Math.round(performance.now() - start)
        history.push(['user', question], ['assistant', reply.text])
      }
    } finally {
      stop.removeEventListener('abort', cancel)
      c.pauseAll()
      router.close()
      await inFlight?.catch(() => {})
      db.close()
    }
  }
  try {
    check(r.calls === 4)
    await dialogue(conversations[0], '改期多轮')
    await dialogue(conversations[1], '改写多轮')
    const fixed = { mode: 'cloud', history: [], signal: stop, phase() {} }
    for (const [expected, lines] of Object.entries(confirmLines))
      for (const q of lines) {
        stage = '插话'
        const text = JSON.stringify(q) + '\n选项：继续、修改、提问、其他。只输出一个标签。'
        await invoke({ ...fixed, text }, flashJudgments[1].system, [], text, 1, { expected })
      }
    const entries = confirmSet.map(([text], i) => ({ text, id: i + 1 }))
    for (const [i, row] of confirmSet.entries())
      for (const [j, group] of ['直接', '改述', '属性缺失', '无关'].entries()) {
        stage = '记忆'
        const q = row[j + 1],
          target = j < 2 ? i + 1 : null
        const [top] = await propose(q, entries, { signal: stop })
        check(entries.includes(top))
        const text =
          '问题：' + q + '\n资料：' + top.text + '\n可以从资料中找到答案吗？只回答能或不能。'
        await invoke({ ...fixed, text }, flashJudgments[0].system, [], text, 0, {
          target,
          candidate: top.id,
          group,
        })
      }
    check(r.calls === limit && r.additional.length === 43)
    r.ok = true
  } catch {
    r.message =
      stage +
      (stop.aborted ? '已停止或超时' : r.additional.at(-1)?.truncated ? '输出已截断' : '未完成') +
      '。不自动重试；已发请求可能计费。'
  }
  return r
}
