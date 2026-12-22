// P1-⑦⑧ 回归：英语听力音频落地 + profile 松紧度真的生效
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, approveWithTeacherConfirm } from './lib/harness.mjs';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import {
  normalizeAudio, audioOf, audioHtml, audioWarnings, isAudioSupported, AUDIO_FIELD_VERSION,
} from '../src/modules/importer/audio.js';
import { profileOf } from '../src/modules/importer/profiles.js';
import { profileGate, stemLength, profileSummary } from '../src/modules/importer/profile-gate.js';
import { finalizeSplit } from '../src/modules/importer/coverage.js';
import { buildDraft } from '../src/modules/importer/build-draft.js';
import { toCard, validateCard } from '../src/modules/importer/card.js';

console.log('\nP1 听力音频 / profile 松紧度回归\n');

/* ---------------- ⑦ 音频 ---------------- */

await test('⑦ supportsAudio 声明被真实读取：只有英语开入口', () => {
  assert.equal(isAudioSupported('english'), true);
  assert.equal(isAudioSupported('chinese'), false);
  assert.equal(isAudioSupported('math'), false);
  assert.equal(isAudioSupported('unknown'), false);
  const src = readFileSync(new URL('../src/modules/subject/index.js', import.meta.url), 'utf8');
  assert.ok(/supportsAudio:\s*true/.test(src), '声明还在');
  const audioSrc = readFileSync(new URL('../src/modules/importer/audio.js', import.meta.url), 'utf8');
  assert.ok(audioSrc.includes('isAudioSupported'), '有实现把它读起来，不再是空声明');
});

await test('⑦ URL 白名单：收 http(s)/audio 相对路径/data:audio，拒绝脚本协议', () => {
  const ok = normalizeAudio('https://cdn.example.com/unit1.mp3');
  assert.equal(ok.url, 'https://cdn.example.com/unit1.mp3');
  assert.equal(ok.name, 'unit1.mp3');
  assert.equal(ok.version, AUDIO_FIELD_VERSION);
  assert.equal(ok.source, 'link');
  assert.ok(normalizeAudio('audio/unit1.mp3'));
  assert.ok(normalizeAudio('./media/listen.wav'));
  assert.ok(normalizeAudio('data:audio/mp3;base64,AAAA'));
  for (const bad of ['javascript:alert(1)', 'file:///C:/a.mp3', 'ftp://x/a.mp3', 'unit1.mp3', '', null]) {
    assert.equal(normalizeAudio(bad), null, `不该收 ${bad}`);
  }
  assert.equal(audioOf({ audioUrl: 'audio/a.mp3' }).url, 'audio/a.mp3', '兼容旧字段');
});

await test('⑦ 播放器 HTML 带 controls，且对名字/链接做转义', () => {
  assert.equal(audioHtml(null), '');
  const html = audioHtml({ url: 'audio/a.mp3', name: '<b>听力</b>' });
  assert.ok(html.includes('<audio') && html.includes('controls'));
  assert.ok(html.includes('audio/a.mp3'));
  assert.ok(!html.includes('<b>听力</b>'), '名字不能当 HTML 注入');
  assert.ok(html.includes('&lt;b&gt;'));
  assert.equal(audioHtml({ url: 'javascript:alert(1)' }), '');
});

await test('⑦ 听力题没音频 / 链接不合法 → 只提示，不拦截入库', () => {
  assert.ok(audioWarnings({ subject: 'english', type: 'listening' }).some((w) => w.includes('没挂音频')));
  assert.ok(!audioWarnings({ subject: 'english', type: 'listening', audio: 'audio/a.mp3' }).length);
  assert.ok(audioWarnings({ subject: 'english', audio: 'javascript:x' }).some((w) => w.includes('已忽略')));
  assert.deepEqual(audioWarnings({ subject: 'chinese', type: 'listening' }), [], '语文不开这个入口');

  const mk = (q) => toCard({ title: 'T', subject: 'english', questions: [q] });
  const r = validateCard(mk({ no: 1, subject: 'english', type: 'listening', stem: 'Listen and choose the best answer.' }));
  assert.equal(r.ok, true, '没音频照样能入库');
  assert.ok(r.warnings.some((w) => w.includes('没挂音频')));
  const r2 = validateCard(mk({ no: 1, subject: 'english', type: 'listening', stem: 'Listen and choose.', audio: { url: 'audio/u1.mp3' } }));
  assert.ok(!r2.warnings.some((w) => w.includes('没挂音频')));
});

