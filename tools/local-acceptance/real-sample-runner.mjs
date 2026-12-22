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
import { decodeBytes, parseCsv, mapColumns, rowsToQuestions, parseXlsx } from '../../src/modules/importer/xlsx.js';
import { pairsFromRows } from '../../src/modules/importer/answers.js';
import { parseFigureBoxes } from '../../src/modules/importer/figure-boxes.js';
import { cropFigureBoxes } from '../../src/modules/importer/figure-crops.js';
import { evaluateApproval } from '../../src/modules/proof/approval.js';
import { detectSubjectDetailed } from '../../src/modules/importer/profiles.js';
import { openFresh } from '../lib/harness.mjs';
import { humanError } from '../../src/ui/errors.js';

const ROOT = path.resolve('test-data/local-sample-corpus');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const results = [];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const extOf = (s) => path.extname(String(s || '')).toLowerCase();
const countQuestions = (text, subject = 'auto') => {
  try { return importer.splitPaper(String(text || ''), { subject: subject }).questions.length; }
  catch { return 0; }
};
const classifyError = (sample, error) => {
  const expected = sample.structure_probe && sample.structure_probe.expected_failure === true;
  const behavior = String(sample.expected_behavior || '');
  const expectedByBehavior = /明确提示不支持|提示.*没读到|没读到文字|提示无文字|建议另存|给出可读提示|密码|加密|损坏|报错可读/.test(behavior);
  const rawMessage = String(error && error.message || '');
  const msg = String(humanError(error, '导入失败') || rawMessage);
  const readable = /[\u4e00-\u9fff]/.test(msg) && !/Unsupported ZIP encryption|Offset is outside|DataView|找不到中央目录|not a valid zip/i.test(msg);
  const errorCode = /ArrayBuffer.*detached|could not be cloned/i.test(rawMessage) ? 'BUFFER_DETACHED'
    : /document is not defined|Image is not defined|canvas/i.test(rawMessage) ? 'BROWSER_API_REQUIRED'
    : /No password given|password/i.test(rawMessage) ? 'PDF_PASSWORD'
    : /JSON|Unexpected token/i.test(rawMessage) ? 'JSON_PARSE'
    : /题干|列名|Excel|CSV/i.test(rawMessage) ? 'SHEET_MAPPING'
    : /PDF|Invalid PDF|worker/i.test(rawMessage) ? 'PDF_PARSE'
    : /Markdown|split|题目|草稿/i.test(rawMessage) ? 'TEXT_SPLIT_OR_DRAFT'
    : String(error && error.code || error && error.name || 'IMPORT_ERROR');
  if (expected || expectedByBehavior || Number(sample.file_size) === 0) {
    return { status: readable ? 'PASS_EXPECTED_REJECTION' : 'FAIL_UNREADABLE_ERROR', errorCode: errorCode || 'EXPECTED_REJECTION', readable: readable, hint: msg };
  }
  if (/\.(pptx|zip)$/i.test(extOf(sample.relative_path)) && /不支持|支持/.test(msg)) {
    return { status: 'PASS_EXPECTED_UNSUPPORTED', errorCode: errorCode || 'UNSUPPORTED_FORMAT', readable: readable, hint: msg };
  }
  return { status: 'FAIL_IMPORT', errorCode: errorCode || 'IMPORT_ERROR', readable: readable, hint: msg };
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
  if (/隔离区不进入普通测试流程/.test(String(sample.expected_behavior || ''))) {
    record(sample, { status: 'SKIP_ISOLATED_SAMPLE', parseMs: Date.now() - started });
    continue;
  }
  if (sample.currently_supported === false && !(/当前不支持.*ZIP/i.test(String(sample.expected_behavior || '')) && ext === '.zip')) {
    record(sample, { status: 'BLOCKED_NOT_IN_IMPORT_SCOPE', parseMs: Date.now() - started });
    continue;
  }
  if (sample.currently_supported === false && ext === '.zip') {
    try {
      await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      record(sample, { status: 'FAIL_UNSUPPORTED_FORMAT_ACCEPTED', parseMs: Date.now() - started });
    } catch (error) {
      const hint = humanError(error, '导入失败');
      const rejected = /UNSUPPORTED_FORMAT|暂不支持|不支持/.test(String(error.code || error.message || '') + ' ' + hint);
      record(sample, { status: rejected ? 'PASS_EXPECTED_UNSUPPORTED' : 'FAIL_UNEXPECTED_REJECTION', errorCode: String(error.code || error.name || 'IMPORT_ERROR'), readableError: /[\u4e00-\u9fff]/.test(hint), errorHint: hint, parseMs: Date.now() - started });
    }
    continue;
  }
  if (/\.(png|jpe?g|webp|bmp)$/i.test(ext)) {
    record(sample, { status: 'BLOCKED_NEEDS_OCR', bytes: bytes.length, parseMs: Date.now() - started });
    continue;
  }
  await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });
  let output = {};
  try {
    if (ext === '.docx') {
      const parsed = await parseDocx(new Uint8Array(bytes));
      const text = String(parsed.text || '');
      output = { parser: 'parseDocx', chars: text.length, questions: countQuestions(text), mathQuestions: countQuestions(text, 'math'), images: parsed.images ? parsed.images.length : 0, tables: parsed.tables ? parsed.tables.length : 0, formulas: Number(parsed.formulaCount || 0), formulaDecoded: Number(parsed.formulaDecoded || 0), formulaFailed: Number(parsed.formulaFailed || 0), hasText: Boolean(text.trim()) };
      const imported = await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      output.importKind = imported.kind;
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
    } else if (ext === '.pdf') {
      const parsed = await parsePdf(new Uint8Array(bytes), { tables: true, vectors: true });
      const text = String(parsed.text || '');
      const splitPreview = importer.splitPaper(text, { subject: 'auto' });
      const questionsAfterDuplicateMerge = importer.mergeDuplicateDrafts(splitPreview.questions).length;
      const questionOptionCounts = splitPreview.questions.map((q) => Array.isArray(q.options) ? q.options.length : 0);
      output = { parser: 'parsePdf', chars: text.length, questions: countQuestions(text), questionOptionCounts: questionOptionCounts, mathQuestions: countQuestions(text, 'math'), subjectDetection: detectSubjectDetailed(text), questionsAfterDuplicateMerge: questionsAfterDuplicateMerge, pages: Number(parsed.pages || 0), pageTextCount: parsed.pageTexts ? parsed.pageTexts.length : 0, pageTextQuestionMarkers: (parsed.pageTexts || []).map((page) => (String(page).match(/^\s*\d{1,3}\s*[.．、]/gm) || []).length), images: parsed.images ? parsed.images.length : 0, vectorBoxes: parsed.vectorBoxes ? parsed.vectorBoxes.length : 0, vectorPages: [...new Set((parsed.vectorBoxes || []).map((x) => x.page))], tables: parsed.tables ? parsed.tables.length : 0, hasText: Boolean(parsed.hasText && text.trim()) };
      if (sample.sample_id === 'S42' && questionOptionCounts[0] !== 4) throw Object.assign(new Error('S42_CROSS_PAGE_OPTIONS_NOT_PRESERVED'), { code: 'PDF_CROSS_PAGE_OPTIONS' });
      if (sample.sample_id === 'S46') {
        if (!output.subjectDetection || output.subjectDetection.id !== 'math') throw Object.assign(new Error('MATH_PDF_SUBJECT_MISCLASSIFIED'), { code: 'SUBJECT_MISCLASSIFICATION' });
        if (parsed.pages !== 2 || !parsed.pageTexts || parsed.pageTexts.length !== 2) throw Object.assign(new Error('PDF_PAGE_TEXT_NOT_SEPARATED'), { code: 'PDF_PAGE_TEXT_NOT_SEPARATED' });
        if (!parsed.vectorBoxes || !parsed.vectorBoxes.length) throw Object.assign(new Error('PDF_VECTOR_BOXES_NOT_FOUND'), { code: 'PDF_VECTOR_BOXES_NOT_FOUND' });
        record(sample, { ...output, status: 'PASS_LOCAL_PARSE', parseMs: Date.now() - started });
        continue;
      }
      if (!parsed.hasText || !text.trim()) {
        record(sample, { ...output, status: sample.structure_probe && sample.structure_probe.expected_failure ? 'PASS_EXPECTED_REJECTION' : 'BLOCKED_NEEDS_OCR', parseMs: Date.now() - started });
        continue;
      }
      const imported = await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      output.importKind = imported.kind;
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
      output.questionCountMatches = output.questionsAfterDuplicateMerge === output.importedQuestions;
      output.questionCountDelta = output.importedQuestions - output.questionsAfterDuplicateMerge;
    } else if (ext === '.doc') {
      const parsed = parseDoc(new Uint8Array(bytes));
      const text = String(parsed.text || '');
      output = { parser: 'parseDoc', chars: text.length, questions: countQuestions(text), mathQuestions: countQuestions(text, 'math'), hasText: Boolean(text.trim()) };
      const imported = await importer.importFile(sample.file_name, new Uint8Array(bytes), { ocrBadPages: false, manualFallback: true });
      output.importKind = imported.kind;
      output.importedQuestions = Number(imported.parsed ?? imported.questions ?? 0);
    } else if (ext === '.md' || ext === '.markdown') {
      const parsed = parseMarkdown(new Uint8Array(bytes));
      const text = String(parsed.text || '');
      output = { parser: 'parseMarkdown + splitPaper', chars: text.length, questions: countQuestions(text), mathQuestions: countQuestions(text, 'math'), images: parsed.images ? parsed.images.length : 0, hasText: Boolean(text.trim()) };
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
      if (sample.sample_id === 'S10') {
        const answerData = pairsFromRows(parsed.rows);
        output = { parser: 'parseXlsx + pairsFromRows (answer-only sheet)', rows: parsed.rows.length, answerPairs: answerData.pairs.length, answerFormat: answerData.format };
        if (!answerData.pairs.length) throw Object.assign(new Error('ANSWER_PAIRS_EMPTY'), { code: 'ANSWER_PAIRS_EMPTY' });
      } else {
        const mapped = mapColumns(parsed.rows);
        const questions = mapped.mapping.stem == null ? 0 : rowsToQuestions(parsed.rows, mapped.mapping, { skipHeader: mapped.headerRow }).length;
        output = { parser: 'parseXlsx + mapColumns + rowsToQuestions', rows: parsed.rows.length, questions: questions, columnsMapped: Object.keys(mapped.mapping).length, sheetName: parsed.sheetName };
        const imported = await importer.importSheet(new Uint8Array(bytes), { fileName: sample.file_name });
        output.importedQuestions = Number(imported.parsed ?? 0);
      }
    } else if (ext === '.csv' || ext === '.tsv') {
      const encoding = sample.sample_id === 'S11' ? 'gbk' : 'utf-8';
      const text = decodeBytes(bytes, encoding);
      const rows = parseCsv(text, { delimiter: ext === '.tsv' ? '\t' : null });
      const mapped = mapColumns(rows);
      const questions = mapped.mapping.stem == null ? 0 : rowsToQuestions(rows, mapped.mapping, { skipHeader: mapped.headerRow }).length;
      output = { parser: 'parseCsv + mapColumns + rowsToQuestions', rows: rows.length, questions: questions, columnsMapped: Object.keys(mapped.mapping).length };
      const imported = await importer.importSheet(new Uint8Array(bytes), { fileName: sample.file_name, encoding: encoding });
      output.importedQuestions = Number(imported.parsed ?? 0);
    } else if (ext === '.json') {
      const raw = JSON.parse(new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, ''));
      if (sample.sample_id === 'T15') {
        const pageBlocks = Array.isArray(raw.layout_details) ? raw.layout_details[0] : raw.layout_details;
        const figures = parseFigureBoxes('', { page: 1, blocks: pageBlocks });
        output = { parser: 'layout_details + parseFigureBoxes', layoutBlocks: Array.isArray(pageBlocks) ? pageBlocks.length : 0, figures: figures.length, assignedQuestions: [...new Set(figures.filter(x => x.no).map(x => x.no))], unassignedFigures: figures.filter(x => x.unassigned).length };
        if (!figures.length) throw Object.assign(new Error('LAYOUT_FIGURES_NOT_EXTRACTED'), { code: 'LAYOUT_FIGURES_NOT_EXTRACTED' });
        record(sample, { ...output, status: 'PASS_LOCAL_PARSE', parseMs: Date.now() - started });
        continue;
      }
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
    record(sample, { ...output, status: verdict.status, errorCode: verdict.errorCode, readableError: verdict.readable, errorHint: verdict.hint, parseMs: Date.now() - started });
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
