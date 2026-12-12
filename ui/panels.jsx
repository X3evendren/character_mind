import { Fragment, useState, useRef, useEffect, useLayoutEffect } from 'react'
import {
  Cloud,
  X,
  History,
  MessageCircle,
  Search,
  Check,
  Target,
  Pause,
  Play,
  Plus,
  Archive,
  RotateCcw,
  Pencil,
  ArrowLeft,
  ChevronDown,
} from 'lucide-react'
import { comparisonPlan } from '../src/fixtures.mjs'
const call = (a) => window.mind.call(a).catch(() => false)

function Sheet({ close, label, children, drawer = false }) {
  const ref = useRef()
  useLayoutEffect(() => {
    const el = ref.current
    el.showModal()
    el.querySelector('[data-focus]')?.focus()
    return () => {
      el.close()
      document.querySelector('.composer textarea')?.focus()
    }
  }, [])
  return (
    <dialog
      aria-label={label}
      className={'veil' + (drawer ? ' drawer' : '')}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onMouseDown={(e) => {
        if (e.currentTarget === e.target) close()
      }}
    >
      {children}
    </dialog>
  )
}
const goalStages = { open: '进行中', paused: '已暂停', done: '已完成' }

function GoalActions({ goal, save }) {
  const { id, revision, planVersion, stage, focused } = goal
  const act = (action) => save({ id, revision, planVersion, action })
  return (
    <div className="goal-actions">
      {stage === 'open' ? (
        <>
          <button
            className="goal-focus"
            aria-pressed={!!focused}
            onClick={() => act(focused ? 'unfocus' : 'focus')}
          >
            <Target size={14} /> {focused ? '取消当前' : '设为当前'}
          </button>
          <button className="goal-pause" onClick={() => act('pause')}>
            <Pause size={14} /> 暂停
          </button>
          <button className="goal-complete" onClick={() => act('complete')}>
            <Check size={14} /> 完成
          </button>
        </>
      ) : (
        <button className="goal-reopen" onClick={() => act('reopen')}>
          <Play size={14} /> 恢复进行
        </button>
      )}
    </div>
  )
}

const stamp = (at) =>
  new Date(at).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })

function Origin({ thread, id }) {
  const [message, setMessage] = useState(null)
  const loading = message === 'loading'
  const toggle = async () => {
    if (message) return setMessage(null)
    setMessage('loading')
    setMessage(await call({ type: 'origin', thread, id }))
  }
  return (
    <>
      <button className="origin" aria-expanded={!!message} disabled={loading} onClick={toggle}>
        {loading ? '读取中…' : message === false ? '重试查看原消息' : '原消息'}
        <ChevronDown size={13} />
      </button>
      {message === false && (
        <small role="alert" className="error">
          未能读取原消息
        </small>
      )}
      {message && !loading && (
        <div className="origin-text" tabIndex={0}>
          <small>
            {message.title} · {stamp(message.at)}
            {message.archived ? ' · 已归档' : ''}
          </small>
          <div>{message.text}</div>
        </div>
      )}
    </>
  )
}

