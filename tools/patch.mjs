// 安全替换：**锚点没匹配上就报错退出**，不再"打印成功但什么也没改"
// 用法：
//   node tools/patch.mjs <文件> <旧片段文件> <新片段文件> [期望替换次数=1]
// 退出码：0 成功；1 次数不符 / 文件不存在
import { readFileSync, writeFileSync } from 'node:fs';

const [file, oldFile, newFile, expectRaw] = process.argv.slice(2);
if (!file || !oldFile || !newFile) {
  console.error('用法: node tools/patch.mjs <file> <oldFile> <newFile> [expect=1]');
  process.exit(1);
}
const expect = Number(expectRaw ?? 1);

let src, oldText, newText;
try { src = readFileSync(file, 'utf8'); } catch (e) { console.error(`✗ 读不到文件：${file}\n${e.message}`); process.exit(1); }
try { oldText = readFileSync(oldFile, 'utf8'); } catch (e) { console.error(`✗ 读不到旧片段：${oldFile}`); process.exit(1); }
try { newText = readFileSync(newFile, 'utf8'); } catch (e) { console.error(`✗ 读不到新片段：${newFile}`); process.exit(1); }

if (!oldText) {
  console.error('✗ 旧片段是空的（那会把整段替换掉）');
  process.exit(1);
}

const count = src.split(oldText).length - 1;
if (count !== expect) {
  console.error(`✗ 锚点出现 ${count} 次，期望 ${expect} 次 —— 没有改动任何内容。`);
  console.error('   （这通常意味着锚点已经变了：先看一眼现在的代码，再改片段。）');
  process.exit(1);
}

const next = src.split(oldText).join(newText);
if (next === src) {
  console.error('✗ 替换后内容没变（新旧片段一样？）');
  process.exit(1);
}

writeFileSync(file, next, 'utf8');
console.log(`✓ ${file}：替换 ${count} 处`);
