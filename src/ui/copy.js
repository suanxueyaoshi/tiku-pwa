// 用户可见文案与术语词表：界面上不出现工程话术，同一个东西只用一个叫法。
// 修改用户能读到的字，优先改这里，别再散落在 35 个页面里。

/** 统一术语（U-10） */
export const TERM = Object.freeze({
  classCode: '班级码',
  record: '录题',
  pendingProof: '待校对',
  compose: '组卷',
  paperReview: '试卷讲评',
  product: '提库',
  productSub: '老师的智能题库',
});

/** 常用提示（U-1 / U-2 / U-3 / U-11） */
export const MSG = Object.freeze({
  codeInvalid: '班级码是 8 位，找老师核对一下（可以连着横杠一起粘贴）',
  codeNotFound: '没找到这个班级码，找老师核对一下，或请老师换发新码',
  codeRotated: '旧班级码立即失效，全班需要重新加入',
  notInClass: '还没进班，找老师要班级码，在登录页输码后从名单里点自己的名字',
  offlineLocal: '本机可用',
  synced: '已同步',
  syncOffline: '同步离线',
  syncOfflineHint: '云端暂时不可达；改动先存本机，联网后自动补传，不影响继续录题',
  relogin: '需要重新登录',
  reloginHint: '云端登录已过期，改动先存本机；到云同步页重新登录后会自动补传',
  reloginToast: '云端登录已过期，改动暂时只存本机',
  reloginAction: '去重新登录',
  updateKeepDrafts: (n) => `你有 ${n} 条待校对草稿，更新后仍在，可以继续`,
});

/** 破坏性操作的确认文案必须写清后果，不用「确定继续吗」 */
export const CONFIRM = Object.freeze({
  rotateCode: `换发${TERM.classCode}后，旧码立即失效，全班同学需要重新加入。确定换发吗？`,
  restoreBackup: '恢复最近备份会用备份里的数据覆盖当前题库，此操作不可撤销。确定恢复吗？',
});
