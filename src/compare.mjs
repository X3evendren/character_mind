import { Journal, Conductor } from './engine.mjs'
import { deepseek, stance } from './brain.mjs'
import { reduceFrame } from './pulse.mjs'
import { comparisonPlan as plan, flashJudgments } from './fixtures.mjs'

// Compare at the Pi transport boundary, after history filtering and request construction.
// Only plain text of this isolated fixture can enter a trace, never options or headers.
function inspect(model, ctx, backgroundReply, question, direct) {
  if (
    model?.id !== plan.model ||
    model.provider !== 'deepseek' ||
    model.baseUrl !== 'https://api.deepseek.com' ||
    ctx.systemPrompt ||
    ctx.messages[0]?.role !== 'system' ||
    ctx.messages[0].content !== '名称：bot' + (direct ? '' : '\n' + stance) ||
    ctx.tools?.length
  )
    throw Error('scope')
  const messages = ctx.messages.slice(1).map(({ role, content }) => {
    if (!['user', 'assistant'].includes(role)) throw Error('scope')
    const text =
      typeof content === 'string'
        ? content
        : content
            .map((part) => {
              if (part.type !== 'text') throw Error('scope')
              return part.text
            })
            .join('')
    return { role, text }
  })
  const last = messages.pop(),
    allowed = [
      { role: 'user', text: plan.background },
      { role: 'assistant', text: backgroundReply },
    ]
  if (
    last?.role !== 'user' ||
    last.text !== question ||
    messages.length > 2 ||
    messages.some((m) => !allowed.some((a) => m.role === a.role && m.text === a.text))
  )
    throw Error('scope')
  const intact = JSON.stringify(messages) === JSON.stringify(allowed)
  if (!intact) throw Error('history')
  return {
    model: model.id,
    system: ctx.messages[0].content,
    history: messages,
    original: last.text === question,
    question: last.text,
    intact,
  }
}

