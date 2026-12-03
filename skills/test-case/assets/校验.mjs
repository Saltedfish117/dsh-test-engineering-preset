#!/usr/bin/env node
/**
 * 校验测试用例 CSV 是否符合 test-case 用例规范。
 *
 * 检查项分两档：
 *   FAIL：表头不是标准 15 列（含列名与顺序）；某条记录多出列；必填列为空；编号格式不符（未开 -LenientId 时）；
 *         编号重复；优先级不在 P0/P1/P2；用例类型不在五类；「创建测试数据流程」「操作步骤」不是 1. 起连续编号；
 *         出现依赖上下文的写法（复用上一条 / 同上 / 刚才…）；写死环境 ID；预期结果只有不可判定词；
 *         同一功能点下标题重复；文件没有 UTF-8 BOM。
 *   WARN：行尾不是纯 CRLF；预期结果含不可判定词但另有观察点；同一一级模块的编号前缀不唯一；
 *         某一级模块缺 权限/边界/异常/兼容；主干不在枚举内；非首条的备注过长（全局约定应写在第一条）。
 *
 * 「创建测试数据流程」「操作步骤」允许单元格内换行：本脚本自带 RFC 4180 CSV 解析（引号内的逗号与换行不切分）。
 * 只用 Node 内置模块，Windows / macOS / Linux 行为一致；读文件时剥掉 BOM，写回统一补 UTF-8 BOM 与 CRLF。
 *
 * 用法：
 *   node 校验.mjs -Path testcase
 *   node 校验.mjs -Path testcase -Fix
 *   node 校验.mjs -Path 老用例.csv -LenientId
 * 参数同时接受 PowerShell 风格（-Path / -Fix / -LenientId）与 Node 风格（--path / --fix / --lenient-id）。
 */
import fs from 'node:fs'
import path from 'node:path'

const COLUMNS = ['用例编号', '一级模块', '二级模块或功能点', '用例标题', '前置条件', '测试数据要求', '创建测试数据流程', '操作步骤', '预期结果', '优先级', '首轮', '次轮', '主干', '用例类型', '备注']
const REQUIRED = ['用例编号', '一级模块', '二级模块或功能点', '用例标题', '前置条件', '测试数据要求', '创建测试数据流程', '操作步骤', '预期结果', '优先级', '用例类型']
const PRIORITIES = ['P0', 'P1', 'P2']
const CASE_TYPES = ['功能', '权限', '边界', '异常', '兼容']
const ID_PATTERN = /^(?:[A-Z][A-Z0-9]{1,9}-){1,2}[0-9]{3}$/
const DEPENDENCY_PATTERN = /复用上一条|同上|按上次|刚才|见上|参考上一|依上一条|沿用上一条/
const ENV_ID_PATTERN = /\b(?:act|group|user|order|activity|meeting|rule|item|sku)_id\b\s*[=:：]\s*\S+|\bID\s*[=:：]\s*\d{4,}/i
const VAGUE_ONLY_PATTERN = /^(?:正常|正确|符合预期|无异常|没问题|OK|ok)$/i
const VAGUE_PATTERN = /正常|正确|符合预期|无异常|没问题/i

/**
 * 解析命令行参数：同时接受 -Path/--path 与位置参数，-Fix/-LenientId 之类开关无值。
 * 返回 { path, lenientId, fix }。
 */
function parseArgs(argv) {
  const options = { path: 'testcase', lenientId: false, fix: false, rest: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const lower = arg.toLowerCase()
    if (lower === '-path' || lower === '--path' || lower === '-p') {
      options.path = argv[++i] ?? ''
    } else if (lower.startsWith('--path=')) {
      options.path = arg.slice('--path='.length)
    } else if (lower === '-fix' || lower === '--fix') {
      options.fix = true
    } else if (lower === '-lenientid' || lower === '--lenient-id' || lower === '--lenientid') {
      options.lenientId = true
    } else if (!arg.startsWith('-')) {
      options.rest.push(arg)
    }
  }
  if (options.path === 'testcase' && options.rest.length > 0) { options.path = options.rest[0] }
  return options
}

