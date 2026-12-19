// 班级码规则（服务端）：与前端 src/modules/class/code.js 同构。
// 前端随 dist 发布、服务端独立部署，所以是两份文件；工具
// tools/test-class-code-parity.mjs 会对两个实现做行为一致性断言，防止各自漂移。
import { randomBytes } from 'node:crypto';

export const CODE_ALPHABET = '0123456789ABCDEF';
export const CODE_LEN = 8;

/** 归一化：允许粘贴时带横杠、空格、小写。故意不 slice —— 多输一位必须报错。 */
export function normalizeCode(raw) {
  return String(raw ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
}

export function isCodeValid(raw) {
  const c = normalizeCode(raw);
  return c.length === CODE_LEN && /^[0-9A-F]{8}$/.test(c);
}

/** 用 CSPRNG 生成，避免可预测的班级码 */
export function newCode() {
  const bytes = randomBytes(CODE_LEN);
  return [...bytes].map((n) => CODE_ALPHABET[n % CODE_ALPHABET.length]).join('');
}

/** 展示用：AB12-CD34，方便抄到黑板和朗读 */
export function formatCode(raw) {
  const c = normalizeCode(raw);
  return c.length === CODE_LEN ? `${c.slice(0, 4)}-${c.slice(4)}` : String(raw ?? '');
}

/**
 * 进班入口统一入口：不合法（含历史 6 位码、多输一位、非十六进制）一律返回 null，
 * 调用方据此返回 bad_class_code，不再让任何绕过前端的客户端自己拼字符串。
 */
export function resolveJoinCode(raw) {
  return isCodeValid(raw) ? normalizeCode(raw) : null;
}
