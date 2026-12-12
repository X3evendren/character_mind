// Acknowledgement is for this draft only, not for a later edit or another task.
export async function submitDraft({ mode, thread, task, text, target, version }, call, box) {
  if (mode !== 'cloud') return { problem: '离线不发送，草稿保留在本对话。' }
  if (target && text.length > 4000) return { problem: '请把补充要求缩短至 4000 字以内。' }
  const action = target
    ? { type: 'resume', thread, id: target, extra: text, version }
    : { type: 'send', thread, text, task }
  const rejected = { problem: '未确认发送，草稿已保留。请检查 DeepSeek 设置、窗口焦点和任务状态。' }
  try {
    if ((await call(action)) !== true) return rejected
  } catch {
    return rejected
  }
  const el = box.current
  return { clear: !!el && el.value === text && el.dataset.draft === (target || thread) }
}
