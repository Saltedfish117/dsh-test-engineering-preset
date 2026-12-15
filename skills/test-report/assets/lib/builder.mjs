#!/usr/bin/env node
/**
 * 生成 Word（.docx）测试问题报告。
 *
 * 只需要 Node 内置模块：把报告源 JSON 转成带样式、元信息表、真实标题层级、
 * 列表、页码页脚与内嵌截图的 WordprocessingML 包。
 */
import fs from 'node:fs'
import path from 'node:path'
import { buildReportName, REQUIRED_SECTIONS, OPTIONAL_SECTIONS, STATUS_VALUES } from './spec.mjs'
import { escapeXml } from './ooxml.mjs'
import { createZip } from './zip.mjs'

/** A4 页面与内容区的尺寸（twip；1 twip = 635 EMU）。 */
export const LAYOUT = {
  pageWidth: 11906,
  pageHeight: 16838,
  marginTop: 1247,
  marginBottom: 1247,
  marginLeft: 1134,
  marginRight: 1134,
  contentWidth: 9638,
  labelWidth: 1850,
  valueWidth: 7788,
  maxImageWidthEmu: 9638 * 635,
  maxImageHeightEmu: 6700000,
}

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const NS_WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const NS_PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'

/** 返回带 XML 声明的一行头。 */
function xmlHead() { return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' }

/** 判断一行（已 trim）是否是块级语法起点。 */
function isBlockStartLine(line) {
  return /^#{1,6}\s+/.test(line) || /^[-*]\s+/.test(line) || /^\d+[.)]\s+/.test(line) || /^!\[[^\]]*\]\(.*\)\s*$/.test(line)
}

/**
 * 把章节 content 的受限排版语法解析成块：
 * 段落、### 小标题、- 无序列表、1. 有序列表、独占一行的 ![说明](图片路径)。
 */
function parseContent(content, title) {
  if (typeof content !== 'string') { throw new Error('「' + title + '」的 content 必须是字符串') }
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i].trim()
    if (!line) { i++; continue }
    if (/^#{1,2}(?:\s|$)/.test(line)) {
      throw new Error('「' + title + '」第 ' + (i + 1) + ' 行：正文里不能用 # 或 ## 标题；章节标题由生成脚本固定，正文小节请用 ###')
    }
    const h3 = /^#{3,6}\s+(.+)$/.exec(line)
    if (h3) { blocks.push({ type: 'heading3', text: h3[1].trim() }); i++; continue }
    if (/^[-*]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, '')); i++
      }
      blocks.push({ type: 'list', ordered: false, items }); continue
    }
    if (/^\d+[.)]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, '')); i++
      }
      blocks.push({ type: 'list', ordered: true, items }); continue
    }
    const image = /^!\[([^\]]*)\]\((.*)\)\s*$/.exec(line)
    if (image) { blocks.push({ type: 'image', alt: image[1].trim(), path: image[2].trim(), line: i + 1 }); i++; continue }
    const paragraphLines = [line]
    const startLine = i + 1
    i++
    while (i < lines.length) {
      const next = lines[i].trim()
      if (!next || isBlockStartLine(next)) { break }
      paragraphLines.push(next); i++
    }
    const text = paragraphLines.join('\n')
    if (/!\[[^\]]*\]\([^)]*\)/.test(text)) {
      throw new Error('「' + title + '」第 ' + startLine + ' 行：图片语法 ![说明](路径) 必须独占一行')
    }
    blocks.push({ type: 'paragraph', text, line: startLine })
  }
  return blocks
}

