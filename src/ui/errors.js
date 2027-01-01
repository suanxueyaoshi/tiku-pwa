// 错误提示汉化：把 E_XXX 之类翻成老师能懂的话。
// 用法：toast(humanError(err)) 或 showError(err)

const BY_CODE = {
  E_AUTH: '还没登录，或者登录过期了——重新登录一下',
  E_FORBIDDEN: '这件事你没有权限做',
  E_DISABLED: '这个账号被停用了，找管理员开一下',
  E_BAD_CREDENTIAL: '手机号或密码不对',
  E_LOCKED: '试错次数太多，过一会儿再试',
  E_NOT_FOUND: '找不到这条数据（可能已经被删除）',
  E_VALIDATION: '填写的内容不符合要求',
  E_DUPLICATE: '和已有题目几乎一样，确认后再存',
  E_CONFLICT: '这条已经被处理过了',
  E_NOT_READY: '功能还没准备好（模型或数据没到位）',
  E_NO_BACKEND: '没有可用的识别服务',
  E_LOCAL_TIMEOUT: '本地识别超时了，换用另一个方式',
  E_LOCAL_EMPTY: '本地识别没认出东西',
  E_NET: '网络不通',
  E_TIMEOUT: '等太久了，重试一下',
  E_QUOTA: '额度用完了',
  E_STORAGE: '本机存储写不进去了（可能空间不足）',
  E_PARSE: '文件解析失败（格式可能不支持）',
  UNSUPPORTED_FORMAT: '暂不支持这种文件格式，请改用 Word、PDF、Excel 或可识别的图片格式',
  // AI 补答案/对话：明确说清模型为什么没用上，不再静默换模型
  E_MODEL_MISMATCH: '你选的模型没用上，本次没有生成候选，请重试或换个模型',
  need_vendor_key: '这个模型需要先在「设置 → 换模型」填对应厂商的 Key 才能用',
  model_key_invalid: '你填的 Key 不是这个模型厂商的，去「设置 → 换模型」填对应厂商的 Key，或换回默认模型',
  model_busy: '你选的模型当前被限流，本次没换成别的模型；稍后重试或换个模型',
  ai_not_configured: 'AI 还没配置好：去「设置 → 配置 AI」填 Key 或登录云同步',
  unknown_model: '这个模型不在可选名单里，重新选一个',
  ai_key_invalid: 'AI 的 Key 不对或不是该模型厂商的，去「设置 → 换模型」检查一下',
  ai_quota: '这个模型额度用完了或访问量太大，稍后重试或换个模型',
  ai_rate_limited: '点得太快了，歇几秒再试',
  ai_timeout: 'AI 这次响应太慢超时了，重试一下',
  ai_failed: 'AI 服务这会儿不太稳定，稍后重试',
  invalid_invite: '邀请码不对，问一下部署这套系统的管理员',
  registration_closed: '老师注册已关闭：这套部署已经初始化过了，请让管理员发邀请码',
  student_key_required: '这台设备没有这个学生的身份凭证，换回原来那台设备，或让老师重置该学生',
  join_code_required: '这所学校启用了名单：请向老师要这个学生的一次性加入码',
  bad_join_code: '学生加入码不对，检查有没有输错',
  join_code_used: '这个加入码已经被用过了，找老师重置凭证',
  student_not_in_roster: '名单里没有这个学生',
  admin_only: '这个操作只允许服务端管理员',
  admin_exists: '已经有管理员了，不能再初始化',
  admin_bootstrap_closed: '管理员初始化已关闭：部署方没有设置 ADMIN_BOOTSTRAP_CODE',
  invalid_bootstrap_code: '管理员引导码不对',
  account_disabled: '这个账号已停用，找管理员重新启用',
};

/** 从一句话里剥掉 "Error: " / "E_XXX: " 前缀 */
export function stripPrefix(message) {
  return String(message ?? '')
    .replace(/^(Error|TypeError|ReferenceError|RangeError|SyntaxError|DOMException|DataCloneError):\s*/i, '')
    .replace(/^E_[A-Z_]+:\s*/, '')
    .trim();
}

/** 有没有中文字符：有就当成老师自己写的提示，原样保留 */
function hasChinese(text) {
  return /[\u4e00-\u9fff]/.test(String(text ?? ''));
}

/**
 * 兜底判定：纯英文的浏览器/依赖库报错不让老师看见。
 * 只拦「像技术错误」的短句，不误伤 AI 返回的英文题目内容。
 */
function looksLikeTechError(text) {
  const s = String(text ?? '').trim();
  if (!s || hasChinese(s)) return false;
  if (s.length > 240) return false;
  return /^(?:[A-Z][A-Za-z]+Error|Failed to|Cannot |Could not |Unable to|Invalid |Unexpected |No |Not |The |An? )/.test(s)
    || /\b(?:undefined|null|NaN|TypeError|ReferenceError|DOMException|ArrayBuffer|detached|cloned|exception|stack|API|worker)\b/i.test(s);
}

