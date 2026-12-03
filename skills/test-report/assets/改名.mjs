#!/usr/bin/env node
/**
 * 改一份测试问题报告的状态，并同步文件名、H1 与元信息。
 *
 * 报告状态变化时，文件名、H1、元信息「当前状态」三处必须一起改，手工改容易漏。本脚本一次完成：
 *   1. 文件名最后一段状态改成 -Status；
 *   2. H1 改成新文件名（去掉 .md）；
 *   3. 元信息「当前状态」改成新状态（表格与列表两种写法都支持；没有该字段时给出提示，不改）。
 *
 * 写入统一用 UTF-8 BOM，与校验脚本产出的报告一致；不覆盖已存在的目标文件；
 * 先写临时文件再替换，任一步失败都不会留下半截内容。
 * 只用 Node 内置模块，Windows / macOS / Linux 行为一致。
 *
 * 用法：
 *   node 改名.mjs -Path "test/首轮/P1-订单列表-金额列错位-待修复.md" -Status 待验证
 *   node 改名.mjs -Path "...md" -Status 已验证 -DryRun
 * 参数同时接受 PowerShell 风格（-Path / -Status / -DryRun）与 Node 风格（--path / --status / --dry-run）。
 */
import fs from 'node:fs'
import path from 'node:path'

const STATUS_VALUES = ['待修复', '修复中', '待验证', '已验证', '已关闭', '不修复', '延期']
const STATUS_TOKENS = STATUS_VALUES.join('|')
const NAME_PATTERN = new RegExp(`^(?<head>.+)-(?<status>${STATUS_TOKENS})\\.md$`)
const H1_PATTERN = /^#[ \t]+(.+?)[ \t]*$/m
const STATUS_TABLE_PATTERN = /^\|\s*当前状态\s*\|\s*(?<status>[^|\r\n]+?)\s*\|/m
const STATUS_LIST_PATTERN = /^[ \t]*(?:[-*][ \t]+)?当前状态[ \t]*[:：][ \t]*(?<status>.+?)[ \t]*$/m
const META_TABLE_PATTERN = /^\|\s*字段\s*\|/m

/**
 * 解析命令行参数：同时接受 -Path/--path 与位置参数，-Status/--status 取下一个值。
 * 返回 { path, status, dryRun }。
 */
function parseArgs(argv) {
  const options = { path: '', status: '', dryRun: false, rest: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const lower = arg.toLowerCase()
    if (lower === '-path' || lower === '--path' || lower === '-p') {
      options.path = argv[++i] ?? ''
    } else if (lower === '-status' || lower === '--status' || lower === '-s') {
      options.status = argv[++i] ?? ''
    } else if (lower === '-dryrun' || lower === '--dry-run' || lower === '--dryrun') {
      options.dryRun = true
    } else if (!arg.startsWith('-')) {
      options.rest.push(arg)
    }
  }
  // 位置参数兜底：第一个当路径，第二个当状态
  if (!options.path && options.rest.length > 0) { options.path = options.rest[0] }
  if (!options.status && options.rest.length > 1) { options.status = options.rest[1] }
  return options
}

/** 读文本并剥掉 UTF-8 BOM，避免 BOM 让 H1 的 ^ 锚点失配。 */
function readText(file) {
  let text = fs.readFileSync(file, 'utf8')
  if (text.charCodeAt(0) === 0xfeff) { text = text.slice(1) }
  return text
}

/** 以 UTF-8 BOM 写回 Markdown 报告。 */
function writeReportText(file, text) {
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]))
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

