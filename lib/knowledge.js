// 「测试工程」知识库的两个入口：系统提示索引注入 + agent 可调用的 test_knowledge 工具。
//
// 与插件页（lib/index.js 的 HTTP 路由）共用 lib/knowledge-store.js 的同一批函数，
// 不在这里另写一套读写逻辑，保证工具、界面、注入看到的是同一份数据。

import {
  CATEGORIES,
  PLATFORMS,
  addEntry,
  getEntries,
  listEntries,
  readKnowledge,
  renderKnowledgeIndex,
  toToolSummary,
  touchEntries,
  updateEntry,
} from './knowledge-store.js'
import { addMark } from './curator-store.js'

/**
 * 必需服务：tools 用于注册 test_knowledge，systemPrompt 用于注入知识库索引。
 * 缺任一服务时本插件保持不激活，不影响预设本身（与 sections 插件的写法一致）。
 */
export const inject = ['tools', 'systemPrompt']

/** 工具名：PTC 模式下以 tools.test_knowledge(...) 调用。 */
const TOOL_NAME = 'test_knowledge'

/** 列表/正文的返回上限：防止一次 list 把整个知识库塞回上下文。 */
const LIST_LIMIT = 50

/** 工具描述：说明四个动作、何时该写回、以及不该写什么。 */
const DESCRIPTION = [
  '读写本模式的知识库：历史测试中验证过的做法、环境坑与项目口径。',
  '遇到与某条相符的场景，先按条目执行；现场与条目冲突时以现场为准，并用 update 修正。',
  '发现可复用的新经验（环境陷阱、正确入口、判定口径、工具用法）时用 add 写回；',
  '不要写本次用例的具体结论、一次性数据、账号密码或大段原文。',
  'list 只返回命中条目的索引（不含正文），取正文用 get。',
].join('')

/**
 * 执行一次工具调用。
 * @param args 模型给出的参数，action 决定其余字段含义。
 * @returns 统一形状 { action, total, entries, message? }：list 不含正文，get/add/update 含正文。
 * @throws 参数不完整、条目不存在、同名重复等业务错误；错误文案会作为工具结果返回给模型。
 */
async function runTool(args) {
  const action = String(args.action || '').trim()
  const { store } = readKnowledge()

  if (action === 'list') {
    const matched = listEntries(store, {
      query: args.query,
      platform: args.platform,
      category: args.category,
    })
    const picked = matched.slice(0, LIST_LIMIT)
    return {
      action,
      total: matched.length,
      entries: picked.map(toToolSummary),
      ...(matched.length > picked.length
        ? { message: `共 ${matched.length} 条，只返回前 ${LIST_LIMIT} 条；请加 query / platform / category 缩小范围。` }
        : {}),
    }
  }

  if (action === 'get') {
    const ids = Array.isArray(args.ids) ? args.ids : []
    if (!ids.length) throw new Error('get 需要 ids；先用 list 查看条目 id')
    const found = getEntries(store, ids)
    if (!found.length) throw new Error(`没有找到条目：${ids.join(', ')}；先用 list 查看可用 id`)
    // 命中计数是给用户看的维护信号，失败不影响读取结果。
    touchEntries(found.map((entry) => entry.id))
    return {
      action,
      total: found.length,
      entries: found.map((entry) => ({ ...toToolSummary(entry), content: entry.content })),
    }
  }

  if (action === 'add') {
    if (!args.title || !args.content) throw new Error('add 需要 title 与 content')
    const { entry } = addEntry(
      {
        title: args.title,
        summary: args.summary,
        content: args.content,
        category: args.category,
        platform: args.platform,
        tags: args.tags,
      },
      'agent',
    )
    return {
      action,
      total: 1,
      entries: [{ ...toToolSummary(entry), content: entry.content }],
      message: `已写入 ${entry.id}。用户可在左侧导航的知识库页看到并编辑这条知识。`,
    }
  }

  if (action === 'update') {
    if (!args.id) throw new Error('update 需要 id；先用 list 定位条目')
    const { entry } = updateEntry(args.id, {
      title: args.title,
      summary: args.summary,
      content: args.content,
      category: args.category,
      platform: args.platform,
      tags: args.tags,
      enabled: args.enabled,
    })
    return {
      action,
      total: 1,
      entries: [{ ...toToolSummary(entry), content: entry.content }],
      message: `已更新 ${entry.id}${entry.enabled ? '' : '（已停用）'}。`,
    }
  }

  throw new Error(`未知 action：${action}；只支持 list / get / add / update`)
}

