#!/usr/bin/env node
/**
 * WordprocessingML 的最小读写工具：解析段落 / 标题 / 表格 / 图片关系，
 * 以及在 -Fix 与状态改名时安全地改写 H1 与元信息「当前状态」。
 * 只针对本插件生成的报告结构；不做通用 OOXML 解析器。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createZip, readZip } from './zip.mjs'

/** 把文本转义为 XML 文本 / 属性都安全的形式。 */
export function escapeXml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/** 反转义 XML 命名实体与数字字符引用。单次扫描，不会把 &amp;lt; 解成 <。 */
export function decodeXml(text) {
  return String(text).replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (whole, hex, dec, name) => {
    if (hex) { return String.fromCodePoint(parseInt(hex, 16)) }
    if (dec) { return String.fromCodePoint(parseInt(dec, 10)) }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name] ?? whole
  })
}

/** 取一段 WordprocessingML 里所有可见文字（w:t）；忽略域代码 instrText。 */
export function visibleText(xml) {
  const re = /<w:t(?=\s|>)[^>]*>([\s\S]*?)<\/w:t>/g
  let text = ''
  let match
  while ((match = re.exec(xml)) !== null) { text += decodeXml(match[1]) }
  return text
}

/** 取段落 XML 中直接写着 w:pPr 的部分（没有就返回空串）。 */
function getParagraphProperties(paragraphXml) {
  const match = /<w:pPr(?=\s|>)[^>]*>[\s\S]*?<\/w:pPr>/.exec(paragraphXml)
  return match ? match[0] : ''
}

/** 段落的 Word 样式 ID（如 Heading1 / Heading2）。 */
export function getParagraphStyle(paragraphXml) {
  const match = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/.exec(getParagraphProperties(paragraphXml))
  return match ? match[1] : ''
}

/**
 * 判断段落是否为 Word 的 1–6 级标题：优先认 Heading1… 样式，
 * 其次认段落上直接写的 outlineLvl（0 表示一级）。普通正文返回 0。
 */
export function getHeadingLevel(paragraphXml) {
  const style = getParagraphStyle(paragraphXml)
  const named = /^(?:heading|标题)\s*([1-6])$/i.exec(style.replace(/\s+/g, ''))
  if (named) { return Number(named[1]) }
  const pPr = getParagraphProperties(paragraphXml)
  const outline = /<w:outlineLvl\b[^>]*\bw:val="([0-9]+)"/.exec(pPr)
  if (outline) { return Number(outline[1]) + 1 }
  return 0
}

/** 把 document.xml 里的段落按出现顺序解析成 [{ index, end, xml, text, level }]。 */
export function parseParagraphs(xml) {
  const result = []
  const re = /<w:p(?=\s|>)[^>]*>[\s\S]*?<\/w:p>/g
  let match
  while ((match = re.exec(xml)) !== null) {
    result.push({
      index: match.index,
      end: re.lastIndex,
      xml: match[0],
      text: visibleText(match[0]),
      level: getHeadingLevel(match[0]),
    })
  }
  return result
}

/** 解析文档里的全部表格，每个表格是二维数组（已做 trim，去不间断空格）。 */
export function parseTables(xml) {
  const tables = []
  const tableRe = /<w:tbl(?=\s|>)[^>]*>[\s\S]*?<\/w:tbl>/g
  let tableMatch
  while ((tableMatch = tableRe.exec(xml)) !== null) {
    const rows = []
    const rowRe = /<w:tr(?=\s|>)[^>]*>[\s\S]*?<\/w:tr>/g
    let rowMatch
    while ((rowMatch = rowRe.exec(tableMatch[0])) !== null) {
      const cells = []
      const cellRe = /<w:tc(?=\s|>)[^>]*>[\s\S]*?<\/w:tc>/g
      let cellMatch
      while ((cellMatch = cellRe.exec(rowMatch[0])) !== null) {
        cells.push(visibleText(cellMatch[0]).replace(/\u00a0/g, ' ').trim())
      }
      rows.push(cells)
    }
    tables.push(rows)
  }
  return tables
}

