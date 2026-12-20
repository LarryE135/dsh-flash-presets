/**
 * RFC 8878 §3.1.1 标准 zstd 多帧切分器（兼容标准帧 0xFD2FB528 与可跳过帧 0x184D2A50..5F）。
 * 替代按 4 字节魔数 indexOf 搜索，彻底避免压缩载荷内部偶然撞上 28 b5 2f fd 导致的错切。
 */
import { zstdDecompressSync } from 'node:zlib';

const ZSTD_MAGIC = 0xFD2FB528;
const SKIP_MAGIC_MASK = 0xFFFFFFF0;
const SKIP_MAGIC_BASE = 0x184D2A50;
export const DEFAULT_MAX_ZSTD_BYTES = 128 * 1024 * 1024;

/**
 * 解析缓冲区中的所有完整 zstd 帧，返回每帧的原始切片及边界信息。
 * @param {Buffer|Uint8Array} input
 * @returns {{ frames: Buffer[], skippableCount: number, truncated: boolean }}
 */
export function splitZstdFrames(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const len = buf.length;
  const frames = [];
  let skippableCount = 0;
  let truncated = false;
  let pos = 0;

  while (pos < len) {
    if (pos + 4 > len) { truncated = true; break; }
    const magic = buf.readUInt32LE(pos);

    // 可跳过帧：4B magic + 4B uint32 frameSize + frameSize 字节载荷
    if ((magic & SKIP_MAGIC_MASK) === SKIP_MAGIC_BASE) {
      if (pos + 8 > len) { truncated = true; break; }
      const skipSize = buf.readUInt32LE(pos + 4);
      const next = pos + 8 + skipSize;
      if (next > len) { truncated = true; break; }
      skippableCount += 1;
      pos = next;
      continue;
    }

    if (magic !== ZSTD_MAGIC) {
      truncated = true;
      break;
    }

    const frameStart = pos;
    let p = pos + 4;
    if (p >= len) { truncated = true; break; }

    // Frame_Header_Descriptor (1 byte); RFC 8878 §3.1.1.1.1 规定 bit 3 保留位必须为 0
    const fhd = buf[p++];
    if (((fhd >>> 3) & 0x01) !== 0) { truncated = true; break; }
    const fcsFlag = (fhd >>> 6) & 0x03;
    const singleSegment = ((fhd >>> 5) & 0x01) === 1;
    const contentChecksum = ((fhd >>> 2) & 0x01) === 1;
    const dictIdFlag = fhd & 0x03;

    // Window_Descriptor：仅 Single_Segment_Flag == 0 时存在（1 byte）
    if (!singleSegment) p += 1;
    // Dictionary_ID：0/1/2/4 字节
    const dictSizes = [0, 1, 2, 4];
    p += dictSizes[dictIdFlag];
    // Frame_Content_Size：fcsFlag==0 时仅 singleSegment==1 占 1 字节，其余 2/4/8 字节
    const fcsSize = fcsFlag === 0 ? (singleSegment ? 1 : 0) : (fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8);
    p += fcsSize;
    if (p > len) { truncated = true; break; }

    // 逐块推进直到 Last_Block == 1
    let ok = true;
    for (;;) {
      if (p + 3 > len) { ok = false; break; }
      const bh = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
      p += 3;
      const lastBlock = (bh & 0x01) === 1;
      const blockType = (bh >>> 1) & 0x03;
      const blockSize = bh >>> 3;
      if (blockType === 3) { ok = false; break; } // Reserved block type (invalid per RFC 8878)
      // RLE 块载荷固定 1 字节；Raw / Compressed 块载荷为 blockSize 字节
      const payloadLen = blockType === 1 ? 1 : blockSize;
      if (p + payloadLen > len) { ok = false; break; }
      p += payloadLen;
      if (lastBlock) break;
    }
    if (!ok) { truncated = true; break; }

    // 可选 4 字节 Content_Checksum
    if (contentChecksum) {
      if (p + 4 > len) { truncated = true; break; }
      p += 4;
    }

    frames.push(buf.subarray(frameStart, p));
    pos = p;
  }

  return { frames, skippableCount, truncated };
}

/**
 * 带累计字节上限地逐帧解压 zstd 帧切片，防止恶意高压缩比帧导致 OOM。
 * @param {Buffer[]} frames
 * @param {number} [maxTotalBytes]
 * @returns {Buffer[]}
 */
export function decompressZstdFrames(frames, maxTotalBytes = DEFAULT_MAX_ZSTD_BYTES) {
  if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 0) {
    throw new RangeError('zstd: invalid maxTotalBytes');
  }
  const chunks = [];
  let remaining = maxTotalBytes;
  for (const frame of frames) {
    const chunk = zstdDecompressSync(frame, { maxOutputLength: Math.max(1, remaining) });
    if (chunk.length > remaining) {
      const err = new RangeError('zstd: decompressed output exceeds limit (' + maxTotalBytes + ' bytes)');
      err.code = 'ERR_BUFFER_TOO_LARGE';
      throw err;
    }
    remaining -= chunk.length;
    chunks.push(chunk);
  }
  return chunks;
}

/**
 * 逐帧解压标准 zstd 多帧缓冲，返回按顺序拼合的 UTF-8 文本。
 */
export function decompressZstdBuffer(input, maxTotalBytes = DEFAULT_MAX_ZSTD_BYTES) {
  const { frames, truncated } = splitZstdFrames(input);
  if (truncated) throw new Error('zstd: truncated or corrupt frame data');
  if (frames.length === 0) return '';
  return Buffer.concat(decompressZstdFrames(frames, maxTotalBytes)).toString('utf8');
}