/** 把 spec.meta 规范成有序的 [字段, 内容] 数组；当前状态由 status 自动写入。 */
function normalizeMeta(meta, status, errors) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    errors.push('meta 必须是对象，例如 { "问题编号": "BUG-20261026-001", ... }')
    return []
  }
  const entries = []
  for (const [key, value] of Object.entries(meta)) {
    if (!String(key).trim()) { errors.push('meta 里有空的字段名'); continue }
    if (key === '当前状态') {
      if (String(value).trim() !== status) { errors.push('meta 里不要手填「当前状态」：它由顶层 status 自动写入') }
      continue
    }
    if (value === null || value === undefined || typeof value === 'object') { errors.push('meta「' + key + '」的内容必须是字符串'); continue }
    const text = String(value).trim()
    if (!text) { errors.push('meta「' + key + '」的内容不能为空'); continue }
    entries.push([String(key).trim(), text])
  }
  if (entries.length === 0 && errors.length === 0) { errors.push('meta 至少要有问题编号、发现轮次等元信息') }
  entries.push(['当前状态', status])
  return entries
}

/**
 * 校验并整理报告源。错误聚合为一条 Error，一次列出全部问题。
 * 成功时返回 { name, baseName, level, category, summary, status, meta, sections }。
 */
export function prepareSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) { throw new Error('报告源必须是 JSON 对象') }
  const errors = []
  const level = typeof spec.level === 'string' ? spec.level.trim() : spec.level
  const category = typeof spec.category === 'string' ? spec.category.trim() : spec.category
  const summary = typeof spec.summary === 'string' ? spec.summary.trim() : spec.summary
  const status = spec.status === undefined || spec.status === '' ? '待修复' : spec.status
  if (!/^P[0-3]$/.test(String(level || ''))) { errors.push('level 必须是 P0 / P1 / P2 / P3') }
  if (!STATUS_VALUES.includes(status)) { errors.push('status 只能是 ' + STATUS_VALUES.join(' / ')) }
  let name = ''
  try { name = buildReportName({ level, category, summary, status }) } catch (error) { errors.push(error.message) }

  const meta = normalizeMeta(spec.meta, status, errors)

  if (!Array.isArray(spec.sections)) {
    errors.push('sections 必须是有序数组，每项形如 { "title": "问题级别", "content": "…" }')
    throw new Error('报告源不符合要求：\n- ' + errors.join('\n- '))
  }
  const sections = []
  const titles = []
  for (let index = 0; index < spec.sections.length; index++) {
    const raw = spec.sections[index]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { errors.push('sections[' + index + '] 必须是 { title, content } 对象'); continue }
    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    if (!title) { errors.push('sections[' + index + '].title 不能为空'); continue }
    if (titles.includes(title)) { errors.push('章节重复：' + title); continue }
    if (!REQUIRED_SECTIONS.includes(title) && !OPTIONAL_SECTIONS.includes(title)) {
      errors.push('未知章节「' + title + '」：只允许七个必填章节和可选的「补充信息」')
    }
    let blocks = []
    try { blocks = parseContent(raw.content, title) } catch (error) { errors.push(error.message); continue }
    if (blocks.length === 0) { errors.push('章节内容为空：' + title); continue }
    if (title === '问题截图' && !blocks.some((block) => block.type === 'image') && !/未截图说明\s*[:：]\s*\S+/.test(String(raw.content))) {
      errors.push('「问题截图」没有图片，也没有「未截图说明：<具体原因>」')
    }
    titles.push(title)
    sections.push({ title, blocks })
  }
  if (titles.length > 0) {
    const presentRequired = titles.filter((title) => REQUIRED_SECTIONS.includes(title))
    if (presentRequired.join('|') !== REQUIRED_SECTIONS.join('|')) {
      errors.push('七个必填章节必须按此顺序齐全：' + REQUIRED_SECTIONS.join(' → '))
    }
    if (titles.includes('补充信息') && titles[titles.length - 1] !== '补充信息') {
      errors.push('「补充信息」必须放在最后')
    }
  }

  // 提前拦下仍含占位符的报告源，避免生成一份过不了校验的文档。
  const allText = [level, category, summary, ...meta.flat(), ...sections.map((section) => section.blocks.map((block) => block.type === 'list' ? block.items.join('\n') : (block.text || block.alt || '')).join('\n'))].join('\n')
  if (/\{\{|\}\}|\bTBD\b|待补充/i.test(allText)) {
    errors.push('仍含占位符、TBD 或「待补充」；请先替换成真实内容')
  }

  if (errors.length > 0) { throw new Error('报告源不符合要求：\n- ' + errors.join('\n- ')) }
  return { name, baseName: name.slice(0, -5), level, category, summary, status, meta, sections }
}

