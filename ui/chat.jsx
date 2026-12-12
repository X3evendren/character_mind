import React, { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'

import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { submitDraft } from './draft.mjs'
import {
  Leaf,
  ThumbsUp,
  ThumbsDown,
  ChevronDown,
  ArrowUp,
  ArrowDown,
  Layers,
  Radio,
  Square,
  Play,
  Check,
  Copy,
  X,
  Plus,
  LoaderCircle,
  CornerDownRight,
  CirclePause,
  RotateCcw,
  TriangleAlert,
  Bookmark,
} from 'lucide-react'

const call = (a) => window.mind.call(a)
const time = (n) =>
  new Date(n).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
function Mark() {
  return (
    <span className="mark">
      <Leaf size={17} />
    </span>
  )
}
function Ripple() {
  return (
    <svg viewBox="0 0 320 148" className="ripple" aria-hidden="true">
      <defs>
        <linearGradient id="jade" gradientUnits="userSpaceOnUse" x1="120" y1="21" x2="144" y2="97">
          <stop stopColor="#97d7c5" />
          <stop offset=".56" stopColor="#399687" />
          <stop offset="1" stopColor="#155858" />
        </linearGradient>
        <radialGradient id="sun" cx=".4" cy=".3" r=".75">
          <stop stopColor="#ffdd90" />
          <stop offset="1" stopColor="#ef965d" />
        </radialGradient>
      </defs>
      <g fill="none" stroke="#8abbb0" strokeWidth=".8">
        {[0, 1, 2, 3, 4].map((i) => (
          <ellipse
            key={i}
            cx="160"
            cy="110"
            rx={36 + i * 27}
            ry={5 + i * 6.5}
            opacity={0.85 - i * 0.155}
          />
        ))}
      </g>
      <circle cx="180" cy="47" r="24" fill="url(#sun)" />
      {Array.from({ length: 33 }, (_, i) => {
        let h =
          6 +
          54 * Math.pow(Math.sin((i / 32) * Math.PI), 1.45) * (0.68 + 0.32 * Math.sin(i / 3 - 1.7))
        return (
          <path
            key={i}
            stroke="url(#jade)"
            strokeWidth="3.7"
            strokeLinecap="round"
            d={'M' + (64 + i * 6) + ' ' + (85 - h * 0.9) + 'v' + h}
            opacity={0.72 + Math.sin((i / 32) * Math.PI) * 0.28}
          />
        )
      })}
      <g fill="#71aa9f">
        <circle cx="102" cy="36" r="2" />
        <circle cx="212" cy="12" r="2" />
        <circle cx="239" cy="49" r="3" />
      </g>
    </svg>
  )
}
const Welcome = memo(function Welcome({ name }) {
  return (
    <div className="welcome">
      <Ripple />
      <h1>{name}</h1>
    </div>
  )
})
function CopyText({ text }) {
  const [ok, set] = useState(false)
  return (
    <button
      title="复制"
      className="copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set(true)
          setTimeout(() => set(false), 1300)
        } catch {
          set(false)
        }
      }}
    >
      {ok ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}