export function compareCloud(key, signal, confirmed) {
  return compare(key, signal, confirmed, false)
}
export function flashStudy(key, signal, confirmed) {
  return compare(key, signal, confirmed, true)
}
async function compare(key, signal, confirmed, study) {
  const judgments = []
  const rows = []
  let calls = 0,
    stage = '准备',
    failure = ''
  const report = () => ({
    comparison: true,
    ok: !failure,
    message: failure,
    model: plan.model,
    calls,
    rows,
    ...(study ? { judgments } : {}),
  })
  if (confirmed !== true || typeof key !== 'string' || !key.trim() || key.length > 512) {
    failure = '请先在本机输入新密钥，再确认计费。'
    return report()
  }
  const timeout = AbortSignal.timeout(135000),
    stop = AbortSignal.any([signal, timeout])
  try {
    const prompts = study ? plan.questions.slice(0, 1) : plan.questions
    for (const [i, question] of prompts.entries()) {
      stop.throwIfAborted()
      const db = new Journal(':memory:')
      const row = { question },
        direct = {},
        agent = {}
      let pending,
        inFlight,
        backgroundReply = '好，周五下午三点在东馆看展。',
        start = 0
      const thread = db.create('cloud'),
        at = Date.now()
      const u = { thread, id: 'fixture-origin', kind: 'user', text: plan.background, at }
      const frame = reduceFrame(plan.background, u.id)
      frame.origins = [u.id]
      u.plan = frame.id
      db.append(
        u,
        {
          thread,
          id: 'fixture-reply',
          kind: 'reply',
          text: backgroundReply,
          status: 'done',
          version: 1,
          source: u.id,
          frame,
          at,
        },
        plan.background,
      )
      const runCloud = async (input, side) => {
        const raw = side === direct
        if (
          !backgroundReply ||
          input.mode !== 'cloud' ||
          input.task ||
          input.profile.name !== 'bot' ||
          input.profile.prompt ||
          input.recall.length ||
          input.text !== question ||
          input.partial
        )
          throw Error('unexpected route')
        let buffered = ''
        const downstream = input.delta
        input.delta = (part) => {
          if (part) side.firstMs ??= Math.round(performance.now() - start)
          buffered += part
          downstream(part)
        }
        input.comparison = {
          direct: raw,
          beforeRequest: (model, ctx) => {
            stop.throwIfAborted()
            if (calls >= plan.limit || side.trace) throw Error('limit')
            side.trace = inspect(model, ctx, backgroundReply, question, raw)
            calls++
          },
        }
        inFlight = deepseek(input, key.trim())
        const usage = await inFlight
        if (!side.trace) throw Error('no request')
        side.usage = usage
        side.tokens = usage ? usage.hit + usage.miss + usage.output : null
        if (input.comparison.truncated) {
          if (!buffered.includes(key.trim())) side.answer = buffered
          side.ms = Math.round(performance.now() - start)
          side.truncated = true
          throw Error('length')
        }
        return usage
      }
      const c = new Conductor({
        journal: db,
        mode: 'cloud',
        offlineTools: false,
        interval: 28,
        pace: 88,
        autonomous: () => true,
        run: (input) => runCloud(input, agent),
        notify: (e) => {
          if (e.type === 'item' && e.item.status !== 'running') pending?.resolve(e.item)
        },
      })
      const cancel = () => c.pauseAll()
      stop.addEventListener('abort', cancel, { once: true })
      const turn = async (text) => {
        stop.throwIfAborted()
        pending = Promise.withResolvers()
        if (!c.send(text)) throw Error('admission')
        const reply = await pending.promise
        stop.throwIfAborted()
        if (reply.status !== 'done') throw Error('incomplete')
        return reply
      }
      try {
        stage = '第 ' + (i + 1) + ' 组背景'
        const first = c.items[1]
        const history = [
          { kind: 'user', text: plan.background, at: c.items[0].at },
          { kind: 'reply', text: backgroundReply, at: first.at },
        ]
        row.backgroundReply = backgroundReply
        row.direct = direct
        row.agent = agent
        rows.push(row)
        stage = '第 ' + (i + 1) + ' 组直问'
        start = performance.now()
        let text = ''
        await runCloud(
          {
            profile: { name: 'bot', prompt: '' },
            history,
            mode: 'cloud',
            text: question,
            recall: [],
            signal: stop,
            delta: (s) => {
              text += s
            },
            phase() {},
          },
          direct,
        )
        if (!text.trim() || text.includes(key.trim())) throw Error('invalid reply')
        direct.answer = text
        direct.ms = Math.round(performance.now() - start)
        start = performance.now()
        stage = '第 ' + (i + 1) + ' 组 Agent'
        const answer = await turn(question)
        if (answer.text.includes(key.trim())) throw Error('invalid reply')
        if (!agent.trace && (study || !answer.frame)) throw Error('unexpected route')
        agent.program = !agent.trace
        agent.answer = answer.text
        agent.ms = Math.round(performance.now() - start)
      } finally {
        stop.removeEventListener('abort', cancel)
        c.pauseAll()
        await inFlight?.catch(() => {})
        db.close()
      }
    }
    if (study)
      for (const [index, fixture] of flashJudgments.entries()) {
        stage = fixture.title
        stop.throwIfAborted()
        const result = { title: fixture.title }
        const start = performance.now()
        let text = ''
        const comparison = {
          direct: true,
          judge: index,
          beforeRequest(model, ctx) {
            stop.throwIfAborted()
            if (
              calls !== index + 2 ||
              calls >= plan.limit ||
              model.id !== plan.model ||
              model.provider !== 'deepseek' ||
              model.baseUrl !== 'https://api.deepseek.com' ||
              ctx.tools?.length ||
              ctx.systemPrompt ||
              ctx.messages.length !== 2
            )
              throw Error('scope')
            const [s, q] = ctx.messages
            if (s.role !== 'system' || s.content !== fixture.system || q.role !== 'user')
              throw Error('scope')
            const content = q.content
            if (
              content !== fixture.text &&
              !(
                Array.isArray(content) &&
                content.length === 1 &&
                content[0].type === 'text' &&
                content[0].text === fixture.text
              )
            )
              throw Error('scope')
            calls++
            result.trace = { system: s.content, question: fixture.text }
          },
        }
        const usage = await deepseek(
          {
            mode: 'cloud',
            signal: stop,
            history: [],
            text: fixture.text,
            phase() {},
            comparison,
            delta(chunk) {
              if (chunk) result.firstMs ??= Math.round(performance.now() - start)
              text += chunk
            },
          },
          key.trim(),
        )
        stop.throwIfAborted()
        if (!result.trace || !text.trim() || text.includes(key.trim())) throw Error('invalid reply')
        judgments.push({
          ...result,
          answer: text,
          usage,
          ms: Math.round(performance.now() - start),
          truncated: !!comparison.truncated,
        })
        if (comparison.truncated) throw Error('length')
      }
  } catch {
    failure =
      stage +
      (signal.aborted
        ? '已停止'
        : timeout.aborted
          ? '已超时'
          : judgments.some((r) => r.truncated) ||
              rows.some((r) => r.direct?.truncated || r.agent?.truncated)
            ? '达到了输出上限，已中止对照'
            : '未完成，请核对账户、网络和服务可用性') +
      '。不自动重试，已发请求可能计费。'
  }
  return report()
}