/**
 * 读元信息表里的「当前状态」：返回 { values, occurrences, hasMetaTable }。
 * hasMetaTable 只认含「字段 | 内容」表头、或有「问题编号」行的表，避免把正文表格算进来。
 */
export function readMetaStatus(xml) {
  const tables = parseTables(xml)
  const values = []
  let hasMetaTable = false
  for (const rows of tables) {
    const isMeta = rows.some((cells) => cells[0] === '字段' && cells[1] === '内容') || rows.some((cells) => cells[0] === '问题编号')
    if (isMeta) { hasMetaTable = true }
    for (const cells of rows) {
      if (cells.length >= 2 && cells[0] === '当前状态') { values.push(cells[1]) }
    }
  }
  return { values, hasMetaTable }
}

/** 从 document.xml 里取按 Heading2 切开的章节（到下一个 Heading2 为止）。 */
export function getSections(xml) {
  const paragraphs = parseParagraphs(xml)
  const h2s = paragraphs.filter((p) => p.level === 2)
  const sections = h2s.map((p, index) => {
    const end = index + 1 < h2s.length ? h2s[index + 1].index : xml.length
    const chunk = xml.slice(p.end, end)
    const embeds = [...chunk.matchAll(/<a:blip\b[^>]*\br:embed="([^"]+)"/g)].map((m) => m[1])
    return {
      title: p.text.trim(),
      text: visibleText(chunk).trim(),
      drawings: (chunk.match(/<w:drawing(?=\s|>)/g) || []).length,
      embeds,
    }
  })
  return { paragraphs, h1s: paragraphs.filter((p) => p.level === 1), h2s, sections }
}

/** 无状态解析 `<Relationship .../>`，返回 Map<Id, { type, target, targetMode }>。 */
export function parseRelationships(xml) {
  const result = new Map()
  const tagRe = /<Relationship\b[^>]*\/?>/g
  let match
  while ((match = tagRe.exec(xml)) !== null) {
    const tag = match[0]
    const id = /\bId="([^"]*)"/.exec(tag)?.[1]
    const type = /\bType="([^"]*)"/.exec(tag)?.[1] || ''
    const target = /\bTarget="([^"]*)"/.exec(tag)?.[1] || ''
    const targetMode = /\bTargetMode="([^"]*)"/.exec(tag)?.[1] || ''
    if (id) { result.set(decodeXml(id), { type: decodeXml(type), target: decodeXml(target), targetMode: decodeXml(targetMode) }) }
  }
  return result
}

/** 读 .docx 包，返回 Map<entryName, Buffer>；缺少主文档时报错。 */
export function readDocxEntries(filePath) {
  const entries = readZip(fs.readFileSync(filePath))
  if (!entries.has('word/document.xml')) {
    throw new Error('不是有效的 Word（.docx）文档：缺少 word/document.xml')
  }
  return entries
}

