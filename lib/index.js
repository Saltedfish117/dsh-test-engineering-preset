// bundle 的 Host 半：给界面提供通用指令小节的读写接口。
//
// 界面用同源 fetch 访问 /api/test-engineering-sections/*；路由声明 auth: 'required'，
// 由 webServer 先完成 peer 鉴权。数据本身落在 lib/store.js 描述的 JSON 文件里。

import fs from 'node:fs'
import path from 'node:path'

import { countMarks, readSettings, updateSettings } from './curator-store.js'
import { CATEGORIES, PLATFORMS, knowledgePath, readKnowledge, saveEntries } from './knowledge-store.js'
import { effectiveIds, readState, resetSessionChoice, saveSections, setSessionChoice, statePath } from './store.js'

/** 预设 id，用于判断某个会话是否属于本模式。 */
const PRESET_ID = 'test-engineering'
/** 路由前缀：kind 为 prefix，因此 /state、/sections 等后缀都落到同一个 handler。 */
const ROUTE = '/api/test-engineering-sections'
/** 知识库接口前缀；与通用规则接口分开注册，便于单独控制读写范围。 */
const KNOWLEDGE_ROUTE = '/api/test-engineering-knowledge'

/** 临时诊断：把每次 state 请求的归属判断追加到 debug.log，便于排查会话侧按钮不显示。 */
function debugLog(entry) {
  try {
    const dir = path.dirname(statePath())
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'debug.log'), `${new Date().toISOString()} ${JSON.stringify(entry)}\n`, 'utf8')
  } catch {
    // 诊断日志失败不影响主流程。
  }
}

/** 返回 JSON 响应；统一禁用缓存，避免界面读到旧的配置。 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

/** 读完请求体并解析 JSON；空体当作 {}。 */
async function readJsonBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (!chunks.length) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  return JSON.parse(text)
}

/**
 * 拼出界面需要的快照。
 * @param sessionId 会话 id；缺省时只返回全局信息（插件页使用）。
 * @returns {{ sections, selectedIds, applicable, presetId, error }}
 */
function snapshot(sessions, sessionId) {
  const { store, error } = readState()
  const session = sessionId ? sessions?.get(sessionId) : undefined
  const presetId = session?.header?.agentPreset ?? null
  const applicable = sessionId ? (session ? presetId === PRESET_ID : true) : false
  debugLog({
    sessionId: sessionId ?? null,
    hasSession: Boolean(session),
    presetId,
    applicable,
    sections: store.sections.length,
    liveSessions: sessions ? sessions.list().length : -1,
  })
  return {
    sections: store.sections,
    selectedIds: effectiveIds(store, sessionId),
    // 没有会话时（插件页）不判断归属；有会话时只有本预设才在会话行显示按钮。
    // 会话尚未进入内存存储（例如新会话草稿）时先放行，避免新模式新建会话看不到入口。
    applicable,
    presetId,
    error,
  }
}

