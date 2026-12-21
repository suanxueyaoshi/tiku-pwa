import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
const listeners = new Map();
const cachedAsset = { ok: true, source: 'precached-main-js' };
const matchCalls = [];
const cache = {
  async match(request, options) {
    matchCalls.push({ url: request.url, options: options || null });
    if (options?.ignoreSearch) return cachedAsset;
    return null;
  },
};
const self = {
  location: { origin: 'https://tiku.test' },
  addEventListener(type, listener) { listeners.set(type, listener); },
  skipWaiting() {},
  clients: { claim: async () => {} },
};
const context = {
  self,
  caches: { open: async () => cache, keys: async () => [] },
  fetch: async () => { throw new Error('offline'); },
  URL,
  Response,
  Promise,
  console,
};
vm.runInNewContext(source, context, { filename: 'sw.js' });

async function dispatch(url) {
  let responsePromise;
  const event = {
    request: { method: 'GET', url, mode: 'cors' },
    respondWith(promise) { responsePromise = promise; },
  };
  listeners.get('fetch')(event);
  assert.ok(responsePromise, 'Service Worker must handle the startup request');
  return responsePromise;
}

const response = await dispatch('https://tiku.test/src/main.js?v=202612211337-280');
assert.equal(response, cachedAsset, 'offline startup should return the precached asset');
assert.equal(matchCalls.length, 2, 'try exact query match, then ignoreSearch fallback');
assert.equal(matchCalls[0].options, null, 'first match must preserve exact URL semantics');
assert.equal(matchCalls[1].options?.ignoreSearch, true, 'second match must ignore the query string');

console.log('✓ 离线启动：带 ?v= 的 main.js 精确匹配失败后回落到无查询串预缓存');
