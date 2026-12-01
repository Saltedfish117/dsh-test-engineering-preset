// 「测试工程」知识库：文件化存储、规范化、检索与注入文本生成。
//
// 存储形态 v2：每条知识一个 Markdown 文件，放在
//   $DSH_HOME/storages/dsh-test-engineering-preset/knowledge/
// 文件名 <标题>-<id>.md，正文是知识内容，开头用 front matter 记录元信息
// （title / summary / platform / category / tags / enabled / source / order / hits / ...）。
// 这样知识库可以直接在编辑器、文件管理器与 git 里看和改；插件页与 test_knowledge
// 工具读写的是同一批文件。
//
// 旧版单文件 knowledge.json 会在首次读取时自动拆成文件，并原样改名备份为
// knowledge.json.migrated-<时间戳>，不删除数据。
//
// 注入（lib/knowledge.js 的 systemPrompt section）只读索引：标题 + 摘要 + 分类，
// 受 LIMITS.inject 限制；全文按需用 test_knowledge 的 get 取。

import fs from 'node:fs'
import path from 'node:path'

import { storageDir } from './store.js'

/** 条目字段上限，与界面提示、工具描述保持一致。 */
export const LIMITS = {
  /** 条目总数上限，超出时拒绝新增（先让用户清理过期条目）。 */
  entries: 300,
  title: 60,
  summary: 200,
  content: 8000,
  tags: 8,
  tag: 24,
  /** 注入索引的总字符预算，超出部分只提示数量，不进上下文。 */
  inject: 4200,
}

/** 固定分类：界面按它筛选，工具按它归类；新增类别需要同时检查两端的枚举。 */
export const CATEGORIES = ['环境能力', '判定口径', '取证方法', '项目特性', '工具用法', '其他']

/** 固定平台：'通用' 表示与端无关的规则或坑。 */
export const PLATFORMS = ['通用', '小程序', 'Web', 'App', '接口']

/** 来源枚举：agent = 运行中写回，user = 插件页手写，import = 从文本导入。 */
export const SOURCES = ['agent', 'user', 'import']

const DEFAULT_CATEGORY = '其他'
const DEFAULT_PLATFORM = '通用'

/** front matter 的分隔符与文件后缀，读写共用。 */
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/
const FILE_EXT = '.md'

/** 知识库目录：每条知识一个 .md 文件。 */
export function knowledgePath() {
  return path.join(storageDir(), 'knowledge')
}

/** 旧版单文件存储路径，仅在迁移时使用。 */
export function legacyKnowledgePath() {
  return path.join(storageDir(), 'knowledge.json')
}

