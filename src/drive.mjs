import { cleanQuery } from './mind.mjs'
export function asksChoice(text) {
  return /^(?:我|我们)?(?:现在|今天|接下来)?(?:该|应该|要|适合|建议|推荐)?(?:先做什么|先做哪件事|先做哪个|先推进哪个目标|先做哪个目标|优先做什么|优先做哪个目标|从哪里开始|从哪开始|选个目标|选一个目标|推荐一个目标)$/.test(
    cleanQuery(text),
  )
}
// No latent diagnosis. A bounded estimate of recent progress under explicit invitations only.
export function momentum(note, now = Date.now()) {
  const events = (note.outcomes || '').match(/-?1/g)?.map(Number) || []
  const decay = Math.pow(2, -Math.max(0, now - (note.lastTrial || now)) / (7 * 86400000))
  const weighted = events.reduce((n, v, i) => n + v * 0.65 ** i, 0)
  return {
    last: events[0] || 0,
    count: events.length,
    score: (weighted * decay) / (2 + events.reduce((n, _, i) => n + 0.65 ** i, 0)),
    recent: decay >= 0.5,
  }
}
export function choose(entries, now = Date.now()) {
  const list = entries.filter(
    (m) =>
      m.kind === 'goal' && m.active && !m.sourceArchived && m.stage === 'open' && m.balance >= 0,
  )
  const candidates = list.map((m) => {
    const motion = momentum(m, now)
    return {
      ...m,
      motion,
      rank:
        (m.focused ? 3 : 0) +
        motion.score +
        (m.nextStep ? 0.05 : 0) +
        (m.balance / (m.votes + 2)) * 0.1,
    }
  })
  candidates.sort((a, b) => b.rank - a.rank || b.updated - a.updated || a.id.localeCompare(b.id))
  const best = candidates[0]
  if (!best) return []
  const reason = best.focused
    ? '当前目标'
    : best.motion.score > 0.01
      ? '近期有推进'
      : candidates.some((x) => x.motion.score < -0.01)
        ? '避开近期受阻的选项'
        : best.nextStep
          ? '已有下一步'
          : '可继续的目标'
  return [{ ...best, reason }]
}
export function advise(note) {
  if (!note) return '没有可推荐的进行中目标。你想先做什么？'
  const blocked = note.motion.recent && note.motion.last === -1
  const next = note.nextStep ? '「' + note.nextStep + '」' : '第一步'
  return (
    '建议先看「' +
    note.text +
    '」。' +
    (blocked
      ? '上次你标了卡住。先找出' + next + '还缺什么，不急着重做。'
      : note.nextStep
        ? '可以从' + next + '开始。'
        : '先定一个能马上尝试的小步骤。')
  )
}