/** 解析 PNG / JPEG 字节的尺寸与类型；不是这两种时返回 null。 */
function detectImage(data) {
  if (data.length >= 24 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 &&
      data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a && data.toString('ascii', 12, 16) === 'IHDR') {
    const width = data.readUInt32BE(16)
    const height = data.readUInt32BE(20)
    if (width > 0 && height > 0) { return { type: 'png', ext: 'png', width, height } }
  }
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let i = 2
    const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])
    while (i + 3 < data.length) {
      if (data[i] !== 0xff) { i++; continue }
      while (i < data.length && data[i] === 0xff) { i++ }
      if (i >= data.length) { break }
      const marker = data[i]; i++
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { continue }
      if (i + 1 >= data.length) { break }
      const len = data.readUInt16BE(i)
      if (len < 2 || i + len > data.length) { break }
      if (sof.has(marker) && len >= 7) {
        const height = data.readUInt16BE(i + 3)
        const width = data.readUInt16BE(i + 5)
        if (width > 0 && height > 0) { return { type: 'jpeg', ext: 'jpeg', width, height } }
      }
      i += len
    }
  }
  return null
}

/** 换算成适合页面的 EMU 尺寸：不超过版心宽度与最大高度，小图保持原尺寸。 */
function fitImage(width, height) {
  const naturalW = width * 9525
  const naturalH = height * 9525
  const scale = Math.min(1, LAYOUT.maxImageWidthEmu / naturalW, LAYOUT.maxImageHeightEmu / naturalH)
  return { cx: Math.round(naturalW * scale), cy: Math.round(naturalH * scale) }
}

/** 解析 content 里的图片路径并嵌入所需的媒体条目与关系。 */
function loadImage(block, ctx, sectionTitle) {
  let raw = block.path.trim()
  if (!raw) { throw new Error('「' + sectionTitle + '」第 ' + block.line + ' 行：图片路径为空') }
  if (/^(?:https?:)?\/\//i.test(raw)) { throw new Error('「' + sectionTitle + '」第 ' + block.line + ' 行：截图必须保存到本地 截图/ 目录，不能用网络链接') }
  if (raw.startsWith('<') && raw.endsWith('>')) { raw = raw.slice(1, -1) }
  try { raw = decodeURIComponent(raw) } catch { /* 不是合法的百分号编码时按原样使用 */ }
  raw = raw.replace(/\\/g, '/')
  const candidates = path.isAbsolute(raw) ? [raw] : [path.resolve(ctx.outDir, raw), path.resolve(ctx.specDir, raw)]
  const found = candidates.find((candidate) => { try { return fs.statSync(candidate).isFile() } catch { return false } })
  if (!found) {
    throw new Error('「' + sectionTitle + '」第 ' + block.line + ' 行的截图不存在：' + block.path + '；相对路径按输出目录解析，例如 截图/ORDER-046-01-金额列错位.png')
  }
  if (ctx.imageCache.has(found)) { return ctx.imageCache.get(found) }
  const data = fs.readFileSync(found)
  const info = detectImage(data)
  if (!info) {
    throw new Error('「' + sectionTitle + '」第 ' + block.line + ' 行的截图格式不支持：' + block.path + '；仅支持 PNG / JPEG，截图统一用 PNG')
  }
  ctx.imageCounter++
  const relationId = 'rId' + (ctx.nextRelId++)
  const entryName = 'word/media/image' + ctx.imageCounter + '.' + info.ext
  const record = { relationId, entryName, data, width: info.width, height: info.height, type: info.type, fileName: path.basename(found), ext: info.ext }
  ctx.imageCache.set(found, record)
  ctx.images.push(record)
  return record
}

/** 生成一个图片段落里的 inline drawing XML。 */
function imageDrawingXml(record, alt, drawingId) {
  const { cx, cy } = fitImage(record.width, record.height)
  const name = escapeXml(record.fileName)
  const descr = escapeXml(alt || record.fileName)
  return '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
    '<wp:extent cx="' + cx + '" cy="' + cy + '"/>' +
    '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
    '<wp:docPr id="' + drawingId + '" name="' + name + '" descr="' + descr + '"/>' +
    '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="' + drawingId + '" name="' + name + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="' + record.relationId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
}

const BACKTICK = String.fromCharCode(96)

/** 把一个文本片段转成 run（保留换行为 w:br）；bold / code 控制行内强调。 */
function plainRuns(text, bold, code) {
  const parts = String(text).split('\n')
  // 严格按 CT_RPr 子元素顺序：rFonts → b/bCs → sz/szCs → shd，避免 Word 把乱序属性当成损坏内容。
  const rPr = (code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="微软雅黑" w:cs="Consolas"/>' : '') +
    (bold ? '<w:b/><w:bCs/>' : '') +
    (code ? '<w:sz w:val="20"/><w:szCs w:val="20"/><w:shd w:val="clear" w:color="auto" w:fill="F2F4F7"/>' : '')
  const props = rPr ? '<w:rPr>' + rPr + '</w:rPr>' : ''
  let out = ''
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]) { out += '<w:r>' + props + '<w:t xml:space="preserve">' + escapeXml(parts[i]) + '</w:t></w:r>' }
    if (i < parts.length - 1) { out += '<w:r><w:br/></w:r>' }
  }
  return out
}