/** 生成本地唯一条目 id：时间戳 + 随机后缀，编辑内容时保持不变。 */
export function newEntryId() {
  return `k-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

/** 把值压成单行：标题、摘要、标签都不允许换行，避免文件名与注入列表被破坏。 */
function cleanLine(value, max) {
  return String(value ?? '').replace(/\s*\n+\s*/g, ' ').trim().slice(0, max)
}

/** 取正文第一段非空行，用作摘要的兜底。 */
function firstLine(text, max) {
  const line = String(text || '').split('\n').find((item) => item.trim())
  return (line || '').trim().slice(0, max)
}

/**
 * 把标题变成可用的文件名片段。
 * 去掉 Windows 非法字符，空白压成 -，保留中文，长度截断；空标题回落到 entry。
 */
function slugOf(title) {
  const cleaned = String(title || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^\.+|-+$/g, '')
    .slice(0, 40)
  return cleaned || 'entry'
}

/** 一条知识对应的文件路径：<标题>-<id>.md；标题变化时文件名随之变化，读取仍按 id 识别。 */
function entryFile(entry) {
  return path.join(knowledgePath(), `${slugOf(entry.title)}-${entry.id}${FILE_EXT}`)
}

// 单进程缓存：文件集合或任一文件 mtime 变化时重新解析。
let cache = { signature: '', store: emptyKnowledge(), error: null }

/** 一份空存储（未创建文件时的默认值）。 */
function emptyKnowledge() {
  return { version: 2, entries: [], updatedAt: new Date().toISOString() }
}

/** 一条新条目的默认状态：启用、无命中记录。 */
function emptyEntry() {
  const now = new Date().toISOString()
  return {
    enabled: true,
    hits: 0,
    lastUsedAt: null,
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * 把任意外部数据整理成合法条目。
 * @param raw 待整理的数据（来自文件、界面或工具参数）。
 * @param index 位置，用于补齐 order。
 * @returns 合法条目；标题或正文为空时返回 null，表示丢弃该条。
 */
export function normalizeEntry(raw, index) {
  if (!raw || typeof raw !== 'object') return null
  const title = cleanLine(raw.title, LIMITS.title)
  const content = String(raw.content ?? '').trim().slice(0, LIMITS.content)
  if (!title || !content) return null
  const base = emptyEntry()
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((tag) => cleanLine(tag, LIMITS.tag)).filter(Boolean))].slice(0, LIMITS.tags)
    : []
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newEntryId(),
    title,
    // 摘要允许用户手写；没写就取正文第一行，保证注入索引有可读的定位信息。
    summary: cleanLine(raw.summary, LIMITS.summary) || firstLine(content, LIMITS.summary),
    content,
    category: CATEGORIES.includes(raw.category) ? raw.category : DEFAULT_CATEGORY,
    platform: PLATFORMS.includes(raw.platform) ? raw.platform : DEFAULT_PLATFORM,
    tags,
    enabled: raw.enabled !== false,
    source: SOURCES.includes(raw.source) ? raw.source : 'user',
    order: Number.isFinite(raw.order) ? Number(raw.order) : index,
    hits: Number.isInteger(raw.hits) && raw.hits > 0 ? raw.hits : 0,
    lastUsedAt: typeof raw.lastUsedAt === 'string' && raw.lastUsedAt ? raw.lastUsedAt : base.lastUsedAt,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : base.createdAt,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : base.updatedAt,
  }
}

/**
 * 规范化整份存储：丢弃不合法条目、修正重复 id、按 order 重排。
 * @param raw 已解析的条目集合（可能来自旧版本或界面提交）。
 */
export function normalizeKnowledge(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const entries = []
  const seen = new Set()
  if (Array.isArray(source.entries)) {
    for (let index = 0; index < source.entries.length; index += 1) {
      const entry = normalizeEntry(source.entries[index], index)
      if (!entry) continue
      // 重复 id 会让工具和界面指向同一条；重新生成，保证 id 唯一。
      if (seen.has(entry.id)) entry.id = newEntryId()
      seen.add(entry.id)
      entries.push(entry)
    }
  }
  entries.sort((a, b) => a.order - b.order)
  entries.forEach((entry, index) => {
    entry.order = index
  })
  return {
    version: 2,
    entries: entries.slice(0, LIMITS.entries),
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : new Date().toISOString(),
  }
}

/**
 * 序列化一个条目：front matter 用 JSON 值，正文放在分隔线之后。
 * @returns 可直接写入的 Markdown 文本。
 */
function serializeEntry(entry) {
  const fields = [
    ['id', entry.id],
    ['title', entry.title],
    ['summary', entry.summary],
    ['platform', entry.platform],
    ['category', entry.category],
    ['tags', entry.tags],
    ['enabled', entry.enabled],
    ['source', entry.source],
    ['order', entry.order],
    ['hits', entry.hits],
    ['lastUsedAt', entry.lastUsedAt],
    ['createdAt', entry.createdAt],
    ['updatedAt', entry.updatedAt],
  ]
  const head = fields.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join('\n')
  return `---\n${head}\n---\n\n${entry.content}\n`
}

/**
 * 解析一个知识文件：front matter 逐行按 JSON 解析，正文取分隔线之后的内容。
 * 手工编辑写坏时返回 null，由调用方跳过该文件并给出提示。
 */
function parseEntryFile(text) {
  const match = FRONT_MATTER.exec(text)
  if (!match) return null
  const raw = {}
  for (const line of match[1].split(/\r?\n/)) {
    const index = line.indexOf(': ')
    if (index <= 0) continue
    try {
      const key = JSON.parse(line.slice(0, index))
      raw[key] = JSON.parse(line.slice(index + 2))
    } catch {
      // 单行解析失败不影响其它字段，缺字段由 normalizeEntry 兜底。
    }
  }
  raw.content = text.slice(match[0].length).replace(/^\r?\n/, '').trimEnd()
  return raw
}

/** 列出知识目录下所有 .md 文件的绝对路径；目录不存在时返回空数组。 */
function scanFiles() {
  const dir = knowledgePath()
  let names
  try {
    names = fs.readdirSync(dir)
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  return names
    .filter((name) => name.endsWith(FILE_EXT) && !name.endsWith('.tmp'))
    .map((name) => path.join(dir, name))
    .sort()
}

/** 文件集合与各文件 mtime 的签名；文件内容变化时签名随之改变。 */
function signatureOf(files) {
  return files
    .map((file) => {
      try {
        return `${file}:${fs.statSync(file).mtimeMs}`
      } catch {
        return `${file}:0`
      }
    })
    .join('|')
}

/**
 * 旧版 knowledge.json 迁移：每个条目写成一个文件，原文件改名备份。
 * 目录已有 .md 文件时不迁移，避免覆盖用户后来维护的内容。
 * @returns 是否发生了迁移。
 */
function migrateLegacy() {
  const legacy = legacyKnowledgePath()
  if (!fs.existsSync(legacy)) return false
  if (scanFiles().length > 0) return false
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(legacy, 'utf8'))
  } catch {
    return false
  }
  const store = normalizeKnowledge(parsed)
  writeFiles(store, null)
  fs.renameSync(legacy, `${legacy}.migrated-${Date.now()}`)
  return true
}

/**
 * 读取知识库（按文件签名缓存）。
 * 首次读取时如存在旧版 knowledge.json 会先迁移成文件。
 * @returns {{ store: KnowledgeV2, error: string | null }} error 非空表示有文件解析失败，
 *   此时 store 仍是能读到的条目（坏文件被跳过）。
 */
export function readKnowledge() {
  try {
    migrateLegacy()
  } catch {
    // 迁移失败按空库或现有文件处理，不阻塞读取。
  }

  let files
  try {
    files = scanFiles()
  } catch (error) {
    return { store: cache.store, error: `知识库目录读取失败：${error instanceof Error ? error.message : String(error)}` }
  }

  const signature = signatureOf(files)
  if (cache.signature === signature) return { store: cache.store, error: cache.error }

  const entries = []
  const broken = []
  for (const file of files) {
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      broken.push(path.basename(file))
      continue
    }
    const parsed = parseEntryFile(text)
    if (!parsed) {
      broken.push(path.basename(file))
      continue
    }
    const entry = normalizeEntry(parsed, entries.length)
    if (!entry) {
      broken.push(path.basename(file))
      continue
    }
    entries.push(entry)
  }

  const store = normalizeKnowledge({ version: 2, entries, updatedAt: new Date().toISOString() })
  const error = broken.length
    ? `有 ${broken.length} 个知识文件无法解析，已跳过：${broken.slice(0, 3).join('、')}${broken.length > 3 ? ' 等' : ''}`
    : null
  cache = { signature, store, error }
  return { store, error }
}

/**
 * 把一份存储写成文件：新增/修改的条目逐个原子写，已删除或改名的旧文件删除。
 * @param store 目标存储。
 * @param previous 写入前的存储，用于跳过内容没变的文件；传 null 表示全量写（迁移用）。
 */
function writeFiles(store, previous) {
  const dir = knowledgePath()
  fs.mkdirSync(dir, { recursive: true })

  const previousById = new Map((previous ? previous.entries : []).map((entry) => [entry.id, entry]))
  const expected = new Map()
  for (const entry of store.entries) {
    expected.set(path.resolve(entryFile(entry)), entry)
  }

  // 先删除不再需要的文件：被删条目、以及标题改名后遗留的旧文件名。
  for (const file of scanFiles()) {
    if (!expected.has(path.resolve(file))) {
      try {
        fs.rmSync(file, { force: true })
      } catch {
        // 删除失败不阻塞整体保存，下次保存会再试。
      }
    }
  }

  for (const [file, entry] of expected) {
    const old = previousById.get(entry.id)
    const sameName = old ? path.resolve(entryFile(old)) === path.resolve(file) : false
    // 内容与文件名都没变就跳过，避免每次保存重写整库。
    if (old && sameName && serializeEntry(old) === serializeEntry(entry)) continue
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, serializeEntry(entry), 'utf8')
    fs.renameSync(tmp, file)
  }
}

/** 写入整份存储，返回写入后的规范化数据。 */
export function writeKnowledge(store, previous) {
  const next = normalizeKnowledge({ ...store, updatedAt: new Date().toISOString() })
  writeFiles(next, previous === undefined ? readKnowledge().store : previous)
  cache = { signature: signatureOf(scanFiles()), store: next, error: null }
  return next
}

/** 读出、修改、写回；mutator 抛错时不写入。 */
export function updateKnowledge(mutator) {
  const { store } = readKnowledge()
  const draft = structuredClone(store)
  const next = mutator(draft) || draft
  return writeKnowledge(next, store)
}

/**
 * 按条件筛选条目。
 * @param store 知识库存储。
 * @param options.query 关键词，匹配标题 / 摘要 / 正文 / 标签，忽略大小写。
 * @param options.platform 平台枚举，精确匹配。
 * @param options.category 分类枚举，精确匹配。
 * @param options.includeDisabled 是否包含已停用条目（工具默认只看启用的）。
 */
export function listEntries(store, options = {}) {
  const keyword = String(options.query ?? '').trim().toLowerCase()
  return store.entries.filter((entry) => {
    if (!options.includeDisabled && !entry.enabled) return false
    if (options.platform && entry.platform !== options.platform) return false
    if (options.category && entry.category !== options.category) return false
    if (keyword) {
      const haystack = `${entry.title}\n${entry.summary}\n${entry.content}\n${entry.tags.join(' ')}`.toLowerCase()
      if (!haystack.includes(keyword)) return false
    }
    return true
  })
}

/** 按 id 取条目，保持传入顺序，忽略不存在的 id。 */
export function getEntries(store, ids) {
  const wanted = Array.isArray(ids) ? ids : []
  const byId = new Map(store.entries.map((entry) => [entry.id, entry]))
  return wanted.map((id) => byId.get(id)).filter(Boolean)
}

/**
 * 新增条目。
 * @param input 条目字段（title / content 必填）。
 * @param source 写入来源，默认 user；工具写回时传 agent。
 * @returns {{ store, entry }} 写入后的存储与新条目。
 * @throws 条目超上限、标题或正文为空、标题已存在时抛错；错误文案直接给调用方（界面或工具）展示。
 */
export function addEntry(input, source = 'user') {
  const { store: current } = readKnowledge()
  if (current.entries.length >= LIMITS.entries) {
    throw new Error(`知识库已达 ${LIMITS.entries} 条上限，请先清理过期条目`)
  }
  const candidate = normalizeEntry({ ...input, source: input.source ?? source, id: newEntryId() }, current.entries.length)
  if (!candidate) throw new Error('条目标题与内容都不能为空')
  // 同名条目不重复创建：这几乎总是同一知识被再次记录，应更新而不是堆叠。
  const duplicate = current.entries.find((entry) => entry.title === candidate.title)
  if (duplicate) {
    throw new Error(`已存在同名条目 ${duplicate.id}（${duplicate.title}），请用 update 修改它`)
  }
  candidate.order = current.entries.length
  const store = updateKnowledge((draft) => {
    draft.entries.push(candidate)
    return draft
  })
  return { store, entry: store.entries.find((entry) => entry.id === candidate.id) }
}

/**
 * 更新条目；只覆盖传入的字段，未传字段保持原值。
 * @param id 目标条目 id。
 * @param patch 需要修改的字段（title / summary / content / category / platform / tags / enabled）。
 * @returns {{ store, entry }} 写入后的存储与更新后的条目。
 * @throws 条目不存在、或修改后标题/正文为空时抛错。
 */
export function updateEntry(id, patch = {}) {
  const { store: current } = readKnowledge()
  const existing = current.entries.find((entry) => entry.id === id)
  if (!existing) throw new Error(`条目不存在：${id}`)
  const merged = { ...existing, ...stripUndefined(patch), updatedAt: new Date().toISOString() }
  const normalized = normalizeEntry(merged, existing.order)
  if (!normalized) throw new Error('修改后标题与内容都不能为空')
  const store = updateKnowledge((draft) => {
    const target = draft.entries.find((entry) => entry.id === id)
    if (!target) throw new Error(`条目不存在：${id}`)
    Object.assign(target, normalized)
    return draft
  })
  return { store, entry: store.entries.find((entry) => entry.id === id) }
}

/** 去掉值为 undefined 的键，避免把「未传」误当成「清空」。 */
function stripUndefined(patch) {
  const result = {}
  for (const [key, value] of Object.entries(patch || {})) {
    if (value !== undefined) result[key] = value
  }
  return result
}

/** 删除条目（破坏性操作，只由用户从插件页触发）；对应文件同时删除。 */
export function removeEntry(id) {
  return updateKnowledge((store) => {
    store.entries = store.entries.filter((entry) => entry.id !== id)
    store.entries.forEach((entry, index) => { entry.order = index })
    return store
  })
}

/**
 * 整份保存（插件页的编辑 / 排序 / 启停 / 导入都走这里）。
 * 以提交的顺序重排 order；新条目补 id 与时间；被移除的条目文件会被删除。
 */
export function saveEntries(entries) {
  return updateKnowledge((store) => {
    const next = []
    for (let index = 0; index < (Array.isArray(entries) ? entries.length : 0); index += 1) {
      const entry = normalizeEntry(entries[index], index)
      if (entry) next.push(entry)
    }
    next.sort((a, b) => a.order - b.order)
    next.forEach((entry, index) => { entry.order = index })
    store.entries = next.slice(0, LIMITS.entries)
    return store
  })
}

/**
 * 记录条目被真正读取（工具 get 命中时调用），用于观察哪些条目有用。
 * 只重写命中条目的文件，不会整库重写。
 */
export function touchEntries(ids) {
  const wanted = new Set(Array.isArray(ids) ? ids : [])
  if (!wanted.size) return readKnowledge().store
  const { store: current } = readKnowledge()
  if (!current.entries.some((entry) => wanted.has(entry.id))) return current
  const now = new Date().toISOString()
  return updateKnowledge((store) => {
    for (const entry of store.entries) {
      if (!wanted.has(entry.id)) continue
      entry.hits += 1
      entry.lastUsedAt = now
    }
    return store
  })
}

/** 工具输出用的精简视图：不带正文，避免一次 list 塞满上下文。 */
export function toToolSummary(entry) {
  return {
    id: entry.id,
    title: entry.title,
    summary: entry.summary,
    platform: entry.platform,
    category: entry.category,
    tags: entry.tags,
    enabled: entry.enabled,
  }
}

/**
 * 生成注入用的知识库索引。
 * 只列启用的条目，每条「平台 · 分类 · 标题 + 摘要」，超出预算的部分只报数量。
 * @returns Markdown 文本；没有任何启用条目时返回空字符串（不注入）。
 */
export function renderKnowledgeIndex(store) {
  const picked = store.entries.filter((entry) => entry.enabled)
  if (!picked.length) return ''
  const lines = []
  const omitted = []
  let used = 0
  for (const entry of picked) {
    const summary = entry.summary || firstLine(entry.content, LIMITS.summary)
    const line = `- [${entry.id}] ${entry.platform} · ${entry.category} · ${entry.title}\n  ${summary}`
    // 至少保留一条；其余按 order 依次让位给预算。
    if (lines.length && used + line.length + 1 > LIMITS.inject) {
      omitted.push(entry)
      continue
    }
    lines.push(line)
    used += line.length + 1
  }
  const footer = omitted.length
    ? `\n\n（另有 ${omitted.length} 条未展开：需要时用 test_knowledge 的 list 定位、get 取全文。）`
    : ''
  return [
    '## 测试知识库（历史运行积累，可在知识库页维护）',
    '',
    '以下是过去测试中验证过的做法、坑与项目口径，不是本次需求。遇到相符场景先按条目操作；与现场冲突时以现场为准，并把修正用 test_knowledge 写回。',
    '',
    ...lines,
    footer,
  ].join('\n')
}

export default {
  LIMITS,
  CATEGORIES,
  PLATFORMS,
  SOURCES,
  knowledgePath,
  legacyKnowledgePath,
  newEntryId,
  normalizeEntry,
  normalizeKnowledge,
  readKnowledge,
  writeKnowledge,
  updateKnowledge,
  listEntries,
  getEntries,
  addEntry,
  updateEntry,
  removeEntry,
  saveEntries,
  touchEntries,
  toToolSummary,
  renderKnowledgeIndex,
}