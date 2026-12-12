import { randomUUID } from 'node:crypto'
import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises'
import { declinesRecall } from './mind.mjs'

// A receipt is an immutable public boundary. Planning and speaking have different lifetimes.
const ack =
  /^(?:嗯+|哦+|噢+|是的|对+|没错|行|好(?:的|啊)?|明白了?|知道了|我在听|了解|继续|接着说|你(?:接着|继续)说|请继续|往下说|然后呢|ok|uh[ -]?huh)(?:[,， ]*(?:继续(?:说)?|你说|你继续|接着说|我在听|好的?|对+))?[。!！~～.]*$/i
const halt =
  /^(?:请|先|给我)?(?:停|等下|等等|等一等|等一下|停一下|停下|停止|打住|暂停|暂停一下|别说了|不要说了|别继续了|打断|stop)(?:回复|说话|输出|朗读)?[。!！. ]*$/i
const dayRE = /(?:下(?:个|一)?|这(?:个)?|本)?(?:周|星期|礼拜)[一二三四五六日天]|今天|明天|后天/g
const timeRE =
  /(?:早上|上午|中午|下午|傍晚|晚上)?(?:[0-2]?\d[:：]\d{2}|[零一二两三四五六七八九十\d]{1,3}点(?:半|[零一二三四五六七八九十\d]{1,3}分)?)|早上|上午|中午|下午|傍晚|晚上/g
const placeRE =
  /(?:地点[是为在：:]?|在|去|到|换到|改到|改为|改成)([\p{Script=Han}a-zA-Z0-9·]{1,15}?(?:博物馆|图书馆|咖啡馆|公园|中心|广场|车站|地铁站|酒店|餐厅|书店|办公室|会议室|剧院|影院|校区|美术馆|大厦|馆|门|站|店|园|楼|室))/u
