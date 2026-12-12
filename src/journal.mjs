import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

// The database, never a running inference, owns the public transcript.
export class Journal {
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS bot_profile(id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, prompt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY, mode TEXT, title TEXT, updated INTEGER);
      CREATE TABLE IF NOT EXISTS items(seq INTEGER PRIMARY KEY,id TEXT UNIQUE,thread TEXT,payload TEXT);
      CREATE INDEX IF NOT EXISTS timeline ON items(thread,seq);
      CREATE INDEX IF NOT EXISTS recents ON threads(mode,updated DESC);
      CREATE TABLE IF NOT EXISTS memories(
        id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('local','cloud')),
        kind TEXT NOT NULL CHECK(kind IN ('fact','goal')), text TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1,
        created INTEGER NOT NULL, updated INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS memory_scope ON memories(mode,updated DESC);
      CREATE TABLE IF NOT EXISTS feedback(
        item TEXT NOT NULL, memory TEXT NOT NULL, revision INTEGER NOT NULL,
        value INTEGER NOT NULL CHECK(value IN (-1,0,1)), at INTEGER NOT NULL,
        PRIMARY KEY(item,memory,revision));
      CREATE INDEX IF NOT EXISTS memory_value ON feedback(memory,revision);
      CREATE TABLE IF NOT EXISTS trials(item TEXT NOT NULL, memory TEXT NOT NULL, revision INTEGER NOT NULL, thread TEXT NOT NULL, value INTEGER NOT NULL CHECK(value IN (-1,0,1)), at INTEGER NOT NULL, PRIMARY KEY(item,memory,revision));
      CREATE INDEX IF NOT EXISTS outcome_source ON trials(memory,revision,at);`)
    // Additive migration: historical entries and votes keep their revisions.
    this.transaction(() => {
      const cols = new Set(
        this.db
          .prepare('PRAGMA table_info(memories)')
          .all()
          .map((c) => c.name),
      )
      const additions = {
        sourceItem: 'TEXT',
        pinnedThread: 'TEXT',
        shareCloud: 'INTEGER NOT NULL DEFAULT 0 CHECK(shareCloud IN (0,1))',
        validUntil: 'INTEGER NOT NULL DEFAULT 0',
        cues: "TEXT NOT NULL DEFAULT ''",
        nextStep: "TEXT NOT NULL DEFAULT ''",
        stage: "TEXT NOT NULL DEFAULT 'open' CHECK(stage IN ('open','paused','done'))",
        focused: 'INTEGER NOT NULL DEFAULT 0 CHECK(focused IN (0,1))',
        focusedAt: 'INTEGER NOT NULL DEFAULT 0',
        planVersion: 'INTEGER NOT NULL DEFAULT 1',
      }
      for (const [name, spec] of Object.entries(additions))
        if (!cols.has(name)) this.db.exec('ALTER TABLE memories ADD COLUMN ' + name + ' ' + spec)
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_focus ON memories(mode) WHERE focused=1')
      const tcols = new Set(
        this.db
          .prepare('PRAGMA table_info(threads)')
          .all()
          .map((c) => c.name),
      )
      for (const name of ['archived', 'epoch'])
        if (!tcols.has(name))
          this.db.exec('ALTER TABLE threads ADD COLUMN ' + name + ' INTEGER NOT NULL DEFAULT 0')
      this.db.exec(
        'CREATE UNIQUE INDEX IF NOT EXISTS memory_origin ON memories(sourceItem) WHERE sourceItem IS NOT NULL; CREATE INDEX IF NOT EXISTS thread_scope ON threads(mode,archived,updated DESC)',
      )
    })
    this.put = this.db.prepare(
      'INSERT INTO items(id,thread,payload) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',
    )
    for (const row of this.db
      .prepare("SELECT payload FROM items WHERE json_extract(payload,'$.status')='running'")
      .all()) {
      this.save({ ...JSON.parse(row.payload), status: 'paused', phase: '上次退出时未完成' })
    }
  }
  profile() {
    return (
      this.db.prepare('SELECT name,prompt FROM bot_profile WHERE id=1').get() ?? {
        name: 'bot',
        prompt: '',
      }
    )
  }
  saveProfile(name, prompt) {
    if (
      typeof name !== 'string' ||
      typeof prompt !== 'string' ||
      name.length > 32 ||
      prompt.length > 4000 ||
      /[\x00-\x1f\x7f]/.test(name)
    )
      return false
    this.db
      .prepare(
        'INSERT INTO bot_profile VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,prompt=excluded.prompt',
      )
      .run(name.trim() || 'bot', prompt.trim())
    return true
  }
  create(mode) {
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO threads(id,mode,title,updated) VALUES(?,?,?,?)')
      .run(id, mode, '新对话', Date.now())
    return id
  }
  list(mode, archived = false) {
    return this.db
      .prepare(
        `SELECT t.*, coalesce(s.linked,0) AS linked FROM threads t LEFT JOIN
      (SELECT i.thread,count(*) AS linked FROM memories m JOIN items i ON i.id=m.sourceItem WHERE m.mode=? GROUP BY i.thread) s ON s.thread=t.id
      WHERE t.mode=? AND t.archived=? ORDER BY t.updated DESC,t.rowid DESC`,
      )
      .all(mode, mode, Number(archived))
  }
  origin(mode, id) {
    if (typeof id !== 'string') return false
    const row = this.db
      .prepare(
        `SELECT t.title,t.archived,json_extract(i.payload,'$.text') AS text,json_extract(i.payload,'$.at') AS at
      FROM memories m JOIN items i ON i.id=m.sourceItem JOIN threads t ON t.id=i.thread
      WHERE m.id=? AND m.mode=? AND t.mode=m.mode AND json_extract(i.payload,'$.kind')='user'`,
      )
      .get(id, mode)
    return row || false
  }
  preview(mode, id) {
    if (
      typeof id !== 'string' ||
      !this.db.prepare('SELECT 1 FROM threads WHERE mode=? AND archived=1 AND id=?').get(mode, id)
    )
      return false
    return this.load(id).map(({ kind, text, at }) => ({ kind, text, at }))
  }
  archive(mode, id, epoch, archived, paused = [], replace = false) {
    if (typeof id !== 'string' || !Number.isSafeInteger(epoch) || typeof archived !== 'boolean')
      return false
    return this.transaction(() => {
      const change = this.db
        .prepare(
          'UPDATE threads SET archived=?,epoch=epoch+1 WHERE mode=? AND id=? AND epoch=? AND archived<>?',
        )
        .run(Number(archived), mode, id, epoch, Number(archived))
      if (!change.changes) return false
      if (archived) {
        // Withdraw evidence from an archived exchange permanently, even if it is later restored.
        // Relevance stays attached to content; never revive a rejected note by archiving its review.
        for (const row of this.db
          .prepare(
            'SELECT payload FROM items WHERE id IN (SELECT item FROM trials WHERE thread=? AND value<>0)',
          )
          .all(id)) {
          const m = JSON.parse(row.payload)
          this.save({ ...m, refs: m.refs.map((ref) => ({ ...ref, outcome: 0 })) })
        }
        this.db.prepare('UPDATE trials SET value=0 WHERE thread=?').run(id)
        this.db.prepare('UPDATE memories SET pinnedThread=NULL,planVersion=planVersion+1 WHERE pinnedThread=? AND mode=?').run(id,mode)
        for (const m of paused) {
          if (m.thread !== id) throw Error('Thread mismatch')
          this.save(m)
        }
        this.db
          .prepare(
            `UPDATE memories SET active=0,shareCloud=0,focused=0,focusedAt=0,planVersion=planVersion+1
          WHERE mode=? AND sourceItem IN (SELECT id FROM items WHERE thread=?)`,
          )
          .run(mode, id)
        if (replace) return this.create(mode)
      }
      return true
    })
  }
  load(id) {
    return this.db
      .prepare('SELECT payload FROM items WHERE thread=? ORDER BY seq')
      .all(id)
      .map((x) => JSON.parse(x.payload))
  }
  save(m) {
    this.put.run(m.id, m.thread, JSON.stringify(m))
  }
  name(thread, title) {
    this.db
      .prepare('UPDATE threads SET title=?,updated=? WHERE id=?')
      .run(title, Date.now(), thread)
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  append(user, reply, title) {
    return this.transaction(() => {
      this.save(user)
      if (reply) this.save(reply)
      this.name(user.thread, title)
      return this.db
        .prepare(
          'SELECT t.*,(SELECT count(*) FROM memories m CROSS JOIN items i ON m.sourceItem=i.id WHERE m.sourceItem IS NOT NULL AND i.thread=t.id) AS linked FROM threads t WHERE t.id=?',
        )
        .get(user.thread)
    })
  }
  search(mode, query, archived = false) {
    if (typeof query !== 'string' || query.length > 120 || !query.trim()) return []
    return this.db
      .prepare(
        `SELECT t.id FROM threads t WHERE mode=? AND archived=? AND (instr(lower(title),lower(?))>0 OR EXISTS (
        SELECT 1 FROM items i WHERE i.thread=t.id AND instr(lower(json_extract(i.payload,'$.text')),lower(?))>0))
        ORDER BY updated DESC`,
      )
      .all(mode, Number(archived), query.trim(), query.trim())
      .map((r) => r.id)
  }
  memories(mode, activeOnly = false) {
    return this.db
      .prepare(
        `SELECT m.*,
       i.thread AS sourceThread, coalesce(sum(f.value),0) AS balance, count(nullif(f.value,0)) AS votes
       ,coalesce(t.archived,0) AS sourceArchived,
       (SELECT group_concat(value,'') FROM (SELECT value FROM trials WHERE memory=m.id AND revision=m.revision AND value<>0 ORDER BY at DESC,rowid DESC LIMIT 8)) AS outcomes,
       (SELECT max(at) FROM trials WHERE memory=m.id AND revision=m.revision AND value<>0) AS lastTrial
       FROM memories m LEFT JOIN feedback f ON f.memory=m.id AND f.revision=m.revision
       LEFT JOIN items i ON i.id=m.sourceItem LEFT JOIN threads t ON t.id=i.thread AND t.mode=m.mode
       WHERE m.mode=? AND (?=0 OR (m.active=1 AND (m.sourceItem IS NULL OR t.archived=0))) GROUP BY m.id ORDER BY m.updated DESC,m.rowid DESC`,
      )
      .all(mode, Number(activeOnly))
  }
  // Progress is not a vote. A focus change must not erase earlier negative feedback.
  moveGoal(mode, { id, revision, planVersion, action }, now) {
    if (!id || !Number.isSafeInteger(planVersion)) return false
    return this.transaction(() => {
      const row = this.db
        .prepare(
          "SELECT stage,focused FROM memories WHERE id=? AND mode=? AND active=1 AND kind='goal' AND revision=? AND planVersion=?",
        )
        .get(id, mode, revision, planVersion)
      if (!row) return false
      const open = row.stage === 'open'
      const allowed = open ? [row.focused ? 'unfocus' : 'focus', 'pause', 'complete'] : ['reopen']
      if (!allowed.includes(action)) return false
      const focused = Number(action === 'focus')
      const stage = action === 'complete' ? 'done' : action === 'pause' ? 'paused' : 'open'
      if (focused)
        this.db
          .prepare(
            'UPDATE memories SET focused=0,focusedAt=0,planVersion=planVersion+1 WHERE mode=? AND focused=1',
          )
          .run(mode)
      this.db
        .prepare(
          'UPDATE memories SET stage=?,focused=?,focusedAt=?,planVersion=planVersion+1 WHERE id=?',
        )
        .run(stage, focused, focused ? now : 0, id)
      return true
    })
  }
  // Explicit authorization for one revision, one online thread. It is not a relevance score.
  bindAgreement(thread, { id, revision, planVersion, pin, confirmed }) {
    if (typeof thread !== 'string' || typeof id !== 'string' || typeof pin !== 'boolean' ||
        !Number.isSafeInteger(revision) || !Number.isSafeInteger(planVersion)) return false
    return this.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM threads WHERE id=? AND mode='cloud' AND archived=0").get(thread))
        return false
      const notes = this.memories('cloud')
      const n = notes.find((x) => x.id === id && x.revision === revision && x.planVersion === planVersion)
      if (!n || n.kind !== 'fact') return false
      if (pin) {
        const now = Date.now()
        if (confirmed !== true || n.pinnedThread || !n.active || !n.shareCloud || n.sourceArchived ||
            (n.sourceItem && n.sourceThread !== thread) || (n.validUntil && n.validUntil <= now) ||
            n.balance < 0 || notes.filter((x) => x.pinnedThread === thread &&
              (!x.validUntil || x.validUntil > now)).length >= 3) return false
      } else if (n.pinnedThread !== thread) return false
      return !!this.db.prepare("UPDATE memories SET pinnedThread=?,planVersion=planVersion+1 WHERE id=? AND mode='cloud' AND revision=? AND planVersion=?")
        .run(pin ? thread : null, id, revision, planVersion).changes
    })
  }
  changeMemory(mode, op, thread) {
    if (!['cloud', 'local'].includes(mode) || !op) return false
    const { id, revision, kind, text, active, cues = '' } = op,
      now = Date.now()
    if (id != null && (typeof id !== 'string' || !Number.isSafeInteger(revision))) return false
    if (op.action !== undefined) return this.moveGoal(mode, op, now)
    const prior = id
      ? this.db
          .prepare(
            'SELECT kind,text,cues,planVersion,nextStep,sourceItem,active,validUntil,shareCloud FROM memories WHERE mode=? AND id=? AND revision=?',
          )
          .get(mode, id, revision)
      : null
    if (id != null && (!prior || prior.planVersion !== (op.planVersion ?? 1))) return false
    if (op.sourceItem != null && op.sourceItem !== prior?.sourceItem) {
      if (
        id != null ||
        typeof op.sourceItem !== 'string' ||
        typeof thread !== 'string' ||
        !this.db
          .prepare(
            `SELECT 1 FROM items i JOIN threads t ON t.id=i.thread WHERE i.id=? AND t.id=? AND t.mode=? AND t.archived=0 AND json_extract(i.payload,'$.kind')='user' AND NOT EXISTS (SELECT 1 FROM memories WHERE sourceItem=i.id)`,
          )
          .get(op.sourceItem, thread, mode)
      )
        return false
    }
    if (id && typeof active === 'boolean') {
      if (
        Number(active) === prior.active ||
        (active && prior.sourceItem && this.origin(mode, id)?.archived !== 0)
      )
        return false
      return !!this.db
        .prepare(
          'UPDATE memories SET active=?,updated=?,pinnedThread=NULL,shareCloud=0,focused=0,focusedAt=0,planVersion=planVersion+1 WHERE mode=? AND id=? AND revision=?',
        )
        .run(Number(active), now, mode, id, revision).changes
    }
    if (
      !['fact', 'goal'].includes(kind) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 400 ||
      typeof cues !== 'string' ||
      cues.length > 120 ||
      cues.includes('\0') ||
      text.includes('\0')
    )
      return false
    if (prior && !prior.active) return false
    const expiry = op.validUntil ?? prior?.validUntil ?? 0
    if (
      !Number.isSafeInteger(expiry) ||
      expiry < 0 ||
      expiry > 8640000000000000 ||
      (expiry !== 0 && expiry <= now)
    )
      return false
    const share = Number(mode === 'cloud' && op.shareCloud === true)
    const step =
      kind === 'goal' ? (op.nextStep === undefined ? (prior?.nextStep ?? '') : op.nextStep) : ''
    if (typeof step !== 'string' || step.length > 240 || step.includes('\0')) return false
    const body = text.trim()
    const keywords = [
      ...new Set(
        cues
          .split(/[，,、；;]/)
          .map((v) => v.trim())
          .filter(Boolean),
      ),
    ].join('，')
    if (cues.trim() && !keywords) return false
    // Reopening the editor and saving an unchanged value is not a new revision.
    if (
      prior &&
      prior.kind === kind &&
      prior.text === body &&
      prior.cues === keywords &&
      prior.nextStep === step.trim()
    ) {
      if (prior.validUntil === expiry && prior.shareCloud === share) return true
      // Scope and lifetime changes revoke receipts, never erase content feedback.
      return !!this.db
        .prepare(
          'UPDATE memories SET pinnedThread=NULL,validUntil=?,shareCloud=?,planVersion=planVersion+1 WHERE id=? AND mode=? AND revision=? AND planVersion=?',
        )
        .run(expiry, share, id, mode, revision, prior.planVersion).changes
    }
    if (
      this.db
        .prepare('SELECT 1 FROM memories WHERE mode=? AND kind=? AND text=? AND id<>?')
        .get(mode, kind, body, id ?? '')
    )
      return false
    if (id != null)
      return !!this.db
        .prepare(
          `UPDATE memories SET pinnedThread=NULL,kind=?,text=?,cues=?,updated=?,revision=revision+1,nextStep=?,validUntil=?,shareCloud=?,
           stage=CASE WHEN kind=? THEN stage ELSE 'open' END,
           focused=CASE WHEN kind=? THEN focused ELSE 0 END,
           focusedAt=CASE WHEN kind=? THEN focusedAt ELSE 0 END,planVersion=planVersion+1
           WHERE mode=? AND id=? AND revision=?`,
        )
        .run(
          kind,
          body,
          keywords,
          now,
          step.trim(),
          expiry,
          share,
          kind,
          kind,
          kind,
          mode,
          id,
          revision,
        ).changes
    if (this.db.prepare('SELECT count(*) AS n FROM memories WHERE mode=?').get(mode).n >= 256)
      return false
    this.db
      .prepare(
        'INSERT INTO memories(id,mode,kind,text,cues,created,updated,nextStep,sourceItem,validUntil,shareCloud) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        randomUUID(),
        mode,
        kind,
        body,
        keywords,
        now,
        now,
        step.trim(),
        op.sourceItem ?? null,
        expiry,
        share,
      )
    return true
  }
  rate(mode, item, id, value) {
    if (![-1, 0, 1].includes(value) || item?.status !== 'done' || item.kind !== 'reply')
      return false
    const ref = item.refs?.find((r) => r.id === id)
    if (
      !ref ||
      !this.db
        .prepare(
          "SELECT 1 FROM memories WHERE id=? AND revision=? AND mode=? AND active=1 AND planVersion=? AND (kind='fact' OR stage='open')",
        )
        .get(id, ref.revision, mode, ref.planVersion ?? 1)
    )
      return false
    const next = { ...item, refs: item.refs.map((r) => (r.id === id ? { ...r, value } : r)) }
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO feedback VALUES(?,?,?,?,?) ON CONFLICT(item,memory,revision) DO UPDATE SET value=excluded.value,at=excluded.at`,
        )
        .run(item.id, id, ref.revision, value, Date.now())
      // Negative feedback stops repeated sharing. A subsequent vote cannot re-enable it.
      if (value < 0) this.db.prepare('UPDATE memories SET pinnedThread=NULL,planVersion=planVersion+1 WHERE id=? AND pinnedThread=?').run(id, item.thread)
      this.save(next)
    })
    item.refs = next.refs
    return true
  }
  record(mode, item, id, value) {
    if (
      ![-1, 0, 1].includes(value) ||
      item?.status !== 'done' ||
      item.kind !== 'reply' ||
      typeof id !== 'string'
    )
      return false
    const ref = item.refs?.find((r) => r.id === id)
    const m = this.memories(mode, true).find(
      (x) => x.id === id && x.kind === 'goal' && x.stage === 'open',
    )
    if (!ref || !m || m.revision !== ref.revision || m.planVersion !== ref.planVersion) return false
    const next = {
      ...item,
      refs: item.refs.map((r) => (r.id === id ? { ...r, outcome: value } : r)),
    }
    this.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO trials VALUES(?,?,?,?,?,?) ON CONFLICT(item,memory,revision) DO UPDATE SET value=excluded.value,at=excluded.at',
        )
        .run(item.id, id, m.revision, item.thread, value, Date.now())
      this.save(next)
    })
    item.refs = next.refs
    return true
  }
  close() {
    this.db.close()
  }
}