await test('⑦ 导入草稿带音频字段；不带时形状不变', () => {
  const d = buildDraft({ no: 1, stem: 'Listen to the conversation.', subject: 'english', type: 'listening', audio: 'audio/u1.mp3' });
  assert.equal(d.audio.url, 'audio/u1.mp3');
  assert.equal(buildDraft({ no: 2, stem: '普通题', type: 'fill' }).audio, undefined);
});

/* ---------------- ⑧ profile ---------------- */

await test('⑧ 三科旋钮取值不同，且 gate 会按本科下限报碎片', () => {
  assert.equal(profileOf('english').minStem, 20);
  assert.equal(profileOf('chinese').minStem, 12);
  assert.equal(profileOf('math').minStem, 0);
  assert.equal(profileOf('english').maxNumber, 120);
  assert.equal(stemLength({ stem: '[[IMG:1]]' }), 0, '图片占位不算内容');
  const r = profileGate([{ no: 1, stem: '略' }], 'english');
  assert.equal(r.minStem, 20);
  assert.ok(r.issues.some((x) => x.code === 'stem-too-short'));
  assert.ok(profileSummary(r).includes('疑似碎片'));
  const math = profileGate([{ no: 1, stem: '略' }], 'math');
  assert.equal(math.issues.length, 0, '数学下限为 0，不该误报');
});

await test('⑧ maxNumber 真的被读：题号越界会被提示', () => {
  const r = profileGate([{ no: 121, stem: 'This is a perfectly normal English question stem.' }], 'english');
  assert.ok(r.issues.some((x) => x.code === 'number-out-of-range'));
  assert.ok(profileSummary(r).includes('题号越界'));
  const ok = profileGate([{ no: 120, stem: 'This is a perfectly normal English question stem.' }], 'english');
  assert.equal(ok.issues.length, 0, '等于上限不算越界');
  assert.equal(profileGate([{ no: 121, stem: '短' }], 'math').issues.length, 0, '数学上限 200');
});

await test('⑧ 有选项/答案/材料的短题干不算碎片，不误伤真实小题', () => {
  const r = profileGate([
    { no: 1, stem: 'A', options: ['A. a', 'B. b', 'C. c', 'D. d'] },
    { no: 2, stem: 'B', answer: 'T' },
    { no: 3, stem: 'C', materialId: 'G1' },
  ], 'english');
  assert.equal(r.issues.length, 0);
});

await test('⑧ 所有切题管线的共同出口真的跑了松紧度体检', () => {
  const r = finalizeSplit({
    questions: [{ no: 1, stem: 'What does the author mean in paragraph two?', options: ['A. a', 'B. b'], lineStart: 0, lineEnd: 0 }],
    lines: ['What does the author mean in paragraph two?'],
    warnings: [],
  }, 'english');
  assert.ok(r.profileGate, 'coverage.finalizeSplit 要挂上报告');
  assert.equal(r.profileGate.minStem, 20, '英语管线提前 return 也能读到 profile');
  assert.equal(r.profileGate.checked, 1);
  const src = readFileSync(new URL('../src/modules/importer/coverage.js', import.meta.url), 'utf8');
  assert.ok(src.includes('profileGate(questions, subject)'));
});

/* ---------------- 真实链路：音频/溯源随草稿入库 ---------------- */

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await test('⑦ 校对页挂的音频随题入库，题库里能读回来', async () => {
  await proof.addDrafts([{
    no: 1, stem: 'Listen and choose the best answer.', subject: 'english', type: 'listening',
    answer: 'A', confidence: 60, audio: { url: 'audio/unit1.mp3', name: 'Unit 1' },
  }]);
  const d = (await proof.list({ status: 'pending' }))[0];
  await proof.update(d.id, { audio: { url: 'audio/unit1-final.mp3', name: 'Unit 1 终版' } });
  await assert.rejects(
    () => proof.approve(d.id, {}, { force: true }),
    (e) => e.code === 'E_APPROVAL_CONFIRM',
    '低可信度题必须先弹人工确认，不能被 force 绕过',
  );
  const res = await approveWithTeacherConfirm(d.id, {}, { force: true });
  const q = await bank.get(res.questionId);
  assert.equal(q.audio.url, 'audio/unit1-final.mp3');
  assert.equal(q.audio.name, 'Unit 1 终版');
  assert.equal(q.change_log.length, 1, '改音频也进纠错日志之外不改别的字段');
});
