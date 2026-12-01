// 后台复盘（知识整理）的设置与待整理标记。
//
// 存 $DSH_HOME/storages/dsh-test-engineering-preset/curator.json，结构：
//   {
//     version: 1,
//     settings: { enabled, trigger, provider, model, reasoningEffort },
//     marks: { [sessionId]: [{ id, content, platform, category, createdAt }] }
//   }
//
// marks 是主会话用 test_mark 工具写下的「待整理知识」；后台复盘 agent 消费后清空。
// settings 里的模型字段为空字符串表示「跟随当前会话」。

import fs from 'node:fs'
import path from 'node:path'

import { storageDir } from './store.js'

/** 触发方式：marked = 只有主会话标记过才复盘；every-turn = 每轮都复盘（更耗 token）。 */
export const TRIGGERS = ['marked', 'every-turn']

/**
 * 思考强度的可选值随模型而变（来自 llm 的 model.reasoning.efforts），这里不写死枚举，
 * 只限制长度；空字符串表示跟随会话/模型默认。
 */
export const EFFORT_LIMIT = 40

/** 单条标记的长度上限。 */
export const MARK_LIMIT = 2000

/** curator.json 的绝对路径。 */
export function curatorPath() {
  return path.join(storageDir(), 'curator.json')
}

/** 一份默认配置。 */
function emptyStore() {
  return {
    version: 1,
    settings: {
      enabled: true,
      trigger: 'marked',
      provider: '',
      model: '',
      reasoningEffort: '',
    },
    marks: {},
    updatedAt: new Date().toISOString(),
  }
}

/** 把外部数据整理成合法设置。 */
function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: source.enabled !== false,
    trigger: TRIGGERS.includes(source.trigger) ? source.trigger : 'marked',
    provider: typeof source.provider === 'string' ? source.provider.trim().slice(0, 80) : '',
    model: typeof source.model === 'string' ? source.model.trim().slice(0, 120) : '',
    reasoningEffort:
      typeof source.reasoningEffort === 'string' ? source.reasoningEffort.trim().slice(0, EFFORT_LIMIT) : '',
  }
}

/** 生成本地唯一标记 id。 */
function newMarkId() {
  return `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

/** 把外部数据整理成合法标记；缺 content 的丢弃。 */
function normalizeMark(raw) {
  if (!raw || typeof raw !== 'object') return null
  const content = String(raw.content ?? '').trim().slice(0, MARK_LIMIT)
  if (!content) return null
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newMarkId(),
    content,
    platform: typeof raw.platform === 'string' ? raw.platform : '',
    category: typeof raw.category === 'string' ? raw.category : '',
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString(),
  }
}

/** 规范化整份存储。 */
export function normalizeCurator(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const marks = {}
  if (source.marks && typeof source.marks === 'object') {
    for (const [sessionId, list] of Object.entries(source.marks)) {
      if (!Array.isArray(list)) continue
      const cleaned = list.map(normalizeMark).filter(Boolean)
      if (cleaned.length) marks[sessionId] = cleaned
    }
  }
  return {
    version: 1,
    settings: normalizeSettings(source.settings),
    marks,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : new Date().toISOString(),
  }
}

// 单进程缓存：按 mtime 失效。
let cache = { path: '', mtimeMs: -1, store: emptyStore(), error: null }

/** 读取设置与标记（带缓存）。 */
export function readCurator() {
  const file = curatorPath()
  let stat
  try {
    stat = fs.statSync(file)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      cache = { path: file, mtimeMs: -1, store: emptyStore(), error: null }
      return { store: cache.store, error: null }
    }
    throw error
  }
  if (cache.path === file && cache.mtimeMs === stat.mtimeMs) {
    return { store: cache.store, error: cache.error }
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    cache = { path: file, mtimeMs: stat.mtimeMs, store: normalizeCurator(parsed), error: null }
  } catch (error) {
    cache = {
      ...cache,
      path: file,
      mtimeMs: stat.mtimeMs,
      error: `复盘配置解析失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
  return { store: cache.store, error: cache.error }
}

/** 原子写入整份存储。 */
export function writeCurator(store) {
  const file = curatorPath()
  const next = normalizeCurator({ ...store, updatedAt: new Date().toISOString() })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  const stat = fs.statSync(file)
  cache = { path: file, mtimeMs: stat.mtimeMs, store: next, error: null }
  return next
}

/** 读出、修改、写回。 */
export function updateCurator(mutator) {
  const { store } = readCurator()
  const draft = structuredClone(store)
  const next = mutator(draft) || draft
  return writeCurator(next)
}

/** 读取设置。 */
export function readSettings() {
  return readCurator().store.settings
}

/** 更新设置（只覆盖传入字段）。 */
export function updateSettings(patch) {
  return updateCurator((store) => {
    store.settings = normalizeSettings({ ...store.settings, ...patch })
    return store
  }).settings
}

/** 给某个会话追加一条待整理标记，返回该会话当前的待整理数量。 */
export function addMark(sessionId, mark) {
  const normalized = normalizeMark(mark)
  if (!normalized) throw new Error('标记内容不能为空')
  if (!sessionId) throw new Error('缺少会话 id，无法记录标记')
  const next = updateCurator((store) => {
    const list = Array.isArray(store.marks[sessionId]) ? store.marks[sessionId] : []
    list.push(normalized)
    store.marks[sessionId] = list
    return store
  })
  return (next.marks[sessionId] || []).length
}

/** 读取某会话的待整理标记（不清空）。 */
export function peekMarks(sessionId) {
  const list = readCurator().store.marks[sessionId]
  return Array.isArray(list) ? list : []
}

/** 取出并清空某会话的待整理标记；后台复盘 agent 消费时调用。 */
export function takeMarks(sessionId) {
  const { store } = readCurator()
  const list = Array.isArray(store.marks[sessionId]) ? store.marks[sessionId] : []
  if (!list.length) return []
  updateCurator((draft) => {
    delete draft.marks[sessionId]
    return draft
  })
  return list
}

/** 统计所有会话的待整理标记数，用于页面展示。 */
export function countMarks() {
  const { store } = readCurator()
  let total = 0
  for (const list of Object.values(store.marks)) total += list.length
  return total
}

export default {
  TRIGGERS,
  EFFORT_LIMIT,
  MARK_LIMIT,
  curatorPath,
  normalizeCurator,
  readCurator,
  writeCurator,
  updateCurator,
  readSettings,
  updateSettings,
  addMark,
  peekMarks,
  takeMarks,
  countMarks,
}
