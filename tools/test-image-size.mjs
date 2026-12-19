// 题图尺寸：全站一条规则，别再各写各的
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n题图尺寸测试\n');

const css = readFileSync('src/ui/app.css', 'utf8');

test('全局有 img.q-img 规则', () => {
  assert.ok(/img\.q-img\s*\{/.test(css), 'app.css 里没有 img.q-img');
});

test('题图最大高度不超过 240px（老师说"不要这么大的图"）', () => {
  const block = css.match(/img\.q-img\s*\{([^}]*)\}/)[1];
  const m = block.match(/max-height:\s*(\d+)px/);
  assert.ok(m, '没有 max-height');
  assert.ok(Number(m[1]) <= 240, `现在是 ${m[1]}px，太大`);
});

test('题图不会超宽', () => {
  const block = css.match(/img\.q-img\s*\{([^}]*)\}/)[1];
  assert.ok(/max-width:\s*100%/.test(block));
});

const KEY_FILES = [
  'src/screens/student.js',
  'src/screens/assignment.js',
  'src/screens/paper.js',
  'src/screens/proof.js',
  'src/screens/demo-bank.js',
  'src/screens/bank/views.js',   // 题库的预览/列表渲染搬到这里了
];
for (const file of KEY_FILES) {
  test(`${file} 的题图用统一 class`, () => {
    let src = readFileSync(file, 'utf8');
    // 拆分后题图渲染可能挪到子模块，合并读才能覆盖
    if (file === 'src/screens/paper.js') {
      for (const m of ['advice-card.js', 'pair-dialog.js']) src += readFileSync(`src/screens/paper/${m}`, 'utf8');
    }
    if (file === 'src/screens/proof.js') {
      for (const m of ['toolbar.js', 'batch-result.js', 'dialogs.js', 'fragments.js']) src += readFileSync(`src/screens/proof/${m}`, 'utf8');
    }
    assert.ok(src.includes('class="q-img"'), `${file} 还在用内联尺寸`);
  });
}

test('没有页面再用 max-height:320px 画题图', () => {
  const bad = readdirSync('src/screens').filter((f) => f.endsWith('.js'))
    .filter((f) => /max-height:\s*320px/.test(readFileSync(`src/screens/${f}`, 'utf8')));
  assert.deepEqual(bad, []);
});

test('导出的试卷模板里，图也限高了', () => {
  const layout = readFileSync('src/modules/compose/layout.js', 'utf8');
  const m = layout.match(/img\{[^}]*max-height:(\d+)px/);
  assert.ok(m, '导出模板没有图片规则');
  assert.ok(Number(m[1]) <= 260, `导出图高 ${m[1]}px 偏大`);
});

console.log(`\n通过 ${passed} 项\n`);
