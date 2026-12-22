import assert from 'node:assert/strict';
import { detectSubjectDetailed } from '../src/modules/importer/profiles.js';
import { splitPaper } from '../src/modules/importer/split-rules.js';

const text = String.raw\`# 公式覆盖测试（合成）

1. 行内公式 $E=mc^2$，求 $x=\\frac{a+b}{\\sqrt{c}}$。

2. 解答题：已知 $f(x)=\\int_0^1 t^2\\,dt$，求函数值。

$$
\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}
$$
\`;
const detected = detectSubjectDetailed(text);
assert.equal(detected.id, 'math', 'LaTeX 命令和变量字母不得触发英语学科识别');
const split = splitPaper(text);
assert.equal(split.questions.length, 2, '公式题应由自动学科识别进入数学切题规则');
console.log('LaTeX subject detection: math profile + 2 questions, passed');
