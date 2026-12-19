// 保存文件：能选目录就让用户选，不能就退回浏览器默认下载。
//
// 现实边界（2026-11-20 调研确认，不要夸大）：
//   · showSaveFilePicker 只有 Chromium 系（Chrome / Edge / Opera）支持；
//   · Firefox、Safari、以及所有手机浏览器都**明确不实现**；
//   · 所以这里按能力降级：能选就弹系统"另存为"，不能就存默认下载目录并告诉用户。
// 绝不承诺"任意路径可选"——在 Safari / 手机上会直接失败。
import { humanError } from './errors.js';

/** 当前环境能不能弹"选择保存位置" */
export function canPickSaveLocation() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

/** 能力说明（导出面板上给一行提示用） */
export function saveLocationHint() {
  return canPickSaveLocation()
    ? '这台浏览器支持选择保存位置；没选就存到默认下载目录。'
    : '这台浏览器不支持选择保存位置，文件会存到默认下载目录（手机上一般是「下载」）。';
}

const abort = (e) => e && (e.name === 'AbortError' || e.code === 20);

/**
 * 保存二进制/文本。
 * @param {BlobPart} data  Uint8Array 或字符串
 * @param {string} fileName
 * @param {object} o { mime, description, accept: [{description, accept}] }
 * @returns {Promise<{ok:boolean, where:'picked'|'download'|'cancel', error?:string}>}
 */
export async function saveFile(data, fileName, { mime = 'application/octet-stream', description = '文件', accept = null, picker = true } = {}) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });

  if (picker && canPickSaveLocation()) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: accept ?? [{ description, accept: { [mime]: [guessExt(fileName)] } }],
      });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return { ok: true, where: 'picked' };
    } catch (e) {
      if (abort(e)) return { ok: false, where: 'cancel' };
      // 其它错误（权限/策略）继续走下载兜底，别让导出直接失败
    }
  }

  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { ok: true, where: 'download' };
  } catch (e) {
    return { ok: false, where: 'download', error: humanError(e, '保存失败') };
  }
}

function guessExt(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name ?? ''));
  return m ? `.${m[1].toLowerCase()}` : '.bin';
}
