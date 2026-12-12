// Main-process adapter. Only semantic inference enters the isolated CPU worker.
import { Worker } from 'node:worker_threads'
import { setImmediate as tick } from 'node:timers/promises'
import {
  asksNext,
  cleanQuery,
  declinesRecall,
  focusBoost,
  lookupKind,
  recallFor,
} from '../src/mind.mjs'

const limit = 128
let worker,
  idle,
  sequence = 0
const pending = new Map()

function getWorker() {
  if (worker) return worker
  // Supports source import, esbuild's desktop/core.mjs and resources/app/core.mjs.
  const url = import.meta.url
  const path = url.endsWith('/desktop/core.mjs')
    ? '../retrieval/worker.mjs'
    : url.endsWith('/core.mjs')
      ? './retrieval/worker.mjs'
      : './worker.mjs'
  const w = new Worker(new URL(path, url), { execArgv: [] })
  w.on('message', ({ id, scores }) => {
    if (w !== worker) return
    pending.get(id)?.(scores)
  })
  function stop() {
    if (w !== worker) return
    worker = null
    clearTimeout(idle)
    for (const done of pending.values()) done(null)
    void w.terminate()
  }
  w.once('error', stop)
  w.once('exit', stop)
  worker = w
  return w
}

function similarity(query, texts, signal) {
  return new Promise((resolve, reject) => {
    let w
    try {
      w = getWorker()
    } catch {
      resolve(null)
      return
    }
    const id = ++sequence
    const flag = new Int32Array(new SharedArrayBuffer(4))
    function abort() {
      Atomics.store(flag, 0, 1)
      done(null)
    }
    function done(scores) {
      signal?.removeEventListener('abort', abort)
      pending.delete(id)
      if (!pending.size && w === worker) {
        w.unref()
        idle = setTimeout(() => {
          worker = null
          void w.terminate()
        }, 60000).unref()
      }
      if (signal?.aborted) reject(signal.reason)
      else resolve(scores)
    }
    clearTimeout(idle)
    w.ref()
    pending.set(id, done)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      w.postMessage({ query, texts, id, flag })
    } catch {
      done(null)
    }
  })
}

function result(hits, route, candidates = hits) {
  return { hits, route, candidates: candidates.map((h) => h.id) }
}

// Diagnostic form exposes eligible pre-abstention IDs only to local tests, not the prompt.
export async function diagnose(text, entries, { signal, now = Date.now() } = {}) {
  signal?.throwIfAborted()
  if (!entries.length || declinesRecall(text)) return result([], 'skip')
  const allowed = entries
    .filter(
      (m) =>
        m.active &&
        !m.sourceArchived &&
        !m.archived &&
        (m.kind !== 'goal' || !m.stage || m.stage === 'open'),
    )
    .map((m) => ({ ...m }))
  const review = lookupKind(text)
  const next = asksNext(text)
  const matches = [],
    cueHits = []
  // Merge chunk top-k's, preserving stable input order for tied scores.
  for (let i = 0; i < allowed.length; i += limit) {
    if (i) await tick(undefined, { signal })
    const chunk = allowed.slice(i, i + limit)
    matches.push(...recallFor(text, chunk, now))
    if (!review && !next)
      cueHits.push(
        ...recallFor(
          text,
          chunk.filter((m) => m.cues),
          now,
        ),
      )
  }
  const lexical = matches.sort((a, b) => b.score - a.score).slice(0, review ? 6 : 3)
  if (review || next || !allowed.length) return result(lexical, 'policy')
  const eligible = allowed.filter((m) => !(m.balance < 0))
  const cues = cueHits.sort((a, b) => b.score - a.score).slice(0, 3)
  if (cues.length) return result(cues, 'cue')
  const rows = eligible.filter((m) => !m.cues)
  const q = cleanQuery(text).normalize('NFKC').toLowerCase().trim()
  if (
    !rows.length ||
    rows.length > limit ||
    q.length > 96 ||
    !/\p{Script=Han}/u.test(q) ||
    q.length < 2 ||
    !/[^\s\p{P}]/u.test(q)
  )
    return result(lexical, 'lexical')
  const exact = lexical.filter((m) => m.text.normalize('NFKC').toLowerCase().includes(q))
  if (exact.length) return result(exact, 'literal')
  // Common conversation fillers excluded by mind.mjs must not create new associations.
  if (
    /^(?:我的|我们|你们|这个|那个|什么|怎么|一下|还是|现在|之前|需要|希望|喜欢|最近|可以|知道|今天|记得|目标|继续|计划|已经|完成)+$/.test(
      q,
    )
  )
    return result([], 'skip')
  const scores = await similarity(
    q,
    rows.map((m) => m.text),
    signal,
  )
  signal?.throwIfAborted()
  if (!scores || !scores.every(Number.isFinite)) return result([], 'unavailable')
  const ranked = rows
    .map((m, i) => {
      const match = lexical.find((h) => h.id === m.id)
      const learned = (m.balance || 0) / ((m.votes || 0) + 2)
      // A slight prior breaks close ties but never satisfies the evidence gate.
      const score = scores[i] + (match ? 0.02 : 0) + 0.02 * learned + 0.01 * focusBoost(m, now)
      return { id: m.id, m, score, cosine: scores[i], match }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
  const { m, score, cosine, match } = ranked[0]
  const gap = score - (ranked[1]?.score ?? 0)
  if (cosine < 0.55 || (cosine < 0.6 && (gap < 0.08 || ranked.length < 2)))
    return result([], 'abstain', ranked)
  const hit = {
    id: m.id,
    revision: m.revision,
    text: m.text,
    kind: m.kind,
    score,
    reason: match ? match.reason + ' · 语义相近' : '语义相近',
    planVersion: m.planVersion,
    ...(m.kind === 'goal' ? { nextStep: m.nextStep || '', focused: !!m.focused } : {}),
  }
  return result([hit], 'semantic', ranked)
}

export async function retrieve(text, entries, options) {
  return (await diagnose(text, entries, options)).hits
}
