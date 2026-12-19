import assert from 'node:assert/strict';
import { ommlToLatex } from '../src/modules/parser/omml.js';

const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const wrap = (inner) => `<m:oMath xmlns:m="${ns}">${inner}</m:oMath>`;
const run = (s) => `<m:r><m:t>${s}</m:t></m:r>`;

assert.equal(ommlToLatex(wrap(`<m:borderBox><m:e>${run('x')}</m:e></m:borderBox>`)), '\\boxed{x}');
assert.equal(ommlToLatex(wrap(`<m:phant><m:e>${run('A')}</m:e></m:phant>`)), '\\phantom{A}');
assert.match(ommlToLatex(wrap(`<m:groupChr m:chr="⏞"><m:e>${run('x')}</m:e></m:groupChr>`)), /overbrace/);
console.log('\nOMML 复杂结构：通过\n');
