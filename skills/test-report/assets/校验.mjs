#!/usr/bin/env node
/**
 * 校验测试问题报告目录是否符合 test-report 输出规范。
 *
 * 检查项：
 *   1. 文件名 <级别>-<功能类别>-<简要描述>-<状态>.md，四段用半角 - 分隔，长度 <= 60，非保留名；
 *   2. 状态在固定枚举内；H1 与文件名一致；元信息「当前状态」与文件名状态一致；
 *   3. 问题级别为 P0-P3 且与文件名一致；
 *   4. 七个必填二级标题齐全、顺序正确、内容非空，且不重复；
 *   5. 无 {{占位符}}、无 TBD / 待补充；
 *   6. 截图必须存在、必须是本地相对路径；同级 截图/ 与父级 ../截图/ 两种写法都认；
 *   7. 「初步定位」要写责任方（前端 / 后端 / 前后端都有 / 需求或产品 / 待确认）并给出可核查依据。
 *
 * 元信息「当前状态」兼容两种写法，都参与枚举与一致性检查：
 *   | 当前状态 | 待修复 |
 *   - 当前状态：待修复
 *
 * 默认递归扫描目录下的 .md，跳过 README / AGENT_PROMPT / 问题模板 / 以下划线或「模板」「示例」开头的文件。
 * 只用 Node 内置模块，Windows / macOS / Linux 行为一致；读文件时剥掉 BOM，写回统一补 UTF-8 BOM。
 *
 * 用法：
 *   node 校验.mjs -Path test/首轮
 *   node 校验.mjs -Path test -Fix
 * 参数同时接受 PowerShell 风格（-Path / -Fix）与 Node 风格（--path / --fix）。
 */
import fs from 'node:fs'
import path from 'node:path'

const STATUS_VALUES = ['待修复', '修复中', '待验证', '已验证', '已关闭', '不修复', '延期']
const REQUIRED = ['问题级别', '文件目录', '问题描述', '预期结果', '实际结果', '初步定位', '问题截图']
const POSITION_VALUES = ['前端', '后端', '前后端都有', '需求或产品', '待确认']
// 文件名：级别 + 功能类别(2-20) + 简要描述(8-20) + 状态；段内禁止分隔符、空格与非法字符
const NAME_PATTERN = /^(?<level>P[0-3])-(?<category>[^\s\\/:*?"<>|-]{2,20})-(?<desc>[^\s\\/:*?"<>|-]{8,20})-(?<status>待修复|修复中|待验证|已验证|已关闭|不修复|延期)\.md$/
const RESERVED_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i
const EXCLUDE_NAMES = /^(README|AGENT_PROMPT|问题模板|_|模板|示例)/i
const H1_PATTERN = /^#[ \t]+(.+?)[ \t]*$/m
const H1_ANY_PATTERN = /^#[ \t]+.+?[ \t]*$/m
const H2_PATTERN = /^##[ \t]+(.+?)[ \t]*$/gm
const STATUS_TABLE_PATTERN = /^\|\s*当前状态\s*\|\s*(?<status>[^|\r\n]+?)\s*\|/m
const STATUS_LIST_PATTERN = /^[ \t]*(?:[-*][ \t]+)?当前状态[ \t]*[:：][ \t]*(?<status>.+?)[ \t]*$/m
const META_TABLE_PATTERN = /^\|\s*字段\s*\|/m
const IMAGE_PATTERN = /!\[[^\]]*\]\(([^)]+)\)/g

/**
 * 解析命令行参数：同时接受 -Path/--path 与位置参数，-Fix/--fix 之类开关无值。
 * 返回 { path, fix }。
 */