function localDate(at) {
  const d = new Date(at)
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
function editFields(m) {
  const { id, revision, kind, text, cues, nextStep, planVersion } = m
  return {
    id,
    revision,
    kind,
    text,
    cues,
    planVersion,
    validUntil: m.validUntil || 0,
    shareCloud: !!m.shareCloud,
    ...(kind === 'goal' && { nextStep }),
  }
}

function Notebook({ entries, thread, local, source, quote }) {
  const linked = source && entries.find((m) => m.sourceItem === source.id)
  const [editing, edit] = useState(() => {
    if (linked) return linked.active ? editFields(linked) : null
    if (!source) return null
    const text = source.text.slice(0, 400).replace(/[\uD800-\uDBFF]$/, '')
    return { text, kind: source.plan ? 'goal' : 'fact', sourceItem: source.id }
  })
  const [error, warn] = useState(''),
    [busy, setBusy] = useState(false),
    [query, search] = useState(''),
    [archived, show] = useState(!!linked && !linked.active)
  const [pendingPin, askPin] = useState(null)
  const bind = async (m, pin) => {
    if (busy) return
    setBusy(true)
    const ok = await call({ type: 'agreement', thread, id: m.id, revision: m.revision,
      planVersion: m.planVersion, pin, confirmed: pin }).catch(() => false)
    setBusy(false)
    askPin(null)
    warn(ok ? '' : '约定未更改。请检查来源、权限、条目版本及有效期，每个对话最多固定 3 条。')
  }
  const term = query.trim().toLowerCase()
  const list = entries.filter(
    (m) =>
      !!m.active !== archived &&
      (!term || [m.text, m.nextStep, m.cues].some((v) => v?.toLowerCase().includes(term))),
  )
  const linkedIndex = list.indexOf(linked)
  if (linkedIndex > 0) {
    list.splice(linkedIndex, 1)
    list.unshift(linked)
  }
  const save = async (op) => {
    if (busy) return
    setBusy(true)
    const ok = await call({ type: 'memory', thread, op })
    setBusy(false)
    if (!ok) {
      warn(
        op.action ? '目标状态未更新，请核对后重试。' : '未保存。请检查重复内容、数量限制或版本。',
      )
      return
    }
    if (op.kind) {
      edit(null)
      search('')
    }
    warn('')
  }
  const saveDraft = () => {
    if (editing.validUntil && editing.validUntil <= Date.now())
      return warn('有效期已过，请选择今天或之后的日期。')
    const { nextStep = '', ...op } = editing
    if (op.kind === 'goal') op.nextStep = nextStep
    return save(op)
  }
  return (
    <div className="notebook" aria-busy={busy} inert={busy}>
      <p>
        {local ? '离线条目仅供本机整理。' : '只有允许在线引用的条目才能添加到在线草稿。'}
        不自动挑选。引用到输入框是独立副本，之后编辑或归档不会撤回副本。
        {!local && '可将允许引用的记忆另行固定为当前对话的约定，最多 3 条。'}
      </p>
      {editing ? (
        <div className="edit-note">
          <div className="pick">
            {[
              ['fact', '记忆'],
              ['goal', '持续目标'],
            ].map(([k, label]) => (
              <button
                key={k}
                aria-pressed={editing.kind === k}
                onClick={() => edit({ ...editing, kind: k })}
              >
                {label}
              </button>
            ))}
          </div>
          {editing.sourceItem && (
            <p className="draft-hint">
              保存后不再自动带入原消息，原请求将不能直接重试。
            </p>
          )}
          {editing.sourceItem && source.text.length > 400 && (
            <p className="draft-hint" role="status">
              原消息超过 400 字，仅预填开头部分，请删改后再保存。
            </p>
          )}
          {editing.id && entries.some((m) => m.id === editing.id && m.sourceItem) && (
            <Origin thread={thread} id={editing.id} />
          )}
          {editing.id && entries.some((m) => m.id === editing.id && m.pinnedThread) && (
            <p className="draft-hint">更改内容、权限或期限会解除固定，需重新确认。</p>
          )}
          <textarea
            autoFocus
            data-focus=""
            aria-label="内容"
            rows={editing.kind === 'goal' ? 3 : 4}
            maxLength={400}
            value={editing.text}
            onChange={(e) => edit({ ...editing, text: e.target.value })}
          />
          {editing.kind === 'goal' && (
            <label>
              下一步 · 可选
              <input
                aria-label="下一步"
                maxLength={240}
                value={editing.nextStep || ''}
                onChange={(e) => edit({ ...editing, nextStep: e.target.value })}
                placeholder="例如：选出本周想整理的三条笔记"
              />
            </label>
          )}
          <label>
            有效至（可选，含当天）
            <input
              type="date"
              aria-label="有效至"
              value={editing.validUntil ? localDate(editing.validUntil - 1) : ''}
              onChange={(e) => {
                const day = e.target.value
                const date = day ? new Date(day + 'T00:00:00') : null
                if (date) date.setDate(date.getDate() + 1)
                edit({ ...editing, validUntil: date ? date.getTime() : 0 })
              }}
            />
          </label>
          {!local && (
            <label>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={!!editing.shareCloud}
                onChange={(e) => edit({ ...editing, shareCloud: e.target.checked })}
              />{' '}
              允许手动引用到在线草稿，发送后 DeepSeek 可见
            </label>
          )}
          <label className="cues">
            关联词 · 可选
            <input
              aria-label="关联词"
              maxLength={120}
              value={editing.cues || ''}
              onChange={(e) => edit({ ...editing, cues: e.target.value })}
              placeholder="用逗号分隔，便于手动搜索"
            />
          </label>
          <div className="buttons">
            <button
              onClick={() => {
                edit(null)
                warn('')
              }}
            >
              取消
            </button>
            <small>{editing.text.length} / 400</small>
            <button className="primary" disabled={busy || !editing.text.trim()} onClick={saveDraft}>
              保存
            </button>
          </div>
        </div>
      ) : (
        <>
          <label className="search">
            <Search size={15} />
            <input
              className="memory-search"
              type="search"
              aria-label="搜索记忆和目标"
              placeholder="搜索内容、下一步或关联词"
              maxLength={400}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <div className="buttons">
            <button
              className="archives"
              onClick={() => {
                show(!archived)
                warn('')
              }}
            >
              {archived ? '查看使用中' : '查看已归档'}
            </button>
            {!archived && (
              <button className="primary add-note" onClick={() => edit({ text: '', kind: 'fact' })}>
                <Plus size={15} />
                添加
              </button>
            )}
          </div>
          {!list.length && (
            <p className="nothing">
              {term ? '没有匹配的记忆或目标' : archived ? '暂无归档条目' : '还没有记忆或目标'}
            </p>
          )}
          {list.map((m) => (
            <div className="entry" key={m.id} data-linked={m === linked}>
              <div>
                <small>
                  {m.kind === 'goal' ? (
                    <>
                      {!archived && m.focused ? (
                        <b className="goal-current">当前目标</b>
                      ) : (
                        '持续目标'
                      )}
                      {' · ' + goalStages[m.stage]}
                    </>
                  ) : (
                    '记忆'
                  )}
                  {m === linked && ' · 来自这条消息'}
                  {!m.sourceItem && ' · 手动录入'}
                  {local ? ' · 离线' : m.shareCloud ? ' · 可手动引用' : ' · 未允许在线引用'}
                  {' · v' + m.revision + (m.revision > 1 ? ' 替代 v' + (m.revision - 1) : '')}
                  {m.validUntil
                    ? m.validUntil <= Date.now()
                      ? ' · 已过期'
                      : ' · 至 ' + localDate(m.validUntil - 1)
                    : ' · 直至更新或停用'}
                  {m.balance < 0 ? ' · 曾有负反馈' : m.balance > 0 ? ' · 曾有帮助' : ''}
                </small>
                <div className="entrytext">{m.text}</div>
                {!local && !archived && m.kind === 'fact' && m.shareCloud === 1 && (
                  m.pinnedThread === thread ? (
                    <button className="goal-current" onClick={() => bind(m, false)}>
                      {m.validUntil && m.validUntil <= Date.now() ? '已过期' : '本对话约定'} · 解除固定
                    </button>
                  ) : m.pinnedThread ? <small>已固定到其他对话，请回原对话解除。</small>
                  : (!m.sourceItem || m.sourceThread === thread) && !m.sourceArchived &&
                    m.balance >= 0 && (!m.validUntil || m.validUntil > Date.now()) && (
                    pendingPin === m.id + ':' + m.planVersion ? (
                      <div className="pin-confirm">
                        <small>确认后，重启仍保留。本对话的前台发送、重试和继续会把这条记忆发给 DeepSeek，可能增加费用。解除会暂停相关生成；已发出的内容无法撤回。</small>
                        <button onClick={() => askPin(null)}>取消</button>
                        <button className="goal-current" onClick={() => bind(m, true)}>确认固定并随前台发送</button>
                      </div>
                    ) : <button onClick={() => askPin(m.id + ':' + m.planVersion)}>固定为本对话约定</button>
                  )
                )}
                {m.kind === 'goal' && (
                  <div className="goal-step">
                    <small>下一步</small>
                    {m.nextStep || <small>未填写</small>}
                  </div>
                )}
                {m.cues && <small className="entrytext">关联词：{m.cues}</small>}
                {m.sourceItem && <Origin thread={thread} id={m.id} />}
                {!!m.sourceArchived && (
                  <small className="source-archived">
                    来源对话已归档，请先在对话记录中恢复该对话。
                  </small>
                )}
                {!archived && m.kind === 'goal' && <GoalActions goal={m} save={save} />}
                {!archived && !m.sourceArchived && (local || m.shareCloud === 1) &&
                  m.stage === 'open' && (!m.validUntil || m.validUntil > Date.now()) && (
                    <button
                      onClick={() => {
                        if (m.validUntil && m.validUntil <= Date.now()) return warn('条目已过期。')
                        quote(m.text + (m.nextStep ? '\n下一步：' + m.nextStep : ''))
                      }}
                    >
                      引用到输入框
                    </button>
                  )}
              </div>
              {!archived && (
                <button title="编辑" onClick={() => edit(editFields(m))}>
                  <Pencil size={15} />
                </button>
              )}
              <button
                className="archive"
                title={archived ? '恢复' : '归档'}
                disabled={busy || (archived && !!m.sourceArchived)}
                onClick={() =>
                  save({
                    id: m.id,
                    revision: m.revision,
                    planVersion: m.planVersion,
                    active: archived,
                  })
                }
              >
                {archived ? <RotateCcw size={16} /> : <Archive size={15} />}
              </button>
            </div>
          ))}
          {!!list.length && (
            <p className="hint">
              {archived
                ? '已归档的条目不参与新请求。恢复相同内容会保留反馈，但不会自动设为当前目标。'
                : '当前目标仅作标记，不会自动执行。编辑或归档不会改写聊天记录。'}
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  )
}

function CompareConfirm({ cancel, confirm }) {
  const { model, background, questions, limit } = comparisonPlan
  return (
    <div className="compare-confirm">
      <strong>
        {model} · {questions.length} 组 A/B 对照
      </strong>
      <p>每组用相同的虚构历史和原话，分别直问模型（A）和交给正常 Agent（B）。</p>
      <div>虚构背景：{background}</div>
      <ol>
        {questions.map((q) => (
          <li key={q}>{q}</li>
        ))}
      </ol>
      <p>
        两边都禁用外部工具，Agent 额外带角色回应指引，每次输出上限为 256 tokens。全程最多 {limit}{' '}
        次请求，不重试。 不使用真实对话、记忆或角色设定，不切换模式。
      </p>
      <p>请你本人在应用上方的私密输入框填写新密钥（DeepSeek API Key）。</p>
      <p className="compare-cost">
        确认后将虚构样本发给 DeepSeek，按你的 DeepSeek 账户计费，可能产生费用。
      </p>
      <div className="buttons">
        <button onClick={cancel}>取消</button>
        <button className="confirm-compare" onClick={confirm}>
          确认计费并对照
        </button>
      </div>
    </div>
  )
}

function CompareSide({ label, side = {} }) {
  const { trace, program, answer, ms, firstMs, tokens, usage } = side
  return (
    <div className="compare-side">
      <strong>{label}</strong>
      {program === true && <small>程序直接回答，未调用模型</small>}
      {side.truncated && <small>仅部分回答 · 达到输出上限</small>}
      <div className="compare-text">{(program || trace) && answer ? answer : '未完成'}</div>
      <small>
        {ms != null && <>端到端 {ms} ms</>}
        {firstMs != null && <> · 首段 {firstMs} ms</>}
      </small>
      {trace && (
        <>
          <small>{tokens == null ? '用量未回报' : '共 ' + tokens + ' tokens'}</small>
          {usage && (
            <small>
              缓存命中 {usage.hit} · 未命中 {usage.miss} · 输出 {usage.output}
            </small>
          )}
          <details>
            <summary>
              入模原文 · {trace.original ? '逐字保留原话' : '原话有改动'} ·{' '}
              {trace.intact ? '背景完整' : '背景不完整'}
            </summary>
            <div className="compare-text">模型：{trace.model}</div>
            <div className="compare-text">系统：{trace.system}</div>
            {trace.history.length === 0 && <div>未带入历史</div>}
            {trace.history.map(({ role, text }, i) => (
              <div key={i} className="compare-text">
                历史 · {role === 'user' ? '用户' : '助手'}：{text}
              </div>
            ))}
            <div className="compare-text">本次入模：{trace.question}</div>
          </details>
        </>
      )}
    </div>
  )
}

function CompareResult({ result, clear }) {
  const { ok, message, model, calls, rows = [] } = result
  return (
    <div className="compare-result">
      <div className="buttons">
        <strong role="status">同模型对照 · {ok ? '已完成' : '未完成'}</strong>
        <button onClick={clear}>清除结果</button>
      </div>
      <small>
        {model && <>{model} · </>}
        {calls != null && <>已启动 {calls} 次请求 · </>}
        本应用不把对照报告写入聊天记录
      </small>
      {message && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
      {!!rows.length && (
        <p>请手工核对周六、下午三点、东馆、看展、带伞是否都保留，表达是否自然。不自动评分。</p>
      )}
      {rows.map(({ question, backgroundReply, direct, agent }, i) => (
        <section className="compare-row" key={question}>
          <div className="compare-text">
            <strong>第 {i + 1} 组原话：</strong>
            {question}
          </div>
          <details>
            <summary>查看共同的虚构背景</summary>
            <div className="compare-text">用户：{comparisonPlan.background}</div>
            <div className="compare-text">助手：{backgroundReply}</div>
          </details>
          <div className="compare-answers">
            <CompareSide label="A · 直问模型" side={direct} />
            <CompareSide label="B · 正常 Agent" side={agent} />
          </div>
        </section>
      ))}
    </div>
  )
}

export function Preferences({
  local,
  close,
  usage,
  profile,
  initial,
  thread,
  memories,
  quote,
  source,
  checking,
  setChecking,
  result,
  setResult,
}) {
  const [tab, setTab] = useState(checking ? 'model' : initial)
  const [name, setName] = useState(profile.name)
  const [prompt, setPrompt] = useState(profile.prompt)
  const [problem, setProblem] = useState('')
  const saveProfile = async () => {
    const ok = await call({ type: 'profile', thread, name, prompt })
    if (ok) dismiss()
    else setProblem('未保存。请检查名称和设定后重试。')
  }
  const key = useRef(null),
    [err, setErr] = useState(''),
    [test, setTest] = useState(null)
  const locked = checking || !!test
  const comparison = result?.comparison === true
  const selectTest = (type) => {
    if (local || checking || tab !== 'model') return
    setTest(test === type ? null : type)
    setResult(null)
    setErr('')
  }
  const cancelCheck = () => call({ type: 'cancelCheck', thread })
  const dismiss = () => {
    if (checking) cancelCheck()
    close()
  }
  const runCheck = async (type) => {
    if (local || checking || tab !== 'model' || test !== type) return
    if (!key.current.value.trim()) {
      setErr('请本人先填写新密钥（DeepSeek API Key），再确认。')
      key.current.focus()
      return
    }
    setChecking(true)
    const request = call({ type, thread, key: key.current.value, confirmed: true })
    if (type === 'compareCloud') key.current.value = ''
    const report = await request.catch(() => false)
    setTest(null)
    setChecking(false)
    setResult(
      report || {
        comparison: type === 'compareCloud',
        ok: false,
        message: '测试未完成。已发出的请求可能计费。',
      },
    )
  }
  const change = async (mode) => {
    if (locked || comparison || tab !== 'model') return
    setResult(null)
    const ok = await call({
      type: 'model', thread, mode, confirmed: mode === 'cloud',
      key: mode === 'cloud' ? key.current.value : '',
    })
    if (ok) close()
    else setErr('未更改模式。请由本人在此填写 DeepSeek 密钥，确认窗口在前台且模型可用。')
  }
  return (
    <Sheet close={dismiss} label="设置">
      <section className="modal">
        <div>
          <div className="tabs">
            <button disabled={locked} aria-pressed={tab === 'role'} onClick={() => setTab('role')}>
              角色
            </button>
            <button
              className="memory-tab"
              disabled={locked}
              aria-pressed={tab === 'memory'}
              onClick={() => setTab('memory')}
            >
              记忆
            </button>
            <button aria-pressed={tab === 'model'} onClick={() => setTab('model')}>
              模型
            </button>
          </div>
          <button title="关闭" onClick={dismiss}>
            <X />
          </button>
        </div>
        <div className="profile" hidden={tab !== 'role'}>
          <label>
            名称
            <input
              data-focus={tab === 'role' ? '' : undefined}
              maxLength={32}
              value={name}
              placeholder="bot"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            角色设定 <small>可选</small>
            <textarea
              rows={5}
              maxLength={4000}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <p>本地保存，所有对话共用。在线时，名称和设定会随新请求发送给 DeepSeek。</p>
          {problem && (
            <p className="error" role="alert">
              {problem}
            </p>
          )}
          <div className="buttons">
            <button
              onClick={() => {
                setName('bot')
                setPrompt('')
                setProblem('')
              }}
            >
              恢复默认
            </button>
            <button className="primary" onClick={saveProfile}>
              保存
            </button>
          </div>
        </div>
        <div hidden={tab !== 'memory'}>
          <Notebook
            entries={memories}
            thread={thread}
            local={local}
            source={source}
            quote={(text) => {
              quote(text)
              dismiss()
            }}
          />
        </div>
        <div className="provider" hidden={tab !== 'model'}>
          <h3>
            <Cloud size={18} /> DeepSeek Flash
          </h3>
          <p>
            离线仅浏览和整理，不生成回复。启用 DeepSeek 不会发送消息或转移离线记录和草稿。
            在线发送、继续或重试时，当前在线对话上下文、任务内容、名称和设定会发给 DeepSeek，按账户计费。
            不自动挑选记忆。本人另行固定的约定随对应对话的前台请求发送，重启后仍适用。已发起的工作在窗口失焦后仍可继续请求；请用停止按钮中断。
          </p>
          <label>
            API Key · 请本人在此填写，仅本次运行有效
            <input
              ref={key}
              type="password"
              data-focus={tab === 'model' ? '' : undefined}
              autoComplete="off"
              spellCheck="false"
              placeholder="输入你的 DeepSeek API Key"
              readOnly={checking}
              aria-invalid={!!err}
              onChange={() => {
                setResult(null)
                setErr('')
              }}
              maxLength={512}
            />
          </label>
          {err && (
            <p role="alert" className="error">
              {err}
            </p>
          )}
          {!local && <div className="cloud-test">
            <div className="cloud-options">
              <button
                className="check-cloud"
                disabled={checking}
                aria-expanded={!checking && test === 'checkCloud'}
                onClick={() => selectTest('checkCloud')}
              >
                {checking && test === 'checkCloud' ? '正在测试…' : '轻量测试 · 可选'}
                <ChevronDown size={14} />
              </button>
              <button
                className="compare-cloud"
                disabled={checking}
                aria-expanded={!checking && test === 'compareCloud'}
                onClick={() => selectTest('compareCloud')}
              >
                {checking && test === 'compareCloud' ? '正在对照…' : '同模型对照'}
                <ChevronDown size={14} />
              </button>
              {checking && (
                <button className="stop-check" onClick={cancelCheck}>
                  停止测试
                </button>
              )}
            </div>
            {!checking && test === 'compareCloud' && (
              <CompareConfirm
                cancel={() => selectTest(null)}
                confirm={() => runCheck('compareCloud')}
              />
            )}
            {!checking && test === 'checkCloud' && (
              <div className="cloud-confirm">
                <p>
                  最多向 DeepSeek
                  发送三次固定测试请求，不含私人对话和角色设定，可能计费。测试不会切换模式。
                </p>
                <button onClick={() => selectTest(null)}>取消</button>
                <button className="confirm-cloud" onClick={() => runCheck('checkCloud')}>
                  确认测试
                </button>
              </div>
            )}
            {comparison && <CompareResult result={result} clear={() => setResult(null)} />}
            {result && !comparison && (
              <div
                className={'cloud-result' + (result.ok ? '' : ' error')}
                role={result.ok ? 'status' : 'alert'}
              >
                {result.tests?.map(({ name, pass }) => (
                  <span key={name} className={pass ? '' : 'error'}>
                    {name}：{pass ? '通过' : '未通过'}
                  </span>
                ))}
                {result.message && <strong>{result.message}</strong>}
                {!!result.tests?.length && (
                  <span>
                    {result.reported
                      ? '已回报 ' +
                        result.reported +
                        '/' +
                        result.tests.length +
                        ' 项：' +
                        result.tokens +
                        ' tokens'
                      : '用量未回报'}{' '}
                    · {result.ms} ms
                  </span>
                )}
              </div>
            )}
          </div>}
          {!locked && !comparison && (
            <>
              <p>记录保存在程序目录的 LocalData。切换模式或对话会暂停未完成的工作。</p>
              <div className="metric">
                已回报用量 · 缓存命中{' '}
                {usage.in
                  ? Math.round((usage.hit / usage.in) * 100) +
                    '%（' +
                    usage.hit +
                    ' / ' +
                    usage.in +
                    ' 输入 tokens）'
                  : '暂无用量'}
              </div>
              <div className="buttons">
                <button onClick={() => (local ? dismiss() : change('local'))}>
                  {local ? '取消' : '切回离线'}
                </button>
                <button className="primary" onClick={() => change('cloud')}>
                  {local ? '确认计费并启用 DeepSeek' : '确认计费并更换密钥'}
                </button>
              </div>
            </>
          )}
          {checking && <p>关闭设置会停止后续测试。已发出的请求可能计费。</p>}
        </div>
      </section>
    </Sheet>
  )
}

function ThreadPreview({ thread, item, back, restore }) {
  const [rows, setRows] = useState(null)
  useEffect(() => {
    let active = true
    call({ type: 'preview', thread, id: item.id }).then((data) => {
      if (active) setRows(Array.isArray(data) ? data : false)
    })
    return () => {
      active = false
    }
  }, [thread, item.id])
  return (
    <section className="thread-preview">
      <div className="buttons">
        <button className="preview-back" onClick={back}>
          <ArrowLeft size={15} />
          返回
        </button>
        <button className="restore-thread" onClick={restore}>
          <RotateCcw size={15} />
          恢复对话
        </button>
      </div>
      <strong>{item.title}</strong>
      <small>已归档 · 只读预览</small>
      <div className="preview-body" tabIndex={0}>
        {rows === null ? (
          <p role="status">正在读取…</p>
        ) : rows === false ? (
          <p className="error" role="alert">
            无法预览，请返回后重试。
          </p>
        ) : !rows.length ? (
          <p className="nothing">暂无消息</p>
        ) : (
          rows.map((row, i) => (
            <div key={i}>
              <small>
                {row.kind === 'user' ? '你' : row.kind === 'task' ? '后台任务' : '回复'} ·{' '}
                {stamp(row.at)}
              </small>
              <div>{row.text}</div>
            </div>
          ))
        )}
      </div>
    </section>
  )
}

export function HistoryPanel({ threads, archives = [], thread, mode, change, close }) {
  const [q, setQ] = useState(''),
    [ids, setIds] = useState(null),
    [archived, show] = useState(false),
    [preview, inspect] = useState(null),
    [target, select] = useState(null),
    [busy, setBusy] = useState(false),
    [error, warn] = useState('')
  const query = q.trim()
  useEffect(() => {
    setIds(null)
    if (!query) return
    let active = true
    const timer = setTimeout(async () => {
      const result = await call({ type: 'search', query, thread, archived })
      if (active) setIds(Array.isArray(result) ? new Set(result) : false)
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, thread, archived])
  const list = archived ? archives : threads
  const results = query ? list.filter((t) => ids && ids.has(t.id)) : list
  const confirm = async () => {
    if (busy || !target) return
    setBusy(true)
    const ok = await call({
      type: 'archive',
      thread,
      id: target.id,
      epoch: target.epoch,
      archived: !archived,
    })
    setBusy(false)
    select(null)
    inspect(null)
    if (!ok) warn('对话未更改，请核对状态后重试。')
  }
  const ask = (item) => {
    warn('')
    select(item)
  }
  return (
    <Sheet drawer close={close} label="对话记录">
      <section className="history">
        <div className="history-heading">
          <History size={17} />
          对话记录
          <button title="关闭记录" onClick={close}>
            <X size={17} />
          </button>
        </div>
        <div className="history-content" inert={busy || !!target}>
          {preview ? (
            <ThreadPreview
              thread={thread}
              item={preview}
              back={() => {
                warn('')
                inspect(null)
              }}
              restore={() => ask(preview)}
            />
          ) : (
            <>
              <div className="pick">
                <button
                  className="active-tab"
                  aria-pressed={!archived}
                  onClick={() => {
                    warn('')
                    show(false)
                  }}
                >
                  使用中
                </button>
                <button
                  className="archive-tab"
                  aria-pressed={archived}
                  onClick={() => {
                    warn('')
                    show(true)
                  }}
                >
                  已归档
                </button>
              </div>
              <label className="search">
                <Search size={15} />
                <input
                  data-focus=""
                  type="search"
                  maxLength={120}
                  aria-label="搜索对话"
                  value={q}
                  onChange={(e) => {
                    warn('')
                    setQ(e.target.value)
                  }}
                  placeholder="搜索标题或内容"
                />
              </label>
              <small>
                {mode === 'local' ? '离线' : 'DeepSeek Flash'} ·{' '}
                {archived ? '点击对话只读预览' : '切换将暂停当前工作'}
              </small>
              <nav aria-label="对话列表">
                {query && ids === false ? (
                  <p className="error" role="alert">
                    搜索未完成，请重试
                  </p>
                ) : query && ids === null ? (
                  <p className="nothing" role="status">
                    搜索中…
                  </p>
                ) : !results.length ? (
                  <p className="nothing">
                    {query ? '没有匹配的对话' : archived ? '暂无归档对话' : '暂无对话'}
                  </p>
                ) : (
                  results.map((t) => (
                    <Fragment key={t.id}>
                      <button
                        className={archived ? 'preview-thread' : t.id === thread ? 'active' : ''}
                        title={t.title}
                        onClick={() => {
                          warn('')
                          if (archived) inspect(t)
                          else change('open', t.id)
                        }}
                      >
                        <MessageCircle size={16} />
                        <span>{t.title}</span>
                        <time>
                          {new Date(t.updated).toLocaleDateString('zh-CN', {
                            month: 'numeric',
                            day: 'numeric',
                          })}
                        </time>
                      </button>
                      <span>
                        <button
                          className={archived ? 'restore-thread' : 'archive-thread'}
                          title={archived ? '恢复对话' : '归档对话'}
                          aria-label={(archived ? '恢复对话：' : '归档对话：') + t.title}
                          onClick={() => ask(t)}
                        >
                          {archived ? <RotateCcw size={15} /> : <Archive size={15} />}
                        </button>
                      </span>
                    </Fragment>
                  ))
                )}
              </nav>
            </>
          )}
        </div>
        {target && (
          <section className="archive-confirm">
            <strong>
              {archived ? '恢复' : '归档'}「{target.title}」？
            </strong>
            <p>
              {archived
                ? '恢复后需手动启用关联记忆或目标，已撤下的进展不会自动恢复。'
                : '归档不会删除对话。归档当前对话会暂停其中的工作。关联条目将停用，需手动恢复。这里标记的进展将撤下，资料评价保留。'}
            </p>
            <div className="buttons">
              <button autoFocus disabled={busy} onClick={() => select(null)}>
                取消
              </button>
              <small>关联 {target.linked} 条</small>
              <button
                className={archived ? 'primary confirm-restore' : 'primary confirm-archive'}
                disabled={busy}
                onClick={confirm}
              >
                {busy ? '处理中…' : archived ? '确认恢复' : '确认归档'}
              </button>
            </div>
          </section>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>
    </Sheet>
  )
}
