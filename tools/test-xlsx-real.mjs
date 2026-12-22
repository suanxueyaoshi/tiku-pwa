// 用项目自带 SheetJS 内核解析真实 OOXML 工作簿，不用 mock rows。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parseXlsx, mapColumns, rowsToQuestions } from '../src/modules/importer/xlsx.js';

const workbookBase64 = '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';
const context = {};
context.window = context;
context.self = context;
runInNewContext(readFileSync('src/vendor/xlsx/xlsx.core.min.js', 'utf8'), context);
assert.ok(context.XLSX?.read, '项目自带 SheetJS 内核必须成功加载');
globalThis.window = context;

const bytes = Uint8Array.from(Buffer.from(workbookBase64, 'base64'));
const parsed = await parseXlsx(bytes);
assert.equal(parsed.sheetName, '合成题库');
assert.equal(parsed.rows.length, 2);
assert.deepEqual(Array.from(parsed.rows[0]), ['题号', '题干', '选项A', '选项B', '答案']);
const { mapping, headerRow } = mapColumns(parsed.rows);
assert.equal(headerRow, 0);
const questions = rowsToQuestions(parsed.rows, mapping, { skipHeader: headerRow });
assert.equal(questions.length, 1);
assert.equal(questions[0].no, 'SYN-01');
assert.match(questions[0].stem, /f\(2\)/);
assert.deepEqual(questions[0].options, ['A. 2', 'B. 3']);
assert.equal(questions[0].answer, 'B');
console.log('真实 XLSX OOXML 解析、列映射、题目转换：全部通过');