/**
 * 工具定义：parameters 与 output.schema 都是标准 JSON Schema。
 * 这里不用 dsh-tools 的 defineTool，避免插件依赖 Harness 内部包；register() 只要求
 * output.render 存在、schema 是受支持的标准 JSON Schema，参数校验因此放在 execute 里做。
 */
const DEFINITION = {
  name: TOOL_NAME,
  description: DESCRIPTION,
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: {
        type: 'string',
        enum: ['list', 'get', 'add', 'update'],
        description: 'list 查索引 | get 取正文 | add 写回新知识 | update 修正或停用已有知识。',
      },
      query: {
        type: 'string',
        description: 'list 用：关键词，匹配标题、摘要、正文与标签。',
      },
      platform: {
        type: 'string',
        enum: [...PLATFORMS],
        description: 'list / add / update 用：适用端，与端无关的填「通用」。',
      },
      category: {
        type: 'string',
        enum: [...CATEGORIES],
        description: 'list / add / update 用：知识类别。',
      },
      ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'get 用：要取正文的条目 id 列表。',
      },
      id: {
        type: 'string',
        description: 'update 用：要修改的条目 id。',
      },
      title: {
        type: 'string',
        description: 'add 必填、update 可选：一句话说清这条知识解决什么问题。',
      },
      summary: {
        type: 'string',
        description: '可选：不超过 200 字的摘要，注入索引时显示；不填取正文第一行。',
      },
      content: {
        type: 'string',
        description: 'add 必填、update 可选：具体做法、命令、判断依据；可含代码块。',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：最多 8 个标签，便于检索，例如 weapp、order、支付。',
      },
      enabled: {
        type: 'boolean',
        description: 'update 用：false 表示停用（条目过时但暂不删除），true 表示重新启用。',
      },
    },
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'total', 'entries'],
      properties: {
        action: { type: 'string' },
        total: { type: 'integer' },
        entries: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'title', 'summary', 'platform', 'category', 'tags', 'enabled'],
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              summary: { type: 'string' },
              platform: { type: 'string' },
              category: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              enabled: { type: 'boolean' },
              content: { type: 'string' },
            },
          },
        },
        message: { type: 'string' },
      },
    },
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
  },
  execute: (args) => runTool(args),
}

/**
 * 标记工具：主会话只把要点记下来，由后台复盘 agent 整理成知识库条目。
 * 这样主会话不用花时间组织条目，也不会打断测试流程。
 */
const MARK_DEFINITION = {
  name: 'test_mark',
  description: [
    '把本轮值得沉淀的测试经验标记一下，交给后台复盘 agent 整理进知识库。',
    '只需一句话说清要点（做法、坑、口径），不必自己写条目；',
    '没有标记时后台不会整理，所以遇到关键经验就标记。',
  ].join(''),
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['content'],
    properties: {
      content: {
        type: 'string',
        description: '一句话说清值得沉淀的要点：某端的正确做法、踩过的坑、接口字段口径或环境限制。',
      },
      platform: {
        type: 'string',
        enum: [...PLATFORMS],
        description: '可选：适用端，不确定就不填。',
      },
      category: {
        type: 'string',
        enum: [...CATEGORIES],
        description: '可选：知识类别，不确定就不填。',
      },
    },
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'pending'],
      properties: {
        ok: { type: 'boolean' },
        pending: { type: 'integer', description: '当前会话累计待整理的标记数量。' },
      },
    },
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
  },
  execute: (args, exec) => {
    const sessionId = exec?.agent?.session?.id
    if (!sessionId) throw new Error('test_mark 需要会话上下文')
    const pending = addMark(sessionId, {
      content: args.content,
      platform: args.platform || '',
      category: args.category || '',
    })
    return { ok: true, pending }
  },
}

/**
 * 注册知识库工具、标记工具与索引注入。
 * 都挂在预设作用域：只有「测试工程」会话可见，普通会话不受影响。
 */
export function apply(ctx) {
  // 索引每次组装重新求值：agent 写回或用户改完，下一轮请求即生效。
  ctx.effect(() =>
    ctx.systemPrompt.section({
      name: 'preset:test-engineering:knowledge',
      order: 910,
      interpolate: false,
      text: () => {
        try {
          return renderKnowledgeIndex(readKnowledge().store)
        } catch {
          // 读取异常时宁可不注入，也不要打断本次请求。
          return ''
        }
      },
    }),
  )
  ctx.effect(() => ctx.tools.register(DEFINITION))
  ctx.effect(() => ctx.tools.register(MARK_DEFINITION))
}