/**
 * 按 RFC 4180 解析 CSV 文本，返回记录数组（每条记录是字段数组）。
 * 支持双引号包裹的字段、字段内的 "" 转义、字段内的逗号与换行；跳过纯空白行。
 * 只有「创建测试数据流程」「操作步骤」可能出现字段内换行，因此不能用 split(',') 草率切分。
 */
function parseCsv(text) {
  const records = []
  let fields = []
  let value = ''
  let inQuotes = false
  let i = 0
  const length = text.length
  const endRecord = () => {
    // 空行不算记录：既没有已完成字段，也没有累积内容
    if (fields.length > 0 || value !== '') {
      fields.push(value)
      records.push(fields)
    }
    fields = []
    value = ''
  }
  while (i < length) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { value += '"'; i += 2; continue }
        inQuotes = false
        i += 1
        continue
      }
      value += ch
      i += 1
      continue
    }
    if (ch === '"') { inQuotes = true; i += 1; continue }
    if (ch === ',') { fields.push(value); value = ''; i += 1; continue }
    if (ch === '\r' || ch === '\n') {
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1
      endRecord()
      continue
    }
    value += ch
    i += 1
  }
  endRecord()
  return records
}

/** 读文本并剥掉 UTF-8 BOM；BOM 是否存在由调用方按原始字节判断。 */
function readText(file) {
  let text = fs.readFileSync(file, 'utf8')
  if (text.charCodeAt(0) === 0xfeff) { text = text.slice(1) }
  return text
}

/** 以 UTF-8 BOM 写回 CSV；CSV 不补 BOM 时中文 Windows 的 Excel 打开会乱码。 */
function writeCsvText(file, text) {
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]))
}

/**
 * 检查编号步骤：必须以「序号.」开头、从 1 连续递增。返回错误列表。
 * 空行不计入序号，避免单元格里多一个换行就被误判。
 */
function testSteps(text, column) {
  const errors = []
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  if (lines.length === 0) {
    errors.push(`「${column}」为空`)
    return errors
  }
  let expect = 1
  for (const line of lines) {
    const match = /^\s*(\d+)\.\s*(\S.*)$/.exec(line)
    if (!match) {
      errors.push(`「${column}」的每一步都要写成「序号. 动作」：${line}`)
      continue
    }
    if (Number.parseInt(match[1], 10) !== expect) {
      errors.push(`「${column}」序号应从 ${expect} 连续递增，实际写的是 ${match[1]}`)
    }
    expect += 1
  }
  return errors
}

/**
 * 按文件实际表头建立取值函数：单元格按「表头名 → 列下标」取，而不是按标准列下标取。
 * 这样表头少列、多列或换序时，报的是「该列缺失或错位」而不是拿错字段的值；
 * 列不存在或该行字段不足时返回空串，由必填检查兜底。
 */
function createFieldReader(headerFields) {
  const indexOf = new Map()
  headerFields.forEach((name, index) => {
    if (!indexOf.has(name)) { indexOf.set(name, index) }
  })
  return (fields, name) => {
    const index = indexOf.get(name)
    if (index === undefined || index >= fields.length) { return '' }
    return fields[index]
  }
}

