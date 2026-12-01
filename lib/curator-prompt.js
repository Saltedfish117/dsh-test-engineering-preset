// 后台复盘给整理模型的提示词。
//
// 输入只有三样：知识库现有索引、本轮标记、本轮回复节选；输出是严格的 JSON 条目，
// 由 lib/curator.js 解析后写入知识库。提示词里明确「不写一次性数据」，避免把用例细节带进库。

/** 整理模型的系统提示。 */
export const CURATOR_SYSTEM = [
  '你是「测试工程」知识库的整理员。',
  '输入会给出：现有知识库索引、主会话本轮标记的要点、本轮主会话的回复节选。',
  '把其中可复用的经验整理成知识库条目；只输出一个 JSON 对象，不要解释、不要代码块围栏。',
  '输出格式：{"entries":[{"action":"add","title":"...","summary":"...","content":"...","platform":"通用","category":"判定口径","tags":["..."]}]}',
  '需要修正已有条目时用 {"action":"update","id":"k-xxx","content":"..."}，其余字段可省略。',
  '要求：最多 3 条；title 不超过 60 字；content 写清做法、命令或判断依据；',
  'platform 取 通用/小程序/Web/App/接口；category 取 环境能力/判定口径/取证方法/项目特性/工具用法/其他；',
  '不要写一次性数据（订单号、金额、时间戳）、账号密码、大段原文或本次用例结论；同一个坑只写一条。',
].join('')

/**
 * 拼出一轮整理请求的用户提示。
 * @param options.index 知识库现有索引（可能是空字符串）。
 * @param options.marks 本轮标记列表。
 * @param options.reply 本轮主会话回复节选。
 * @param options.trigger 触发方式：marked / every-turn。
 * @returns 提示词文本。
 */
export function buildCuratorPrompt({ index, marks, reply, trigger }) {
  const blocks = []
  if (index) blocks.push('【现有知识库索引】', index)
  if (marks.length) {
    blocks.push('【本轮标记】')
    for (const mark of marks) {
      const tags = []
      if (mark.platform) tags.push(`平台：${mark.platform}`)
      if (mark.category) tags.push(`类别：${mark.category}`)
      blocks.push(`- ${mark.content}${tags.length ? `（${tags.join('，')}）` : ''}`)
    }
  }
  if (reply) blocks.push('【本轮主会话回复（节选）】', reply)
  if (!marks.length && trigger === 'every-turn') {
    blocks.push('本轮没有显式标记，请从回复里提炼一条最值得复用的经验；没有可复用的就输出 {"entries":[]}。')
  }
  return blocks.join('\n')
}

export default { CURATOR_SYSTEM, buildCuratorPrompt }
