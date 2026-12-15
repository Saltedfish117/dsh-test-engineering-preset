#!/usr/bin/env node
/**
 * 校验测试问题 Word 报告目录是否符合 test-report 输出规范。
 *
 * 检查项：
 *   1. 文件名 <级别>-<功能类别>-<简要描述>-<状态>.docx，四段用半角 - 分隔，长度 <= 60，非保留名；
 *   2. Word「标题 1」样式的 H1 与文件名去掉 .docx 后一致；
 *   3. 元信息表格「当前状态」与文件名状态一致，且状态在固定枚举内；
 *   4. 问题级别为 P0-P3 且与文件名一致；
 *   5. 七个必填「标题 2」章节齐全、顺序正确、内容非空，且不重复；
 *   6. 无 {{占位符}}、TBD / 待补充；
 *   7. 「问题截图」里有内嵌图片（或「未截图说明：原因」），图片关系与媒体文件完整；
 *   8. 「初步定位」要写责任方（前端 / 后端 / 前后端都有 / 需求或产品 / 待确认）并给出可核查依据。
 *
 * 默认递归扫描目录下的 .docx，跳过 Word 临时锁文件与模板 / 示例文件。
 * 只用 Node 内置模块；-Fix 可把 H1 与元信息「当前状态」同步为文件名中的值。
 *
 * 用法：
 *   node 校验.mjs -Path test/首轮
 *   node 校验.mjs -Path test -Fix
 * 参数同时接受 PowerShell 风格（-Path / -Fix）与 Node 风格（--path / --fix）。
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  NAME_PATTERN, RESERVED_NAME_PATTERN, STATUS_VALUES, REQUIRED_SECTIONS, OPTIONAL_SECTIONS, POSITION_VALUES,
  getPositionOwner, formatCounts,
} from './lib/spec.mjs'
import {
  readDocxEntries, writeDocxEntries, getDocumentXml, getSections, readMetaStatus,
  parseRelationships, setReportHeadingInXml, setReportStatusInXml, setCoreTitleInXml,
} from './lib/ooxml.mjs'

const EXCLUDE_NAMES = /^(README|AGENT_PROMPT|问题模板|模板|示例|~)|^(\.|~)/i

/** 解析命令行参数：同时接受 -Path/--path 与位置参数，-Fix/--fix 是开关。 */
function parseArgs(argv) {
  const options = { path: 'test', fix: false, rest: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const lower = arg.toLowerCase()
    if (lower === '-path' || lower === '--path' || lower === '-p') {
      options.path = argv[++i] ?? ''
    } else if (lower.startsWith('--path=')) {
      options.path = arg.slice('--path='.length)
    } else if (lower === '-fix' || lower === '--fix') {
      options.fix = true
    } else if (!arg.startsWith('-')) {
      options.rest.push(arg)
    }
  }
  if (options.path === 'test' && options.rest.length > 0) { options.path = options.rest[0] }
  return options
}

