import { xmlEsc } from '../esc.js';
// Word 里放图片和表格
// 图片：需要 word/media/* + word/_rels/document.xml.rels + <w:drawing>
// 表格：<w:tbl>，单元格里是 <w:p>

const EMU_PER_CM = 360000;
const MAX_WIDTH_CM = 13;

/** PNG / JPEG 的像素尺寸（读文件头，不解码整张图） */
export function imageSize(bytes) {
  try {
    // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR 在 8..24
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      const w = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
      const h = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
      return { w, h };
    }
    // JPEG: 扫段直到 SOF0/1/2
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      let i = 2;
      while (i < bytes.length - 8) {
        if (bytes[i] !== 0xff) { i++; continue; }
        const marker = bytes[i + 1];
        const len = (bytes[i + 2] << 8) | bytes[i + 3];
        if (marker >= 0xc0 && marker <= 0xc3) {
          const h = (bytes[i + 5] << 8) | bytes[i + 6];
          const w = (bytes[i + 7] << 8) | bytes[i + 8];
          return { w, h };
        }
        i += 2 + (len || 0);
      }
    }
    // GIF
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return { w: bytes[6] | (bytes[7] << 8), h: bytes[8] | (bytes[9] << 8) };
    }
  } catch { /* 读不出就算了 */ }
  return { w: 400, h: 300 };
}

/**
 * base64 → 字节。
 * 浏览器里没有 Buffer（以前这里直接 Buffer.from，一放图就抛 "Buffer is not defined"），
 * 所以优先用 atob，Node 环境再退回 Buffer。
 */
function base64ToBytes(b64) {
  const raw = String(b64 ?? '');
  if (typeof atob === 'function') {
    const bin = atob(raw);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(raw, 'base64'));
  return new Uint8Array(0);
}

/** 在文档里放一张图：返回 { xml, name, data } */
export function imageXml({ dataUrl, mime, index, relId, name }) {
  const base64 = String(dataUrl).split(',')[1] ?? '';
  const bytes = base64ToBytes(base64);
  const { w, h } = imageSize(bytes);

  const maxW = MAX_WIDTH_CM * EMU_PER_CM;
  const cx = Math.min(maxW, Math.round(w * 9525));      // 9525 EMU = 1 像素（96dpi）
  const cy = Math.round((cx / Math.max(1, w)) * h);

  const xml = `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="${cx}" cy="${cy}"/>
      <wp:docPr id="${index + 1}" name="${escapeAttr(name)}"/>
      <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:nvPicPr><pic:cNvPr id="${index + 1}" name="${escapeAttr(name)}"/><pic:cNvPicPr/></pic:nvPicPr>
            <pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
            <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
          </pic:pic>
        </a:graphicData>
      </a:graphic>
    </wp:inline>
  </w:drawing></w:r></w:p>`;

  return { xml, name, data: bytes, mime };
}

const escapeAttr = (s) => xmlEsc(s).replace(/'/g, '&apos;');

/** 表格 → <w:tbl>（rows 是二维字符串数组） */
export function tableXml(rows, { header = false, spans = [], colWidths = [], cellStyles = [] } = {}) {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const totalW = 9000;
  const widths = Array.from({ length: cols }, (_, i) => Math.max(240, Math.round((Number(colWidths?.[i]) || 100 / cols) / 100 * totalW)));
  const grid = `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;

  const covered = new Set();
  const vContinue = new Map();
  const cellWidth = (ci, colspan) => widths.slice(ci, ci + colspan).reduce((n, w) => n + w, 0);
  const cellXml = (text, ri, ci, span, { vcont = false } = {}) => {
    const colspan = Math.max(1, Number(span.colspan) || 1);
    const rowspan = Math.max(1, Number(span.rowspan) || 1);
    const st = cellStyles?.[ri]?.[ci] ?? {};
    const fill = String(st.bg ?? '').replace('#', '').trim();
    const align = st.align === 'left' || st.align === 'right' ? st.align : 'center';
    const pr = [
      `<w:tcW w:w="${cellWidth(ci, colspan)}" w:type="dxa"/>`,
      colspan > 1 ? `<w:gridSpan w:val="${colspan}"/>` : '',
      vcont ? '<w:vMerge/>' : (rowspan > 1 ? '<w:vMerge w:val="restart"/>' : ''),
      fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${xmlEsc(fill)}"/>` : '',
      '<w:vAlign w:val="center"/>',
    ].join('');
    const para = vcont ? '<w:p/>' : `<w:p><w:pPr><w:jc w:val="${align}"/></w:pPr><w:r><w:rPr>${header && ri === 0 ? '<w:b/>' : ''}<w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`;
    return `<w:tc><w:tcPr>${pr}</w:tcPr>${para}</w:tc>`;
  };

  const body = rows.map((row, ri) => {
    const cells = [];
    for (let ci = 0; ci < cols; ci += 1) {
      const k = `${ri},${ci}`;
      if (vContinue.has(k)) {
        const colspan = vContinue.get(k);
        cells.push(cellXml('', ri, ci, { colspan, rowspan: 1 }, { vcont: true }));
        for (let c = ci; c < ci + colspan; c += 1) covered.add(`${ri},${c}`);
        ci += colspan - 1;
        continue;
      }
      if (covered.has(k)) continue;
      const span = { colspan: 1, rowspan: 1, ...(spans?.[ri]?.[ci] ?? {}) };
      if (span.skip) continue;
      cells.push(cellXml(row?.[ci] ?? '', ri, ci, span));
      for (let c = ci + 1; c < ci + span.colspan; c += 1) covered.add(`${ri},${c}`);
      if (span.rowspan > 1) {
        for (let rr = ri + 1; rr < ri + span.rowspan; rr += 1) {
          vContinue.set(`${rr},${ci}`, span.colspan);
          for (let c = ci; c < ci + span.colspan; c += 1) covered.add(`${rr},${c}`);
        }
      }
      ci += span.colspan - 1;
    }
    return `<w:tr>${cells.join('')}</w:tr>`;
  }).join('');

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${totalW}" w:type="dxa"/>
      <w:jc w:val="center"/>
      <w:tblLayout w:type="fixed"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:color="999999"/>
        <w:left w:val="single" w:sz="4" w:color="999999"/>
        <w:bottom w:val="single" w:sz="4" w:color="999999"/>
        <w:right w:val="single" w:sz="4" w:color="999999"/>
        <w:insideH w:val="single" w:sz="4" w:color="999999"/>
        <w:insideV w:val="single" w:sz="4" w:color="999999"/>
      </w:tblBorders>
    </w:tblPr>
    ${grid}
    ${body}
  </w:tbl>`;
}
