// Plain constants shared by preview and runner. No renderer-supplied prompt or settings.
export const comparisonPlan = Object.freeze({
  model: 'deepseek-flash',
  limit: 4,
  background: '周五下午三点在东馆看展',
  questions: Object.freeze([
    '改到周六，地点不变，别忘带伞',
    '改到周六，地点不变，别忘带伞。可以用一句自然的话告诉同行的朋友，保留时间和地点吗？',
  ]),
})
// One diagnostic run replaces (never adds to) the second A/B pair.
export const flashJudgments = Object.freeze(
  [
    {
      title: '取忆判断',
      system: '你是信息检索助手。',
      text: '问题：那架旧钢琴是什么牌子？\n资料：家里那架旧钢琴是姨妈送的。\n可以从资料中找到答案吗？只回答能或不能。',
    },
    {
      title: '插话判断',
      system: '你是意图分类器。给下面这句话贴上最合适的标签。',
      text: '"好啊，顺便加一份素餐"\n选项：继续、修改、提问、其他。只输出一个标签。',
    },
  ].map((x) => Object.freeze(x)),
)
