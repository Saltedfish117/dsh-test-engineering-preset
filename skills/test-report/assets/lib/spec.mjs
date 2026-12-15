#!/usr/bin/env node
/**
 * test-report 的共用口径：文件名、状态枚举、七个固定段落与责任方枚举。
 * 校验脚本、生成脚本、改名脚本都从这里取，避免三处各写一份。
 */

export const REPORT_EXT = '.docx'

export const STATUS_VALUES = ['待修复', '修复中', '待验证', '已验证', '已关闭', '不修复', '延期']

export const REQUIRED_SECTIONS = ['问题级别', '文件目录', '问题描述', '预期结果', '实际结果', '初步定位', '问题截图']
export const OPTIONAL_SECTIONS = ['补充信息']

export const POSITION_VALUES = ['前端', '后端', '前后端都有', '需求或产品', '待确认']

/** 文件名：级别 + 功能类别(2-20) + 简要描述(8-20) + 状态，扩展名必须是 .docx。 */
export const NAME_PATTERN = /^(?<level>P[0-3])-(?<category>[^\s\\/:*?"<>|-]{2,20})-(?<desc>[^\s\\/:*?"<>|-]{8,20})-(?<status>待修复|修复中|待验证|已验证|已关闭|不修复|延期)\.docx$/

export const RESERVED_NAME_PATTERN = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i

const ILLEGAL_PART_CHARS = /[\s\\/:*?"<>|-]/

/** 按字符数统计长度（中文、英文都按一个字符算），用于描述长短的判断。 */
export function charLength(text) {
  return Array.from(String(text)).length
}

/**
 * 用四段内容拼出报告文件名。任何一段不符合规范都会抛出 Error，消息可直接给使用者看。
 * @param {{level:string, category:string, summary:string, status:string}} parts
 * @returns {string}
 */
export function buildReportName(parts) {
  const { level, category, summary, status } = parts
  if (!/^P[0-3]$/.test(String(level))) { throw new Error('level 只能是 P0 / P1 / P2 / P3') }
  if (typeof category !== 'string' || charLength(category) < 2 || charLength(category) > 20) {
    throw new Error('category（功能类别）需要 2–20 个字符')
  }
  if (ILLEGAL_PART_CHARS.test(category)) {
    throw new Error('category（功能类别）不能含空格、半角 - 或 \\ / : * ? " < > |')
  }
  if (typeof summary !== 'string' || charLength(summary) < 8 || charLength(summary) > 20) {
    throw new Error('summary（简要描述）需要 8–20 个字符')
  }
  if (ILLEGAL_PART_CHARS.test(summary)) {
    throw new Error('summary（简要描述）不能含空格、半角 - 或 \\ / : * ? " < > |')
  }
  if (!STATUS_VALUES.includes(status)) {
    throw new Error(`status 只能是 ${STATUS_VALUES.join(' / ')}`)
  }
  const name = `${level}-${category}-${summary}-${status}${REPORT_EXT}`
  if (charLength(name) > 60) {
    throw new Error(`文件名太长（${charLength(name)} 个字符，含 .docx 不得超过 60）：${name}`)
  }
  if (/[. ]$/.test(name.slice(0, -REPORT_EXT.length)) || name.includes('..')) {
    throw new Error('文件名不能以点/空格结尾，也不能含连续点')
  }
  if (RESERVED_NAME_PATTERN.test(name.slice(0, -REPORT_EXT.length))) {
    throw new Error(`文件名不能使用 Windows 保留名：${name}`)
  }
  if (!NAME_PATTERN.test(name)) { throw new Error(`文件名不符合规范：${name}`) }
  return name
}

/** 从「初步定位」正文里取责任方，用于汇总。先匹配更长的枚举值，避免被「前端」抢先命中。 */
export function getPositionOwner(text) {
  const match = /前后端都有|需求或产品|前端|后端|待确认/.exec(text || '')
  return match ? match[0] : '未写'
}

/** 把计数表格式化成「P1 3 条；P2 5 条」，全零时返回「无」。 */
export function formatCounts(counts, order) {
  const parts = []
  for (const key of order) {
    const count = counts.get(key) ?? 0
    if (count > 0) { parts.push(`${key} ${count} 条`) }
  }
  return parts.length === 0 ? '无' : parts.join('；')
}
