// CORS 策略：生产必须显式声明允许的来源，本地只放行预览服务，绝不通配。
// 抽成纯函数，便于 tools/test-cloud-runtime.mjs 做行为级验证。

const LOCAL_ORIGINS = ['http://127.0.0.1:5177', 'http://localhost:5177'];

/** 启动期断言：生产环境漏配 CORS_ORIGIN 时直接拒绝启动，而不是悄悄放行 *。 */
export function assertCorsConfig({ configured = '', isProd = false } = {}) {
  if (isProd && !String(configured).trim()) {
    throw new Error('生产必须显式设置 CORS_ORIGIN（例如 https://tiku.example.com），禁止使用通配 *');
  }
  return true;
}

/** 允许列表：显式配置优先（逗号分隔），未配置时只用本地预览来源。 */
export function allowedOrigins(configured) {
  const raw = String(configured || '').trim();
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : LOCAL_ORIGINS.slice();
}

/** 命中才回显请求来源；未命中回显第一个允许值，浏览器会因不匹配而拦截。 */
export function resolveCorsOrigin({ configured = '', requestOrigin = '' } = {}) {
  const list = allowedOrigins(configured);
  if (list.includes('*')) return '*';
  return list.includes(requestOrigin) ? requestOrigin : list[0];
}
