// OLE 复合文档（Compound File Binary）读取器
// 用途：docx 里 MathType 公式是一个 oleObjectN.bin，公式数据在它的 "Equation Native" 流里。
// 只做"读"，不写。规范是公开的（MS-CFB），实现独立编写。

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END = 0xfffffffe;
const FREE = 0xffffffff;

function u16(v, off) { return v.getUint16(off, true); }
function u32(v, off) { return v.getUint32(off, true); }

export function isOle(bytes) {
  if (!bytes || bytes.length < 512) return false;
  return SIGNATURE.every((b, i) => bytes[i] === b);
}

/**
 * 解析 OLE 复合文档，返回 { names, has(name), get(name) -> Uint8Array }
 */
export function readOle(bytes) {
  if (!isOle(bytes)) throw new Error('不是 OLE 复合文档');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const sectorShift = u16(dv, 30);
  const miniShift = u16(dv, 32);
  const sectorSize = 1 << sectorShift;
  const miniSize = 1 << miniShift;
  const fatCount = u32(dv, 44);
  const dirStart = u32(dv, 48);
  const miniCutoff = u32(dv, 56);
  const miniFatStart = u32(dv, 60);
  const difatStart = u32(dv, 68);
  const difatCount = u32(dv, 72);

  const sectorOffset = (n) => 512 + n * sectorSize;
  const sectorBytes = (n) => bytes.subarray(sectorOffset(n), sectorOffset(n) + sectorSize);

  /* ---- DIFAT：FAT 扇区号列表 ---- */
  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(dv, 76 + i * 4);
    if (s === FREE || s === END) break;
    fatSectors.push(s);
  }
  let d = difatStart;
  for (let i = 0; i < difatCount && d !== END && d !== FREE; i++) {
    const sec = sectorBytes(d);
    const dvS = new DataView(sec.buffer, sec.byteOffset, sec.byteLength);
    for (let j = 0; j < (sectorSize / 4) - 1; j++) {
      const s = u32(dvS, j * 4);
      if (s !== FREE && s !== END) fatSectors.push(s);
    }
    d = u32(dvS, (sectorSize / 4 - 1) * 4);
  }

  /* ---- FAT ---- */
  const fat = [];
  for (const s of fatSectors.slice(0, fatCount || fatSectors.length)) {
    const sec = sectorBytes(s);
    const dvS = new DataView(sec.buffer, sec.byteOffset, sec.byteLength);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(u32(dvS, i * 4));
  }

  const chain = (start) => {
    const out = [];
    let cur = start;
    let guard = 0;
    while (cur !== END && cur !== FREE && cur < fat.length && guard++ < 100000) {
      out.push(cur);
      cur = fat[cur];
    }
    return out;
  };

  const readChain = (start, size) => {
    const parts = chain(start).map(sectorBytes);
    const total = parts.reduce((n, p) => n + p.length, 0);
    const buf = new Uint8Array(total);
    let p = 0;
    for (const part of parts) { buf.set(part, p); p += part.length; }
    return size != null ? buf.subarray(0, size) : buf;
  };

  /* ---- 目录 ---- */
  const dirBytes = readChain(dirStart);
  const dirDv = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  const entries = [];
  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const nameLen = u16(dirDv, off + 64);
    const type = dirBytes[off + 66];
    if (type === 0) continue;
    let name = '';
    for (let i = 0; i < Math.max(0, nameLen / 2 - 1); i++) {
      name += String.fromCharCode(u16(dirDv, off + i * 2));
    }
    const start = u32(dirDv, off + 116);
    const size = u32(dirDv, off + 120);      // 低 32 位足够（我们的流都很小）
    entries.push({ name, type, start, size, off });
  }

  const root = entries.find((e) => e.type === 5);

  /* ---- mini stream ---- */
  let miniStream = null;
  let miniFat = null;
  const getMiniFat = () => {
    if (miniFat) return miniFat;
    miniFat = [];
    let cur = miniFatStart;
    let guard = 0;
    while (cur !== END && cur !== FREE && guard++ < 10000) {
      const sec = sectorBytes(cur);
      const dvS = new DataView(sec.buffer, sec.byteOffset, sec.byteLength);
      for (let i = 0; i < sectorSize / 4; i++) miniFat.push(u32(dvS, i * 4));
      cur = fat[cur];
    }
    return miniFat;
  };

  const getMiniStream = () => {
    if (miniStream) return miniStream;
    miniStream = readChain(root.start, root.size);
    return miniStream;
  };

  const readStream = (entry) => {
    if (entry.size === 0) return new Uint8Array(0);
    if (entry.size < miniCutoff) {
      const mf = getMiniFat();
      const ms = getMiniStream();
      const out = [];
      let cur = entry.start;
      let guard = 0;
      while (cur !== END && cur !== FREE && guard++ < 100000) {
        const off = cur * miniSize;
        out.push(ms.subarray(off, off + miniSize));
        cur = mf[cur] ?? END;
      }
      const buf = new Uint8Array(out.reduce((n, p) => n + p.length, 0));
      let p = 0;
      for (const part of out) { buf.set(part, p); p += part.length; }
      return buf.subarray(0, entry.size);
    }
    return readChain(entry.start, entry.size);
  };

  const streams = new Map();
  for (const e of entries) {
    if (e.type === 2) streams.set(e.name, e);
  }

  return {
    names: [...streams.keys()],
    has: (name) => streams.has(name),
    get: (name) => {
      const e = streams.get(name);
      if (!e) throw new Error(`OLE 里没有这条流：${name}`);
      return readStream(e);
    },
  };
}
