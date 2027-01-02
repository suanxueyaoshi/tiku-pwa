// Service Worker：让"提库"能装在桌面、断网也能打开
// 策略（2026-10-22 改）：
//   · 版本号 / 启动文件 / 页面本身 → **永远走网络**（绝不缓存），否则"有新版本"永远发现不了
//   · 其它同源资源 → 先给缓存、后台更新
//   · 断网时页面回落到缓存首页
// 改了代码要 bump 下面的 VERSION（tools/sync-sw-version.mjs 会自动改）。

const VERSION = 'tiku-202701022329-283';
// 只预缓存"启动就要用"的东西。
// 2026-10-30：PDF.js（1.7MB）和 SheetJS（0.42MB）只在"导入文件"时才按需加载，
//   放进 SHELL = 每个新用户首次安装白下 2.2MB。改用运行时缓存（用一次就记住）。
const SHELL = [
  './',
  './index.html',
  './src/main.js',
  './src/build-info.js',
  // U 系列 / 第 1、2 批新增的启动链路模块：shell 静态依赖，离线首次启动必须能拿到。
  './src/ui/copy.js',
  './src/ui/onboarding.js',
  './src/modules/class/code.js',
  './src/modules/cloud-client/events.js',
  './src/modules/shell/landing.js',
  // P1 题库盘点：新增页面与统计模块，离线首次打开也要能拿到
  './src/screens/bank-inventory.js',
  './src/modules/bank/inventory.js',
  './src/ui/tokens.css',
  './src/ui/tokens.css?v=202701022329-283',
  './src/ui/app.css',
  './src/ui/app.css?v=202701022329-283',
  './src/ui/boot-fallback.js',
  './src/vendor/katex.min.js',
  './src/vendor/katex.min.css',
  // Word 原件只读预览：离线导入 DOCX 时也要能加载本地渲染器。
  './src/vendor/jszip.min.js',
  './src/vendor/docx-preview.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './src/vendor/fonts/KaTeX_AMS-Regular.woff2',
  './src/vendor/fonts/KaTeX_Caligraphic-Bold.woff2',
  './src/vendor/fonts/KaTeX_Caligraphic-Regular.woff2',
  './src/vendor/fonts/KaTeX_Fraktur-Bold.woff2',
  './src/vendor/fonts/KaTeX_Fraktur-Regular.woff2',
  './src/vendor/fonts/KaTeX_Main-Bold.woff2',
  './src/vendor/fonts/KaTeX_Main-BoldItalic.woff2',
  './src/vendor/fonts/KaTeX_Main-Italic.woff2',
  './src/vendor/fonts/KaTeX_Main-Regular.woff2',
  './src/vendor/fonts/KaTeX_Math-BoldItalic.woff2',
  './src/vendor/fonts/KaTeX_Math-Italic.woff2',
  './src/vendor/fonts/KaTeX_SansSerif-Bold.woff2',
  './src/vendor/fonts/KaTeX_SansSerif-Italic.woff2',
  './src/vendor/fonts/KaTeX_SansSerif-Regular.woff2',
  './src/vendor/fonts/KaTeX_Script-Regular.woff2',
  './src/vendor/fonts/KaTeX_Size1-Regular.woff2',
  './src/vendor/fonts/KaTeX_Size2-Regular.woff2',
  './src/vendor/fonts/KaTeX_Size3-Regular.woff2',
  './src/vendor/fonts/KaTeX_Size4-Regular.woff2',
  './src/vendor/fonts/KaTeX_Typewriter-Regular.woff2',
];

/** 这些永远不能吃缓存：版本号、启动文件、页面本身 */
function isNoCache(pathname) {
  if (pathname === '/' || pathname.endsWith('/index.html')) return true;
  if (pathname.endsWith('/version.json')) return true;
  if (pathname.endsWith('/sw.js')) return true;
  if (pathname.endsWith('/src/build-info.js')) return true;
  if (pathname.endsWith('/src/main.js')) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // 个别字体等可选资源失败可忽略；但核心壳文件必须成功，否则保留旧 SW，避免断网白屏
    const CORE = new Set(['./', './index.html', './src/main.js', './src/build-info.js']);
    let coreFailed = '';
    await Promise.all(SHELL.map(async (url) => {
      try { await cache.add(url); } catch { if (CORE.has(url)) coreFailed = url; }
    }));
    if (coreFailed) throw new Error('SW 预缓存核心文件失败: ' + coreFailed);
    // 版本更新直接接管，避免旧 CSS 一直卡着（下次刷新就是新界面）
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('tiku-') && k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // 跨域交给网络

  // API 一律走网络：不把带 Authorization 的响应写进 CacheStorage。
  if (url.pathname.startsWith('/api/')) return;

  // ① 版本号 / 启动文件：永远走网络（不缓存）——这样"有新版本"必定能发现
  if (isNoCache(url.pathname)) {
    event.respondWith((async () => {
      try {
        return await fetch(req, { cache: 'no-store' });
      } catch {
        const cache = await caches.open(VERSION);
        // 启动壳预缓存 URL 不带版本查询串，而 HTML 引用可能带 ?v=。
        // 断网时先精确匹配，再忽略查询串回退到同一路径的预缓存文件。
        return (await cache.match(req))
          || (await cache.match(req, { ignoreSearch: true }))
          || Response.error();
      }
    })());
    return;
  }

  // ② 业务 JS/CSS：网络优先，保证改完代码在线立刻生效；断网才回缓存
  if (url.pathname.startsWith('/src/') && /\.(js|mjs|css)$/.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      try {
        const fresh = await fetch(req, { cache: 'no-store' });
        if (fresh && fresh.status === 200) cache.put(req, fresh.clone()).catch(() => {});
        return fresh;
      } catch {
        return (await cache.match(req)) || Response.error();
      }
    })());
    return;
  }

  // ③ 页面导航：网络优先，断网回落到缓存的首页
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const cache = await caches.open(VERSION);
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch {
        const cache = await caches.open(VERSION);
        return (await cache.match(req)) || (await cache.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // ④ 其它同源资源：先缓存，再后台更新
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req);
    const network = fetch(req).then((res) => {
      if (res && res.status === 200) cache.put(req, res.clone()).catch(() => {});
      return res;
    }).catch(() => null);

    if (hit) return hit;
    const fresh = await network;
    return fresh || new Response('', { status: 504, statusText: 'offline' });
  })());
});

// 让页面可以在"应用更新"时催一次
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});
