if (typeof window !== 'undefined') {
// 首屏兜底：任何未捕获错误都给人话，不白屏；由 index.html 以外部脚本加载（CSP 禁止内联脚本）。
    // 兜底：未捕获的错误给老师一句人话，不白屏、不糊一脸英文堆栈。
    // 完整诊断写进 localStorage（键 tiku:last-error），点「复制诊断信息」即可交给开发者；
    // 现场要看细节就展开底部折叠区。生产/开发用同一套行为，不依赖构建标记。
    (function () {
      var shown = false;
      var KEY = 'tiku:last-error';
      function show(title, detail) {
        if (shown) return;
        shown = true;
        var text = String(detail || '');
        var record = {
          at: new Date().toISOString(),
          title: title,
          detail: text,
          url: location.href,
          ua: navigator.userAgent
        };
        try { localStorage.setItem(KEY, JSON.stringify(record)); } catch (e) { /* 隐私模式写不了就算了 */ }
        var app = document.getElementById('app');
        if (!app) return;
        app.innerHTML =
          '<div style="max-width:640px;margin:12vh auto;padding:0 20px;font-family:system-ui,\'Microsoft YaHei\',sans-serif;color:#101828">' +
          '<div style="font-size:18px;font-weight:600;margin-bottom:10px">' +
          (title ? String(title).replace(/[<>&]/g, '') : '刚才这步没成功') + '</div>' +
          '<p style="font-size:14px;line-height:1.8;color:#475467;margin:0 0 18px">内容平时会自动保存在本机，刷新页面后再试一次就好。如果反复出现，展开下面的细节或点「复制诊断信息」发给开发者。</p>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
          '<button id="tiku-retry" type="button" style="padding:9px 16px;border:0;border-radius:8px;background:#172554;color:#fff;font-size:14px;cursor:pointer">刷新重试</button>' +
          '<button id="tiku-copy" type="button" style="padding:9px 16px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;font-size:14px;cursor:pointer">复制诊断信息</button>' +
          '</div>' +
          '<div id="tiku-tip" style="font-size:13px;color:#067647;min-height:18px"></div>' +
          '<details style="margin-top:18px">' +
          '<summary style="font-size:13px;color:#98a2b3;cursor:pointer">给开发者看的细节</summary>' +
          '<pre style="background:#f9fafb;border:1px solid #e4e7ec;border-radius:10px;padding:14px;overflow:auto;font-size:12px;line-height:1.6;color:#475467;white-space:pre-wrap"></pre>' +
          '</details>' +
          '</div>';
        app.querySelector('pre').textContent = text;
        app.querySelector('#tiku-retry').addEventListener('click', function () { location.reload(); });
        app.querySelector('#tiku-copy').addEventListener('click', function () {
          var payload = JSON.stringify(record);
          try { payload = localStorage.getItem(KEY) || payload; } catch (e) { /* 用内存里这份 */ }
          var tip = app.querySelector('#tiku-tip');
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(payload).then(function () {
              tip.textContent = '已复制，粘贴给开发者即可。';
            }, function () {
              tip.textContent = '复制没成功，可展开下面的细节手动截图。';
            });
          } else {
            tip.textContent = '浏览器不支持自动复制，请展开下面的细节截图。';
          }
        });
      }
      window.addEventListener('error', function (e) {
        show('页面脚本错误', (e.message || 'Error') + '\n' + (e.filename || '') + ':' + (e.lineno || ''));
      });
      window.addEventListener('unhandledrejection', function (e) {
        var r = e.reason;
        show('未捕获的异步错误', String((r && r.stack) || r));
      });

      // 启动文件本身加载失败（/src/main.js 404、或本机服务没起来只拿到缓存壳）
      // 不会进上面的 error 监听：资源加载错误不冒泡，页面就永远停在「正在启动…」。
      // 用捕获阶段接住，并给一句能照做的处理办法。
      window.addEventListener('error', function (e) {
        var t = e && e.target;
        if (!t || t === window || !t.tagName) return;
        if (t.tagName !== 'SCRIPT' && t.tagName !== 'LINK') return;
        show('启动文件没加载出来', '加载失败：' + (t.src || t.href || '') + '\n'
          + '最常见原因：本机服务没有在跑（端口 5177）。\n'
          + '处理：双击工程里的「启动提库.vbs」，等浏览器自动打开；已经打开的就刷新一次。');
      }, true);

      // 兜底：12 秒还停在「正在启动…」就说明模块根本没跑起来。
      // 这一步是为了不让老师对着一个永远转圈的页面干等。
      if (typeof setTimeout === 'function') setTimeout(function () {
        var app = document.getElementById('app');
        if (!app || shown) return;
        if (String(app.textContent || '').indexOf('正在启动') < 0) return;
        show('页面没启动起来', '等了 12 秒还停在「正在启动…」，说明启动脚本没跑起来。\n'
          + '最常见原因：本机服务（端口 5177）没开，页面是从缓存里打开的空壳。\n'
          + '处理：双击工程里的「启动提库.vbs」，等服务起来后刷新；\n'
          + '如果 vbs 弹「没找到 Node.js」，就装一个 Node.js 20 以上再试。');
      }, 12000);
    })();


}
