import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runInNewContext } from 'node:vm';
import * as importer from '../../src/modules/importer/index.js';
import * as proof from '../../src/modules/proof/index.js';
import { parseDocx } from '../../src/modules/parser/index.js';
import { parsePdf } from '../../src/modules/parser/pdf.js';
import { parseDoc } from '../../src/modules/parser/doc.js';
import { parseMarkdown } from '../../src/modules/importer/md.js';
import { parseCsv, mapColumns, rowsToQuestions, parseXlsx } from '../../src/modules/importer/xlsx.js';
import { parseFigureBoxes } from '../../src/modules/importer/figure-boxes.js';
import { cropFigureBoxes } from '../../src/modules/importer/figure-crops.js';
import { evaluateApproval } from '../../src/modules/proof/approval.js';
import { openFresh } from '../lib/harness.mjs';
import { humanError } from '../../src/ui/errors.js';

const ROOT = path.resolve('test-data/local-sample-corpus');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const results = [];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const extOf = (s) => path.extname(String(s || '')).toLowerCase();
const countQuestions = (text) => {
  try { return importer.splitPaper(String(text || '')).questions.length; }
  catch { return 0; }
};
const classifyError = (sample, error) => {
  const expected = sample.structure_probe && sample.structure_probe.expected_failure === true;
  const behavior = String(sample.expected_behavior || '');
  const expectedByBehavior = /明确提示不支持|提示无文字|建议另存|给出可读提示|密码|加密|损坏|报错可读/.test(behavior);
  const msg = String(humanError(error, '导入失败') || error && error.message || '');
  const readable = /不支持|支持|另存|密码|加密|损坏|格式|没读到|没有文字|无法|失败/.test(msg);
  if (expected || expectedByBehavior || Number(sample.file_size) === 0) {
    return { status: 'PASS_EXPECTED_REJECTION', errorCode: String(error.code || error.name || 'EXPECTED_REJECTION'), readable: readable };
  }
  if (/\.(pptx|zip)$/i.test(extOf(sample.relative_path)) && /不支持|支持/.test(msg)) {
    return { status: 'PASS_EXPECTED_UNSUPPORTED', errorCode: String(error.code || error.name || 'UNSUPPORTED_FORMAT'), readable: readable };
  }
  return { status: 'FAIL_IMPORT', errorCode: String(error.code || error.name || 'IMPORT_ERROR'), readable: readable };
};
async function initXlsx() {
  const context = {};
  context.window = context;
  context.self = context;
  runInNewContext(readFileSync('src/vendor/xlsx/xlsx.core.min.js', 'utf8'), context);
  assert.ok(context.XLSX && context.XLSX.read, '项目内置 XLSX 引擎未加载');
  globalThis.window = context;
}
function record(sample, fields) {
  results.push({ sample_id: sample.sample_id, format: sample.format, scenarios: sample.scenarios || [], ...fields });
}
await initXlsx();
await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

const s59 = manifest.samples.find((s) => s.sample_id === 'S59');
if (s59) {
  const started = Date.now();
  try {
    const bytes = readFileSync(path.resolve(ROOT, s59.relative_path));
    assert.equal(sha256(bytes), String(s59.sha256).toLowerCase(), 'S59 SHA-256 mismatch');
    const raw = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    const figures = parseFigureBoxes(raw.markdown, raw.layout);
    assert.equal(figures.length, 1);
    assert.equal(figures[0].unassigned, true);
    assert.deepEqual(figures[0].candidateNos, ['1', '2']);
    const preserved = await cropFigureBoxes('', figures);
    assert.equal(preserved.length, 1);
    assert.equal(preserved[0].unassigned, true);
    await importer.createDrafts(raw.markdown, { source: '图片识别 · S59 合成回归', figures: preserved });
    const drafts = await proof.list();
    const candidates = drafts.filter((d) => d.figureConflict && d.figureConflictDetails && d.figureConflictDetails.some((x) => x.candidateNos && x.candidateNos.includes('1') && x.candidateNos.includes('2')));
    assert.equal(candidates.length, 2, '两个候选题都必须进入带冲突标记的校对草稿');
    for (const draft of candidates) {
      const approval = evaluateApproval(draft);
      assert.ok(approval.warnings.some((w) => w.code === 'IMAGE_CONFLICT'));
      assert.equal(approval.needsConfirm, true);
    }
    record(s59, { status: 'PASS_REGRESSION', questions: candidates.length, unassignedFigures: preserved.length, approvalGate: 'IMAGE_CONFLICT + needsConfirm', parseMs: Date.now() - started });
  } catch (error) {
    record(s59, { status: 'FAIL_REGRESSION', errorCode: String(error.code || error.name || 'REGRESSION_ASSERTION'), parseMs: Date.now() - started });
  }
}

