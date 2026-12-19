// 检索索引构建 Worker：只做纯计算（分词 / 骨架 / SimHash），不碰数据库。
// 主线程把分批题目送进来，拿回轻量索引文档后自己写库；
// 浏览器不支持 module Worker 时 search/index.js 会自动降级到主线程计算。
import { buildIndexDoc } from './text.js';
import { displaySubject } from '../subject/index.js';

// 只在真正的 Worker 环境里挂监听；非 Worker（如 Node 测试 import）下 self 不存在，静默跳过。
if (typeof self !== 'undefined' && self) {
  self.onmessage = (e) => {
    try {
      const jobs = Array.isArray(e.data?.jobs) ? e.data.jobs : [];
      const docs = jobs.map((j) => {
        const doc = buildIndexDoc(j.q, { conceptNames: j.conceptNames ?? [] });
        doc.subjectDisplay = displaySubject(j.q?.subject ?? '');
        return doc;
      });
      self.postMessage({ ok: true, docs });
    } catch (err) {
      self.postMessage({ ok: false, error: String(err?.message ?? err) });
    }
  };
}
