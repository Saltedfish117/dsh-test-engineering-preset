// 后台复盘：主会话每轮结束后，把标记的要点整理进知识库。
//
// 设计取舍：不常驻 agent。每轮结束触发一次 LLM 调用（与官方 auto-review、mnemon auto-capture 同思路），
// 输入是「知识库索引 + 本轮标记 + 本轮回复节选」，输出 JSON 条目，由 Host 用 knowledge-store 写入。
// 这样不产生额外会话、不占 subagent 名额、不会递归触发，成本也可控。
//
// 触发条件：会话属于 test-engineering 预设、不是子 agent 会话、设置开启，
// 且（trigger=marked 时）本轮有 test_mark 标记。

import { addEntry, listEntries, readKnowledge, renderKnowledgeIndex, updateEntry } from './knowledge-store.js'
import { peekMarks, readSettings, takeMarks } from './curator-store.js'
import { CURATOR_SYSTEM, buildCuratorPrompt } from './curator-prompt.js'

/** 必需服务：llm 用于整理调用；缺它时本插件不激活，知识库本身不受影响。 */
export const inject = ['llm']

/** 正在整理的会话，避免同一会话并发触发。 */
const inFlight = new Set()

/** 单次调用的超时与输出上限。 */
const TIMEOUT_MS = 90_000
const MAX_ENTRIES_PER_RUN = 5


/**
 * 判断一个会话是否由本插件负责复盘。
 * @param session 会话对象。
 * @returns 是否处理。
 */
function isTargetSession(session) {
  if (!session || !session.header) return false
  if (session.header.agentPreset !== 'test-engineering') return false
  // 子 agent / 委派会话不重复复盘，避免层级放大。
  if (session.header.origin === 'subagent') return false
  if ((session.header.delegationDepth ?? 0) > 0) return false
  if (session.header.parentSession) return false
  return true
}

/**
 * 取本轮（turn/start 之后）最后一条 assistant 文本。
 * turn/end 时会话投影里的 openTurnStartSeq 已清空，所以由监听器自己记录起点。
 * @param session 会话对象。
 * @param fromSeq 本轮 turn/start 之后的日志位置。
 * @param limit 最多保留的字符数。
 */
function turnAssistantText(session, fromSeq, limit = 6000) {
  let events = []
  try {
    events = session.snapshotEvents(Math.max(0, fromSeq), session.seq)
  } catch {
    events = []
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event || event.type !== 'assistant/message') continue
    const message = event.data?.message ?? event.data
    const parts = []
    for (const block of message?.content || []) {
      if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
    const text = parts.join('\n').trim()
    if (text) return text.slice(0, limit)
  }
  return lastAssistantText(session, limit)
}

/**
 * 回退：整段历史里最后一条 assistant 文本。
 * @param session 会话对象。
 * @param limit 最多保留的字符数。
 */
function lastAssistantText(session, limit = 6000) {
  let messages = []
  try {
    messages = session.deriveMessages()
  } catch {
    return ''
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'assistant') continue
    const parts = []
    for (const block of message.content || []) {
      if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
    return parts.join('\n').trim().slice(0, limit)
  }
  return ''
}

/**
 * 解析整理模型的路由：设置里的非空值优先，否则跟随当前会话最近一次请求。
 * @param session 会话对象。
 * @param settings 复盘设置。
 * @returns {{ provider?: string, model?: string, reasoningEffort?: string }}
 */
function resolveRoute(session, settings) {
  let config
  try {
    config = session.requestHeader?.()?.config
  } catch {
    config = undefined
  }
  // 指定了模型时不能沿用会话的思考强度：不同模型支持的档位不同，越界会被 llm 直接拒绝
  // （UNSUPPORTED_REASONING_EFFORT），所以只保留用户为该模型显式选过的档位。
  const pinned = Boolean(settings.provider && settings.model)
  const effort = settings.reasoningEffort || (pinned ? '' : config?.reasoningEffort)
  return {
    ...(settings.provider || config?.provider ? { provider: settings.provider || config.provider } : {}),
    ...(settings.model || config?.model ? { model: settings.model || config.model } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
  }
}

/**
 * 判断是否为「目标模型不支持该思考强度」错误。
 * DSH 在发出请求前校验档位，越界时抛 LlmError 且 code 为 UNSUPPORTED_REASONING_EFFORT。
 * @param error 捕获到的异常。
 * @returns 是否属于档位不被支持。
 */
function isUnsupportedEffort(error) {
  if (!error || typeof error !== 'object') return false
  if (error.code === 'UNSUPPORTED_REASONING_EFFORT') return true
  return typeof error.message === 'string' && error.message.includes('does not support reasoning effort')
}
/**
 * 消费一次模型输出：解析 JSON 条目并写入知识库。
 * @param text 模型输出的 JSON 文本。
 * @param baseSessionId 触发整理的会话 id，作为来源记录。
 * @returns {{ added: number, updated: number, skipped: number }}
 */
function applyEntries(text, baseSessionId) {
  const result = { added: 0, updated: 0, skipped: 0 }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ...result, skipped: 1 }
  }
  const items = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.entries) ? parsed.entries : []
  const normalized = items.slice(0, MAX_ENTRIES_PER_RUN)
  const existing = readKnowledge().store.entries
  for (const item of normalized) {
    if (!item || typeof item !== 'object') {
      result.skipped += 1
      continue
    }
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    const content = typeof item.content === 'string' ? item.content.trim() : ''
    if (!title || !content) {
      result.skipped += 1
      continue
    }
    const patch = {
      title,
      summary: typeof item.summary === 'string' ? item.summary : '',
      content,
      platform: typeof item.platform === 'string' ? item.platform : '',
      category: typeof item.category === 'string' ? item.category : '',
      tags: Array.isArray(item.tags) ? item.tags : [],
    }
    if (item.action === 'update' && typeof item.id === 'string' && existing.some((entry) => entry.id === item.id)) {
      try {
        updateEntry(item.id, patch)
        result.updated += 1
      } catch {
        result.skipped += 1
      }
      continue
    }
    try {
      addEntry(patch, 'agent')
      result.added += 1
    } catch (error) {
      // 同名条目会拒绝新增：按错误里给出的 id 改成更新，避免重复堆叠。
      const match = /已存在同名条目\s+(\S+?)[（(]/.exec(error instanceof Error ? error.message : '')
      if (match && existing.some((entry) => entry.id === match[1])) {
        try {
          updateEntry(match[1], patch)
          result.updated += 1
          continue
        } catch {
          // 落到下面记跳过。
        }
      }
      result.skipped += 1
    }
  }
  void baseSessionId
  return result
}

