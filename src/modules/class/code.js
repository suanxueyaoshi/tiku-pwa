// 班级码规则（前端）：与服务端 server/src/code.js 同构，由
// tools/test-class-code-parity.mjs 做行为一致性断言。
// 统一为 8 位大写十六进制；历史 6 位码按产品决策不再兼容。

export const CODE_ALPHABET = '0123456789ABCDEF';
export const CODE_LEN = 8;

/**
 * 归一化：允许粘贴时带横杠、空格、小写。
 * 故意不 slice —— 多输一位必须报错，不能静默截断用户输入。
 */
export function normalizeCode(raw) {
  return String(raw ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
}

export function isCodeValid(raw) {
  const c = normalizeCode(raw);
  return c.length === CODE_LEN && /^[0-9A-F]{8}$/.test(c);
}

/** 用 CSPRNG 生成，避免可预测的班级码 */
export function newCode() {
  const bytes = new Uint8Array(CODE_LEN);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((n) => CODE_ALPHABET[n % CODE_ALPHABET.length]).join('');
}

/** 展示用：AB12-CD34，方便抄到黑板和朗读 */
export function formatCode(raw) {
  const c = normalizeCode(raw);
  return c.length === CODE_LEN ? `${c.slice(0, 4)}-${c.slice(4)}` : String(raw ?? '');
}
