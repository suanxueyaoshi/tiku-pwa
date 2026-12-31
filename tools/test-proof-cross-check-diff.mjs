// 校对证据链：双通道互校逐字差异高亮与统计回归
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { diffText, diffStats } from '../src/modules/proof/diff.js';

await test('diffText / diffStats：能精确标出漏字与多字，同时忽略公式 $ 噪点', () => {
  const src = '1. 已知函数 f(x)=x+1，且 tanA = 2，求 f(3) 的值。';
  const parsed = '1. 已知函数 f(x)=x+1，且 $\\tanA$ = 2。';
  const d = diffText(src, parsed);
  const st = diffStats(src, parsed);
  assert.ok(st.missing > 0, '漏掉「求 f(3) 的值」应计入 missing');
  assert.equal(st.extra, 0, '公式包裹符 $ 与 \\ 不应误报为 extra');
  assert.ok(d.source.some((s) => s.kind === 'missing' && s.text.includes('求')));
});

await test('cross-check-dialog：已接入 diffText 与逐字黄框高亮', () => {
  const dlg = readFileSync(new URL('../src/screens/proof/cross-check-dialog.js', import.meta.url), 'utf8');
  assert.ok(dlg.includes("from '../../modules/proof/diff.js'"), '应引入 proof/diff.js');
  assert.ok(dlg.includes('data-diff-missing') && dlg.includes('data-diff-extra'), '左右两栏应渲染漏字/多字黄框标记');
  assert.ok(dlg.includes('diffStats('), '第三栏应展示逐字差异统计');
});
