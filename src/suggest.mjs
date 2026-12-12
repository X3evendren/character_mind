import { Worker } from 'node:worker_threads'
// The encoder proposes one row; a generative model must explicitly accept it.
export function createRecall(createEdge, rank = shortlist) {
  return async function recall(text, entries, { signal, onFailure } = {}) {
    if (signal?.aborted || !entries.length) return []
    const timeout = AbortSignal.timeout(15000),
      cancel = signal ? AbortSignal.any([signal, timeout]) : timeout
    let judge
    try {
      const [row] = await rank(
        text,
        entries.map((r) => ({ ...r })),
        { signal: cancel },
      )
      cancel.throwIfAborted()
      if (!row) return []
      const ref = [
        row.text,
        row.cues,
        row.focused ? '当前目标' : row.kind === 'goal' ? '目标' : '',
        row.nextStep,
      ]
        .filter(Boolean)
        .join('。')
      let output = ''
      judge = createEdge({ threads: 2 })
      const raw = await judge.run({
        signal: cancel,
        system: '你是信息检索助手。',
        text: '问题：' + text + '\n资料：' + ref + '\n可以从资料中找到答案吗？只回答能或不能。',
        delta: (x) => (output += x),
        finished: () => output.length > 3,
      })
      cancel.throwIfAborted()
      if (/^不能[。.]?$/.test(raw)) return []
      if (!/^能[。.]?$/.test(raw)) throw Error('invalid')
      return [{ ...row, reason: '本机模型选取' }]
    } catch {
      if (!signal?.aborted) onFailure?.()
      return []
    } finally {
      judge?.close()
    }
  }
}
// Means of the top cosine for incorrect vs correct proposals, on dev only.
// See test/guard.test.mjs for the reproducible estimate. Not probabilities.
export const centers = Object.freeze([0.45978674351845805, 0.6850323733652106])
export async function shortlist(query, rows, options) {
  const [best] = await scored(query, rows, options)
  if (!best) return []
  const [no, yes] = centers
  return Math.abs(best.score - yes) < Math.abs(best.score - no) ? [best.row] : []
}
export async function propose(query, rows, options) {
  return (await scored(query, rows, options)).map((x) => x.row)
}
let worker,
  idle,
  serial = 0
const queue = new Map()
function open() {
  if (worker) return worker
  const url = import.meta.url
  const where =
    url.endsWith('/core.mjs') && !url.endsWith('/desktop/core.mjs')
      ? './retrieval/'
      : '../retrieval/'
  const w = (worker = new Worker(new URL(where + 'worker.mjs', url), { execArgv: [] }))
  w.on('message', ({ id, scores }) => {
    if (w === worker) queue.get(id)?.(scores)
  })
  function close() {
    if (w !== worker) return
    worker = null
    clearTimeout(idle)
    for (const done of queue.values()) done(null)
    void w.terminate()
  }
  w.once('exit', close)
  w.once('error', close)
  return w
}
export function scored(query, rows, { signal } = {}) {
  signal?.throwIfAborted()
  if (!rows.length) return Promise.resolve([])
  return new Promise((resolve, reject) => {
    const w = open(),
      id = ++serial,
      flag = new Int32Array(new SharedArrayBuffer(4))
    function abort() {
      Atomics.store(flag, 0, 1)
      done(null)
    }
    function done(scores) {
      if (!queue.delete(id)) return
      signal?.removeEventListener('abort', abort)
      if (!queue.size && w === worker) {
        w.unref()
        idle = setTimeout(() => {
          if (worker === w) {
            worker = null
            void w.terminate()
          }
        }, 60000).unref()
      }
      if (signal?.aborted) return reject(signal.reason)
      if (scores?.length !== rows.length || !scores.every(Number.isFinite))
        return reject(Error('encoder'))
      const ranked = rows
        .map((row, i) => ({ row, score: scores[i] }))
        .sort((a, b) => b.score - a.score)
      resolve(ranked)
    }
    clearTimeout(idle)
    w.ref()
    queue.set(id, done)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      w.postMessage({
        id,
        query,
        flag,
        texts: rows.map((r) =>
          [r.text, r.cues, r.focused ? '当前目标' : '', r.nextStep].filter(Boolean).join('。'),
        ),
      })
    } catch {
      done(null)
    }
  })
}
