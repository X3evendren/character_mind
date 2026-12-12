import { lookupKind, cleanQuery, asksNext } from './mind.mjs'
import { setImmediate as tick } from 'node:timers/promises'

// Local operations only. A list request must start with a command, not just mention one.
const listStart =
  /^(?:请)?(?:帮我)?(?:整理|拆分|梳理|列出|总结|去重)(?:一下)?(?:这些|以下|下面|这段)?的?(?:为|成)?(?:任务清单|待办事项|待办清单|任务|步骤|内容|待办|事项|清单)?(?:[：:，,\s]+|$|(?=[^：:\n]*[；;，、,\n]))/
const label = /^(?:任务清单|待办事项|待办清单|待办|清单)(?:[：:\s]+|$)/

function entries(text) {
  return text
    .replace(/^[ \t]*\d+、(?=\D)/gm, '')
    .split(/[\r\n；;。，、,]+/)
    .map((s) => s.trim().replace(/^(?:[-•*]|\d+[.)）](?!\d))\s*/, ''))
    .filter(Boolean)
}

function items(text) {
  return [...new Set(entries(text.trim().replace(listStart, '').replace(label, '')))]
}

function format(lines) {
  if (!lines.length) return '没有可整理的清单条目。'
  const list = lines.slice(0, 60).map((s, i) => i + 1 + '. ' + s)
  const count = lines.length > 60 ? '仅列出前 60 项。' : '共 ' + lines.length + ' 项。'
  return '**整理好的清单**\n\n' + list.join('\n') + '\n\n' + count
}

export function digest(text) {
  return format(items(text))
}

function number(s) {
  if (/^\d+$/.test(s)) return Number(s)
  if (!/^(?:[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])$/.test(s))
    return -1
  const digits = '零一二三四五六七八九'
  const [tens, units] = s.replace('两', '二').split('十')
  if (units === undefined) return digits.indexOf(tens)
  return (tens ? digits.indexOf(tens) : 1) * 10 + digits.indexOf(units)
}

function position(lines, target) {
  const s = target.trim().replace(/^[“「"']|[”」"']$/g, '')
  const order = s.match(/^第\s*(\d+|[一二两三四五六七八九十]+)\s*[项条个]$/)
  return order ? number(order[1]) - 1 : lines.indexOf(s)
}

function change(text) {
  const s = text
    .trim()
    .replace(/[。！!]+$/, '')
    .replace(/^(?:请)?(?:帮我)?/, '')
  const body = s.replace(/^(?:改为|改成|替换为|替换成|换成|替换[：:])[：:\s]*/, '')
  const keep = body.match(
    /^只?(?:保留|留|整理|要|列出)前\s*(\d+|[一二两三四五六七八九十]+)\s*[项个条]$/,
  )
  if (keep && number(keep[1]) > 0) return (lines) => lines.slice(0, number(keep[1]))
  if (!body || /^只?(?:保留|留|整理|要|列出)前/.test(body)) return
  if (body !== s) return () => items(body)
  const add = s.match(
    /^(?:再加上?|追加|新增|添加|补充|加上|加(?=[：:\s]))(?:一项|一条|条目)?[：:\s]*([\s\S]*)$/,
  )
  if (add && add[1]) return (lines) => [...new Set([...lines, ...entries(add[1])])]
  const remove = s.match(/^(?:删除|删掉|去掉|移除|删)[：:\s]*(.+)$/)
  const replace =
    s.match(/^(?:把|将)?(.+?)(?:替换为|替换成|改成|改为|换成)[：:\s]*(.+)$/) ||
    s.match(/^替换\s*(.+?)为[：:\s]*(.+)$/)
  if (remove || replace) {
    return (lines) => {
      const i = position(lines, (remove || replace)[1])
      if (i < 0 || i >= lines.length) return null
      return [...new Set(lines.toSpliced(i, 1, ...(remove ? [] : entries(replace[2]))))]
    }
  }
}

function apply(lines, edits) {
  for (const [i, edit] of edits.entries()) {
    const next = edit?.(lines)
    if (next) lines = next
    else if (i === edits.length - 1)
      return edit ? '清单中没有找到要修改的条目。' : '离线模式无法识别这条清单修改要求。'
    // Replaying an earlier rejected correction leaves the last valid list intact.
  }
  return format(lines)
}

function taskList({ text, original, corrections }) {
  // Older journals joined the original and revisions into a single request.
  const [first, ...legacy] = text.split(/\r?\n补充或更正（以此为准）[：:]/)
  return apply(items(original ?? first), (corrections ?? legacy).map(change))
}

function revise(history, edit) {
  // Only replay consecutive user edits. Never turn assistant text into source data.
  const edits = [edit]
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].kind !== 'user') continue
    const s = history[i].text.trim()
    if (listStart.test(s) || label.test(s)) {
      return apply(items(s), edits.reverse())
    }
    const previous = change(s)
    if (!previous) break
    edits.push(previous)
  }
  return '当前没有可修改的前台清单。'
}