export function apply(ctx) {
  // webServer 是可选服务：没有它（或尚未激活）时本插件保持不激活，不影响预设本身。
  ctx.inject(['webServer'], (ctx) => {
    const sessions = ctx.get('sessions')

    const handler = async (req, res) => {
      const url = new URL(req.url, 'http://localhost')
      const action = url.pathname.slice(ROUTE.length).replace(/^\/+/, '')

      try {
        if (req.method === 'GET' && action === 'state') {
          const sessionId = url.searchParams.get('sessionId') || undefined
          sendJson(res, 200, { ok: true, ...snapshot(sessions, sessionId) })
          return
        }

        if (req.method === 'POST' && action === 'sections') {
          const body = await readJsonBody(req)
          const store = saveSections(Array.isArray(body.sections) ? body.sections : [])
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
          sendJson(res, 200, {
            ok: true,
            sections: store.sections,
            selectedIds: effectiveIds(store, sessionId),
            error: null,
          })
          return
        }

        if (req.method === 'POST' && action === 'choice') {
          const body = await readJsonBody(req)
          if (typeof body.sessionId !== 'string' || !body.sessionId) {
            sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
            return
          }
          const store = setSessionChoice(body.sessionId, Array.isArray(body.ids) ? body.ids : [])
          sendJson(res, 200, {
            ok: true,
            sections: store.sections,
            selectedIds: effectiveIds(store, body.sessionId),
            error: null,
          })
          return
        }

        if (req.method === 'POST' && action === 'reset') {
          const body = await readJsonBody(req)
          if (typeof body.sessionId !== 'string' || !body.sessionId) {
            sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
            return
          }
          const store = resetSessionChoice(body.sessionId)
          sendJson(res, 200, {
            ok: true,
            sections: store.sections,
            selectedIds: effectiveIds(store, body.sessionId),
            error: null,
          })
          return
        }

        sendJson(res, 404, { ok: false, error: '未知接口' })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }

    // 兼容仍访问 /models 的旧客户端；同样使用会话目录，绝不从 listModels 猜测档位。
    const MODELS_TTL = 60_000
    let modelCatalog = null

    /**
     * 知识库接口。
     * 插件页需要全部条目（含正文）做编辑与排序，所以整份读写；
     * 与 test_knowledge 工具共用 knowledge-store.js 的函数，避免两套逻辑。
     */
    const knowledgeHandler = async (req, res) => {
      const url = new URL(req.url, 'http://localhost')
      const action = url.pathname.slice(KNOWLEDGE_ROUTE.length).replace(/^\/+/, '')

      try {
        // 模型目录：给「自动复盘」的模型下拉用；单个 provider 失败不影响其它。
        if (req.method === 'GET' && action === 'models') {
          if (modelCatalog && Date.now() - modelCatalog.at < MODELS_TTL) {
            sendJson(res, 200, { ok: true, groups: modelCatalog.groups })
            return
          }
          const controller = ctx.get('sessionController')
          if (!controller) {
            sendJson(res, 503, { ok: false, error: '会话模型目录暂不可用' })
            return
          }
          const { groups: nativeGroups, failures } = await controller.modelCatalog()
          const groups = nativeGroups.map(({ id, name, models }) => ({
            provider: id, name, models: models.map((model) => ({
              id: model.id, name: model.name, ...(model.reasoning || {}),
            })),
          }))
          if (groups.length && !failures.length) modelCatalog = { at: Date.now(), groups }
          if (!groups.length && failures.length) {
            sendJson(res, 503, { ok: false, error: '模型目录读取失败，请重试' })
            return
          }
          sendJson(res, 200, { ok: true, groups })
          return
        }

        if (req.method === 'GET' && action === 'state') {
          const { store, error } = readKnowledge()
          sendJson(res, 200, {
            ok: true,
            entries: store.entries,
            updatedAt: store.updatedAt,
            categories: [...CATEGORIES],
            platforms: [...PLATFORMS],
            // 知识库是文件化的，界面直接显示目录，方便用户去编辑器或 git 里查看。
            directory: knowledgePath(),
            // 后台复盘设置与待整理标记数，页面用它们渲染「自动复盘」区。
            settings: readSettings(),
            pendingMarks: countMarks(),
            error,
          })
          return
        }

        if (req.method === 'POST' && action === 'entries') {
          const body = await readJsonBody(req)
          const store = saveEntries(Array.isArray(body.entries) ? body.entries : [])
          sendJson(res, 200, { ok: true, entries: store.entries, updatedAt: store.updatedAt, error: null })
          return
        }

        if (req.method === 'POST' && action === 'settings') {
          const body = await readJsonBody(req)
          const patch = body.settings && typeof body.settings === 'object' ? body.settings : body
          const settings = updateSettings(patch)
          sendJson(res, 200, { ok: true, settings })
          return
        }

        sendJson(res, 404, { ok: false, error: '未知接口' })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }

    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: ROUTE, auth: 'required', handler }))
    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: KNOWLEDGE_ROUTE, auth: 'required', handler: knowledgeHandler }))
  })
}
