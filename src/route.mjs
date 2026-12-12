import { demoText, local } from './local.mjs'
import { systemFor, stance, modelRequest } from './brain.mjs'
import { requestFor } from './mind.mjs'

// Explicit task creation is the user's permission to delegate a bounded text artifact, never an action.
export const delegates = (text) =>
  /^(?:请|帮我|请帮我)?(?:分析|写|拟|起草|草拟|想想|设计|总结这|对比|比较|评估|解释|给出|规划|翻译|润色|检查这|找出|改写|构思|提出|审阅|建议|推敲)/.test(
    text,
  )
export function toolOnly(text, task) {
  if (task) return !delegates(text)
  return /^(?:请)?(?:帮我)?(?:整理|拆分|梳理|列出|总结|去重|任务清单|待办事项|待办|清单)[：:，,\s]|^只?保留前|^(?:最新|最近)(?:的)?(?:清单|后台|任务)|^(?:现在|今天)?(?:时间|几点|日期)|^我(?:的)?上(?:一条|次)/.test(
    text,
  )
}
function role(text) {
  if (/检查|审阅|评估|分析|对比|比较|找出/.test(text))
    return ['核查', '核对条件与例外，给出依据。证据不足时写出疑点，不编造核实结果。']
  if (/规划|设计|构思|建议/.test(text)) return ['方案', '列出有区别的可选方案和下一步，明确前提。']
  return ['起草', '根据用户原话交付一份可直接审阅的草稿，保留限制条件。']
}
export function createRouter({ createEdge, cloud }) {
  const main = createEdge(),
    workers = new Set()
  async function run(input) {
    const { text, task, partial, profile, history } = input
    if (input.mode === 'cloud') return cloud(input)
    const autonomous = !!input.autonomous
    const delegated = task && (autonomous || delegates(input.original || text))
    if (task && !delegated) return local(input)
    if (!task && !autonomous) {
      const result = demoText(input)
      if (!result.startsWith('当前离线') && !result.startsWith('当前没有可修改'))
        return local(input)
    }
    if (
      !autonomous &&
      !task &&
      /叫什么|名字|哪天|几号|什么时候|是周几|在哪里|在哪儿|是多少|什么颜色|怎么称呼|记得我|我家|我的.{1,16}是/.test(
        text,
      ) &&
      input.recall?.length
    ) {
      // An associative hit is not a verified answer. Keep the record verbatim, clearly attributed.
      const copy = '你保存的是：\n\n' + input.recall.map((n) => '「' + n.text + '」').join('\n\n')
      if (!copy.startsWith(partial))
        throw Object.assign(Error('changed'), { publicMessage: '依据已变化，请重新询问。' })
      input.delta(copy.slice(partial.length))
      return
    }
    const actor = delegated ? createEdge({ threads: 2 }) : main
    if (delegated) workers.add(actor)
    const [kind, brief] = autonomous
      ? ['委派', '按原话独立完成用户交付的文本任务。']
      : role(input.original || text)
    const instruction =
      systemFor(profile) +
      '\n' +
      (delegated
        ? brief
        : autonomous
          ? stance
          : '作为同一位对话者自然回答当前问题，不编造个人资料，不假装已执行操作。')
    // Keep the same context boundary on follow-ups, without changing the journal or tool history.
    const revisedTopic = (s) =>
      s.match(
        /^(?:更正|纠正|改为|改成)[：:，, ]*(?:我说的是|我是说)?([^，。；！？]{2,42})[。，, ]*(?:请)?(?:只)?写一句(?:话)?[。！]*$/,
      )?.[1]
    const topic = !autonomous && revisedTopic(text)
    const boundary = autonomous
      ? -1
      : (history?.findLastIndex((m) => m.kind === 'user' && !!revisedTopic(m.text)) ?? -1)
    const finalText = topic ? '用一句话描写' + topic + '。只输出描写。' : text
    const request = autonomous
      ? modelRequest(input)
      : requestFor({
          text: finalText,
          task,
          recall: input.recall,
          nextQuery: input.nextQuery,
          correction: input.correction && !topic,
          continuation: !!partial,
        }) + (partial ? '\n已显示部分（不重复）：' + partial.slice(-480) : '')
    try {
      input.markModel?.(delegated ? kind : '对话')
      let complete = false
      const one = !autonomous && !partial && /(?:用|只写|只用|只回答)一句/.test(text)
      const result = await actor.run({
        signal: input.signal,
        delta: (part) => {
          if (complete) return
          const end = one ? part.search(/[。！？!?]/) : -1
          if (end >= 0) {
            part = part.slice(0, end + 1)
            complete = true
          }
          input.delta(part)
        },
        finished: () => complete,
        phase: (s) => input.phase(delegated ? '独立' + kind + '中' : s),
        system: instruction,
        text: request,
        fullContext: autonomous,
        history: delegated || topic ? [] : boundary < 0 ? history : history.slice(boundary),
      })
      if (!complete && Array.from(result).length >= 512) input.markLimit?.()
    } catch (e) {
      if (input.signal.aborted) throw e
      throw Object.assign(Error('local'), {
        publicMessage:
          e instanceof RangeError
            ? '输入和设定超出本机小模型容量，请缩短后再发。'
            : '本机模型未完成，请检查解压是否完整。',
      })
    } finally {
      if (delegated) {
        workers.delete(actor)
        actor.close()
      }
    }
  }
  return {
    run,
    close() {
      main.close()
      for (const a of workers) a.close()
    },
  }
}