function remembered(recall, kind) {
  const label = kind === 'goal' ? '持续目标' : '已记住的内容'
  const matches = recall.filter((r) => r.kind === kind && r.text.trim())
  if (!matches.length) return '当前没有可显示的' + label + '。'
  return (
    label +
    '：\n' +
    matches
      .map(
        (r) =>
          '- ' +
          (r.focused ? '当前 · ' : '') +
          r.text +
          (r.nextStep ? '  \n  下一步：' + r.nextStep : ''),
      )
      .join('\n')
  )
}

export function demoText(input) {
  if (input.task) return taskList(input)
  const { text, history = [], recall = [] } = input
  const s = text.trim()
  const q = cleanQuery(s)
  if (
    /^(?:现在|当前|今天)?(?:的|是)?(?:本地)?(?:时间|日期|几点|几号|几月几日)(?:了|是多少|是什么)?$/.test(
      q,
    )
  )
    return '现在是 ' + new Date().toLocaleString('zh-CN') + '。这是电脑的本地时间。'
  if (
    /^(?:你还记得)?我?(?:的)?(?:上一次|上次|上一条|上条|上一句|刚才|刚刚)我?(?:的)?(?:原话|消息|输入|说|发|问)?(?:了|的|过)?(?:什么|是什么|是啥|了什么|内容)?$/.test(
      q,
    )
  ) {
    const prev = history.findLast((m) => m.kind === 'user')
    return prev ? '你刚才说的是：“' + prev.text + '”。' : '这次对话里还没有更早的消息。'
  }
  if (
    /^(?:(?:最近|最新|刚才|上次|上一项)的?(?:清单|任务|后台(?:任务)?)|后台(?:任务)?|任务的?结果)的?(?:结果|进度)?(?:是什么|怎么样了?|完成了|做好了|如何)?$/.test(
      q,
    )
  )
    return input.taskResult?.trim() || '这次对话还没有可用的最新任务结果。'
  if (asksNext(s)) {
    const goal = recall.find((r) => r.kind === 'goal' && r.focused)
    if (!goal) return '还没有可接续的当前目标。可在设置的记忆页中选择。'
    return (
      '当前目标：' +
      goal.text +
      '\n\n' +
      (goal.nextStep ? '下一步：' + goal.nextStep : '还没写下下一步。')
    )
  }
  const kind = lookupKind(s)
  if (kind) return remembered(recall, kind)
  if (listStart.test(s) || label.test(s)) return digest(s)
  const edit = change(s)
  if (edit) return revise(history, edit)
  return '当前离线。请在模型设置中启用 DeepSeek。'
}

export async function local(input) {
  const { partial = '', signal, delta } = input
  signal.throwIfAborted()
  const out = demoText(input)
  if (!out.startsWith(partial)) {
    throw Object.assign(new Error('local replay'), {
      publicMessage: '已显示的内容与当前结果不一致，请重新发送。',
    })
  }
  // Yield only between batches; keep both halves of a surrogate pair together.
  let i = partial.length
  while (i < out.length) {
    signal.throwIfAborted()
    let end = Math.min(i + 2048, out.length)
    if (end < out.length && /[\uD800-\uDBFF]/.test(out[end - 1])) end++
    delta(out.slice(i, end))
    signal.throwIfAborted()
    i = end
    if (i < out.length) await tick(undefined, { signal })
  }
}
