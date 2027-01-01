// 读 zip：仅接受结构完整、大小受限的普通 ZIP，供备份恢复使用。
// 支持 0（不压缩）与 8（deflate）。所有偏移、长度、重复名称和 CRC 都要核对。
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_ENTRY_BYTES = 256 * 1024 * 1024;
const MAX_TOTAL_RAW_BYTES = 512 * 1024 * 1024;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function rangeOk(start, length, limit) {
  return Number.isSafeInteger(start) && Number.isSafeInteger(length)
    && start >= 0 && length >= 0 && start <= limit && length <= limit - start;
}

export function readZip(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < 22 || u8.byteLength > MAX_ARCHIVE_BYTES) throw new Error('zip 文件大小不合理');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const len = u8.byteLength;

  let eocd = -1;
  const floor = Math.max(0, len - 22 - 65535);
  for (let i = len - 22; i >= floor; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      const commentLen = dv.getUint16(i + 20, true);
      if (i + 22 + commentLen === len) { eocd = i; break; }
    }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到完整中央目录结束标记）');

  const disk = dv.getUint16(eocd + 4, true);
  const centralDisk = dv.getUint16(eocd + 6, true);
  const diskCount = dv.getUint16(eocd + 8, true);
  const count = dv.getUint16(eocd + 10, true);
  const centralSize = dv.getUint32(eocd + 12, true);
  const centralOffset = dv.getUint32(eocd + 16, true);
  if (disk || centralDisk || diskCount !== count || count === 0xffff
      || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error('不支持分卷或 ZIP64 备份');
  }
  if (!rangeOk(centralOffset, centralSize, eocd) || centralOffset + centralSize !== eocd) {
    throw new Error('zip 中央目录范围无效');
  }

  const files = new Map();
  const localRanges = [];
  let p = centralOffset;
  let totalRaw = 0;
  for (let i = 0; i < count; i++) {
    if (!rangeOk(p, 46, centralOffset + centralSize) || dv.getUint32(p, true) !== 0x02014b50) {
      throw new Error('zip 中央目录损坏');
    }
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const compSize = dv.getUint32(p + 20, true);
    const rawSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const startDisk = dv.getUint16(p + 34, true);
    const localOff = dv.getUint32(p + 42, true);
    const recordLen = 46 + nameLen + extraLen + commentLen;
    if (!rangeOk(p, recordLen, centralOffset + centralSize)) throw new Error('zip 中央目录条目越界');
    // 支持标准 ZIP 数据描述符（bit 3）：此时本地头中的 CRC/大小可为 0，
    // 权威值取中央目录，并在压缩数据后逐项核对描述符。其他未知标志仍拒绝。
    const hasDescriptor = Boolean(flags & 0x0008);
    if ((flags & ~0x080e) !== 0 || ![0, 8].includes(method) || (method === 0 && (flags & 0x0006))) {
      throw new Error('zip 使用了不支持的标志位、加密或压缩方式');
    }
    if (startDisk !== 0 || compSize === 0xffffffff || rawSize === 0xffffffff || localOff === 0xffffffff) {
      throw new Error('不支持分卷或 ZIP64 条目');
    }
    if (rawSize > MAX_ENTRY_BYTES || compSize > MAX_ARCHIVE_BYTES) throw new Error('zip 单个文件过大');
    totalRaw += rawSize;
    if (!Number.isSafeInteger(totalRaw) || totalRaw > MAX_TOTAL_RAW_BYTES) throw new Error('zip 解压总量超过安全上限');

    const nameBytes = u8.subarray(p + 46, p + 46 + nameLen);
    const name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').includes('..')) {
      throw new Error('zip 文件名无效');
    }
    if (files.has(name)) throw new Error('zip 中存在重复文件名');

    if (!rangeOk(localOff, 30, centralOffset) || dv.getUint32(localOff, true) !== 0x04034b50) {
      throw new Error('zip 本地文件头无效');
    }
    const localFlags = dv.getUint16(localOff + 6, true);
    const localMethod = dv.getUint16(localOff + 8, true);
    const localCrc = dv.getUint32(localOff + 14, true);
    const localCompSize = dv.getUint32(localOff + 18, true);
    const localRawSize = dv.getUint32(localOff + 22, true);
    const localNameLen = dv.getUint16(localOff + 26, true);
    const localExtraLen = dv.getUint16(localOff + 28, true);
    const localSizesMatch = hasDescriptor
      ? (localCompSize === 0 || localCompSize === compSize)
        && (localRawSize === 0 || localRawSize === rawSize)
        && (localCrc === 0 || localCrc === crc)
      : localCrc === crc && localCompSize === compSize && localRawSize === rawSize;
    if (localFlags !== flags || localMethod !== method || !localSizesMatch
        || localCompSize === 0xffffffff || localRawSize === 0xffffffff) {
      throw new Error('zip 本地文件头与中央目录不一致');
    }
    const localHeaderLen = 30 + localNameLen + localExtraLen;
    if (!rangeOk(localOff, localHeaderLen, centralOffset)) throw new Error('zip 本地文件头越界');
    const localName = new TextDecoder('utf-8', { fatal: true }).decode(u8.subarray(localOff + 30, localOff + 30 + localNameLen));
    if (localName !== name) throw new Error('zip 文件名不一致');
    const dataStart = localOff + localHeaderLen;
    if (!rangeOk(dataStart, compSize, centralOffset)) throw new Error('zip 文件内容越界');
    const dataEnd = dataStart + compSize;
    let localEnd = dataEnd;
    if (hasDescriptor) {
      // 数据描述符允许带 0x08074b50 签名，也允许不带签名；两种形式都必须
      // 与中央目录中的 CRC、压缩后大小、原始大小完全一致。
      if (!rangeOk(dataEnd, 12, centralOffset)) throw new Error('zip 数据描述符越界');
      const signature = 0x08074b50;
      const first = dv.getUint32(dataEnd, true);
      let descriptorOk = false;
      let descriptorLength = 0;
      if (first === signature && rangeOk(dataEnd, 16, centralOffset)
          && dv.getUint32(dataEnd + 4, true) === crc
          && dv.getUint32(dataEnd + 8, true) === compSize
          && dv.getUint32(dataEnd + 12, true) === rawSize) {
        descriptorOk = true;
        descriptorLength = 16;
      } else if (first === crc
          && dv.getUint32(dataEnd + 4, true) === compSize
          && dv.getUint32(dataEnd + 8, true) === rawSize) {
        descriptorOk = true;
        descriptorLength = 12;
      }
      if (!descriptorOk) throw new Error('zip 数据描述符与中央目录不一致');
      localEnd += descriptorLength;
    }
    localRanges.push({ start: localOff, end: localEnd, name });
    // 描述符属于本地记录范围，但不是压缩数据；解压和 CRC 校验只能读取 dataStart 到 dataEnd。
    files.set(name, { method, crc, raw: u8.subarray(dataStart, dataEnd), rawSize });
    p += recordLen;
  }
  if (p !== centralOffset + centralSize) throw new Error('zip 中央目录长度不匹配');
  localRanges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < localRanges.length; i++) {
    if (localRanges[i].start < localRanges[i - 1].end) {
      throw new Error('zip 本地文件条目发生重叠');
    }
  }

  return {
    names: [...files.keys()],
    has: (n) => files.has(n),
    async text(n) {
      const e = files.get(n);
      if (!e) throw new Error(`备份里没有这个文件：${n}`);
      return new TextDecoder('utf-8', { fatal: true }).decode(await inflate(e));
    },
    async bytes(n) {
      const e = files.get(n);
      if (!e) throw new Error(`备份里没有这个文件：${n}`);
      return inflate(e);
    },
  };
}

async function inflate(entry) {
  let output;
  if (entry.method === 0) {
    output = entry.raw;
  } else {
    if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持解压此备份');
    const ds = new DecompressionStream('deflate-raw');
    const reader = new Blob([entry.raw]).stream().pipeThrough(ds).getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > entry.rawSize || size > MAX_ENTRY_BYTES) {
          await reader.cancel();
          throw new Error('zip 解压结果超过声明大小');
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    output = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  }
  if (output.byteLength !== entry.rawSize) throw new Error('zip 解压大小与目录声明不一致');
  if (crc32(output) !== entry.crc) throw new Error('zip 文件校验失败（CRC 不匹配）');
  return output;
}