function main() {
  const options = parseArgs(process.argv.slice(2))

  if (!options.path) {
    console.log('缺少报告路径：用 -Path <报告.md> 指定');
    process.exitCode = 1
    return
  }
  if (!STATUS_VALUES.includes(options.status)) {
    console.log(`目标状态不在枚举内：${options.status || '（空）'}；只能是 ${STATUS_VALUES.join(' / ')}`)
    process.exitCode = 1
    return
  }

  const filePath = path.resolve(options.path)
  let stat = null
  try { stat = fs.statSync(filePath) } catch { /* 不存在 */ }
  if (!stat) {
    console.log(`文件不存在：${options.path}`)
    process.exitCode = 1
    return
  }
  if (!stat.isFile() || path.extname(filePath).toLowerCase() !== '.md') {
    console.log(`只处理单个 .md 报告：${filePath}`)
    process.exitCode = 1
    return
  }

  const fileName = path.basename(filePath)
  const fileDir = path.dirname(filePath)
  NAME_PATTERN.lastIndex = 0
  const nameMatch = NAME_PATTERN.exec(fileName)
  if (!nameMatch) {
    console.log(`文件名不符合 <级别>-<功能类别>-<简要描述>-<状态>.md：${fileName}`)
    console.log('先跑 校验.mjs 把文件名修好，再改状态。')
    process.exitCode = 1
    return
  }

  const oldStatus = nameMatch.groups.status
  const newName = `${nameMatch.groups.head}-${options.status}.md`
  const newBase = path.basename(newName, '.md')
  const newPath = path.join(fileDir, newName)
  const renaming = newPath !== filePath

  if (renaming && fs.existsSync(newPath)) {
    console.log(`目标文件已存在，不覆盖：${newPath}`)
    process.exitCode = 1
    return
  }

  let text = readText(filePath)
  const changes = []

  // 1) 文件名
  if (renaming) {
    changes.push(`文件名：${fileName} → ${newName}`)
  } else {
    console.log(`文件名已是目标状态：${fileName}`)
  }

  // 2) H1：改成新文件名，并顺手修好历史遗留的 H1 不一致
  const h1 = H1_PATTERN.exec(text)
  if (!h1) {
    console.log(`缺少 H1 标题，先补标题再改名：${fileName}`)
    process.exitCode = 1
    return
  }
  const oldHeading = h1[1].trim()
  if (oldHeading !== newBase) {
    changes.push(`H1：「${oldHeading}」→「${newBase}」`)
    text = text.slice(0, h1.index) + `# ${newBase}` + text.slice(h1.index + h1[0].length)
  }

  // 3) 元信息「当前状态」：表格优先，其次列表；两者都没有时只提示
  const tableMatch = STATUS_TABLE_PATTERN.exec(text)
  const listMatch = STATUS_LIST_PATTERN.exec(text)
  const hasMetaTable = META_TABLE_PATTERN.test(text)
  if (tableMatch) {
    const oldValue = tableMatch.groups.status.trim()
    if (oldValue !== options.status) {
      const start = tableMatch.index + tableMatch[0].indexOf(tableMatch.groups.status)
      text = text.slice(0, start) + options.status + text.slice(start + tableMatch.groups.status.length)
      changes.push(`元信息「当前状态」（表格）：「${oldValue}」→「${options.status}」`)
    }
  } else if (listMatch) {
    const oldValue = listMatch.groups.status.trim()
    if (oldValue !== options.status) {
      const start = listMatch.index + listMatch[0].indexOf(listMatch.groups.status)
      text = text.slice(0, start) + options.status + text.slice(start + listMatch.groups.status.length)
      changes.push(`元信息「当前状态」（列表）：「${oldValue}」→「${options.status}」`)
    }
  } else if (hasMetaTable) {
    console.log(`元信息表存在但没有「当前状态」行；改名后请补一行：| 当前状态 | ${options.status} |`)
  } else {
    console.log(`没有元信息「当前状态」字段，只同步文件名与 H1；如需记录，可加一行：- 当前状态：${options.status}`)
  }

  if (changes.length === 0) {
    console.log(`无需修改：${fileName}`)
    return
  }

  if (options.dryRun) {
    console.log('DryRun，不写文件：')
    for (const change of changes) { console.log(`  ~ ${change}`) }
    return
  }

  // 先写临时文件，成功后再换成新文件名并删除旧文件；任何一步失败都不会留下半截内容
  if (renaming) {
    const tmpPath = `${newPath}.tmp`
    writeReportText(tmpPath, text)
    try {
      fs.renameSync(tmpPath, newPath)
    } catch (error) {
      try { fs.unlinkSync(tmpPath) } catch { /* 清理失败不影响结论 */ }
      throw error
    }
    fs.unlinkSync(filePath)
  } else {
    writeReportText(filePath, text)
  }

  console.log(`DONE  ${fileName} → ${renaming ? newName : '文件名不变'}`)
  for (const change of changes) { console.log(`      ~ ${change}`) }
  console.log('建议再跑一次 校验.mjs 确认状态一致。')
}

try {
  main()
} catch (error) {
  console.log(`执行失败：${error && error.message ? error.message : error}`)
  process.exitCode = 1
}
