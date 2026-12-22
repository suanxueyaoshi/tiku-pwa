// 读老格式 Word（.doc，Word 97-2003）
// 说明：.doc 是 OLE 复合文档，正文在 "WordDocument" 流里，靠"片段表"(piece table) 拼出来。
// 局限：**只能取文字**，公式（MathType）和图片取不出来——老格式里它们是独立对象。
// 所以界面上会提示"建议另存为 .docx"。
import { readOle, isOle } from './ole.js';

export function looksLikeDoc(bytes) {
  return isOle(bytes);
}

/**
 * 返回 { text }。失败抛错（上层给"请另存为 .docx"的提示）。
 */
function parseDocUnsafe(bytes) {
  if (!looksLikeDoc(bytes)) throw new Error('这不是 Word 97-2003 文件');
  const ole = readOle(bytes);
  if (!ole.has('WordDocument')) throw new Error('这个文件里没有 Word 正文流');

  const word = ole.get('WordDocument');
  if (word.byteLength < 0x1aa) throw new Error('这个 .doc 文件结构不完整或已损坏，请用 Word 打开后另存为 .docx 再导入');
  const dv = new DataView(word.buffer, word.byteOffset, word.byteLength);

  const wIdent = dv.getUint16(0, true);
  if (wIdent !== 0xa5ec) throw new Error('不是 Word 文档（标识不符）');

  const flags = dv.getUint16(0x0a, true);
  const tableName = (flags & 0x0200) ? '1Table' : '0Table';
  if (!ole.has(tableName)) throw new Error('这个 .doc 里没有表格流（可能是 Word 6/95 老文件）');
  const table = ole.get(tableName);

  // FIB 里 fcClx / lcbClx 的位置（Word 97 及以后）
  const fcClx = dv.getUint32(0x01a2, true);
  const lcbClx = dv.getUint32(0x01a6, true);
  if (!lcbClx || fcClx + lcbClx > table.length) throw new Error('这个 .doc 读不到片段表');

  const clx = table.subarray(fcClx, fcClx + lcbClx);
  const pieces = readPieceTable(clx);
  if (!pieces.length) throw new Error('这个 .doc 里没有文字片段');

  let out = '';
  for (const p of pieces) {
    if (p.compressed) {
      // 压缩片段：单字节，按 cp1252 取；中文文档里少见
      const raw = word.subarray(p.fc, p.fc + p.chars);
      out += decodeCp1252(raw);
    } else {
      const raw = word.subarray(p.fc, p.fc + p.chars * 2);
      out += new TextDecoder('utf-16le').decode(raw);
    }
  }

  // Word 用 \r 分段、\x07 表示表格单元格/行结束
  const text = out
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/\x07/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!text) throw new Error('这个 .doc 里没读到文字');
  return { text };
}


export function parseDoc(bytes) {
  try {
    return parseDocUnsafe(bytes);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new Error('这个 .doc 文件结构不完整或已损坏，请用 Word 打开后另存为 .docx 再导入');
    }
    throw error;
  }
}

/** 解析 CLX 里的 PlcPcd（片段表） */
function readPieceTable(clx) {
  let i = 0;
  // 前面可能有若干 Prc（0x01 开头），长度 2 字节，跳过
  while (i < clx.length && clx[i] === 0x01) {
    const cbGrpprl = clx[i + 1] | (clx[i + 2] << 8);
    i += 3 + cbGrpprl;
  }
  if (clx[i] !== 0x02) return [];

  const lcb = clx[i + 1] | (clx[i + 2] << 8) | (clx[i + 3] << 16) | (clx[i + 4] << 24);
  const start = i + 5;
  const end = Math.min(clx.length, start + lcb);
  const body = clx.subarray(start, end);

  // PlcPcd：先 (n+1) 个 CP（4 字节），再 n 个 PCD（8 字节）
  const n = Math.floor((body.length - 4) / (4 + 8));
  if (n <= 0) return [];

  const cps = [];
  for (let k = 0; k <= n; k++) {
    const o = k * 4;
    cps.push(body[o] | (body[o + 1] << 8) | (body[o + 2] << 16) | (body[o + 3] << 24));
  }

  const pcdBase = (n + 1) * 4;
  const pieces = [];
  for (let k = 0; k < n; k++) {
    const o = pcdBase + k * 8;
    const fcRaw = body[o + 2] | (body[o + 3] << 8) | (body[o + 4] << 16) | (body[o + 5] << 24);
    const compressed = Boolean(fcRaw & 0x40000000);
    const fc = compressed ? (fcRaw & 0x3fffffff) / 2 : (fcRaw & 0x3fffffff);
    const chars = cps[k + 1] - cps[k];
    if (chars > 0) pieces.push({ fc, chars, compressed });
  }
  return pieces;
}

function decodeCp1252(bytes) {
  try {
    return new TextDecoder('windows-1252').decode(bytes);
  } catch {
    return String.fromCharCode(...bytes);
  }
}