/** 把关系 Target 解析为 .docx 包内条目名（以 word/ 为基准）。 */
function resolveRelationshipTarget(target) {
  const clean = String(target).replace(/^\//, '')
  return path.posix.normalize(path.posix.join('word', clean))
}

/** 检查一份 Word 报告；fix=true 时把可自动修正的项写回文件。 */
function checkFile(filePath, fix) {
  const name = path.basename(filePath)
  const base = name.slice(0, -5)
  const errors = []
  const fixes = []
  NAME_PATTERN.lastIndex = 0
  const nameMatch = NAME_PATTERN.exec(name)

  if (name.length > 60) {
    errors.push('文件名过长（' + name.length + ' 字符，含 .docx 不得超过 60）：' + name)
  }
  if (!nameMatch) {
    errors.push('文件名不符合 <级别>-<功能类别>-<简要描述>-<状态>.docx；功能类别 2–20 个字符、描述 8–20 个字符，状态取 待修复/修复中/待验证/已验证/已关闭/不修复/延期；不能含空格、- 或非法字符')
  }
  if (/[. ]$/.test(base) || base.includes('..')) {
    errors.push('文件名不能以点/空格结尾，也不能含连续点')
  }
  if (RESERVED_NAME_PATTERN.test(base)) {
    errors.push('文件名使用了 Windows 保留名：' + base)
  }

  let entries
  let docXml
  try {
    entries = readDocxEntries(filePath)
    docXml = getDocumentXml(entries)
  } catch (error) {
    errors.push('无法读取 Word 文档：' + (error && error.message ? error.message : error))
    return { errors, fixes, level: nameMatch ? nameMatch.groups.level : '', status: nameMatch ? nameMatch.groups.status : '', position: '未写' }
  }

  const parsed = getSections(docXml)

  // 1) H1 必须与文件名（去掉 .docx）一致；-Fix 直接改成文件名中的值。
  let h1Changed = false
  if (parsed.h1s.length === 0) {
    errors.push('缺少 H1 标题（需用 Word「标题 1」样式）')
  } else if (parsed.h1s.length > 1) {
    errors.push('H1 标题只能有一个，实际有 ' + parsed.h1s.length + ' 个（都用了「标题 1」样式）')
  } else {
    const oldHeading = parsed.h1s[0].text.trim()
    if (oldHeading !== base) {
      if (fix) {
        const result = setReportHeadingInXml(docXml, base)
        if (result.changed) {
          docXml = result.xml
          h1Changed = true
          fixes.push('H1 已改为「' + base + '」（原「' + oldHeading + '」）')
        } else {
          errors.push('H1 与文件名不一致，且自动修改失败：H1=「' + oldHeading + '」，文件名=「' + base + '」')
        }
      } else {
        errors.push('H1 与文件名不一致：H1=「' + oldHeading + '」，文件名=「' + base + '」')
      }
    }
  }

  const originalText = parsed.paragraphs.map((p) => p.text).join('\n')
  if (/\{\{|\}\}|\bTBD\b|待补充/i.test(originalText)) {
    errors.push('仍含占位符、TBD 或「待补充」')
  }

  // 2) 二级标题：七个必填按顺序齐全，可有且只可有最后的「补充信息」。
  const sections = parsed.sections
  const titles = sections.map((s) => s.title)
  const byTitle = new Map()
  for (const section of sections) {
    if (!byTitle.has(section.title)) { byTitle.set(section.title, section) }
  }
  const counts = new Map()
  for (const title of titles) { counts.set(title, (counts.get(title) ?? 0) + 1) }
  for (const [title, count] of counts) {
    if (count > 1) { errors.push('二级标题重复：' + title) }
    if (!REQUIRED_SECTIONS.includes(title) && !OPTIONAL_SECTIONS.includes(title)) {
      errors.push('不支持的二级标题：' + title + '；只允许七个必填章节和可选的「补充信息」')
    }
  }
  for (const key of REQUIRED_SECTIONS) {
    if (!byTitle.has(key)) { errors.push('缺少二级标题：' + key + '（需用 Word「标题 2」样式，文本与规范完全一致）') }
  }
  const ordered = titles.filter((title) => REQUIRED_SECTIONS.includes(title))
  if (ordered.join('|') !== REQUIRED_SECTIONS.join('|')) {
    errors.push('二级标题顺序应为：' + REQUIRED_SECTIONS.join(' → '))
  }
  if (titles.includes('补充信息') && titles[titles.length - 1] !== '补充信息') {
    errors.push('「补充信息」必须放在最后')
  }

  for (const key of REQUIRED_SECTIONS) {
    const section = byTitle.get(key)
    if (!section) { continue }
    if (section.text.trim() === '' && section.drawings === 0 && section.embeds.length === 0) {
      errors.push('内容为空：' + key)
    }
  }

  // 3) 问题级别必须是 P0-P3，且与文件名级别一致。
  const levelSection = byTitle.get('问题级别')
  if (levelSection) {
    const levelMatch = /^\s*(?<level>P[0-3])/.exec(levelSection.text)
    if (!levelMatch) {
      errors.push('「问题级别」未写 P0–P3')
    } else if (nameMatch && levelMatch.groups.level !== nameMatch.groups.level) {
      errors.push('问题级别与文件名不一致：正文 ' + levelMatch.groups.level + '，文件名 ' + nameMatch.groups.level)
    }
  }

  // 4) 元信息「当前状态」：必须存在且唯一，值在枚举内并与文件名状态一致。
  const metaStatus = readMetaStatus(docXml)
  if (metaStatus.values.length === 0) {
    errors.push('缺少元信息「当前状态」：用两列表格写一行「当前状态 | <状态>」')
  } else if (metaStatus.values.length > 1) {
    errors.push('元信息「当前状态」出现 ' + metaStatus.values.length + ' 次，只保留一行')
  } else {
    const value = metaStatus.values[0]
    if (!STATUS_VALUES.includes(value)) {
      errors.push('元信息「当前状态」不在枚举内：' + value + '；只能是 ' + STATUS_VALUES.join(' / '))
    } else if (nameMatch && value !== nameMatch.groups.status) {
      const expected = nameMatch.groups.status
      if (fix) {
        const result = setReportStatusInXml(docXml, expected)
        if (result.changed) {
          docXml = result.xml
          fixes.push('元信息「当前状态」：「' + value + '」→「' + expected + '」')
        } else {
          errors.push('元信息「当前状态」与文件名状态不一致，且自动修改失败：元信息 ' + value + '，文件名 ' + expected)
        }
      } else {
        errors.push('元信息「当前状态」与文件名状态不一致：元信息 ' + value + '，文件名 ' + expected)
      }
    }
  }

  // 5) 「初步定位」：要给出责任方与可核查依据，不能只复述现象。
  const positionSection = byTitle.get('初步定位')
  if (positionSection) {
    const position = positionSection.text
    if (!/前端|后端|需求|产品|待确认/.test(position)) {
      errors.push('「初步定位」没写责任方（前端 / 后端 / 前后端都有 / 需求或产品 / 待确认）')
    }
    if (!/依据|证据|源码|接口|响应|日志|返回|报错/.test(position)) {
      errors.push('「初步定位」没给判定依据（接口响应关键字段、源码路径:行号或日志原文）')
    }
  }
  const positionOwner = positionSection ? getPositionOwner(positionSection.text) : '未写'

  // 6) 截图：问题截图段必须有内嵌图片，或明确写「未截图说明：原因」；
  //    所有 r:embed 关联必须能落到 word/media 下真实存在的图片。
  const shotSection = byTitle.get('问题截图')
  if (shotSection) {
    if (shotSection.embeds.length === 0) {
      if (!/未截图说明\s*[:：]\s*\S+/.test(shotSection.text)) {
        errors.push('「问题截图」没有内嵌图片，也没有「未截图说明：原因」')
      }
    } else if (shotSection.drawings === 0) {
      errors.push('「问题截图」的图片关系异常：找不到图片对象')
    }
    if (shotSection.drawings > 0 && shotSection.embeds.length === 0) {
      errors.push('「问题截图」有绘图对象但没有嵌入图片，请用 生成.mjs 重新嵌入 PNG')
    }
  }

  const allEmbeds = [...docXml.matchAll(/<a:blip\b[^>]*\br:embed="([^"]+)"/g)].map((m) => m[1])
  const relsXml = entries.get('word/_rels/document.xml.rels')
  const rels = relsXml ? parseRelationships(relsXml.toString('utf8')) : new Map()
  if (allEmbeds.length > 0 && !relsXml) {
    errors.push('缺少 word/_rels/document.xml.rels，无法确认嵌入图片')
  } else if (allEmbeds.length > 0) {
    const checked = new Set()
    for (const relId of allEmbeds) {
      if (checked.has(relId)) { continue }
      checked.add(relId)
      const rel = rels.get(relId)
      if (!rel) { errors.push('嵌入图片的关联不存在：' + relId); continue }
      if (rel.targetMode === 'External') { errors.push('嵌入图片不能是外部链接：' + rel.target); continue }
      const entryName = resolveRelationshipTarget(rel.target)
      const media = entries.get(entryName)
      if (!media || media.length === 0) { errors.push('嵌入图片文件缺失或为空：' + rel.target); continue }
      const isPng = media.length >= 24 && media[0] === 0x89 && media[1] === 0x50 && media[2] === 0x4e && media[3] === 0x47
      const isJpeg = media.length >= 4 && media[0] === 0xff && media[1] === 0xd8
      if (!isPng && !isJpeg) { errors.push('嵌入图片不是有效的 PNG / JPEG：' + rel.target) }
    }
  }

  if (fix && fixes.length > 0) {
    entries.set('word/document.xml', Buffer.from(docXml, 'utf8'))
    if (h1Changed) {
      const core = entries.get('docProps/core.xml')
      if (core) {
        const result = setCoreTitleInXml(core.toString('utf8'), base)
        if (result.changed) { entries.set('docProps/core.xml', Buffer.from(result.xml, 'utf8')) }
      }
    }
    try {
      writeDocxEntries(filePath, entries)
    } catch (error) {
      errors.push('自动修正写入失败：' + (error && error.message ? error.message : error))
      fixes.length = 0
    }
  }

  return {
    errors,
    fixes,
    level: nameMatch ? nameMatch.groups.level : '',
    status: nameMatch ? nameMatch.groups.status : '',
    position: positionOwner,
  }
}

/** 递归收集目录下的 .docx 文件，跳过模板 / 示例 / Word 锁文件等。 */
function collectReportFiles(dir) {
  const result = []
  const walk = (current) => {
    let entries = []
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.isFile()) { continue }
      if (!/.docx$/i.test(entry.name)) { continue }
      if (EXCLUDE_NAMES.test(entry.name)) { continue }
      result.push(full)
    }
  }
  walk(dir)
  return result.sort((a, b) => a.localeCompare(b))
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const target = path.resolve(options.path)

  let stat = null
  try { stat = fs.statSync(target) } catch { /* 目录不存在 */ }
  if (!stat || !stat.isDirectory()) {
    console.log('目录不存在：' + options.path)
    process.exitCode = 1
    return
  }

  const files = collectReportFiles(target)
  if (files.length === 0) {
    console.log('未找到待校验的 .docx 文件：' + target)
    console.log('提示：问题报告已改为 Word（.docx），不再校验 .md；请先用 生成.mjs 生成报告。')
    process.exitCode = 1
    return
  }

  let passed = 0
  let failed = 0
  let fixedFiles = 0
  const levelCount = new Map()
  const statusCount = new Map()
  const positionCount = new Map()
  const bump = (map, key) => { map.set(key, (map.get(key) ?? 0) + 1) }

  for (const file of files) {
    const name = path.basename(file)
    let outcome = checkFile(file, options.fix)

    if (options.fix && outcome.fixes.length > 0) {
      fixedFiles++
      console.log('FIX   ' + name)
      for (const item of outcome.fixes) { console.log('      ~ ' + item) }
      outcome = checkFile(file, false)
    }

    if (outcome.level) { bump(levelCount, outcome.level) }
    if (outcome.status) { bump(statusCount, outcome.status) }
    bump(positionCount, outcome.position)

    if (outcome.errors.length > 0) {
      console.log('FAIL  ' + name)
      for (const item of outcome.errors) { console.log('      - ' + item) }
      failed++
    } else {
      console.log('PASS  ' + name)
      passed++
    }
  }

  console.log('')
  console.log('共校验 ' + files.length + ' 个文件：通过 ' + passed + '，失败 ' + failed)
  if (fixedFiles > 0) {
    console.log('已自动修正 ' + fixedFiles + ' 个文件（-Fix）；请重跑一次确认全部通过')
  }
  console.log('')
  console.log('汇总（可直接贴进最终回复）：')
  console.log('级别：' + formatCounts(levelCount, ['P0', 'P1', 'P2', 'P3']))
  console.log('状态：' + formatCounts(statusCount, STATUS_VALUES))
  console.log('定位：' + formatCounts(positionCount, [...POSITION_VALUES, '未写']))

  if (failed > 0) { process.exitCode = 1 }
}

try {
  main()
} catch (error) {
  console.log('执行失败：' + (error && error.message ? error.message : error))
  process.exitCode = 1
}