for (const sample of manifest.samples) {
  if (sample.sample_id === 'S59') continue;
  const started = Date.now();
  const rel = String(sample.relative_path || '');
  const target = path.resolve(ROOT, rel);
  if (!rel || path.isAbsolute(rel) || !target.startsWith(ROOT + path.sep)) {
    record(sample, { status: 'FAIL_UNSAFE_PATH' });
    continue;
  }
  let bytes;
  try { bytes = readFileSync(target); }
  catch { record(sample, { status: 'FAIL_MISSING_FILE' }); continue; }
  if (sha256(bytes) !== String(sample.sha256 || '').toLowerCase()) {
    record(sample, { status: 'FAIL_HASH_MISMATCH' });
    continue;
  }
  const ext = extOf(rel);
  if (sample.currently_supported === false) {
    record(sample, { status: 'BLOCKED_NOT_IN_IMPORT_SCOPE', parseMs: Date.now() - started });
    continue;
  }
  if (/\.(png|jpe?g|webp|bmp)$/i.test(ext)) {
    record(sample, { status: 'BLOCKED_NEEDS_OCR', bytes: bytes.length, parseMs: Date.now() - started });
    continue;
  }
  try {
    let output = {};
    if (ext === '.docx') {
      const parsed = await parseDocx(new Uint8Array(bytes));
      const text = String(parsed.text || '');
      output = { parser: 'parseDocx', chars: text.length, questions: countQuestions(text), images: parsed.images ? parsed.images.length : 0, tables: parsed.tables ? parsed.tables.length : 0, formulas: Number(parsed.formulaCount || 0), formulaDecoded: Number(parsed.formulaDecoded || 0), formulaFailed: Number(parsed.formulaFailed || 0), hasText: Boolean(text.trim()) };
      const imported = await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      output.importKind = imported.kind;
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
    } else if (ext === '.pdf') {
      const parsed = await parsePdf(new Uint8Array(bytes), { tables: true });
      const text = String(parsed.text || '');
      output = { parser: 'parsePdf', chars: text.length, questions: countQuestions(text), pages: Number(parsed.pages || 0), images: parsed.images ? parsed.images.length : 0, tables: parsed.tables ? parsed.tables.length : 0, hasText: Boolean(parsed.hasText && text.trim()) };
      const imported = await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      output.importKind = imported.kind;
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
      if (imported.manual || !parsed.hasText || !text.trim()) {
        record(sample, { ...output, status: sample.structure_probe && sample.structure_probe.expected_failure ? 'PASS_EXPECTED_REJECTION' : 'BLOCKED_NEEDS_OCR', parseMs: Date.now() - started });
        continue;
      }
    } else if (ext === '.doc') {
      const parsed = parseDoc(new Uint8Array(bytes));
      const text = String(parsed.text || '');
      output = { parser: 'parseDoc', chars: text.length, questions: countQuestions(text), hasText: Boolean(text.trim()) };
      const imported = await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      output.importKind = imported.kind;
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
    } else if (ext === '.md' || ext === '.markdown') {
      const parsed = parseMarkdown(new Uint8Array(bytes));
      const text = String(parsed.text || '');
      output = { parser: 'parseMarkdown + splitPaper', chars: text.length, questions: countQuestions(text), images: parsed.images ? parsed.images.length : 0, hasText: Boolean(text.trim()) };
      const imported = await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      output.importKind = imported.kind;
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
    } else if (ext === '.txt') {
      const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
      const questions = countQuestions(text);
      output = { parser: 'text + splitPaper (paste-import path)', chars: text.length, questions: questions, hasText: Boolean(text.trim()) };
      const imported = await importer.createDrafts(text, { source: 'TXT 导入 · ' + sample.file_name });
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
    } else if (ext === '.xlsx' || ext === '.xls') {
      const parsed = await parseXlsx(new Uint8Array(bytes));
      const mapped = mapColumns(parsed.rows);
      const questions = mapped.mapping.stem == null ? 0 : rowsToQuestions(parsed.rows, mapped.mapping, { skipHeader: mapped.headerRow }).length;
      output = { parser: 'parseXlsx + mapColumns + rowsToQuestions', rows: parsed.rows.length, questions: questions, columnsMapped: Object.keys(mapped.mapping).length, sheetName: parsed.sheetName };
      const imported = await importer.importSheet(new Uint8Array(bytes), { fileName: sample.file_name });
      output.importedQuestions = Number(imported.parsed ?? 0);
    } else if (ext === '.csv' || ext === '.tsv') {
      const text = new TextDecoder('utf-8').decode(bytes);
      const rows = parseCsv(text, { delimiter: ext === '.tsv' ? '\t' : null });
      const mapped = mapColumns(rows);
      const questions = mapped.mapping.stem == null ? 0 : rowsToQuestions(rows, mapped.mapping, { skipHeader: mapped.headerRow }).length;
      output = { parser: 'parseCsv + mapColumns + rowsToQuestions', rows: rows.length, questions: questions, columnsMapped: Object.keys(mapped.mapping).length };
      const imported = await importer.importSheet(new Uint8Array(bytes), { fileName: sample.file_name });
      output.importedQuestions = Number(imported.parsed ?? 0);
    } else if (ext === '.json') {
      const raw = JSON.parse(new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, ''));
      const paddleModule = await import('../../src/modules/importer/paddle-json.js');
      const paddle = paddleModule.parsePaddleResult(raw);
      const list = Array.isArray(raw) ? raw : (raw.questions || raw.题目 || raw.items || raw.list || (raw.data && raw.data.questions) || []);
      const questions = paddle && paddle.questions ? paddle.questions.length : (Array.isArray(list) ? list.length : 0);
      output = { parser: 'JSON structure + Paddle result parser', questions: questions, paddle: Boolean(paddle), imageBlocks: paddle && paddle.imageBlocks ? paddle.imageBlocks.length : 0 };
      const imported = await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      output.importKind = imported.kind;
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
    } else {
      throw Object.assign(new Error('UNSUPPORTED_FORMAT'), { code: 'UNSUPPORTED_FORMAT' });
    }
    record(sample, { ...output, status: 'PASS_LOCAL_PARSE', parseMs: Date.now() - started });
  } catch (error) {
    const verdict = classifyError(sample, error);
    record(sample, { status: verdict.status, errorCode: verdict.errorCode, readableError: verdict.readable, parseMs: Date.now() - started });
  }
}
const counts = results.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + 1; return acc; }, {});
const report = { generatedAt: new Date().toISOString(), branch: 'test/local-sample-corpus', sampleCount: manifest.samples.length, processedCount: results.length, cloudOcrUsed: false, cloudAiUsed: false, networkCallsFromRunner: false, counts: counts, results: results };
const outDir = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'tiku-local-sample-acceptance');
mkdirSync(outDir, { recursive: true });
const reportPath = path.join(outDir, 'report.json');
writeFileSync(reportPath, JSON.stringify(report, null, 2));
const failures = results.filter(x => String(x.status).startsWith('FAIL')).map(x => ({ sample_id: x.sample_id, format: x.format, status: x.status, errorCode: x.errorCode || '' }));
console.log(JSON.stringify({ sampleCount: report.sampleCount, processedCount: report.processedCount, counts: counts, failures: failures, cloudOcrUsed: false, cloudAiUsed: false, reportPath: reportPath }, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) {
  const lines = [
    '## 提库 PWA：真实样本本地解析验收',
    '',
    '- 样本：' + report.sampleCount + '；已处理：' + report.processedCount,
    '- 云端 OCR / AI：未调用',
    '',
    '| 状态 | 数量 |',
    '|---|---:|',
    ...Object.entries(counts).map(([k, v]) => '| ' + k + ' | ' + v + ' |'),
    '',
    '| 样本 | 格式 | 状态 | 题数 | 用时(ms) |',
    '|---|---|---|---:|---:|',
    ...results.map(x => '| ' + x.sample_id + ' | ' + x.format + ' | ' + x.status + ' | ' + (x.questions == null ? '—' : x.questions) + ' | ' + (x.parseMs == null ? '—' : x.parseMs) + ' |'),
    '',
    '### 失败项（仅样本编号与固定错误码）',
    ...failures.map(x => '- ' + x.sample_id + ' ' + x.format + ': ' + x.errorCode),
  ];
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
}