/**
 * 把人看不懂的错误翻译成人话。
 * @param {Error|{code?:string,message?:string}|string} err
 * @param {string} fallback 兜底文案
 */
export function humanError(err, fallback = '操作没成功，再试一次') {
  if (!err) return fallback;
  const code = typeof err === 'object' ? err.code : null;
  const raw = typeof err === 'string' ? err : (err.message ?? '');
  if (code && BY_CODE[code]) return BY_CODE[code];

  const text = stripPrefix(raw);
  if (!text) return fallback;
  if (/^E_[A-Z_]+$/.test(text) && BY_CODE[text]) return BY_CODE[text];
  if (text === 'UNSUPPORTED_FORMAT') return BY_CODE.UNSUPPORTED_FORMAT;

  // AI 上游错误码兜底：绝不让 ai_http_500 / xxx_key_invalid 这类英文码漏给老师
  if (/(?:^|_)(?:key_invalid|quota|http_\d+|rate_limited|not_configured|timeout)$/.test(text)) {
    if (/quota|rate_limited/.test(text)) return '这个模型额度用完了或访问量太大，稍后重试或换个模型';
    if (/key_invalid|not_configured/.test(text)) return '这个模型的 Key 没配好或不对，去「设置 → 换模型」检查一下';
    if (/timeout/.test(text)) return 'AI 这次响应太慢超时了，重试一下';
    return 'AI 服务这会儿不太稳定，稍后重试';
  }

  if (/Unsupported ZIP encryption|encrypted.*(?:zip|workbook)|workbook.*encrypted/i.test(text)) {
    return '这个 Excel 文件受密码保护或使用了当前不支持的加密方式，请在 Excel 中另存为未加密的 .xlsx 后再导入';
  }
  if (/not a valid zip|central directory|找不到中央目录|不是有效的 zip/i.test(text)) {
    return '这个文件不是有效的 Word 文档，或文件已损坏；请确认文件格式，必要时用 Word 另存为 .docx 后再导入';
  }
  // 英文技术错误 → 换成能懂的
  // A6：加密 PDF 以前直接把 pdf.js 的 "No password given" 甩给老师
  if (/No password given|password.*(?:required|needed)|encrypted pdf|PDF.*encrypted/i.test(text)) {
    return '这份 PDF 设了密码，请先去掉密码，或另存为无密码的 PDF 再导入';
  }
  if (/Failed to fetch|NetworkError|Load failed|ERR_NETWORK/i.test(text)) return '网络不通，检查一下连接';
  if (/QuotaExceeded|exceeded the quota/i.test(text)) return '本机存储满了：进「存储清理」删点旧文档';
  // 截图里那句就是从这里漏出去的：pdf.js 会把字节转给 Worker，重复用同一份才报这个。
  if (/ArrayBuffer.*detached|could not be cloned|DataCloneError|Failed to execute 'postMessage'/i.test(text)) {
    return '文件读取中断了：同一份文件被重复使用。请重新选一次文件再导入；如果还出现，换 Word 或 PDF 文字版再试';
  }
  if (/Unexpected token|Unexpected end of JSON|JSON\.parse|not valid JSON/i.test(text)) {
    return '文件内容不是系统认识的格式，检查是否选错文件，或另存为 Word / PDF 再试';
  }
  if (/InvalidStateError|TransactionInactiveError|AbortError|The operation was aborted/i.test(text)) {
    return '这一步被中断了，重试一次；反复出现就刷新页面';
  }
  if (/NotAllowedError|Permission denied|SecurityError|blocked by/i.test(text)) {
    return '浏览器没给权限（文件或弹窗被拦了），允许后再试一次';
  }
  if (/Failed to load resource|404|Not Found|net::ERR_FILE_NOT_FOUND/i.test(text)) {
    return '要用的页面资源没加载出来，刷新一下再试；还不行就重装最新版';
  }
  if (/Maximum call stack|too large|out of memory|RangeError/i.test(text)) {
    return '这份文件太大或内容太复杂，换小一点的文件或分批导入';
  }
  if (/is not a function|undefined is not|null is not|Cannot read (?:property|properties)/i.test(text)) {
    return '程序内部出错了，刷新页面重试；如果反复出现，把这一页截图发给开发者';
  }
  if (/timed out|ETIMEDOUT|ECONNABORTED/i.test(text)) return '等太久了，重试一下';
  if (/unknown error|something went wrong|internal error/i.test(text)) return '操作没成功，稍后重试';
  // 最后一道闸：纯英文技术报错一律不直接给老师看。
  if (looksLikeTechError(text)) return '操作没成功，请重试；反复出现的话，把这一页截图发给开发者';

  return text;
}