/** 解析加粗（双星号）与行内代码（反引号），其余按原样转义。支持两者的简单嵌套。 */
function renderInline(text, bold, code) {
  let out = ''
  let buffer = ''
  const flush = () => { if (buffer) { out += plainRuns(buffer, !!bold, !!code); buffer = '' } }
  let i = 0
  while (i < text.length) {
    if (!code && text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2)
      if (end > i + 2) { flush(); out += renderInline(text.slice(i + 2, end), true, code); i = end + 2; continue }
    }
    if (!code && text[i] === BACKTICK) {
      const end = text.indexOf(BACKTICK, i + 1)
      if (end > i + 1) { flush(); out += renderInline(text.slice(i + 1, end), bold, true); i = end + 1; continue }
    }
    buffer += text[i]; i++
  }
  flush()
  return out
}

/** 正常正文段落。 */
function paragraphXml(text, styleId) {
  const pPr = styleId ? '<w:pPr><w:pStyle w:val="' + styleId + '"/></w:pPr>' : ''
  return '<w:p>' + pPr + renderInline(text, false, false) + '</w:p>'
}

/** 有序 / 无序列表项段落；numId 由文档构建前统一分配。 */
function listItemXml(text, numId) {
  return '<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="' + numId + '"/></w:numPr></w:pPr>' + renderInline(text, false, false) + '</w:p>'
}

/** 元信息表单元格。kind: header | label | value。 */
function metaCellXml(text, width, kind) {
  const isHeader = kind === 'header'
  const isLabel = kind === 'label'
  const fill = isHeader ? '1F4E79' : isLabel ? 'F2F6FB' : 'FFFFFF'
  const color = isHeader ? 'FFFFFF' : isLabel ? '334155' : '1F2937'
  const bold = (isHeader || isLabel) ? '<w:b/><w:bCs/>' : ''
  const safe = escapeXml(String(text).replace(/\s*\n\s*/g, ' '))
  const pPr = '<w:pPr><w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/><w:jc w:val="left"/></w:pPr>'
  const rPr = '<w:rPr>' + bold + '<w:color w:val="' + color + '"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr>'
  return '<w:tc><w:tcPr><w:tcW w:w="' + width + '" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="' + fill + '"/><w:vAlign w:val="center"/></w:tcPr>' +
    '<w:p>' + pPr + '<w:r>' + rPr + '<w:t xml:space="preserve">' + safe + '</w:t></w:r></w:p></w:tc>'
}

