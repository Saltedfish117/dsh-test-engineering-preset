#!/usr/bin/env node
/**
 * 由报告源 JSON 生成一份 Word（.docx）测试问题报告。
 *
 * 用法：
 *   node 生成.mjs -Input "<报告源.json>" -Out "<输出目录>" [-Force]
 * 文件名由 level / category / summary / status 四段拼成，扩展名固定 .docx。
 * 参数同时接受 PowerShell 风格（-Input / -Out / -Force）与 Node 风格（--input / --out / --force）。
 * 截图路径相对输出目录解析（例如 截图/ORDER-046-01-金额列错位.png），读取后嵌进 .docx。
 */
import fs from 'node:fs'
import path from 'node:path'
import { buildReportDocx } from './lib/builder.mjs'
import { writeDocxEntries } from './lib/ooxml.mjs'

/** 解析命令行参数：-Input 报告源 JSON，-Out 输出目录，-Force 允许覆盖同名文档。 */
function parseArgs(argv) {
  const options = { input: '', out: '', force: false, rest: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const lower = arg.toLowerCase()
    if (lower === '-input' || lower === '--input' || lower === '-i') {
      options.input = argv[++i] ?? ''
    } else if (lower === '-out' || lower === '--out' || lower === '--output' || lower === '-o' || lower === '-path' || lower === '--path') {
      options.out = argv[++i] ?? ''
    } else if (lower === '-force' || lower === '--force') {
      options.force = true
    } else if (!arg.startsWith('-')) {
      options.rest.push(arg)
    }
  }
  if (!options.input && options.rest.length > 0) { options.input = options.rest[0] }
  if (!options.out && options.rest.length > 1) { options.out = options.rest[1] }
  return options
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!options.input) {
    console.log('缺少报告源：用 -Input <报告源.json> 指定')
    process.exitCode = 1
    return
  }
  if (!options.out) {
    console.log('缺少输出目录：用 -Out <输出目录> 指定，例如 -Out test/首轮')
    process.exitCode = 1
    return
  }

  const inputPath = path.resolve(options.input)
  let stat = null
  try { stat = fs.statSync(inputPath) } catch { /* 不存在 */ }
  if (!stat || !stat.isFile()) {
    console.log(`报告源不存在：${options.input}`)
    process.exitCode = 1
    return
  }

  let spec
  try {
    let text = fs.readFileSync(inputPath, 'utf8')
    if (text.charCodeAt(0) === 0xfeff) { text = text.slice(1) }
    spec = JSON.parse(text)
  } catch (error) {
    console.log(`报告源不是合法的 JSON：${error && error.message ? error.message : error}`)
    process.exitCode = 1
    return
  }

  const outDir = path.resolve(options.out)
  let outStat = null
  try { outStat = fs.statSync(outDir) } catch { /* 输出目录不存在时下面按需创建 */ }
  if (outStat && !outStat.isDirectory()) {
    console.log(`输出路径不是目录：${outDir}`)
    process.exitCode = 1
    return
  }

  let built
  try {
    built = buildReportDocx(spec, { outDir, specDir: path.dirname(inputPath) })
  } catch (error) {
    console.log(`生成失败：${error && error.message ? error.message : error}`)
    process.exitCode = 1
    return
  }

  const target = path.join(outDir, built.name)
  if (fs.existsSync(target) && !options.force) {
    console.log(`目标文件已存在，不覆盖：${target}`)
    console.log('确需覆盖同一份报告时加 -Force。')
    process.exitCode = 1
    return
  }

  try {
    fs.mkdirSync(outDir, { recursive: true })
    writeDocxEntries(target, built.entries)
  } catch (error) {
    console.log(`写入失败：${error && error.message ? error.message : error}`)
    process.exitCode = 1
    return
  }

  console.log(`已生成：${target}`)
  console.log(`嵌入截图：${built.imageCount} 张`)
  console.log('下一步：运行 校验.mjs -Path "' + outDir + '" 校验。')
}

try {
  main()
} catch (error) {
  console.log(`执行失败：${error && error.message ? error.message : error}`)
  process.exitCode = 1
}
