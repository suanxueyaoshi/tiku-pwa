// 守卫：第 1 层数据侧收口——图归属冲突、公式失败都只报一条提示。
// 不动界面：只走现有 warnings 通道，不新增任何控件。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import { createDrafts } from '../src/modules/importer/index.js';

let pass = 0;
const test = async (name, fn) => {
  try { await fn(); pass += 1; console.log('ok  ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
};

await data.open({ adapter: createMemoryAdapter() });
await auth.createUser({ role: 'teacher', name: '张老师', account: '13800000001', password: 'zhang12345' });
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await test('同题两路图：只报一条提示，走现有 warnings 通道', async () => {
  const svgUrl = (n) => 'data:image/svg+xml;name=tiku-figure;base64,'
    + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" data-n="${n}"></svg>`).toString('base64');
  const r = await createDrafts(
    '1．如图[[FIG:0]]，求阴影部分面积。\n2．设 f(x)=x+1，求 f(2)。\n参考答案\n1．4\n2．3',
    {
      source: '图冲突测试',
      images: [{ dataUrl: svgUrl(1), kind: 'figure' }],   // 无题注：按位置挂
      figures: [{ no: '1', dataUrl: svgUrl(2) }],          // 有题注：按题号挂
    },
  );
  const hits = r.warnings.filter((w) => w.includes('同时有题注图和按位置挂的图'));
  assert.equal(hits.length, 1, '同类提示只报一次，走现有 warnings 通道、不新增界面');
});

await test('公式没认出：收口成一条提示', async () => {
  const r = await createDrafts('1．已知 f(x)=〔公式〕，求 f(1)。\n2．设 g(x)=x+1，求 g(2)。\n参考答案\n1．2\n2．3', { source: '公式测试' });
  const hits = r.warnings.filter((w) => w.includes('公式没认出'));
  assert.equal(hits.length, 1, '同类提示只报一次，走现有 warnings 通道、不新增界面');
});

console.log(`\n${pass}/2 通过`);