/** 由归一化后的 meta 数组构建两列元信息表。 */
function metaTableXml(metaEntries) {
  const border = (name) => '<w:' + name + ' w:val="single" w:sz="4" w:space="0" w:color="D7E2EE"/>'
  const borders = '<w:tblBorders>' + border('top') + border('left') + border('bottom') + border('right') + border('insideH') + border('insideV') + '</w:tblBorders>'
  let out = '<w:tbl><w:tblPr><w:tblW w:w="' + LAYOUT.contentWidth + '" w:type="dxa"/>' + borders +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="70" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="70" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar>' +
    '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="' + LAYOUT.labelWidth + '"/><w:gridCol w:w="' + LAYOUT.valueWidth + '"/></w:tblGrid>'
  out += '<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>' + metaCellXml('字段', LAYOUT.labelWidth, 'header') + metaCellXml('内容', LAYOUT.valueWidth, 'header') + '</w:tr>'
  for (const [key, value] of metaEntries) {
    out += '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + metaCellXml(key, LAYOUT.labelWidth, 'label') + metaCellXml(value, LAYOUT.valueWidth, 'value') + '</w:tr>'
  }
  return out + '</w:tbl>'
}

/** 组装 document.xml，并在过程中收集图片关系。 */
function buildDocumentXml(prepared, ctx) {
  const { baseName, meta, sections } = prepared
  let body = '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">' + escapeXml(baseName) + '</w:t></w:r></w:p>'
  body += metaTableXml(meta)
  for (const section of sections) {
    body += '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">' + escapeXml(section.title) + '</w:t></w:r></w:p>'
    let previousWasImage = false
    for (const block of section.blocks) {
      if (block.type === 'heading3') {
        body += '<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr>' + renderInline(block.text, false, false) + '</w:p>'
        previousWasImage = false
      } else if (block.type === 'list') {
        const numId = block.ordered ? block.numId : 1
        for (const item of block.items) { body += listItemXml(item, numId) }
        previousWasImage = false
      } else if (block.type === 'image') {
        const record = loadImage(block, ctx, section.title)
        const drawingId = ctx.nextDrawingId++
        body += '<w:p><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="40" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>' + imageDrawingXml(record, block.alt, drawingId) + '</w:p>'
        previousWasImage = true
      } else if (block.type === 'paragraph') {
        const isCaption = previousWasImage && /^图\s*\d+\s*[：:]/.test(block.text)
        body += paragraphXml(block.text, isCaption ? 'ReportCaption' : '')
        previousWasImage = false
      }
    }
  }
  body += '<w:sectPr><w:footerReference w:type="default" r:id="rId4"/><w:pgSz w:w="' + LAYOUT.pageWidth + '" w:h="' + LAYOUT.pageHeight + '"/>' +
    '<w:pgMar w:top="' + LAYOUT.marginTop + '" w:right="' + LAYOUT.marginRight + '" w:bottom="' + LAYOUT.marginBottom + '" w:left="' + LAYOUT.marginLeft + '" w:header="720" w:footer="680" w:gutter="0"/>' +
    '<w:cols w:space="425"/><w:docGrid w:linePitch="312"/></w:sectPr>'
  return xmlHead() + '<w:document xmlns:w="' + NS_W + '" xmlns:r="' + NS_R + '" xmlns:wp="' + NS_WP + '" xmlns:a="' + NS_A + '" xmlns:pic="' + NS_PIC + '"><w:body>' + body + '</w:body></w:document>'
}