/**
 * 调用模型整理一轮知识。
 * @param ctx 插件上下文（需要 llm 服务）。
 * @param session 主会话。
 * @param BlockAssembler 流组装器。
 * @param signal 取消信号。
 * @returns 整理统计；无法整理时返回 null。
 */
async function curate(ctx, session, BlockAssembler, signal, fromSeq) {
  const settings = readSettings()
  const marks = peekMarks(session.id)
  if (settings.trigger === 'marked' && marks.length === 0) return null
  const route = resolveRoute(session, settings)
  if (!route.provider || !route.model) return null

  const knowledge = readKnowledge().store
  const index = renderKnowledgeIndex(knowledge)
  const reply = turnAssistantText(session, fromSeq)
  const prompt = buildCuratorPrompt({ index, marks, reply, trigger: settings.trigger })

  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  /** 跑一次整理调用：正常收尾返回文本，异常结束或空输出返回 null。 */
  const runOnce = async (nextRoute) => {
    const assembler = new BlockAssembler()
    let finished = false
    for await (const chunk of ctx.llm.stream({
      ...nextRoute,
      system: CURATOR_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      temperature: 0.2,
      sessionId: session.id,
      signal: controller.signal,
    })) {
      if (finished) break
      assembler.push(chunk)
      if (chunk.type === 'finish') {
        finished = true
        if (chunk.reason?.kind !== 'stop') return null
      }
    }
    if (!finished) return null
    const blocks = assembler.blocks()
    const final = blocks[blocks.length - 1]
    if (!final || final.type !== 'text' || typeof final.text !== 'string') return null
    return final.text.trim()
  }

  let text = ''
  try {
    const first = await runOnce(route)
    if (first === null) return null
    text = first
  } catch (error) {
    if (!route.reasoningEffort || !isUnsupportedEffort(error)) return null
    // 用户选的档位可能不被目标模型支持（跟随会话时尤其常见），
    // 丢掉强度按模型默认再试一次，而不是整轮放弃。
    const { reasoningEffort, ...fallback } = route
    try {
      const retried = await runOnce(fallback)
      if (retried === null) return null
      text = retried
    } catch {
      return null
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
  const applied = applyEntries(text, session.id)
  if (applied.added + applied.updated > 0) takeMarks(session.id)
  return applied
}

/**
 * 一轮结束后的入口：过滤会话、串行化、异步整理。
 * 不阻塞回合结束，失败静默（不影响主会话）。
 */
async function onTurnEnd(ctx, session, BlockAssembler, signal, fromSeq) {
  if (!isTargetSession(session)) return
  if (!readSettings().enabled) return
  if (inFlight.has(session.id)) return
  inFlight.add(session.id)
  try {
    await curate(ctx, session, BlockAssembler, signal, fromSeq)
  } catch {
    // 整理失败不影响主会话。
  } finally {
    inFlight.delete(session.id)
  }
}

/**
 * 注册复盘监听。
 * 依赖 llm 服务；拿不到 BlockAssembler 时静默关闭后台整理，不影响知识库本身。
 */
export async function apply(ctx) {
  let BlockAssembler = null
  try {
    const llm = await import('@deepseek-ai/dsh-llm')
    BlockAssembler = llm.BlockAssembler
  } catch {
    return
  }
  if (!BlockAssembler) return

  const lifecycle = new AbortController()
  ctx.effect(() => () => lifecycle.abort())

  // turn/end 时投影已清空本轮起点，所以 turn/start 时自己记住日志位置。
  const turnStarts = new Map()
  ctx.on('session/event', (session, event) => {
    if (!session || !event) return
    if (event.type === 'turn/start') {
      turnStarts.set(session.id, session.seq)
      return
    }
    if (event.type !== 'turn/end') return
    const fromSeq = turnStarts.get(session.id) ?? 0
    turnStarts.delete(session.id)
    void onTurnEnd(ctx, session, BlockAssembler, lifecycle.signal, fromSeq)
  })
}

// 保持命名导出：同时存在 default 时 loader 的 unwrapExports 会只取 default，
// 模块级 inject 会丢失，ctx.llm 就拿不到了。
