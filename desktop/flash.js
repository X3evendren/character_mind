'use strict'
const el = (id) => document.getElementById(id)
const key = el('key'),
  go = el('go'),
  cancel = el('cancel'),
  share = el('share'),
  state = el('state')
const plus = location.hash === '#extended'
if (plus) {
  document.title = 'Character Mind · Flash 扩展测试'
  document.querySelector('h1').textContent = 'Flash 扩展测试 · 最多 47 次'
  const p = document.createElement('p')
  p.textContent =
    '05–47　另测两段真实连续对话（7 轮）、12 次插话和 24 次资料判断。已包含前四项，无需重复运行。'
  document.querySelector('section').append(p)
  el('billing').textContent =
    '仅向 api.deepseek.com 发送虚构题及本次虚构多轮的模型前答。模型 deepseek-flash。按你的账户计费，请确认套餐适用；最多 47 次，每次最多输出 256 tokens，不重试。可随时停止，已发请求可能计费。'
  go.textContent = '确认计费并开始（最多 47 次）'
  window.mind.listen(({ current }) => {
    if (busy) state.textContent = '进行中：第 ' + current + ' / 47 次请求…'
  })
}
let busy = false
key.oninput = () => {
  go.disabled = !key.value.trim() || key.value.length > 512
}
cancel.onclick = async () => {
  if (!busy) {
    window.close()
    return
  }
  state.textContent = '正在停止后续请求…'
  await window.mind.call({ type: 'cancel' })
}
go.onclick = async (e) => {
  if (!e.isTrusted || busy || go.disabled) return
  busy = true
  go.disabled = true
  go.hidden = true
  const running = window.mind.call({ type: 'run', confirmed: true, plus, key: key.value })
  key.value = ''
  el('setup').hidden = true
  state.textContent = plus
    ? '正在进行 Flash 扩展测试，最长约 10 分钟…'
    : '正在进行 Flash 对照，最长约 135 秒…'
  cancel.textContent = '停止后续请求'
  const r = await running.catch(() => null)
  busy = false
  cancel.textContent = '不交回，直接关闭'
  if (!r) {
    state.textContent = '本次未取得可展示的结果，已发请求可能计费。'
    return
  }
  state.textContent =
    (r.ok ? '对照完成。' : r.message) + ' 请求计数：' + r.calls + '。请检查后决定是否交回本轮对话。'
  function add(title, x) {
    if (!x?.answer) return
    const p = document.createElement('p')
    p.textContent = title + ' · ' + x.ms + ' ms' + (x.truncated ? ' · 截断' : '') + '：' + x.answer
    el('results').append(p)
  }
  add('直问', r.rows[0]?.direct)
  add('Agent', r.rows[0]?.agent)
  for (const item of r.judgments || []) add(item.title, item)
  if (r.additional) {
    const sum = document.createElement('p')
    sum.textContent = '扩展组已收到 ' + r.additional.length + ' 条，逐条内容见下方预览。'
    el('results').append(sum)
  }
  el('detail').textContent = JSON.stringify(r, null, 2)
  el('preview').hidden = false
  share.hidden = false
}
share.onclick = async (e) => {
  if (!e.isTrusted || busy) return
  share.disabled = true
  if (!(await window.mind.call({ type: 'share', confirmed: true }))) share.disabled = false
}
