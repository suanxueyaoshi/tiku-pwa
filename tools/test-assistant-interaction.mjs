// AI 助理交互改版回归：单一输入框、问句路由、会话按用户隔离、出处就地展开、悬浮只装对话。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import * as sessions from '../src/modules/assistant/sessions.js';
import { isQuestion } from '../src/modules/assistant/question-route.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const page = read('src/screens/assistant.js');
const studio = read('src/screens/assistant/studio.js');
const css = read('src/ui/app.css');
const dock = read('src/ui/ai-assistant.js');

function mockStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

async function withStorage(fn) {
  const prev = globalThis.localStorage;
  globalThis.localStorage = mockStorage();
  try { await fn(); } finally { globalThis.localStorage = prev; }
}

await test('会话按用户隔离：A 老师看不到 B 老师的', () => withStorage(async () => {
  const a = sessions.create('teacher-A-interaction');
  sessions.append('teacher-A-interaction', a.id, { role: 'user', text: '二次函数怎么讲' });
  assert.equal(sessions.load('teacher-A-interaction').length, 1);
  assert.equal(sessions.load('teacher-B-interaction').length, 0, '会话不能串用户');
  const b = sessions.create('teacher-B-interaction');
  assert.notEqual(a.id, b.id);
  assert.equal(sessions.load('teacher-A-interaction')[0].title, '二次函数怎么讲');
  assert.equal(sessions.get('teacher-B-interaction', a.id), null);
}));

await test('会话自动命名 / 改名 / 删除 / 条数上限', () => withStorage(async () => {
  const uid = 'named-session-user';
  const s = sessions.create(uid);
  assert.equal(s.title, '新会话');
  sessions.append(uid, s.id, { role: 'user', text: '  数列  基础题  ' });
  assert.equal(sessions.get(uid, s.id).title, '数列 基础题');
  sessions.rename(uid, s.id, '等差数列');
  assert.equal(sessions.get(uid, s.id).title, '等差数列');
  assert.equal(sessions.titleOf(''), '新会话');
  assert.equal(sessions.titleOf('长'.repeat(40)).length, 25);
  assert.equal(sessions.remove(uid, s.id).length, 0);
  for (let i = 0; i < sessions.MAX_SESSIONS + 5; i += 1) sessions.create(uid);
  assert.equal(sessions.load(uid).length, sessions.MAX_SESSIONS);
}));

await test('多轮上下文只带最近 4 轮、每轮裁短', () => {
  const msgs = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', text: '长'.repeat(400),
  }));
  const h = sessions.historyOf(msgs);
  assert.equal(h.length, 8);
  assert.ok(h.every((m) => m.content.length <= 300));
});

await test('问句优先：高频问句走对话，产出型任务走工作台', () => {
  const asks = [
    '二次函数这类题怎么讲？', '讲讲这道题的思路', '找几道同考点的题',
    '出一道同类变式', '分析最近 30 天错因', '给我推荐几道数列基础题',
  ];
  for (const q of asks) assert.equal(isQuestion(q), true, `应走对话：${q}`);
  const tasks = [
    '高二数学 导数 20题 8选择4填空4解答 中等', '帮我出一份试卷',
    '导出成 Word', '批改这些作业', '照这份出同款卷', '写一份教案',
  ];
  for (const q of tasks) assert.equal(isQuestion(q), false, `应走任务：${q}`);
});

await test('存储不可用降级到内存，不崩', () => withStorage(async () => {
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  try {
    const s = sessions.create('no-store-user');
    sessions.append('no-store-user', s.id, { role: 'user', text: '还能聊' });
    assert.equal(sessions.get('no-store-user', s.id).messages.length, 1);
  } finally { globalThis.localStorage = prev; }
}));

await test('界面结构：一个输入框、会话可切、出处就地展开、悬浮只装对话', () => {
  assert.equal((page.match(/<input\b/g) ?? []).length, 1, '全程只留一个输入框');
  assert.ok(!page.includes('data-chat-input'), '第二个输入框已删除');
  assert.match(page, /data-sessions-list/);
  assert.match(page, /sessionsStore\.load\(userId\)/);
  assert.ok((page.match(/sessions = sessionsStore\.append/g) ?? []).length >= 4, '每次写会话都要接住返回值，切走再回来不丢消息');
  assert.match(page, /data-inline-q/, '出处展开的题卡挂在气泡里');
  assert.match(page, /assistant\.explain\(b\.dataset\.cite\)/);
  assert.match(studio, /deps\.isQuestion\?\.\(text\)/, '问句在单一输入框里直接分流');
  assert.match(studio, /deps\.focusChat\?\.\(text\)/, '问句把原话带进对话');
  assert.match(css, /\.ai-panel-body \.ai-sessions, \.ai-panel-body \.ai-more-tasks/, '悬浮窗隐藏会话栏与任务卡');
  assert.match(dock, /screen\.render\(body\)/, '悬浮仍与独立页同源');
});