function parseArgs(argv) {
  const options = { path: 'test', fix: false, rest: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const lower = arg.toLowerCase()
    if (lower === '-path' || lower === '--path' || lower === '-p') {
      options.path = argv[++i]
    } else if (lower.startsWith('--path=')) {
      options.path = arg.slice('--path='.length)
    } else if (lower === '-fix' || lower === '--fix') {
      options.fix = true
    } else if (!arg.startsWith('-')) {
      options.rest.push(arg)
    }
  }
  // 没写 -Path 时把第一个位置参数当路径，方便 `node 校验.mjs test/首轮`
  if (options.path === 'test' && options.rest.length > 0) { options.path = options.rest[0] }
  return options
}

/** 读文本并剥掉 UTF-8 BOM：Node 按 utf8 解码不会自动去掉开头的 \uFEFF，留着会让 H1 的 ^ 锚点失配。 */
function readText(file) {
  let text = fs.readFileSync(file, 'utf8')
  if (text.charCodeAt(0) === 0xfeff) { text = text.slice(1) }
  return text
}

/**
 * 以 UTF-8 BOM 写回 Markdown 报告。
 * 报告在中文 Windows 的记事本、Excel 与老编辑器中靠 BOM 识别编码，保持与既有产物一致。
 */
function writeReportText(file, text) {
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]))
}

/**
 * 把截图链接解析成实际文件路径。
 * 两种合法写法都支持：报告同级 截图/x.png、报告在子目录时 ../截图/x.png。
 * 先按「相对报告目录」解析；报告在子目录时再按「相对父目录、去掉 ../ 前缀」解析，
 * 这样历史上漏写 ../ 的报告也能识别（-Fix 会把漏写的前缀补上）。
 * 返回命中的绝对路径；都不存在时返回 null。
 */
function resolveScreenshotPath(reportDir, link) {
  let local = link
  try { local = decodeURIComponent(link) } catch { local = link }
  local = local.replace(/^\.\//, '')
  const candidates = []
  try { candidates.push(path.resolve(reportDir, local)) } catch { /* 非法路径忽略 */ }
  const parent = path.dirname(reportDir)
  if (parent && parent !== reportDir) {
    const relative = local.replace(/^(\.\.\/)+/, '')
    try { candidates.push(path.resolve(parent, relative)) } catch { /* 非法路径忽略 */ }
  }
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isFile()) { return candidate } } catch { /* 不存在 */ }
  }
  return null
}

/** 读出元信息「当前状态」；表格优先，其次列表。返回 { value, form } 或 null。 */
function getReportStatus(text) {
  const table = STATUS_TABLE_PATTERN.exec(text)
  if (table) { return { value: table.groups.status.trim(), form: 'table' } }
  const list = STATUS_LIST_PATTERN.exec(text)
  if (list) { return { value: list.groups.status.trim(), form: 'list' } }
  return null
}

/** 把「当前状态」的值改成指定状态；找不到该字段时返回 null。 */
function setReportStatus(text, status) {
  const table = STATUS_TABLE_PATTERN.exec(text)
  if (table) {
    const start = table.index + table[0].indexOf(table.groups.status)
    return text.slice(0, start) + status + text.slice(start + table.groups.status.length)
  }
  const list = STATUS_LIST_PATTERN.exec(text)
  if (list) {
    const start = list.index + list[0].indexOf(list.groups.status)
    return text.slice(0, start) + status + text.slice(start + list.groups.status.length)
  }
  return null
}

/** 把报告的 H1 改成指定标题；没有 H1 时返回 null。 */
function setReportHeading(text, heading) {
  const h1 = H1_ANY_PATTERN.exec(text)
  if (!h1) { return null }
  return text.slice(0, h1.index) + `# ${heading}` + text.slice(h1.index + h1[0].length)
}

/**
 * 从「初步定位」里取责任方，用于末尾汇总。
 * 先匹配更长的「前后端都有」「需求或产品」，避免被「前端」「后端」抢先命中。
 */
function getPositionOwner(text) {
  const match = /前后端都有|需求或产品|前端|后端|待确认/.exec(text)
  return match ? match[0] : '未写'
}

