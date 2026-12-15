#!/usr/bin/env node
/**
 * 改一份测试问题 Word 报告的状态，并同步文件名、H1（Word「标题 1」）、
 * 元信息「当前状态」以及 docProps 的标题。
 *
 * 报告状态变化时四处必须一致，手工改容易漏；本脚本一次完成：
 *   1. 文件名最后一段状态改成 -Status；
 *   2. 唯一 H1 改成新文件名（去掉 .docx）；
 *   3. 元信息表格「当前状态」行的值改成新状态；
 *   4. docProps/core.xml 的 dc:title 跟着改。
 *
 * 不覆盖已存在的目标文件；先写临时文件再改名，失败时不留下半截内容。
 * 只用 Node 内置模块，Windows / macOS / Linux 行为一致。
 *
 * 用法：
 *   node 改名.mjs -Path "test/首轮/P1-订单列表-金额列错位-待修复.docx" -Status 待验证
 *   node 改名.mjs -Path "...docx" -Status 已验证 -DryRun
 * 参数同时接受 PowerShell 风格（-Path / -Status / -DryRun）与 Node 风格（--path / --status / --dry-run）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { STATUS_VALUES, NAME_PATTERN } from './lib/spec.mjs'
import {
  readDocxEntries, writeDocxEntries, getDocumentXml, getSections, readMetaStatus,
  setReportHeadingInXml, setReportStatusInXml, setCoreTitleInXml,
} from './lib/ooxml.mjs'

/** 解析命令行参数：-Path 报告路径，-Status 目标状态，-DryRun 只预览。 */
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
  if (!options.path && options.rest.length > 0) { options.path = options.rest[0] }
  if (!options.status && options.rest.length > 1) { options.status = options.rest[1] }
  return options
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!options.path) {
    console.log('缺少报告路径：用 -Path <报告.docx> 指定')
    process.exitCode = 1
    return
  }
  if (!STATUS_VALUES.includes(options.status)) {
    console.log('目标状态不在枚举内：' + (options.status || '（空）') + '；只能是 ' + STATUS_VALUES.join(' / '))
    process.exitCode = 1
    return
  }

  const filePath = path.resolve(options.path)
  let stat = null
  try { stat = fs.statSync(filePath) } catch { /* 不存在 */ }
  if (!stat) {
    console.log('文件不存在：' + options.path)
    process.exitCode = 1
    return
  }
  if (!stat.isFile() || path.extname(filePath).toLowerCase() !== '.docx') {
    console.log('只处理单个 .docx 报告：' + filePath)
    process.exitCode = 1
    return
  }

  const fileName = path.basename(filePath)
  const fileDir = path.dirname(filePath)
  NAME_PATTERN.lastIndex = 0
  const nameMatch = NAME_PATTERN.exec(fileName)
  if (!nameMatch) {
    console.log('文件名不符合 <级别>-<功能类别>-<简要描述>-<状态>.docx：' + fileName)
    console.log('先跑 校验.mjs 把文件名修好，再改状态。')
    process.exitCode = 1
    return
  }

  const newName = nameMatch.groups.level + '-' + nameMatch.groups.category + '-' + nameMatch.groups.desc + '-' + options.status + '.docx'
  const newBase = newName.slice(0, -5)
  const newPath = path.join(fileDir, newName)
  const renaming = newPath !== filePath

  if (renaming && fs.existsSync(newPath)) {
    console.log('目标文件已存在，不覆盖：' + newPath)
    process.exitCode = 1
    return
  }

  let entries
  let docXml
  try {
    entries = readDocxEntries(filePath)
    docXml = getDocumentXml(entries)
  } catch (error) {
    console.log('无法读取 Word 文档：' + (error && error.message ? error.message : error))
    process.exitCode = 1
    return
  }

  let parsed
  try { parsed = getSections(docXml) } catch (error) {
    console.log('解析 Word 文档失败：' + (error && error.message ? error.message : error))
    process.exitCode = 1
    return
  }
  if (parsed.h1s.length !== 1) {
    console.log('需要且只能有一个 Word「标题 1」样式的 H1，当前找到 ' + parsed.h1s.length + ' 个：' + fileName)
    process.exitCode = 1
    return
  }

  const changes = []
  let nextXml = docXml

  if (renaming) {
    changes.push('文件名：' + fileName + ' → ' + newName)
  } else {
    console.log('文件名已是目标状态：' + fileName)
  }

  // 1) H1 改成新文件名（同时顺手修掉历史不一致）。
  const oldHeading = parsed.h1s[0].text.trim()
  if (oldHeading !== newBase) {
    const result = setReportHeadingInXml(nextXml, newBase)
    if (!result.changed) {
      console.log('H1 修改失败：' + fileName)
      process.exitCode = 1
      return
    }
    nextXml = result.xml
    changes.push('H1：「' + oldHeading + '」→「' + newBase + '」')
  }

  // 2) 元信息「当前状态」：必须存在且唯一，否则不进行半截改名。
  const statusInfo = readMetaStatus(docXml)
  if (statusInfo.values.length !== 1) {
    console.log('元信息表「当前状态」行需要恰好有 1 行，当前找到 ' + statusInfo.values.length + ' 行：' + fileName)
    console.log('请先用 生成.mjs 重生成这份报告，或补齐元信息表后再改状态。')
    process.exitCode = 1
    return
  }
  const oldValue = statusInfo.values[0]
  if (oldValue !== options.status) {
    const result = setReportStatusInXml(nextXml, options.status)
    if (!result.changed) {
      console.log('元信息「当前状态」修改失败：' + fileName)
      process.exitCode = 1
      return
    }
    nextXml = result.xml
    changes.push('元信息「当前状态」：「' + oldValue + '」→「' + options.status + '」')
  }

  // 3) 文档属性里的标题同步成新的文件名主干。
  let coreChanged = false
  const coreEntry = entries.get('docProps/core.xml')
  if (coreEntry) {
    const coreResult = setCoreTitleInXml(coreEntry.toString('utf8'), newBase)
    if (coreResult.changed) {
      entries.set('docProps/core.xml', Buffer.from(coreResult.xml, 'utf8'))
      coreChanged = true
      changes.push('文档属性标题已同步为新文件名')
    }
  }

  if (changes.length === 0) {
    console.log('无需修改：' + fileName)
    return
  }

  if (options.dryRun) {
    console.log('DryRun，不写文件：')
    for (const change of changes) { console.log('  ~ ' + change) }
    return
  }

  entries.set('word/document.xml', Buffer.from(nextXml, 'utf8'))
  try {
    writeDocxEntries(renaming ? newPath : filePath, entries)
    if (renaming) { fs.unlinkSync(filePath) }
  } catch (error) {
    console.log('写入失败：' + (error && error.message ? error.message : error))
    process.exitCode = 1
    return
  }

  console.log('DONE  ' + fileName + ' → ' + (renaming ? newName : '文件名不变'))
  for (const change of changes) { console.log('      ~ ' + change) }
  console.log('建议再跑一次 校验.mjs 确认状态一致。')
}

try {
  main()
} catch (error) {
  console.log('执行失败：' + (error && error.message ? error.message : error))
  process.exitCode = 1
}