/** styles.xml：正文、三级标题、列表、图注的统一样式。 */
function buildStylesXml() {
  return [
    xmlHead(),
    '<w:styles xmlns:w="' + NS_W + '">',
    '  <w:docDefaults>',
    '    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="微软雅黑" w:cs="Arial"/><w:color w:val="1F2937"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>',
    '    <w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault>',
    '  </w:docDefaults>',
    '  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="120" w:line="320" w:lineRule="auto"/></w:pPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>',
    '    <w:pPr><w:keepNext/><w:keepLines/><w:pBdr><w:bottom w:val="single" w:sz="18" w:space="8" w:color="1F4E79"/></w:pBdr><w:spacing w:before="0" w:after="240" w:line="320" w:lineRule="auto"/><w:outlineLvl w:val="0"/></w:pPr>',
    '    <w:rPr><w:b/><w:bCs/><w:color w:val="1F2937"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>',
    '    <w:pPr><w:keepNext/><w:keepLines/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="C9DAEA"/></w:pBdr><w:spacing w:before="360" w:after="140" w:line="280" w:lineRule="auto"/><w:outlineLvl w:val="1"/></w:pPr>',
    '    <w:rPr><w:b/><w:bCs/><w:color w:val="1F4E79"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>',
    '    <w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100" w:line="280" w:lineRule="auto"/><w:outlineLvl w:val="2"/></w:pPr>',
    '    <w:rPr><w:b/><w:bCs/><w:color w:val="374151"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="60" w:line="300" w:lineRule="auto"/></w:pPr></w:style>',
    '  <w:style w:type="paragraph" w:styleId="ReportCaption"><w:name w:val="Report Caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>',
    '    <w:pPr><w:spacing w:before="60" w:after="220" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>',
    '    <w:rPr><w:color w:val="6B7280"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>',
    '</w:styles>',
  ].join('\n')
}

/** numbering.xml：项目符号与可重置序号的有序列表。 */
function buildNumberingXml(orderedNumIds) {
  const pPr = '<w:pPr><w:tabs><w:tab w:val="num" w:pos="420"/></w:tabs><w:ind w:left="420" w:hanging="420"/></w:pPr>'
  const lines = [
    xmlHead(),
    '<w:numbering xmlns:w="' + NS_W + '">',
    '  <w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/>' + pPr + '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:hint="default"/><w:color w:val="1F4E79"/></w:rPr></w:lvl></w:abstractNum>',
    '  <w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:suff w:val="tab"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>' + pPr + '<w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:hint="default"/><w:b/><w:color w:val="1F4E79"/></w:rPr></w:lvl></w:abstractNum>',
    '  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
  ]
  for (const numId of orderedNumIds) {
    lines.push('  <w:num w:numId="' + numId + '"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>')
  }
  lines.push('</w:numbering>')
  return lines.join('\n')
}

/** settings.xml：打开时刷新页码域，兼容 Word 2013+。 */
function buildSettingsXml() {
  return xmlHead() + '<w:settings xmlns:w="' + NS_W + '">' +
    '<w:zoom w:percent="100"/><w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/>' +
    '<w:updateFields w:val="true"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>' +
    '<w:themeFontLang w:val="en-US" w:eastAsia="zh-CN"/></w:settings>'
}

/** footer1.xml：居中「第 X 页 / 共 Y 页」页码域。 */
function buildFooterXml() {
  const rPr = '<w:rPr><w:color w:val="9CA3AF"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>'
  const text = (value) => '<w:r>' + rPr + '<w:t xml:space="preserve">' + value + '</w:t></w:r>'
  const field = (instr, placeholder) => '<w:r>' + rPr + '<w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r>' + rPr + '<w:instrText xml:space="preserve"> ' + instr + ' </w:instrText></w:r>' +
    '<w:r>' + rPr + '<w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r>' + rPr + '<w:t>' + placeholder + '</w:t></w:r>' +
    '<w:r>' + rPr + '<w:fldChar w:fldCharType="end"/></w:r>'
  return xmlHead() + '<w:ftr xmlns:w="' + NS_W + '"><w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:jc w:val="center"/></w:pPr>' +
    text('第 ') + field('PAGE', '1') + text(' 页 / 共 ') + field('NUMPAGES', '1') + text(' 页') + '</w:p></w:ftr>'
}

/** docProps/core.xml：文档属性（标题随改名脚本同步）。 */
function buildCoreXml(prepared, nowIso) {
  const { baseName, category, level } = prepared
  return xmlHead() + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:title>' + escapeXml(baseName) + '</dc:title><dc:subject>测试问题报告</dc:subject><dc:creator>测试工程</dc:creator>' +
    '<cp:keywords>' + escapeXml('测试问题报告; ' + level + '; ' + category) + '</cp:keywords><cp:lastModifiedBy>测试工程</cp:lastModifiedBy>' +
    '<dcterms:created xsi:type="dcterms:W3CDTF">' + nowIso + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + nowIso + '</dcterms:modified></cp:coreProperties>'
}