const Render = memo(({ text, live }) =>
  live ? (
    <div className="typed">
      {text}
      <i />
    </div>
  ) : (
    <div className="md">
      <Markdown
        remarkPlugins={[gfm]}
        components={{
          img: ({ alt }) => alt || null,
          a: ({ children, href }) => (
            <span className="link" title={href}>
              {children} {href}
            </span>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  ),
)
function Task({ m, act, bring, revise, sealed, local }) {
  const [open, setOpen] = useState(false),
    running = m.status === 'running'
  const Icon = running
    ? LoaderCircle
    : m.status === 'done'
      ? Check
      : m.status === 'error'
        ? TriangleAlert
        : CirclePause
  return (
    <div className="task" id={'m' + m.id} data-status={m.status}>
      <div className="taskrow">
        <button aria-expanded={open} className="toggle" onClick={() => setOpen(!open)}>
          <Icon className={running ? 'spin' : ''} size={17} />
          <b>{m.actor ? '后台 · ' + m.actor : '后台任务'}</b>
          <span>{m.phase}</span>
          {m.version > 1 && <small>第 {m.version} 版</small>}
          <ChevronDown size={15} />
        </button>
        {local ? null : running ? (
          <button title="暂停任务" onClick={() => act('stop', m.id, '', m.version)}>
            <Square size={13} /> 暂停
          </button>
        ) : m.status !== 'done' && !sealed ? (
          <button onClick={() => act('resume', m.id, '', m.version)}>
            <Play size={13} /> 重试
          </button>
        ) : null}
      </div>
      {open && (
        <div className="detail">
          {m.version > 1 && <p className="request">{m.request}</p>}
          {m.text ? <Render text={m.text} live={running} /> : <p>{m.phase}</p>}
          <div className="detailbar">
            {local ? null : sealed ? (
              <small>原消息已保存为条目，请另发新要求。</small>
            ) : (
              <button onClick={() => revise(m.id)}>
                <Plus size={14} />
                补充要求
              </button>
            )}
            {m.status === 'done' && (
              <>
                <button onClick={() => bring(m.text)}>
                  <CornerDownRight size={14} />
                  引用到输入框
                </button>
                <CopyText text={m.text} />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
function Refs({ m, memories, rate }) {
  const refs = m.refs?.map((ref) => ({
    ref,
    note: memories.find(
      (n) =>
        n.id === ref.id &&
        n.revision === ref.revision &&
        n.active &&
        (!n.validUntil || n.validUntil > Date.now()) &&
        (ref.planVersion ?? 1) === n.planVersion &&
        (n.kind !== 'goal' || n.stage === 'open'),
    ),
  }))
  if (!refs?.length) return null
  return (
    <details className="sources">
      <summary>历史引用 · {refs.length}</summary>
      {refs.map(({ ref, note }) => (
        <div key={ref.id}>
          {note ? (
            <>
              <div>
                <small>
                  {note.kind === 'goal' ? '持续目标' : '记忆'} · {ref.reason}
                </small>
                <p>{note.text}</p>
                {note.kind === 'goal' && (
                  <section className="outcomes">
                    <small>这一步</small>
                    {[1, -1].map((v) => (
                      <button
                        className={v === 1 ? 'progressed' : 'blocked'}
                        key={v}
                        aria-pressed={ref.outcome === v}
                        onClick={() => rate(m.id, note.id, ref.outcome === v ? 0 : v, 'outcome')}
                      >
                        {v === 1 ? '有进展' : '卡住了'}
                      </button>
                    ))}
                  </section>
                )}
              </div>
              {[1, -1].map((value) => {
                const Icon = value === 1 ? ThumbsUp : ThumbsDown
                return (
                  <button
                    key={value}
                    title={value === 1 ? '这条记忆有帮助' : note.pinnedThread ? '不相关，并解除此约定' : '这条记忆不相关'}
                    aria-pressed={ref.value === value}
                    onClick={() => rate(m.id, note.id, ref.value === value ? 0 : value)}
                  >
                    <Icon size={14} />
                  </button>
                )
              })}
            </>
          ) : (
            <small>已更新或归档</small>
          )}
        </div>
      ))}
    </details>
  )
}
const Row = memo(function Row({ m, local, last, act, bring, revise, name, memories, rate, remember }) {
  const sealed =
    !!m.source &&
    memories.some((n) => n.sourceItem === m.source || m.frame?.origins.includes(n.sourceItem))
  if (m.kind === 'task') return <Task {...{ m, act, bring, revise, sealed, local }} />
  if (m.kind === 'user') {
    const linked = memories.find((n) => n.sourceItem === m.id)
    const label = linked
      ? linked.active
        ? '编辑关联记忆或目标'
        : '查看已归档的关联条目'
      : '保存为记忆或持续目标'
    return (
      <div className="user">
        <button
          className="remember"
          title={label}
          aria-label={label}
          data-linked={!!linked}
          onClick={() => remember(m)}
        >
          <Bookmark size={15} fill={linked?.active ? 'currentColor' : 'none'} />
        </button>
        {!local && last && m.listener && !linked && (
          <button
            className="reply-instead"
            onClick={() => act('respond', m.id)}
            title="刚才当作了附和，改为回应这句话"
          >
            回应这句
          </button>
        )}
        <div>{m.text}</div>
      </div>
    )
  }
  const live = m.status === 'running'
  return (
    <article data-status={m.status}>
      <div className="by">
        <Mark />
        <span className="author">{name}</span> <time>{time(m.at)}</time>
        {m.actor && <small className="engine-tag">旧版记录</small>}
        {m.text && <CopyText text={m.text} />}
      </div>
      {m.text ? (
        <Render text={m.text} live={live} />
      ) : live ? (
        <div className="wait">
          <i />
          <i />
          <i /> {m.phase}
        </div>
      ) : null}
      {m.frame && m.work?.length > 0 && (
        <details className="sources plan-work">
          <summary>安排草案 · 第 {m.frame.version} 版</summary>
          <p>{m.work.map((w) => w.role + (w.reused ? '沿用' : '核对')).join(' · ')} · 未代为执行</p>
          {m.checkedDate && <p>本机日历核对：{m.checkedDate}</p>}
          <p>
            程序提取，仅供核对：
            {Object.values(m.frame.fields)
              .map((f) => f.value)
              .join(' · ')}
          </p>
          {last && m.status === 'done' && !sealed && (
            <button
              className="save-plan"
              onClick={() =>
                remember({
                  id: m.source,
                  text: Object.values(m.frame.fields)
                    .map((f) => f.value)
                    .join(' · '),
                  plan: true,
                })
              }
            >
              核对后存为目标
            </button>
          )}
        </details>
      )}
      {m.limited && <small className="legacy-limit">旧版记录可能不完整。</small>}
      {m.status === 'done' && <Refs m={m} memories={memories} rate={rate} />}
      {!live && m.status !== 'done' && (
        <div className={'status ' + m.status}>
          {m.phase}
          {!local && last && sealed && <small>原消息已保存为条目，请另发新要求。</small>}
          {!local && last && !sealed && m.status !== 'superseded' && (
            <button className="resume" onClick={() => act('resume', m.id)}>
              <RotateCcw size={13} />
              {m.status === 'error' && !m.text ? '重试' : '继续'}
            </button>
          )}
        </div>
      )}
    </article>
  )
})
export function Chat({ s, editor, showSettings, showAgreements, remember }) {
  const { items, thread, mode } = s,
    local = mode === 'local',
    box = useRef(),
    scroller = useRef(),
    stick = useRef(true),
    composing = useRef(false)
  const bound = s.memories.filter((m) => m.pinnedThread === thread && m.shareCloud === 1 &&
    m.active && m.balance >= 0 && !m.sourceArchived && (!m.validUntil || m.validUntil > Date.now()))
  const [first, setFirst] = useState(() => Math.max(0, items.length - 80))
  const expanded = useRef(false)
  const normalDraft = useRef('')
  const [task, setTask] = useState(() => !local && sessionStorage.getItem('lane:' + thread) === 'task'),
    [sending, setSending] = useState(false),
    [target, targetId] = useState(null),
    [away, setAway] = useState(false),
    [notice, warn] = useState(''),
    [draft, setDraft] = useState(() => sessionStorage.getItem(thread) || '')
  const fg = items.find((m) => m.kind === 'reply' && m.status === 'running'),
    tasks = items.filter((m) => m.kind === 'task'),
    latest = tasks.findLast((m) => m.status === 'running') || tasks.at(-1),
    latestUser = items.findLast((m) => m.kind === 'user' && !m.task),
    lastReply = items.findLast((m) => m.kind === 'reply')
  const rate = useCallback(
    async (item, id, value, type = 'rate') => {
      if (!(await call({ type, thread, item, id, value }).catch(() => false)))
        warn('记忆已更新，反馈未保存。')
    },
    [thread],
  )
  const act = useCallback(
    async (type, id, extra = '', version) => {
      if (local) return false
      const ok = await call({ type, thread, id, extra, version }).catch(() => false)
      if (!ok) warn('未执行。请检查 DeepSeek 设置、窗口焦点和任务状态。')
      return ok
    },
    [thread, local],
  )
  const bring = useCallback((text) => {
    const el = box.current
    const next = el.value + (el.value ? '\n' : '') + text + '\n'
    if (next.length > el.maxLength) {
      warn('引用后将超过输入上限，草稿未改动。')
      return
    }
    setDraft(next)
    box.current.focus()
    return true
  }, [])
  useImperativeHandle(editor, () => ({ bring }), [bring])
  const revise = useCallback(
    (id) => {
      if (id) {
        if (!normalDraft.current)
          normalDraft.current = {
            text: box.current.value,
            task: sessionStorage.getItem('lane:' + thread) === 'task',
          }
        setDraft(sessionStorage.getItem('amend:' + id) || '')
      } else if (normalDraft.current) {
        setDraft(normalDraft.current.text)
      }
      setTask(!id && !!normalDraft.current?.task)
      if (!id) normalDraft.current = ''
      targetId(id)
      box.current.focus()
    },
    [thread],
  )
  const bottom = () => {
    stick.current = true
    setAway(false)
    scroller.current.scrollTop = scroller.current.scrollHeight
  }
  useLayoutEffect(() => {
    if (stick.current) {
      if (!expanded.current && items.length - first > 120) setFirst(items.length - 80)
      bottom()
    }
  }, [items, first])
  useLayoutEffect(() => {
    if (!target) sessionStorage.setItem('lane:' + thread, task ? 'task' : 'chat')
  }, [task, target, thread])
  useLayoutEffect(() => {
    const el = box.current
    el.style.height = 'auto'
    el.style.height = Math.min(138, el.scrollHeight) + 'px'
    sessionStorage.setItem(target ? 'amend:' + target : thread, draft)
    if (stick.current) bottom()
  }, [draft, thread, target])
  const submit = async () => {
    if (sending || !draft.trim()) return
    if (task && tasks.filter((x) => x.status === 'running').length >= 2)
      return warn('已有两项后台工作在进行，请稍后再试。')
    warn('')
    setSending(true)
    const version = target ? tasks.find((t) => t.id === target)?.version : undefined
    const result = await submitDraft({ mode, thread, task, text: draft, target, version }, call, box)
    setSending(false)
    if (result.problem) return warn(result.problem)
    if (!result.clear) return
    if (target) {
      sessionStorage.removeItem('amend:' + target)
      revise(null)
    } else {
      setDraft('')
      setTask(false)
      box.current.focus()
    }
  }
  const follow = () => {
    const pos = items.indexOf(latest)
    if (pos < first) {
      setFirst(Math.max(0, pos - 1))
      requestAnimationFrame(() => jump(latest.id))
      return
    }
    jump(latest.id)
  }
  const jump = (id) => {
    const b = document.querySelector('#m' + id + ' .toggle')
    if (b?.getAttribute('aria-expanded') === 'false') b.click()
    requestAnimationFrame(() => b?.scrollIntoView({ block: 'center' }))
  }
  useEffect(() => {
    const key = (e) => {
      if (
        e.key === 'Escape' &&
        !e.isComposing &&
        !composing.current &&
        box.current === document.activeElement
      ) {
        if (task || target) revise(null)
        else if (fg) act('stop', fg.id)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [task, fg, target, act, revise])
  const stop = () => act('stop', fg.id)
  return (
    <main>
      <section
        className="feed"
        ref={scroller}
        onScroll={(e) => {
          const el = e.target
          if (el !== scroller.current) return
          stick.current = el.scrollHeight - el.clientHeight - el.scrollTop < 2
          setAway(!stick.current)
        }}
      >
        {!items.length ? (
          <Welcome name={s.profile.name} />
        ) : (
          <div className="stream">
            {first > 0 && (
              <button
                className="older"
                onClick={() => {
                  expanded.current = true
                  setFirst((n) => Math.max(0, n - 80))
                }}
              >
                查看更早的消息
              </button>
            )}
            {items.slice(first).map((m) => (
              <Row
                key={m.id}
                memories={s.memories}
                rate={rate}
                remember={remember}
                name={s.profile.name}
                {...{ m, local, act, bring, revise }}
                last={m === lastReply || m === latestUser}
              />
            ))}
          </div>
        )}
      </section>
      <footer>
        {away && (
          <button title="回到最新" className="bottom" onClick={bottom}>
            <ArrowDown size={17} />
            回到最新
          </button>
        )}
        {notice && (
          <button className="notice" aria-live="polite" onClick={() => warn('')}>
            {notice} ×
          </button>
        )}
        {latest && (
          <button className="background" onClick={follow}>
            <Layers size={14} />{' '}
            {tasks.some((x) => x.status === 'running')
              ? '后台处理中 · ' + tasks.filter((x) => x.status === 'running').length
              : '最近任务 · ' + latest.phase}
            <ChevronDown size={14} />
          </button>
        )}
        {local && (
          <div className="offline-hint" id="offline-hint">
            仅浏览与整理，不生成或续写。草稿只在本窗口保留，不会转入在线对话。
          </div>
        )}
        {!local && !task && !target && bound.length > 0 && (
          <button className="background" onClick={showAgreements}>
            前台附带 {bound.length} 条固定约定 · 查看或解除
          </button>
        )}
        <div className="composer">
          {target && (
            <button className="amend" onClick={() => revise(null)}>
              补充：{tasks.find((t) => t.id === target)?.request.slice(0, 24)} <X size={14} />
            </button>
          )}
          <textarea
            autoFocus
            ref={box}
            data-draft={target || thread}
            aria-describedby={local ? 'offline-hint' : undefined}
            maxLength={target ? 4000 : 16000}
            rows={1}
            aria-label={local ? '离线草稿' : '消息'}
            title={local ? '离线草稿，不发送' : 'Enter 发送，Shift + Enter 换行'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={() => (composing.current = false)}
            onKeyDown={(e) => {
              if (
                !local &&
                e.key === 'Enter' &&
                !e.shiftKey &&
                !composing.current &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault()
                submit()
              }
            }}
            placeholder={
              local ? '离线草稿 · 如需对话，请在下方启用 DeepSeek…'
                : target ? '补充或纠正这项任务…'
                : task ? '输入后台任务…'
                : fg ? '插话将结束当前回复，开始新一轮…'
                : '输入消息…'
            }
          />
          <div className="actions">
            <button
              className="model"
              title={local ? '选择模型 · 需本人填写密钥' : '在线 · DeepSeek Flash'}
              onClick={showSettings}
            >
              <Radio size={16} />
              {local ? '离线整理 · 选择模型' : 'DeepSeek Flash'}
              <ChevronDown size={13} />
            </button>
            {!local && (
              <>
                <span className="divider" />
                <button
                  className="taskmode"
                  aria-pressed={task}
                  disabled={!!target}
                  title="把下一条消息交给后台"
                  onClick={() => {
                    revise(null)
                    setTask(!task)
                  }}
                >
                  <Layers size={16} />
                  后台任务
                </button>
              </>
            )}
            <span className="space" />
            {fg && (
              <button title="停止回复" className="stop" onClick={stop}>
                <Square size={12} fill="currentColor" />
                停止
              </button>
            )}
            {!local && (
              <button
                title={fg ? '插话' : '发送'}
                disabled={sending || !draft.trim()}
                className="send"
                onClick={submit}
              >
                <ArrowUp size={21} />
              </button>
            )}
          </div>
        </div>
      </footer>
    </main>
  )
}