/**
 * 检查一份报告，并在 fix 时修改可确定的项。
 * @param {string} text 报告全文
 * @param {string} name 文件名（含 .md）
 * @param {string} reportDir 文件所在目录，用于解析截图与判断是否在子目录
 * @param {boolean} fix 是否自动修 H1 与漏写的截图 ../ 前缀
 * @returns {{errors: string[], fixes: string[], text: string, level: string, status: string, position: string}}
 */
function checkReport(text, name, reportDir, fix) {
  const errors = []
  const fixes = []
  const base = path.basename(name, path.extname(name))
  // 每次检查都要全新的正则状态（带 g 标志的 exec 有 lastIndex）
  NAME_PATTERN.lastIndex = 0
  const nameMatch = NAME_PATTERN.exec(name)

  if (name.length > 60) {
    errors.push(`文件名过长（${name.length} 字符，含 .md 不得超过 60）：${name}`)
  }
  if (!nameMatch) {
    errors.push('文件名不符合 <级别>-<功能类别>-<简要描述>-<状态>.md；功能类别 2–20 个字符、描述 8–20 个字符，状态取 待修复/修复中/待验证/已验证/已关闭/不修复/延期；不能含空格、- 或非法字符')
  }
  if (/[. ]$/.test(base) || base.includes('..')) {
    errors.push('文件名不能以点/空格结尾，也不能含连续点')
  }
  if (RESERVED_NAMES.test(base)) {
    errors.push(`文件名使用了 Windows 保留名：${base}`)
  }

  // H1 必须与文件名（去掉 .md）一致；-Fix 直接改成文件名
  const h1 = H1_PATTERN.exec(text)
  if (!h1) {
    errors.push('缺少 H1 标题')
  } else if (h1[1].trim() !== base) {
    const oldHeading = h1[1].trim()
    if (fix) {
      const patched = setReportHeading(text, base)
      if (patched !== null) {
        text = patched
        fixes.push(`H1 已改为「${base}」（原「${oldHeading}」）`)
      } else {
        errors.push(`H1 与文件名不一致，且自动修改失败：H1=「${oldHeading}」，文件名=「${base}」`)
      }
    } else {
      errors.push(`H1 与文件名不一致：H1=「${oldHeading}」，文件名=「${base}」`)
    }
  }

  if (/\{\{|\}\}|\bTBD\b|待补充/i.test(text)) {
    errors.push('仍含占位符、TBD 或「待补充」')
  }

  // 收集二级标题及其内容，用于检查必填段与顺序
  H2_PATTERN.lastIndex = 0
  const headings = []
  let h2
  while ((h2 = H2_PATTERN.exec(text)) !== null) {
    headings.push({ title: h2[1].trim(), index: h2.index, end: h2.index + h2[0].length })
  }
  const sections = new Map()
  const duplicated = []
  for (let i = 0; i < headings.length; i++) {
    const title = headings[i].title
    const start = headings[i].end
    const end = i + 1 < headings.length ? headings[i + 1].index : text.length
    const body = text.slice(start, end).trim()
    if (sections.has(title)) {
      if (!duplicated.includes(title)) { duplicated.push(title) }
    } else {
      sections.set(title, body)
    }
  }

  for (const key of REQUIRED) {
    if (!sections.has(key)) {
      errors.push(`缺少二级标题：## ${key}`)
    } else if (sections.get(key).trim() === '') {
      errors.push(`内容为空：## ${key}`)
    }
  }
  for (const key of duplicated) { errors.push(`二级标题重复：## ${key}`) }

  const ordered = headings.map((item) => item.title).filter((title) => REQUIRED.includes(title))
  if (ordered.join('|') !== REQUIRED.join('|')) {
    errors.push(`二级标题顺序应为：${REQUIRED.join(' → ')}`)
  }

  // 问题级别必须是 P0-P3，且与文件名级别一致
  if (sections.has('问题级别')) {
    const levelMatch = /^\s*(?:\*\*)?(?<level>P[0-3])/.exec(sections.get('问题级别'))
    if (!levelMatch) {
      errors.push('「问题级别」未写 P0–P3')
    } else if (nameMatch && levelMatch.groups.level !== nameMatch.groups.level) {
      errors.push(`问题级别与文件名不一致：正文 ${levelMatch.groups.level}，文件名 ${nameMatch.groups.level}`)
    }
  }

  // 元信息「当前状态」：表格与列表两种写法都认；值必须在枚举内且与文件名状态一致
  const meta = getReportStatus(text)
  const hasMetaTable = META_TABLE_PATTERN.test(text)
  if (meta) {
    if (!STATUS_VALUES.includes(meta.value)) {
      errors.push(`元信息「当前状态」不在枚举内：${meta.value}；只能是 待修复/修复中/待验证/已验证/已关闭/不修复/延期`)
    } else if (nameMatch && meta.value !== nameMatch.groups.status) {
      const expected = nameMatch.groups.status
      const patched = setReportStatus(text, expected)
      if (fix && patched !== null) {
        text = patched
        fixes.push(`元信息「当前状态」：「${meta.value}」→「${expected}」`)
      } else {
        errors.push(`元信息「当前状态」与文件名状态不一致：元信息 ${meta.value}，文件名 ${expected}`)
      }
    }
  } else if (hasMetaTable) {
    errors.push('元信息表缺少「当前状态」行；表格写成 | 当前状态 | 待修复 |，或列表写成 - 当前状态：待修复')
  }

  // 「初步定位」：要给出责任方与可核查依据，不能只复述现象
  if (sections.has('初步定位')) {
    const position = sections.get('初步定位')
    if (!/前端|后端|需求|产品|待确认/.test(position)) {
      errors.push('「初步定位」没写责任方（前端 / 后端 / 前后端都有 / 需求或产品 / 待确认）')
    }
    if (!/依据|证据|源码|接口|响应|日志|返回|报错/.test(position)) {
      errors.push('「初步定位」没给判定依据（接口响应关键字段、源码路径:行号或日志原文）')
    }
  }

  // 截图：本地相对路径且文件真实存在；同级与父级两种写法都认；无图必须写原因
  if (sections.has('问题截图')) {
    const shot = sections.get('问题截图')
    IMAGE_PATTERN.lastIndex = 0
    const images = []
    let image
    while ((image = IMAGE_PATTERN.exec(shot)) !== null) { images.push(image[1]) }
    if (images.length === 0) {
      if (!/未截图说明\s*[:：]\s*\S+/.test(shot)) {
        errors.push('「问题截图」没有图片，也没有「未截图说明：原因」')
      }
    } else {
      for (const rawLink of images) {
        const link = rawLink.trim().replace(/^<|>$/g, '')
        if (/^https?:\/\//i.test(link)) {
          errors.push(`截图必须保存到本地 截图/ 目录，不能使用网络链接：${link}`)
          continue
        }

        // 双解析：先按报告同级解析，报告在子目录时再按父级解析；命中即通过
        if (resolveScreenshotPath(reportDir, link)) {
          // -Fix 顺手把「漏写 ../ 但文件在父级」的链接规范成 ../ 写法，统一目录结构
          const normalized = link.replace(/^\.\//, '')
          if (fix && !/^\.\.\//.test(normalized)) {
            const sameLevel = path.resolve(reportDir, normalized)
            const parent = path.dirname(reportDir)
            const sameLevelExists = (() => { try { return fs.statSync(sameLevel).isFile() } catch { return false } })()
            if (!sameLevelExists && parent && parent !== reportDir) {
              const parentPath = path.resolve(parent, normalized)
              const parentExists = (() => { try { return fs.statSync(parentPath).isFile() } catch { return false } })()
              if (parentExists) {
                text = text.split(link).join(`../${normalized}`)
                fixes.push(`截图路径：${link} → ../${normalized}`)
              }
            }
          }
          continue
        }

        errors.push(`截图不存在：${link}；报告同级写成 ./截图/xxx.png，报告在子目录时写成 ../截图/xxx.png`)
      }
    }
  }

  const positionOwner = sections.has('初步定位') ? getPositionOwner(sections.get('初步定位')) : '未写'

  return {
    errors,
    fixes,
    text,
    level: nameMatch ? nameMatch.groups.level : '',
    status: nameMatch ? nameMatch.groups.status : '',
    position: positionOwner,
  }
}

/** 把计数表格式化成「P1 3 条；P2 5 条」，全零时返回「无」。 */
function formatCounts(counts, order) {
  const parts = []
  for (const key of order) {
    const count = counts.get(key) ?? 0
    if (count > 0) { parts.push(`${key} ${count} 条`) }
  }
  return parts.length === 0 ? '无' : parts.join('；')
}

/** 递归收集目录下的 .md 文件，跳过 README / 模板 / 示例等非报告文件。 */
function collectReportFiles(dir) {
  const result = []
  const walk = (current) => {
    let entries = []
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.isFile()) { continue }
      if (!/\.md$/i.test(entry.name)) { continue }
      if (EXCLUDE_NAMES.test(entry.name)) { continue }
      result.push(full)
    }
  }
  walk(dir)
  // 排序只为输出稳定，不改变校验语义
  return result.sort((a, b) => a.localeCompare(b))
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const target = path.resolve(options.path)

  let stat = null
  try { stat = fs.statSync(target) } catch { /* 目录不存在 */ }
  if (!stat || !stat.isDirectory()) {
    console.log(`目录不存在：${options.path}`)
    process.exitCode = 1
    return
  }

  const files = collectReportFiles(target)
  if (files.length === 0) {
    console.log(`未找到待校验的 .md 文件：${target}`)
    process.exitCode = 1
    return
  }

  let passed = 0
  let failed = 0
  let skipped = 0
  let fixedFiles = 0
  const levelCount = new Map()
  const statusCount = new Map()
  const positionCount = new Map()
  const bump = (map, key) => { map.set(key, (map.get(key) ?? 0) + 1) }

  for (const file of files) {
    const name = path.basename(file)
    const reportDir = path.dirname(file)
    let text = readText(file)

    // 旧版示例文件直接跳过
    if (/^\s*#\s*旧版示例/.test(text)) {
      skipped++
      continue
    }

    let outcome = checkReport(text, name, reportDir, options.fix)

    // -Fix 且确有可修项：写回后重新检查，输出最终结论
    if (options.fix && outcome.fixes.length > 0) {
      writeReportText(file, outcome.text)
      fixedFiles++
      console.log(`FIX   ${name}`)
      for (const item of outcome.fixes) { console.log(`      ~ ${item}`) }
      text = outcome.text
      outcome = checkReport(text, name, reportDir, false)
    }

    if (outcome.level) { bump(levelCount, outcome.level) }
    if (outcome.status) { bump(statusCount, outcome.status) }
    bump(positionCount, outcome.position)

    if (outcome.errors.length > 0) {
      console.log(`FAIL  ${name}`)
      for (const item of outcome.errors) { console.log(`      - ${item}`) }
      failed++
    } else {
      console.log(`PASS  ${name}`)
      passed++
    }
  }

  console.log('')
  console.log(`共校验 ${files.length} 个文件：通过 ${passed}，失败 ${failed}，跳过 ${skipped}`)
  if (fixedFiles > 0) {
    console.log(`已自动修正 ${fixedFiles} 个文件（-Fix）；请重跑一次确认全部通过`)
  }
  console.log('')
  console.log('汇总（可直接贴进最终回复）：')
  console.log(`级别：${formatCounts(levelCount, ['P0', 'P1', 'P2', 'P3'])}`)
  console.log(`状态：${formatCounts(statusCount, STATUS_VALUES)}`)
  console.log(`定位：${formatCounts(positionCount, [...POSITION_VALUES, '未写'])}`)

  if (failed > 0) { process.exitCode = 1 }
}

main()
