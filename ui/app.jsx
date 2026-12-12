import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PanelLeft, SquarePen, Settings2 } from 'lucide-react'
import { Preferences, HistoryPanel } from './panels.jsx'
import { Chat } from './chat.jsx'
import './style.css'
const call = (a) => window.mind.call(a)
function apply(p, x) {
  if (x.type === 'snapshot') return x
  if (!p) return p
  if (x.type === 'profile') return { ...p, profile: x.profile }
  if (p.thread !== (x.thread ?? x.item?.thread)) return p
  if (x.type === 'memories') return { ...p, memories: x.memories }
  if (x.type === 'append')
    return {
      ...p,
      items: p.items.concat(x.items),
      threads: [x.threadInfo, ...p.threads.filter((t) => t.id !== p.thread)],
    }
  if (x.type === 'item')
    return { ...p, items: p.items.map((m) => (m.id === x.item.id ? x.item : m)) }
  return p
}
function App() {
  const [s, set] = useState(null),
    [panel, toggle] = useState(false),
    [settings, options] = useState(null),
    [checking, setChecking] = useState(false),
    [report, setReport] = useState(null)
  const editor = useRef(null)
  const remember = useCallback((source) => options({ tab: 'memory', source }), [])
  useEffect(() => {
    const un = window.mind.listen((x) => set((p) => apply(p, x)))
    call({ type: 'init' })
      .then(set)
      .catch(() => set({ failed: true }))
    return un
  }, [])
  if (!s) return null
  if (s.failed)
    return (
      <p role="alert" className="nothing">
        对话未能加载。请重新打开程序。
      </p>
    )
  const { thread, items, threads, archives, mode } = s
  const change = (type, id) => {
    if (thread !== id) call({ type, id, thread })
    toggle(false)
  }
  const usage = items.reduce(
    (sum, m) =>
      m.usage ? { hit: sum.hit + m.usage.hit, in: sum.in + m.usage.hit + m.usage.miss } : sum,
    { hit: 0, in: 0 },
  )
  return (
    <>
      <header>
        <button title="对话记录" onClick={() => toggle(!panel)}>
          <PanelLeft size={18} />
        </button>
        <div className="brand">Character Mind</div>
        <button title="新对话" onClick={() => change('new')}>
          <SquarePen size={17} />
        </button>
        <span className="space" />
        <button title="设置" onClick={() => options({ tab: 'role' })}>
          <Settings2 size={18} />
        </button>
      </header>
      <Chat key={thread} s={s} editor={editor} remember={remember} showSettings={() => options({ tab: 'model' })} showAgreements={() => options({ tab: 'memory' })} />
      {panel && (
        <HistoryPanel
          {...{ threads, archives, thread, mode, change }}
          close={() => toggle(false)}
        />
      )}
      {settings && (
        <Preferences
          thread={thread}
          quote={(text) => editor.current?.bring(text)}
          memories={s.memories}
          profile={s.profile}
          initial={settings.tab}
          source={settings.source}
          result={report}
          setResult={setReport}
          checking={checking}
          setChecking={setChecking}
          local={mode === 'local'}
          usage={usage}
          close={() => options(null)}
        />
      )}
    </>
  )
}
createRoot(document.querySelector('#root')).render(<App />)
