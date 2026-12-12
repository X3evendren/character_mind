import { randomUUID } from 'node:crypto'
import { recallFor, asksNext, declinesRecall, lookupKind } from './mind.mjs'
import { local } from './local.mjs'
import { toolOnly } from './route.mjs'
import { WorkBoard, perceive, reduceFrame, outlet } from './pulse.mjs'
import { asksChoice, choose, advise } from './drive.mjs'
export { Journal } from './journal.mjs'

export const stopWords = /^(停止|停下|停一下|先停一下|打断|别说了|暂停)[！。! ]*$/
// A reference is a receipt for the exact plan/content visible at admission.
// Old text stays in the transcript, but withdrawn evidence must not be reused.
function inScope(n, mode, autonomous) {
  return (
    n.active &&
    !n.sourceArchived &&
    (!n.validUntil || n.validUntil > Date.now()) &&
    (!autonomous || mode !== 'cloud' || n.shareCloud === 1)
  )
}
function choiceStamp(notes) {
  return [...notes.values()]
    .filter((x) => x.kind === 'goal' && x.stage === 'open')
    .map((n) => [n.id, n.planVersion, n.balance, n.outcomes, n.lastTrial].join(':'))
    .sort()
    .join('|')
}
function current(item, notes, tasks, explicit = false) {
  if (item.choiceStamp != null && item.choiceStamp !== choiceStamp(notes)) return false
  if (item.sources?.some(({ id, version }) => tasks.get(id) !== version)) return false
  if (item.invalidated) return false
  if (
    item.nextQuery &&
    !item.refs?.length &&
    [...notes.values()].some((n) => n.focused && n.balance >= 0)
  )
    return false
  const eligible = (ref, direct) => {
    const m = notes.get(ref.id)
    return (
      m &&
      m.revision === ref.revision &&
      (ref.planVersion ?? 1) === m.planVersion &&
      (m.kind !== 'goal' || m.stage === 'open') &&
      ((direct && explicit && ref.reason === '主动查询') || m.balance >= 0)
    )
  }
  return (
    (item.refs || []).every((r) => eligible(r, true)) &&
    (item.evidence || []).every((r) => eligible(r, false))
  )
}
// Propagate provenance, not the old text or extra voting controls.
function inherit(item, source) {
  if (source.choiceStamp != null) item.choiceStamp = source.choiceStamp
  const refs = [...(source.evidence || []), ...(source.refs || [])]
  if (refs.length) {
    const keys = new Map((item.evidence || []).map((r) => [r.id, r]))
    for (const ref of refs)
      if (!keys.has(ref.id) || ref.reason !== '主动查询') keys.set(ref.id, ref)
    item.evidence = [...keys.values()]
  }
  const tasks = [...(source.sources || [])]
  if (source.kind === 'task') tasks.push({ id: source.id, version: source.version })
  if (tasks.length)
    item.sources = [...new Map([...(item.sources || []), ...tasks].map((t) => [t.id, t])).values()]
}
export class Conductor {
  constructor({
    journal,
    run,
    notify = () => {},
    mode = 'local',
    offlineTools = run === local,
    worker,
    tool,
    interval = 0,
    pace = 0,
    retrieve,
    modelLocal = false,
    onResume = () => {},
    autonomous = () => false,
    agreements = false,
    listen,
    select,
    onFloor = () => {},
  }) {
    if (!['cloud', 'local'].includes(mode)) throw new TypeError('Invalid channel')
    this.board = new WorkBoard(worker, tool)
    this.pace = pace
    this.interval = interval
    this.retrieve = retrieve
    this.modelLocal = modelLocal
    this.onResume = onResume
    this.autonomous = autonomous
    this.agreements = agreements
    this.listen = listen
    this.select = select
    this.onFloor = onFloor
    this.log = journal
    this.run = run
    this.offlineTools = offlineTools
    this.notify = notify
    this.live = new Map()
    this.mode = mode
    this.id = this.log.list(mode)[0]?.id || this.log.create(mode)
    this.items = this.log.load(this.id)
  }
  open(id) {
    return this.switch(this.mode, id)
  }
  // A transcript is append-only, and a saved source can never be rebound or removed.
  // Count earlier promoted chat lines to identify outputs admitted BEFORE a promotion.
  // This also works for old payloads without receipts, after a restart and for equal timestamps.
  sourceScope(memories) {
    const sealed = new Set(memories.filter((n) => n.sourceItem).map((n) => n.sourceItem))
    const blocked = new Set(),
      counts = new Map()
    let count = 0
    if (sealed.size)
      for (const m of this.items) {
        if (m.kind === 'user') {
          if (!m.task && sealed.has(m.id)) count++
          continue
        }
        if (count) counts.set(m.id, count)
        if (m.frame && m.frame.origins.some((id) => sealed.has(id))) blocked.add(m.id)
        if (
          sealed.has(m.source) ||
          ((this.mode === 'cloud' || this.modelLocal) && !m.standalone && (m.basis ?? 0) < count)
        )
          blocked.add(m.id)
      }
    return { sealed, blocked, counts }
  }
  taskVersions(blocked) {
    return new Map(
      this.items
        .filter((i) => i.kind === 'task' && i.status === 'done' && !blocked?.has(i.id))
        .map((t) => [t.id, t.version]),
    )
  }
  snapshot() {
    return {
      mode: this.mode,
      thread: this.id,
      profile: this.log.profile(),
      memories: this.log.memories(this.mode),
      threads: this.log.list(this.mode),
      archives: this.log.list(this.mode, true),
      items: this.items,
    }
  }
  emit() {
    this.notify({ type: 'snapshot', ...this.snapshot() })
  }
  save(m) {
    this.log.save(m)
    this.notify({ type: 'item', item: { ...m } })
  }
  switch(mode, id) {
    if (
      !['local', 'cloud'].includes(mode) ||
      (id != null && !this.log.list(mode).some((t) => t.id === id))
    )
      return false
    this.pauseAll()
    const target = id ?? this.log.create(mode)
    const items = this.log.load(target)
    this.mode = mode
    this.id = target
    this.items = items
    this.emit()
    return true
  }
  pauseAll() {
    this.withdraw()
    this.board.close()
    for (const id of [...this.live.keys()]) this.stop(id, 'paused')
  }
  stop(id, status = 'paused', expected) {
    const job = this.live.get(id)
    if (!job || (expected != null && expected !== job.item.version)) return false
    if (this.pending?.job === job) this.withdraw()
    this.live.delete(id)
    clearTimeout(job.timer)
    clearTimeout(job.flush)
    job.output?.discard()
    job.abort.abort()
    if (job.item.frame && status !== 'superseded') this.board.close()
    const m = job.item
    m.status = status
    m.phase = m.invalidated
      ? '依据已变化，继续时重新生成'
      : status === 'superseded'
        ? '已接收新要求'
        : '已暂停'
    this.save(m)
    return true
  }
  archive(id, epoch, archived) {
    const active = archived && id === this.id
    const paused = active
      ? [...this.live.values()].map(({ item }) => ({
          ...item,
          status: 'paused',
          phase: '归档时已暂停',
        }))
      : []
    const result = this.log.archive(this.mode, id, epoch, archived, paused, active)
    if (!result) return false
    if (active) {
      this.withdraw()
      const jobs = [...this.live.values()]
      this.live.clear()
      this.board.close()
      for (const job of jobs) {
        clearTimeout(job.timer)
        clearTimeout(job.flush)
        job.output?.discard()
        job.abort.abort()
      }
      // A fresh thread prevents an accidental send to an unrelated conversation.
      this.id = result
      this.items = []
    } else this.memoryUpdate()
    this.emit()
    return true
  }
  memoryUpdate() {
    const memories = this.log.memories(this.mode)
    const notes = new Map(
      memories.filter((m) => inScope(m, this.mode, this.autonomous())).map((m) => [m.id, m]),
    )
    const { blocked, sealed } = this.sourceScope(memories)
    // Sealing the incoming words withdraws permission to run them asynchronously.
    if (this.pending && sealed.has(this.pending.msg.id)) {
      const job = this.pending.job
      this.withdraw()
      if (job) this.stop(job.item.id)
    }
    const tasks = this.taskVersions(blocked)
    for (const { item } of [...this.live.values()]) {
      if (blocked.has(item.id) || !current(item, notes, tasks, true)) {
        item.invalidated = true
        const waiting = this.pending?.job?.item === item ? this.pending.msg : null
        this.stop(item.id, 'paused')
        if (waiting) this.send(waiting.text, false, false, waiting)
      }
    }
    this.notify({ type: 'memories', thread: this.id, memories })
  }
  editMemory(op) {
    if (!this.log.changeMemory(this.mode, op, this.id)) return false
    this.memoryUpdate()
    if (op.sourceItem && !op.id) this.emit()
    return true
  }
  rate(itemId, id, value) {
    const item = this.items.find((i) => i.id === itemId)
    if (!this.log.rate(this.mode, item, id, value)) return false
    this.notify({ type: 'item', item: { ...item } })
    this.memoryUpdate()
    return true
  }
  outcome(itemId, id, value) {
    const item = this.items.find((i) => i.id === itemId)
    if (!this.log.record(this.mode, item, id, value)) return false
    this.notify({ type: 'item', item: { ...item } })
    this.memoryUpdate()
    return true
  }
  full(except) {
    return (
      [...this.live.values()].filter((j) => j.item.kind === 'task' && j.item.id !== except)
        .length >= 2
    )
  }
  withdraw() {
    const p = this.pending
    if (!p) return
    this.pending = null
    p.ctrl.abort()
    clearTimeout(p.timer)
    this.onFloor('cancel')
  }
  // An incoming turn is journaled before inference. Only the old public outlet freezes;
  // independent tasks, the judge and the user input queue are not blocked by it.
  arbitrate(msg, job) {
    const info = this.log.append(
      msg,
      null,
      this.items[0]?.text.slice(0, 40) || msg.text.slice(0, 40),
    )
    this.items.push(msg)
    this.notify({ type: 'append', thread: this.id, threadInfo: info, items: [{ ...msg }] })
    const p = (this.pending = { msg, job, ctrl: new AbortController() })
    if (job) job.output.hold()
    this.onFloor('hold')
    p.settle = (choice) => {
      if (this.pending !== p) return
      this.pending = null
      clearTimeout(p.timer)
      p.ctrl.abort()
      if (choice === 'ack') {
        msg.listener = true
        msg.act = 'ack'
        this.save(msg)
        this.onFloor('ack')
        job?.output.release()
        job?.complete?.()
      } else {
        this.onFloor('cancel')
        this.send(msg.text, false, false, msg)
      }
    }
    p.timer = setTimeout(() => p.settle('turn'), 6000)
    Promise.resolve()
      .then(() =>
        this.listen(msg.text, {
          signal: p.ctrl.signal,
          // Do not pass earlier speech to this small judge: it conflated the
          // ongoing sentence with the interruption. The speaker sees the history.
        }),
      )
      .then(p.settle, () => p.settle('turn'))
    return true
  }
  respond(id) {
    const msg = this.items.findLast((x) => x.kind === 'user' && !x.task)
    if (
      !msg ||
      msg.id !== id ||
      !msg.listener ||
      this.pending ||
      this.log.memories(this.mode).some((n) => n.sourceItem === id)
    )
      return false
    delete msg.listener
    msg.act = 'turn'
    this.onFloor('cancel')
    const ok = this.send(msg.text, false, false, msg)
    if (ok) this.save(msg)
    return ok
  }
  send(text, task = false, playback = false, admitted = null) {
    if (typeof text !== 'string' || text.length > 16000 || !text.trim() || (task && this.full()))
      return false
    text = text.trim()
    const auto = this.autonomous()
    const action = task ? 'delegate' : perceive(text)
    if (!task && this.pending) {
      if (action === 'stop') this.withdraw()
      else this.pending.settle('turn')
    }
    const fg = [...this.live.values()].find((j) => j.item.kind === 'reply')
    const act = !auto || task || action === 'stop' ? action : 'turn'
    const msg = admitted || {
      id: randomUUID(),
      thread: this.id,
      kind: 'user',
      at: Date.now(),
      text,
      task,
      act,
    }
    if (auto && !task && !admitted && act !== 'stop' && (fg || playback) && this.listen)
      return this.arbitrate(msg, fg)
    const last = this.items.findLast((i) => i.kind === 'reply')
    if (!task && act === 'stop') {
      if (fg) this.stop(fg.item.id)
      return true
    }
    if (
      !task &&
      !fg &&
      !admitted &&
      !auto &&
      act === 'ack' &&
      /^(?:继续|接着说|请继续)[。!！]*$/.test(text) &&
      last?.status === 'paused'
    )
      return this.resume(last.id)
    if (!task && act === 'ack' && (fg || playback)) {
      msg.listener = true
      const threadInfo = this.log.append(msg, null, this.items[0].text.slice(0, 40))
      this.items.push(msg)
      this.notify({ type: 'append', thread: this.id, threadInfo, items: [msg] })
      return true
    }
    const item = {
      id: randomUUID(),
      thread: this.id,
      at: Date.now(),
      kind: task ? 'task' : 'reply',
      source: msg.id,
      request: text,
      text: '',
      version: 1,
      status: 'running',
      phase: task ? '正在整理要求' : '正在思考',
    }
    if (!task) {
      const sealed =
        last?.frame &&
        this.log.memories(this.mode).some((n) => last.frame.origins.includes(n.sourceItem))
      const prior = sealed || declinesRecall(text) ? null : last?.frame
      const frame = reduceFrame(text, msg.id, prior)
      if (frame) {
        frame.origins = [...(frame.id === prior?.id ? prior.origins : []), msg.id]
        item.frame = frame
        msg.plan = frame.id
      }
    }
    const title = (this.items[0]?.text || text).replace(/\s+/g, ' ').slice(0, 40)
    const threadInfo = this.log.append(msg, item, title)
    if (fg && !task) this.stop(fg.item.id, 'superseded')
    if (!task) this.board.retain(item.frame)
    if (!admitted) this.items.push(msg)
    this.items.push(item)
    this.start(item, true)
    this.notify({
      type: 'append',
      thread: this.id,
      threadInfo,
      items: admitted ? [{ ...item }] : [msg, { ...item }],
    })
    return true
  }
  resume(id, correction = '', expected) {
    const m = this.items.find((t) => t.id === id)
    if (
      !m ||
      m.kind === 'user' ||
      typeof correction !== 'string' ||
      correction.length > 4000 ||
      (expected != null && expected !== m.version)
    )
      return false
    // A note is data, not permission to replay the original request or execute the edited text.
    if (
      this.log
        .memories(this.mode)
        .some(
          (n) =>
            n.sourceItem && (n.sourceItem === m.source || m.frame?.origins.includes(n.sourceItem)),
        )
    )
      return false
    correction = correction.trim()
    if (m.kind === 'reply') {
      if (
        correction ||
        this.items.findLast((x) => x.kind === 'reply') !== m ||
        !['error', 'paused'].includes(m.status)
      )
        return false
    } else {
      if (this.full(id)) return false
      if (correction) {
        const next = m.request + '\n补充或更正（以此为准）：' + correction
        if (next.length > 32000) return false
        this.stop(id, 'superseded')
        m.original ??= m.request
        m.corrections = [...(m.corrections || []), correction]
        m.request = next
        m.version++
        m.text = ''
        for (const { item } of [...this.live.values()])
          if (item.sources?.some((s) => s.id === m.id)) {
            item.invalidated = true
            const waiting = this.pending?.job?.item === item ? this.pending.msg : null
            this.stop(item.id)
            if (waiting) this.send(waiting.text, false, false, waiting)
          }
      } else if (!['error', 'paused'].includes(m.status)) return false
    }
    this.start(m)
    return true
  }
  start(m, appending = false) {
    const autonomous = this.autonomous()
    const idx = this.items.lastIndexOf(m),
      task = m.kind === 'task'
    const prompt = m.request || this.items[idx - 1].text
    const standalone = declinesRecall(prompt)
    const all = this.log.memories(this.mode)
    const { sealed: promoted, blocked, counts } = this.sourceScope(all)
    const entries = all.filter((n) => inScope(n, this.mode, autonomous))
    const notes = new Map(entries.map((n) => [n.id, n]))
    const tasks = this.taskVersions(blocked)
    if (m.frame && blocked.has(m.id)) {
      delete m.frame
      delete m.work
    }
    if (!appending && (blocked.has(m.id) || !current(m, notes, tasks, true))) m.text = ''
    if (counts.has(m.id)) m.basis = counts.get(m.id)
    if (standalone) m.standalone = true
    if (!m.text) {
      delete m.choiceStamp
      delete m.evidence
      delete m.sources
      delete m.spoken
      delete m.audioPending
      delete m.actor
      delete m.limited
    }
    delete m.selectionMiss
    delete m.checkedDate
    if (!appending && !task) this.onResume(m.id)
    delete m.invalidated
    const history = []
    const activePlan = this.items.findLast((t) => t.frame)?.id
    const rewind =
      !autonomous &&
      !task &&
      !standalone &&
      /^(?:你)?(?:刚才|刚刚|刚才你|之前)?(?:说到哪[里儿]?了?|说了什么|上句说了什么|刚说到哪里了)[？?。]*$/.test(
        prompt,
      )
    let recent,
      previousReply,
      historySize = 0
    // Explicit opt-out is a fresh request, including tool inputs, not just an empty recall list.
    const isolated = task && (autonomous || (this.modelLocal && this.mode === 'local'))
    for (let i = idx - 1; !standalone && !isolated && (autonomous || !m.frame) && i >= 0; i--) {
      const t = this.items[i]
      if (t.kind === 'task') {
        recent ??= blocked.has(t.id) ? { status: 'withheld' } : t
        continue
      }
      if (t.kind === 'reply') previousReply ??= t
      if (
        (!autonomous && (t.listener || t.plan || (t.frame && t.id !== activePlan))) ||
        (!autonomous && t.status === 'superseded') ||
        promoted.has(t.id) ||
        blocked.has(t.id) ||
        t.id === m.source ||
        t.task ||
        !t.text ||
        (t.kind === 'reply' && !current(t, notes, tasks))
      )
        continue
      historySize += t.text.length
      if ((this.mode === 'cloud' || this.modelLocal) && historySize <= 44000 && t.kind === 'reply')
        inherit(m, t)
      if (t.kind === 'user' || t.kind === 'reply')
        history.push({ kind: t.kind, at: t.at, text: t.text, status: t.status })
    }
    history.reverse()
    const correction =
      !task && (previousReply?.status === 'superseded' || !!previousReply?.invalidated)
    if (this.modelLocal && this.mode === 'local' && m.text) inherit(m, { refs: m.refs })
    const continuation = this.mode === 'cloud' && !!m.text
    if (continuation) {
      // The retained prefix is an input, including references displaced by a new ranking.
      inherit(m, { refs: m.refs })
      history.push(
        { kind: 'user', text: prompt.slice(-32000), at: m.at },
        { kind: 'reply', text: m.text.slice(-11000), at: m.at },
      )
    }
    const offline = this.mode === 'local' && this.offlineTools
    m.nextQuery = !autonomous && !(offline && task) && asksNext(prompt)
    const usesNotes = !autonomous && (!offline || (!task && (m.nextQuery || lookupKind(prompt))))
    const deciding = !autonomous && !standalone && !task && asksChoice(prompt)
    if (deciding) m.choiceStamp = choiceStamp(notes)
    const notesQuery = autonomous
      ? !standalone
      : !standalone &&
        !m.frame &&
        (!offline || (this.modelLocal && !toolOnly(m.original || prompt, task))) &&
        !lookupKind(prompt) &&
        !m.nextQuery &&
        !deciding
    const recall = deciding
      ? choose(entries)
      : !m.frame && usesNotes
        ? recallFor(prompt, entries)
        : []
    if (this.agreements && autonomous && this.mode === 'cloud' && !standalone && !task) {
      // Never fetch by similarity. Project only the authorized fact, not cues or feedback.
      for (const n of entries) {
        if (n.kind !== 'fact' || n.pinnedThread !== this.id || n.balance < 0 ||
            (n.sourceItem && n.sourceThread !== this.id)) continue
        const { id, revision, planVersion, kind, text } = n
        recall.push({ id, revision, planVersion, kind, text, reason: '本对话固定约定' })
      }
    }
    m.refs = recall.map(({ id, revision, reason, planVersion }) => ({
      id,
      revision,
      reason,
      planVersion,
    }))
    const j = { item: m, abort: new AbortController() }
    this.live.set(m.id, j)
    const valid = () => this.live.get(m.id) === j
    const phase = (s) => {
      if (valid()) {
        m.phase = s
        this.save(m)
      }
    }
    const end = (status, label) => {
      if (!valid()) return
      if (this.pending?.job === j) {
        j.complete = () => end(status, label)
        return
      }
      j.output.finish()
      // The last token can arrive before a reference expires, and the final receipt after.
      if (!authorize()) return
      this.live.delete(m.id)
      clearTimeout(j.timer)
      clearTimeout(j.flush)
      m.status = status
      m.phase = label
      this.save(m)
    }
    m.status = 'running'
    if (!appending && m.frame) this.board.retain(m.frame)
    if (!appending) phase(task ? '正在整理要求' : '正在思考')
    j.timer = setTimeout(() => {
      if (valid()) {
        if (m.frame) this.board.close()
        j.output.discard()
        end('error', '等待超时，请重试')
        j.abort.abort()
      }
    }, 150000)
    let last = Date.now()
    const authorize = () => {
      if (!valid()) return false
      if (
        [...(m.refs || []), ...(m.evidence || [])].some((r) => {
          const n = notes.get(r.id)
          return n?.validUntil && n.validUntil <= Date.now()
        })
      ) {
        this.memoryUpdate()
        return false
      }
      return true
    }
    const commit = (s) => {
      if (!authorize()) return
      m.text += s
      m.phase = m.kind === 'task' ? '正在整理结果' : '正在回复'
      if (this.interval) {
        this.log.save(m)
        this.notify({ type: 'item', item: { ...m } })
      } else if (!j.flush)
        j.flush = setTimeout(() => {
          j.flush = undefined
          if (!valid()) return
          if (Date.now() - last > 650) {
            this.log.save(m)
            last = Date.now()
          }
          this.notify({ type: 'item', item: { ...m } })
        }, 30)
    }
    j.output = outlet({ commit, interval: this.interval })
    const delta = j.output.write
    const taskResult = () => {
      if (!valid() || recent?.status !== 'done' || tasks.get(recent.id) !== recent.version)
        return null
      const memories = this.log.memories(this.mode)
      const fresh = new Map(
        memories.filter((n) => inScope(n, this.mode, autonomous)).map((n) => [n.id, n]),
      )
      const liveTasks = this.taskVersions(this.sourceScope(memories).blocked)
      if (liveTasks.get(recent.id) !== recent.version || !current(recent, fresh, liveTasks))
        return null
      inherit(m, recent)
      return recent.text.slice(0, 8000)
    }
    const input = {
      mode: this.mode,
      autonomous,
      history,
      profile: this.log.profile(),
      task,
      recall,
      correction,
      continuation,
      text: continuation ? '继续' : prompt,
      partial: m.text,
      original: m.original,
      corrections: m.corrections?.slice(),
      nextQuery: m.nextQuery,
      get taskResult() {
        return taskResult()
      },
      signal: j.abort.signal,
      authorize,
      phase,
      delta,
      markModel: (kind) => {
        if (valid()) m.actor = kind
      },
      markLimit: () => {
        if (valid()) m.limited = true
      },
    }
    Promise.resolve()
      .then(async () => {
        if (!valid()) return null
        if (m.frame && !autonomous) return this.board.express(m, input, this.pace)
        // Scheduling annotations are advisory and never replace the user's full text.
        if (m.frame && autonomous) {
          const version = m.frame.version
          this.board
            .project(m)
            .then((checks) => {
              if (
                this.id !== m.thread ||
                !this.items.includes(m) ||
                m.frame?.version !== version ||
                j.abort.signal.aborted ||
                !checks.day?.date ||
                !['running', 'done'].includes(m.status)
              )
                return
              m.checkedDate = checks.day.date
              this.save(m)
            })
            .catch(() => {})
        }
        if (rewind) {
          const available =
            previousReply?.text &&
            !blocked.has(previousReply.id) &&
            current(previousReply, notes, tasks)
          if (available) inherit(m, previousReply)
          const line = available
            ? '上一段已发出的文字是：「' + previousReply.text.slice(-520) + '」'
            : '没有可以接续的已发文字。'
          delta(line.slice(m.text.length))
          return null
        }
        if (deciding) {
          const line = advise(recall[0])
          if (line.startsWith(m.text)) delta(line.slice(m.text.length))
          return null
        }
        const select = autonomous ? this.select : this.retrieve
        if (notesQuery && select && entries.length) {
          let candidates = []
          try {
            const pool = autonomous
              ? entries.filter((n) => n.balance >= 0 && n.stage === 'open')
              : entries
            if (autonomous && pool.length) phase('本机模型正在选择相关记忆')
            candidates = pool.length
              ? await select(prompt, pool, {
                  signal: j.abort.signal,
                  now: Date.now(),
                  onFailure: () => {
                    if (valid() && autonomous) m.selectionMiss = true
                  },
                })
              : []
          } catch {
            if (valid() && autonomous) m.selectionMiss = true
          }
          if (!valid()) return null
          const fresh = this.log
            .memories(this.mode, true)
            .filter((n) => inScope(n, this.mode, autonomous))
          if (
            autonomous &&
            choiceStamp(notes) !== choiceStamp(new Map(fresh.map((n) => [n.id, n])))
          ) {
            candidates = []
            m.selectionMiss = true
          }
          input.recall = candidates
            .filter((r) =>
              fresh.some(
                (n) =>
                  n.id === r.id &&
                  n.balance >= 0 &&
                  n.revision === r.revision &&
                  n.planVersion === r.planVersion &&
                  n.stage === 'open',
              ),
            )
            .slice(0, 3)
          if (autonomous) {
            input.recall = input.recall
              .map((x) => fresh.find((n) => n.id === x.id))
              .map((n) => ({ ...n, reason: '本机模型选取' }))
            if (input.recall.some((n) => n.kind === 'goal'))
              m.choiceStamp = choiceStamp(new Map(fresh.map((n) => [n.id, n])))
          }
          m.refs = input.recall.map(({ id, revision, reason, planVersion }) => ({
            id,
            revision,
            reason,
            planVersion,
          }))
        }
        if (!authorize()) return null
        return this.run(input)
      })
      .then((usage) => {
        if (!valid()) return
        if (this.pending?.job === j) {
          j.complete = () => {
            if (valid()) {
              j.output.finish()
              end(
                m.text.trim() ? 'done' : 'error',
                m.text.trim()
                  ? m.limited
                    ? '已到本机字数上限'
                    : '已完成'
                  : '没有收到文本，请重试',
              )
            }
          }
        } else j.output.finish()
        if (usage) {
          const old = m.usage || {}
          m.usage = Object.fromEntries(
            ['hit', 'miss', 'output'].map((k) => [k, (old[k] || 0) + (usage[k] || 0)]),
          )
        }
        if (this.pending?.job === j) return
        end(
          m.text.trim() ? 'done' : 'error',
          m.text.trim() ? (m.limited ? '已到本机字数上限' : '已完成') : '没有收到文本，请重试',
        )
      })
      .catch((err) => end('error', err?.publicMessage || '请求失败，请检查网络与模型设置'))
  }
}