/** 解析目标文件：传文件直接用，传目录取其中的 *.csv。目录不存在时返回 null。 */
function collectCsvFiles(target) {
  let stat = null
  try { stat = fs.statSync(target) } catch { return null }
  if (stat.isFile()) { return [target] }
  if (!stat.isDirectory()) { return null }
  return fs
    .readdirSync(target, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.csv$/i.test(entry.name))
    .map((entry) => path.join(target, entry.name))
    .sort((a, b) => a.localeCompare(b))
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const target = path.resolve(options.path)
  const files = collectCsvFiles(target)

  if (files === null) {
    console.log(`找不到路径：${options.path}`)
    process.exitCode = 1
    return
  }
  if (files.length === 0) {
    console.log(`目录里没有 CSV：${target}`)
    process.exitCode = 1
    return
  }

  let failed = 0
  let passed = 0
  let warnTotal = 0
  const priorityCount = new Map()
  const typeCount = new Map()
  const bump = (map, key) => { map.set(key, (map.get(key) ?? 0) + 1) }

  for (const file of files) {
    const name = path.basename(file)
    const bytes = fs.readFileSync(file)
    let hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    let text = readText(file)
    let crlf = !/(?<!\r)\n/.test(text)

    if (options.fix && (!hasBom || !crlf)) {
      let normalized = text.replace(/(?<!\r)\n/g, '\r\n')
      if (!normalized.endsWith('\r\n')) { normalized += '\r\n' }
      writeCsvText(file, normalized)
      text = normalized
      hasBom = true
      crlf = true
      console.log(`FIX   ${name}（已补 BOM / 统一 CRLF）`)
    }

    const errors = []
    const warns = []

    // 表头：首行不含引号与换行，按逗号切分比对列名与顺序
    const headerLine = text.split(/\r?\n/)[0] ?? ''
    const header = headerLine.split(',').map((item) => item.trim())
    if (header.join(',') !== COLUMNS.join(',')) {
      errors.push(`表头与标准 15 列不一致（列名或顺序）：${header.join(',')}`)
    }
    if (!hasBom) { errors.push('文件没有 UTF-8 BOM，Excel 打开会乱码；用 -Fix 补') }
    if (!crlf) { warns.push('行尾不是纯 CRLF（含裸 LF），用 -Fix 统一') }

    const records = parseCsv(text)
    const headerFields = (records[0] ?? []).map((item) => item.trim())
    const getField = createFieldReader(headerFields)
    const rows = records.slice(1)
    if (rows.length === 0) { errors.push('没有用例记录') }

    const seenIds = new Map()
    const seenTitles = new Map()
    const moduleTypes = new Map()
    const modulePrefix = new Map()

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const no = i + 1
      const id = getField(row, '用例编号').trim()
      const label = id ? `${id}（第 ${no} 条）` : `第 ${no} 条`

      // 多出的列（H16、H17…）说明某行有未加引号的逗号，按列数错误报出来
      if (row.length > headerFields.length) {
        const extra = []
        for (let k = headerFields.length; k < row.length; k++) { extra.push(`H${k + 1}`) }
        errors.push(`${label}：多出列 ${extra.join(',')}，单元格里的逗号可能没加引号`)
      }

      for (const col of REQUIRED) {
        if (getField(row, col).trim() === '') { errors.push(`${label}：「${col}」为空`) }
      }

      if (id) {
        if (!options.lenientId && !ID_PATTERN.test(id)) {
          errors.push(`${label}：编号不符合 <模块缩写>-<功能缩写>-<三位序号>`)
        }
        if (seenIds.has(id)) {
          errors.push(`${label}：编号重复（第 ${seenIds.get(id)} 条已用）`)
        } else {
          seenIds.set(id, no)
        }
      }

      const priority = getField(row, '优先级').trim()
      if (priority && !PRIORITIES.includes(priority)) {
        errors.push(`${label}：优先级只能是 P0/P1/P2，实际是「${priority}」`)
      }
      if (priority) { bump(priorityCount, priority) }

      const type = getField(row, '用例类型').trim()
      if (type && !CASE_TYPES.includes(type)) {
        errors.push(`${label}：用例类型只能是 功能/权限/边界/异常/兼容，实际是「${type}」`)
      }
      if (type) { bump(typeCount, type) }

      const trunk = getField(row, '主干').trim()
      if (trunk && !['是（纳入主干）', '否（仅本版本验证）'].includes(trunk)) {
        warns.push(`${label}：主干建议写「是（纳入主干）」或「否（仅本版本验证）」`)
      }

      for (const col of ['创建测试数据流程', '操作步骤']) {
        for (const message of testSteps(getField(row, col), col)) { errors.push(`${label}：${message}`) }
      }

      for (const col of ['操作步骤', '创建测试数据流程', '预期结果']) {
        if (DEPENDENCY_PATTERN.test(getField(row, col))) {
          errors.push(`${label}：「${col}」出现依赖上下文的写法（复用上一条/同上/刚才…）`)
        }
      }
      for (const col of ['前置条件', '测试数据要求', '操作步骤']) {
        const match = ENV_ID_PATTERN.exec(getField(row, col))
        if (match) { errors.push(`${label}：「${col}」写死了环境 ID：${match[0]}`) }
      }

      const expected = getField(row, '预期结果').trim()
      if (VAGUE_ONLY_PATTERN.test(expected)) {
        errors.push(`${label}：「预期结果」只有「${expected}」，无法判定`)
      } else if (VAGUE_PATTERN.test(expected)) {
        warns.push(`${label}：「预期结果」含不可判定词，补一个具体观察点更好`)
      }

      const moduleName = getField(row, '一级模块').trim()
      const sub = getField(row, '二级模块或功能点').trim()
      const title = getField(row, '用例标题').trim()
      if (title) {
        const titleKey = `${moduleName}|${sub}|${title}`
        if (seenTitles.has(titleKey)) {
          errors.push(`${label}：同一功能点下标题重复「${title}」`)
        } else {
          seenTitles.set(titleKey, no)
        }
      }
      if (moduleName && type) {
        if (!moduleTypes.has(moduleName)) { moduleTypes.set(moduleName, new Set()) }
        moduleTypes.get(moduleName).add(type)
      }

      // 全局约定只该写在第一条；非首条出现长备注时提示一次
      const remark = getField(row, '备注').trim()
      if (remark.length > 60 && i > 0) { warns.push(`${label}：备注较长，全局约定应只写在第一条用例`) }
      if (moduleName && id) {
        const prefix = id.replace(/-[0-9]{3}$/, '')
        const prefixRoot = prefix.split('-')[0]
        if (!modulePrefix.has(moduleName)) {
          modulePrefix.set(moduleName, prefixRoot)
        } else if (modulePrefix.get(moduleName) !== prefixRoot) {
          warns.push(`${label}：一级模块「${moduleName}」的编号前缀不唯一（${modulePrefix.get(moduleName)} / ${prefixRoot}）`)
        }
      }
    }

    for (const moduleName of moduleTypes.keys()) {
      const types = moduleTypes.get(moduleName)
      const hasOther = ['权限', '边界', '异常', '兼容'].some((item) => types.has(item))
      if (!hasOther) { warns.push(`模块「${moduleName}」只有功能类用例，缺权限/边界/异常/兼容`) }
    }

    if (errors.length > 0) {
      console.log(`FAIL  ${name}`)
      for (const item of errors) { console.log(`      - ${item}`) }
      failed++
    } else {
      console.log(`PASS  ${name}`)
      passed++
    }
    for (const item of warns) { console.log(`WARN  ${name}：${item}`) }
    warnTotal += warns.length
  }

  console.log('')
  console.log(`共校验 ${files.length} 个文件：通过 ${passed}，失败 ${failed}，提示 ${warnTotal}`)
  console.log('')
  console.log('汇总（可直接贴进最终回复）：')
  console.log(`优先级：${PRIORITIES.map((key) => `${key} ${priorityCount.get(key) ?? 0}`).join('；')}`)
  console.log(`类型：${CASE_TYPES.map((key) => `${key} ${typeCount.get(key) ?? 0}`).join('；')}`)

  if (failed > 0) { process.exitCode = 1 }
}

main()