/** docProps/app.xml。 */
function buildAppXml() {
  return xmlHead() + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>dsh-test-engineering-preset</Application></Properties>'
}

/** [Content_Types].xml。 */
function buildContentTypesXml() {
  return xmlHead() + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
    '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
    '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>'
}

/** 根关系 _rels/.rels。 */
function buildRootRelsXml() {
  return xmlHead() + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' + NS_R + '/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="' + NS_R + '/extended-properties" Target="docProps/app.xml"/></Relationships>'
}

/** word/_rels/document.xml.rels：样式、设置、编号、页脚与所有图片。 */
function buildDocumentRelsXml(images) {
  let out = xmlHead() + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' + NS_R + '/styles" Target="styles.xml"/>' +
    '<Relationship Id="rId2" Type="' + NS_R + '/settings" Target="settings.xml"/>' +
    '<Relationship Id="rId3" Type="' + NS_R + '/numbering" Target="numbering.xml"/>' +
    '<Relationship Id="rId4" Type="' + NS_R + '/footer" Target="footer1.xml"/>'
  for (const image of images) {
    const target = image.entryName.replace(/^word\//, '')
    out += '<Relationship Id="' + image.relationId + '" Type="' + NS_R + '/image" Target="' + escapeXml(target) + '"/>'
  }
  return out + '</Relationships>'
}

/**
 * 由报告源生成 .docx 的各个包内文件。
 * @param {object} spec 报告源对象
 * @param {{outDir?: string, specDir?: string, now?: Date}} options outDir 是最终输出目录（截图相对它解析）
 * @returns {{name: string, baseName: string, entries: Map<string, Buffer>, imageCount: number}}
 */
export function buildReportDocx(spec, options = {}) {
  const prepared = prepareSpec(spec)
  const outDir = path.resolve(options.outDir || process.cwd())
  const specDir = path.resolve(options.specDir || process.cwd())
  const now = options.now instanceof Date ? options.now : new Date()
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z')
  const ctx = { outDir, specDir, nextRelId: 5, nextDrawingId: 1, imageCounter: 0, images: [], imageCache: new Map() }

  // 每个有序列表给独立的 numId，保证每段都从 1 开始编号。
  const orderedNumIds = []
  let nextNumId = 2
  for (const section of prepared.sections) {
    for (const block of section.blocks) {
      if (block.type === 'list' && block.ordered) { block.numId = nextNumId; orderedNumIds.push(nextNumId); nextNumId++ }
    }
  }

  const documentXml = buildDocumentXml(prepared, ctx)
  const entries = new Map()
  entries.set('[Content_Types].xml', Buffer.from(buildContentTypesXml(), 'utf8'))
  entries.set('_rels/.rels', Buffer.from(buildRootRelsXml(), 'utf8'))
  entries.set('docProps/core.xml', Buffer.from(buildCoreXml(prepared, nowIso), 'utf8'))
  entries.set('docProps/app.xml', Buffer.from(buildAppXml(), 'utf8'))
  entries.set('word/document.xml', Buffer.from(documentXml, 'utf8'))
  entries.set('word/_rels/document.xml.rels', Buffer.from(buildDocumentRelsXml(ctx.images), 'utf8'))
  entries.set('word/styles.xml', Buffer.from(buildStylesXml(), 'utf8'))
  entries.set('word/settings.xml', Buffer.from(buildSettingsXml(), 'utf8'))
  entries.set('word/numbering.xml', Buffer.from(buildNumberingXml(orderedNumIds), 'utf8'))
  entries.set('word/footer1.xml', Buffer.from(buildFooterXml(), 'utf8'))
  for (const image of ctx.images) { entries.set(image.entryName, image.data) }

  return { name: prepared.name, baseName: prepared.baseName, entries, imageCount: ctx.images.length }
}

/** 把图片信息与文档一起打成一个完整的 .docx Buffer（给需要直接写文件的调用方）。 */
export function toDocxBuffer(entries) { return createZip(entries) }
