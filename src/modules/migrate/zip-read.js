// 读 zip：给"从备份恢复"用。
// 支持两种条目：0 = 不压缩（本项目的备份就是这个）、8 = deflate（用浏览器原生 DecompressionStream）
export function readZip(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

  // 找 EOCD（从尾部往前搜 0x06054b50）
  let eocd = -1;
  for (let i = u8.length - 22; i >= 0 && i >= u8.length - 22 - 65535; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到中央目录）');

  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = new Map();

  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('zip 中央目录损坏');
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const rawSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = new TextDecoder('utf-8').decode(u8.subarray(p + 46, p + 46 + nameLen));

    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    files.set(name, { method, raw: u8.subarray(dataStart, dataStart + compSize), rawSize, compSize });

    p += 46 + nameLen + extraLen + commentLen;
  }

  return {
    names: [...files.keys()],
    has: (n) => files.has(n),
    /** 取文本（自动解压） */
    async text(n) {
      const e = files.get(n);
      if (!e) throw new Error(`备份里没有这个文件：${n}`);
      return new TextDecoder('utf-8').decode(await inflate(e));
    },
    /** 取字节（自动解压） */
    async bytes(n) {
      const e = files.get(n);
      if (!e) throw new Error(`备份里没有这个文件：${n}`);
      return inflate(e);
    },
  };
}

async function inflate(entry) {
  if (entry.method === 0) return entry.raw;
  if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('这个备份用了压缩格式，当前浏览器不支持解压');
    }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([entry.raw]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  throw new Error(`不支持的压缩方式：${entry.method}`);
}
