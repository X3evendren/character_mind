import { scored } from './suggest.mjs'
// Synthetic development examples only. A neighbour can veto a continue,
// never turn a substantive label or an ambiguous tie into an acknowledgement.
const prototypes = [
  ...['嗯，继续', '我在听呢', '嗯哼，你往下聊', '好嘞，您接着讲'].map((text) => ({
    text,
    ack: true,
  })),
  ...[
    '嗯，继续，不过改到周六',
    '改到周六，地点不变，别忘带伞',
    '要预约吗？',
    '那下雨怎么办',
    '为什么',
    '好，顺带算上车费',
    '周日',
    '我不确定',
  ].map((text) => ({ text, ack: false })),
]
export async function agrees(text, signal) {
  const ranked = await scored(text, prototypes, { signal })
  const yes = ranked.find((x) => x.row.ack)
  const no = ranked.find((x) => !x.row.ack)
  return !!yes && !!no && yes.score > no.score
}
// A separate edge keeps a new listening task from cancelling foreground speech.
export function createListener(createEdge, confirm = agrees) {
  const edge = createEdge({ threads: 2 })
  return async function listen(text, { signal, previous } = {}) {
    if (signal?.aborted || typeof text !== 'string' || !text.trim()) return 'turn'
    const context = previous ? '前文：' + JSON.stringify(previous) + '\n插话：' : ''
    let output = ''
    try {
      const answer = await edge.run({
        system: '你是意图分类器。给下面这句话贴上最合适的标签。',
        text: context + JSON.stringify(text) + '\n选项：继续、修改、提问、其他。只输出一个标签。',
        signal,
        delta: (piece) => {
          output += piece
        },
        // Wait for the end of an exact tag; never accept a prefix of an explanation.
        finished: () => output.length > 2,
      })
      if (signal?.aborted || answer !== '继续') return 'turn'
      const trusted = await confirm(text, signal)
      return !signal?.aborted && trusted === true ? 'ack' : 'turn'
    } catch {
      return 'turn'
    }
  }
}
