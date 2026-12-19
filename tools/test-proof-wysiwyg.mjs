// 入库前改题：不许把代码样式露给老师。渲染公式 + 采用时原样写回。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toEditableHtml, readEditable } from '../src/modules/proof/wysiwyg.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
let passed = 0;
const ok = (name, fn) => { fn(); passed += 1; console.log('ok - ' + name); };

ok('编辑框只显示渲染后的公式，不当正文摆源码', () => {
  const html = toEditableHtml('已知 $x^{2}=4$');
  assert.match(html, /class="math-atom"/);
  assert.match(html, /x²/);
  assert.match(html, /data-tex="\$x\^\{2\}=4\$"/);
  assert.doesNotMatch(html, /<textarea/);
});

ok('采用时公式定界符原样写回，中文不丢', () => {
  const text = (value) => ({
    nodeType: 3, nodeValue: value, childNodes: [], tagName: '#text',
    classList: { contains: () => false }, getAttribute: () => '',
  });
  const atom = {
    nodeType: 1, tagName: 'SPAN', childNodes: [text('x²')],
    classList: { contains: (c) => c === 'math-atom' },
    getAttribute: (k) => (k === 'data-tex' ? '$x^{2}$' : ''),
  };
  const root = {
    nodeType: 1, tagName: 'DIV', childNodes: [text('已知 '), atom, text('=4')],
    classList: { contains: () => false }, getAttribute: () => '',
  };
  assert.equal(readEditable(root), '已知 $x^{2}$=4');
});

ok('校对页入口走所见即所得，源码入口收进高级按钮', () => {
  const s = read('src/screens/proof.js');
  assert.match(s, /toEditableHtml\(raw\)/);
  assert.match(s, /readEditable\(ta\)/);
  assert.match(s, /高级：公式写法/);
  assert.doesNotMatch(s, /ta\.value = raw/);
});

console.log(`\n通过 ${passed} 项`);
