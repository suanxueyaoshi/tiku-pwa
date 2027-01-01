// CORS 策略：生产必须显式声明允许的来源，任何环境都拒绝通配 *。
const LOCAL_ORIGINS = ['http://127.0.0.1:5177', 'http://localhost:5177'];

function parseOrigins(configured) {
  const raw = String(configured || '').trim();
  const list = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : LOCAL_ORIGINS.slice();
  if (list.includes('*')) throw new Error('CORS_ORIGIN 不允许使用通配 *，请填写明确的网站来源');
  return list;
}

/** 启动期断言：生产漏配或任何环境配置通配来源都直接拒绝启动。 */
export function assertCorsConfig({ configured = '', isProd = false } = {}) {
  if (isProd && !String(configured).trim()) {
    throw new Error('生产必须显式设置 CORS_ORIGIN（例如 https://tiku.example.com），禁止使用通配 *');
  }
  parseOrigins(configured);
  return true;
}

export function allowedOrigins(configured) {
  return parseOrigins(configured);
}

/** 只回显明确允许的来源；未命中时回显第一个允许值，浏览器会因不匹配而拦截。 */
export function resolveCorsOrigin({ configured = '', requestOrigin = '' } = {}) {
  const list = allowedOrigins(configured);
  return list.includes(requestOrigin) ? requestOrigin : list[0];
}
