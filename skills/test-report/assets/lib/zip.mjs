#!/usr/bin/env node
/**
 * 极简 ZIP 读写器，只依赖 Node 内置模块。
 * 用来读写 .docx 包内的 XML 与图片；支持 stored(0) 与 deflate(8) 两种压缩方式，
 * 不支持 ZIP64 与加密（Word 生成的普通文档不涉及）。
 */
import zlib from 'node:zlib'

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_EOCD = 0x06054b50
let crcTable = null

/** 生成 CRC-32 查表；首次调用时初始化。 */
function getCrcTable() {
  if (crcTable) { return crcTable }
  crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) { c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1) }
    crcTable[n] = c >>> 0
  }
  return crcTable
}

/** 计算 Buffer 的 CRC-32（无符号）。 */
export function crc32(buffer) {
  const table = getCrcTable()
  let c = 0xffffffff
  for (let i = 0; i < buffer.length; i++) { c = table[(c ^ buffer[i]) & 0xff] ^ (c >>> 8) }
  return (c ^ 0xffffffff) >>> 0
}

/** 从 ZIP 的 EOCD 记录里取目录信息；目录不存在或有 ZIP64 标记时抛错。 */
function readEndOfCentralDirectory(buffer) {
  const min = Math.max(0, buffer.length - 22 - 65535)
  let eocd = -1
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) { eocd = i; break }
  }
  if (eocd < 0) { throw new Error('不是有效的 Word（.docx）文件：找不到 ZIP 目录结尾') }
  const disk = buffer.readUInt16LE(eocd + 4)
  const entries = buffer.readUInt16LE(eocd + 10)
  const dirSize = buffer.readUInt32LE(eocd + 12)
  const dirOffset = buffer.readUInt32LE(eocd + 16)
  if (disk !== 0 || entries === 0xffff || dirOffset === 0xffffffff || dirSize === 0xffffffff) {
    throw new Error('不支持 ZIP64 或分卷的 Word 文档')
  }
  return { entries, dirSize, dirOffset }
}

/**
 * 读取一个 ZIP Buffer，返回按目录顺序保存的 Map<entryName, Buffer>。
 * 会校验 CRC 与解压后的长度；目录项（以 / 结尾）会被忽略。
 */
export function readZip(buffer) {
  if (!Buffer.isBuffer(buffer)) { throw new TypeError('readZip 需要 Buffer') }
  const { entries: count, dirOffset } = readEndOfCentralDirectory(buffer)
  const result = new Map()
  let pos = dirOffset
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== SIG_CENTRAL) {
      throw new Error('Word 文件的 ZIP 中央目录损坏')
    }
    const method = buffer.readUInt16LE(pos + 10)
    const expectedCrc = buffer.readUInt32LE(pos + 16)
    const compressedSize = buffer.readUInt32LE(pos + 20)
    const uncompressedSize = buffer.readUInt32LE(pos + 24)
    const nameLen = buffer.readUInt16LE(pos + 28)
    const extraLen = buffer.readUInt16LE(pos + 30)
    const commentLen = buffer.readUInt16LE(pos + 32)
    const localOffset = buffer.readUInt32LE(pos + 42)
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen)
    pos += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) { continue }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new Error(`Word 文件的 ZIP 条目损坏：${name}`)
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26)
    const localExtraLen = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buffer.length) { throw new Error(`Word 文件的 ZIP 条目被截断：${name}`) }
    const raw = buffer.subarray(dataStart, dataEnd)
    let data
    if (method === 0) { data = Buffer.from(raw) }
    else if (method === 8) { data = zlib.inflateRawSync(raw) }
    else { throw new Error(`不支持的 ZIP 压缩方式 ${method}：${name}`) }
    if (data.length !== uncompressedSize) { throw new Error(`ZIP 条目解压长度不符：${name}`) }
    if (crc32(data) !== expectedCrc) { throw new Error(`ZIP 条目 CRC 校验失败：${name}`) }
    result.set(name, data)
  }
  return result
}

/** 取当前时间的 DOS 时间与日期字段（ZIP 头用）。 */
function dosTimeDate(date = new Date()) {
  const year = Math.max(1980, date.getFullYear())
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((Math.floor(date.getSeconds() / 2)) & 0x1f)
  const day = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f)
  return { time, day }
}

/**
 * 把 Map 或 [name, data] 数组打成 ZIP。统一用 deflate 压缩、UTF-8 文件名标记。
 * @param {Map<string, Buffer|string>|Iterable<[string, Buffer|string]>} input
 * @returns {Buffer}
 */
export function createZip(input) {
  const files = input instanceof Map ? [...input.entries()] : [...input]
  const { time, day } = dosTimeDate()
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of files) {
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8')
    const nameBuf = Buffer.from(name, 'utf8')
    const compressed = zlib.deflateRawSync(data, { level: 9 })
    const checksum = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(SIG_LOCAL, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(day, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBuf, compressed)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(SIG_CENTRAL, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(day, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + compressed.length
  }
  const centralDirectory = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(SIG_EOCD, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralDirectory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralDirectory, eocd])
}