/** 原子地把 entries 写为 .docx：先写同目录临时文件，再改名覆盖。 */
export function writeDocxEntries(filePath, entries) {
  const dir = path.dirname(filePath)
  const temp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`)
  fs.writeFileSync(temp, createZip(entries))
  try {
    fs.renameSync(temp, filePath)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch { /* 清理失败不覆盖原始错误 */ }
    throw error
  }
}

/** 取 document.xml 文本（XML 里是 UTF-8；个别编辑器带 BOM 时剥掉）。 */
export function getDocumentXml(entries) {
  let xml = entries.get('word/document.xml').toString('utf8')
  if (xml.charCodeAt(0) === 0xfeff) { xml = xml.slice(1) }
  return xml
}

/**
 * 把段落文字整体换成 text，保留第一个 w:t 所在 run 的格式；
 * 其余 w:t 清空（Word 常把一句话拆进多个 run）。没有 w:t 时在末尾补一个 run。
 */
export function replaceParagraphText(paragraphXml, text) {
  const escaped = escapeXml(text)
  let found = false
  let result = paragraphXml.replace(/<w:t(?=\s|>)[^>]*>[\s\S]*?<\/w:t>/g, (whole) => {
    const openEnd = whole.indexOf('>')
    const open = whole.slice(0, openEnd + 1)
    if (!found) { found = true; return `${open}${escaped}</w:t>` }
    return `${open}</w:t>`
  })
  if (!found) {
    const close = result.lastIndexOf('</w:p>')
    if (close >= 0) {
      result = `${result.slice(0, close)}<w:r><w:t xml:space="preserve">${escaped}</w:t></w:r>${result.slice(close)}`
    }
  }
  return result
}

/** 把某个表格单元格的第一个段落改成 text，其余段落清空；动不到时原样返回。 */
function setCellText(cellXml, text) {
  const paragraphs = [...cellXml.matchAll(/<w:p(?=\s|>)[^>]*>[\s\S]*?<\/w:p>/g)]
  if (paragraphs.length === 0) {
    return cellXml.replace(/<\/w:tc>\s*$/, `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p></w:tc>`)
  }
  let result = ''
  let pos = 0
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i]
    result += cellXml.slice(pos, p.index)
    result += i === 0 ? replaceParagraphText(p[0], text) : replaceParagraphText(p[0], '')
    pos = p.index + p[0].length
  }
  result += cellXml.slice(pos)
  return result
}

/**
 * 把元信息表里所有「当前状态」行的值改成 newStatus。
 * 返回 { xml, changed, hits }；hits 是找到的「当前状态」行数，供校验判断 0 行 / 多行。
 */
export function setReportStatusInXml(xml, newStatus) {
  let hits = 0
  const replaced = xml.replace(/<w:tbl(?=\s|>)[^>]*>[\s\S]*?<\/w:tbl>/g, (tableXml) => {
    return tableXml.replace(/<w:tr(?=\s|>)[^>]*>[\s\S]*?<\/w:tr>/g, (rowXml) => {
      const cellMatches = [...rowXml.matchAll(/<w:tc(?=\s|>)[^>]*>[\s\S]*?<\/w:tc>/g)]
      if (cellMatches.length < 2) { return rowXml }
      const label = visibleText(cellMatches[0][0]).replace(/\u00a0/g, ' ').trim()
      if (label !== '当前状态') { return rowXml }
      hits++
      const valueCell = cellMatches[1]
      const newCell = setCellText(valueCell[0], newStatus)
      return rowXml.slice(0, valueCell.index) + newCell + rowXml.slice(valueCell.index + valueCell[0].length)
    })
  })
  return { xml: replaced, changed: replaced !== xml, hits }
}

/** 把第一个 Heading1 标题文字改为 newHeading；返回修改是否发生与找到的 H1 数量。 */
export function setReportHeadingInXml(xml, newHeading) {
  const parsed = getSections(xml)
  const h1s = parsed.h1s
  if (h1s.length === 0) { return { xml, changed: false, hits: 0 } }
  const first = h1s[0]
  const newParagraph = replaceParagraphText(first.xml, newHeading)
  const nextXml = xml.slice(0, first.index) + newParagraph + xml.slice(first.index + first.xml.length)
  return { xml: nextXml, changed: nextXml !== xml, hits: h1s.length }
}

/** 把 docProps/core.xml 的 dc:title 改成 newTitle；没有该字段时原样返回。 */
export function setCoreTitleInXml(xml, newTitle) {
  const re = /<dc:title(?=\s|>)[^>]*>[\s\S]*?<\/dc:title>/
  if (!re.test(xml)) { return { xml, changed: false } }
  const next = xml.replace(re, `<dc:title>${escapeXml(newTitle)}</dc:title>`)
  return { xml: next, changed: next !== xml }
}