const amendment = /(?:改(?:为|成|到|一下|下)?|换(?:成|到)|更正|调整|不是|不对|说错|纠正|不变|照旧)/
const extra = /^(?:再加上?|另外|还要|还有|追加|补充|加上|顺便|以及|也要|再带|别忘|记得带)/
export function perceive(raw) {
  const text = raw.normalize('NFKC').trim()
  if (halt.test(text)) return 'stop'
  if (ack.test(text)) return 'ack'
  if (declinesRecall(text)) return 'fresh'
  if (amendment.test(text)) return 'repair'
  if (extra.test(text)) return 'add'
  return 'turn'
}
const names = { day: '日期', time: '时间', place: '地点', event: '事项', extra: '补充' }
const values = (f) => Object.values(f).map((x) => x.value)
export const brief = (frame) => values(frame.fields).join(' · ')
const fieldOrder = Object.keys(names)
export function reduceFrame(text, source, prior) {
  // A direct answer can fill a slot, but a question or a topic change must not edit it.
  const read =
    prior &&
    /^(?:(?:我|我们|刚才|之前|现在)的?)?(?:安排|行程|约定|约会|时间地点|计划)(?:是什么|如何|呢|怎么样了)?[。！？?]*$/.test(
      text,
    )
  if (read)
    return {
      id: prior.id,
      version: prior.version + 1,
      changed: [],
      fields: { ...prior.fields },
      kind: 'read',
    }
  if (
    /^(?:另外|还有|补充|顺便)[：:，, ]*(?:一个问题|一件事|换个|想问|问|为什么|你|怎么|能不能|能否|聊聊)/.test(
      text,
    )
  )
    return
  if (
    text.length > 260 ||
    declinesRecall(text) ||
    /^(?:请)?(?:整理|列出|清单|任务清单|删除|去掉|只保留|总结)|[？?]|(?:为什么|写一|解释|翻译|如何|不要|别去|不能|不去|取消|如果|假如|要不要|是否|可以吗|查一下|天气|记忆|你记得)/.test(
      text,
    )
  )
    return
  const kind = perceive(text),
    days = text.match(dayRE) || [],
    times = text.replace(dayRE, ' ').match(timeRE) || []
  const place = [...text.matchAll(new RegExp(placeRE, 'gu'))].at(-1)?.[1]
  const answer = text.replace(/[。！!]+$/, '')
  const oldDay = prior?.fields.day?.value,
    oldTime = prior?.fields.time?.value
  const week = answer.match(/^(本|这|下)(?:个)?(?:周|星期|礼拜)$/)?.[1]
  if (week && /^(周|星期|礼拜)/.test(oldDay || '')) days.push(week + oldDay)
  const short =
    (days.length === 1 && (answer === days[0] || week)) ||
    (times.length === 1 && answer === times[0]) ||
    (place && ['在', '去', '到'].some((p) => answer === p + place))
  if (
    short &&
    /^(早上|上午|中午|下午|傍晚|晚上)$/.test(answer) &&
    /^[零一二两三四五六七八九十0-9]+点/.test(oldTime || '')
  )
    times[0] = answer + oldTime
  const changing =
    prior &&
    (short || kind === 'repair' || kind === 'add' || /^(?:那就|就定|时间|地点|日期)/.test(text))
  const activity = text.match(
    /(?:看展(?:览)?|开会|聚餐|见面|集合|约会|吃饭|读书|看电影|散步|跑步|参观|出发|碰面|吃晚饭|打球|游泳|讨论|彩排|练琴|上课)/,
  )?.[0]
  if (
    !changing &&
    !(days.length === 1 && (activity || place) && (place || /安排|约好|定在|我们|一起/.test(text)))
  )
    return
  if (
    /还有谁|还有什么|哪[天里个]|谁去|多少|几点|也不是|不想|不要|不改|别改|不确定|先别|待定|不再/.test(
      text,
    )
  )
    return
  if (/不是/.test(text) && !/(?:而是|[,，]是|改为|改成|换成)/.test(text)) return
  if (days.length > 1 && !(changing && /改|换|不是/.test(text))) return
  if (times.length > 1 && !changing) return
  if (changing && /或者|还是|也行|可能|也许|不确定|别改|不改|先不|能否/.test(text)) return
  const base = changing ? prior : null
  const fields = { ...base?.fields },
    changed = []
  const put = (k, v) => {
    if (v && v !== fields[k]?.value) {
      fields[k] = { value: v, source, key: randomUUID(), anchor: Date.now() }
      changed.push(k)
    }
  }
  put('day', days.at(-1))
  put('time', times.at(-1))
  put('place', place)
  put('event', activity)
  if (kind === 'add' || changing) {
    const chunks = text
      .replace(/^(?:补充|另外|再加上?|追加|还有|加上)[：:，, ]*/, '')
      .split(/[，,；;。]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const s = chunks
      .filter(
        (s) =>
          /^(?:记得|请|还要|再)?(?:带|拿|备|准备|携带|穿|提醒|买|订|别忘)/.test(s) ||
          (kind === 'add' && !changed.length),
      )
      .filter((s) => !fields.extra?.value.includes(s))
      .join('、')
    if (s && s.length + (fields.extra?.value.length || 0) < 260)
      put('extra', [fields.extra?.value, s].filter(Boolean).join('、'))
  }
  if (!changed.length && !/不变|照旧/.test(text)) return
  return {
    id: base?.id || randomUUID(),
    version: (base?.version || 0) + 1,
    changed,
    fields: Object.fromEntries(fieldOrder.filter((k) => fields[k]).map((k) => [k, fields[k]])),
    kind: changing ? (short ? 'repair' : kind) : 'plan',
  }
}

// Read-only tool: resolve an unambiguous relative day in the local calendar, never reserve it.
export async function calendar(day, now, signal) {
  await yieldTurn(null, { signal })
  const d = new Date(now),
    w = d.getDay() || 7
  let plus = ['今天', '明天', '后天'].indexOf(day)
  if (plus < 0) {
    const target = '一二三四五六日'.indexOf(day.at(-1).replace('天', '日')) + 1
    if (!target) return null
    plus = target - w + (day.startsWith('下') ? 7 : 0)
    if (plus < 0 && !/^(?:本|这)/.test(day)) plus += 7
  }
  d.setDate(d.getDate() + plus)
  return { date: d.getMonth() + 1 + '月' + d.getDate() + '日', past: plus < 0 }
}
// Domain specialists choose a next check and can abstain. No write or speech capability.
export async function investigate({ role, value, now, signal, tool }) {
  if (role === 'day') {
    const r = await tool(value, now, signal)
    if (!r) return { ask: '需要确认具体日期。' }
    if (!/^(?:本|这|下|今天|明天|后天)/.test(value)) return { ask: '具体是哪一周？' }
    return r.past ? { ask: '所指的日期已过，要重新确认哪一天？' } : { date: r.date }
  }
  await yieldTurn(null, { signal })
  if (role === 'place')
    return { ask: /(馆|园|站|中心|场|校区)$/.test(value) ? '可以再约好在哪个入口碰面。' : '' }
  if (role === 'time')
    return {
      ask: /^(?:十[一二]?|[一二两三四五六七八九]|1?[0-9])点/.test(value)
        ? '还要确认是上午还是下午。'
        : /^(早上|上午|中午|下午|傍晚|晚上)$/.test(value)
          ? '具体几点合适？'
          : '',
    }
  return {}
}

// A work lease is owned by the thread and the evidence, not a transient speaker.
export class WorkBoard {
  constructor(worker = investigate, tool = calendar) {
    this.jobs = new Map()
    this.worker = worker
    this.tool = tool
  }
  retain(frame) {
    const keys = new Set(Object.values(frame?.fields || {}).map((f) => f.key))
    for (const [key, j] of this.jobs)
      if (!keys.has(key)) {
        this.jobs.delete(key)
        j.controller.abort()
      }
  }
  close() {
    this.retain(null)
  }
  project(m) {
    this.retain(m.frame)
    const pending = []
    m.work = []
    for (const [role, f] of Object.entries(m.frame.fields)) {
      if (!['day', 'time', 'place'].includes(role)) continue
      let job = this.jobs.get(f.key)
      const reused = !!job
      if (!job) {
        const controller = new AbortController()
        job = { controller, id: randomUUID() }
        const spec = Object.freeze({
          role,
          value: f.value,
          now: f.anchor ?? m.at,
          signal: controller.signal,
          tool: this.tool,
        })
        job.ready = Promise.resolve()
          .then(() => {
            controller.signal.throwIfAborted()
            return this.worker(spec)
          })
          .then((result) => {
            if (controller.signal.aborted || this.jobs.get(f.key) !== job) return null
            if (!result || typeof result !== 'object') return null
            return {
              date: role === 'day' && /^\d{1,2}月\d{1,2}日$/.test(result.date) ? result.date : null,
              ask: typeof result.ask === 'string' ? result.ask.slice(0, 80) : '',
            }
          })
          .catch(() => null)
        this.jobs.set(f.key, job)
      }
      m.work.push({ role: names[role], reused, id: job.id })
      pending.push(job.ready.then((v) => [role, v]))
    }
    return Promise.all(pending).then((rows) => Object.fromEntries(rows))
  }
  async express(m, input, pace = 0) {
    const { signal, delta, partial } = input
    const frame = m.frame,
      f = frame.fields
    const checking = this.project(m)
    const lead =
      frame.kind === 'repair'
        ? '按新要求改为：'
        : frame.kind === 'add'
          ? '补充后是：'
          : '目前的安排是：'
    let sent = 0
    const say = async (s) => {
      signal.throwIfAborted()
      if (s.slice(0, Math.max(0, partial.length - sent)) !== partial.slice(sent, sent + s.length))
        throw Object.assign(Error(), { publicMessage: '安排已变化，请重新核对。' })
      const more = s.slice(Math.max(0, partial.length - sent))
      sent += s.length
      if (more) delta(more)
      if (pace && more) await delay(pace, null, { signal })
    }
    await say(lead)
    const reports = await checking
    signal.throwIfAborted()
    const parts = Object.entries(f).map(
      ([k, s]) => s.value + (reports[k]?.date ? '（' + reports[k].date + '）' : ''),
    )
    for (const [i, part] of parts.entries())
      await say(part + (i === parts.length - 1 ? '。' : '，'))
    const ask =
      reports.day?.ask ||
      reports.time?.ask ||
      (!f.time ? '几点合适？' : !f.place ? '地点定在哪里？' : reports.place?.ask)
    if (ask) await say('\n\n' + ask)
  }
}

// Only flushed text crosses into the journal. Buffers die with the speaking lease.
export function outlet({ commit, interval = 28 }) {
  let timer,
    buffer = '',
    held = false,
    closed = false
  const flush = () => {
    clearTimeout(timer)
    timer = null
    if (!held && !closed && buffer) {
      const s = buffer
      buffer = ''
      commit(s)
    }
  }
  return {
    hold() {
      held = true
    },
    release() {
      held = false
      flush()
    },
    write(s) {
      if (closed || !s) return
      buffer += s
      if (!interval) flush()
      else timer ??= setTimeout(flush, interval)
    },
    finish() {
      flush()
      closed = true
    },
    discard() {
      closed = true
      clearTimeout(timer)
      buffer = ''
    },
  }
}
