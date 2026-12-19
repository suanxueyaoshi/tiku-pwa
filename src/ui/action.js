// 统一确认/错误处理，避免各页面直接 confirm / toast(humanError)。
import { askConfirm } from './ask.js';
import { toast } from '../modules/shell/index.js';
import { humanError } from './errors.js';

export function confirmAction(message, { title = '确认', okText = '确定' } = {}) {
  return askConfirm({ title, message, okText });
}

export function toastError(error, ms = 5000) {
  toast(humanError(error), ms);
}

export async function guard(fn, { errorTitle = '操作失败' } = {}) {
  try {
    return await fn();
  } catch (e) {
    toast(`${errorTitle}：${humanError(e)}`, 6000);
    return null;
  }
}
