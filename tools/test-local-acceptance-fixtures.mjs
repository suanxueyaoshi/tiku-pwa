import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeSyntheticFixtures } from './local-acceptance/fixtures.mjs';
import { parseDocx } from '../src/modules/parser/index.js';
import { readZip } from '../src/modules/migrate/zip-read.js';

const dir = await mkdtemp(path.join(tmpdir(), 'tiku-synthetic-ooxml-'));
try {
  const { docxPath, xlsxPath } = await writeSyntheticFixtures(dir);
  const docx = await parseDocx(new Uint8Array(await readFile(docxPath)));
  assert.match(docx.text, /LOCAL_DOCX_ACCEPTANCE_TOKEN/);
  assert.match(docx.text, /答案：B/);

  const zip = readZip(new Uint8Array(await readFile(xlsxPath)));
  for (const name of [
    '[Content_Types].xml',
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels',
    'xl/sharedStrings.xml',
    'xl/worksheets/sheet1.xml',
  ]) assert.equal(zip.has(name), true, 'XLSX package missing ' + name);
  const shared = await zip.text('xl/sharedStrings.xml');
  const sheet = await zip.text('xl/worksheets/sheet1.xml');
  assert.match(shared, /LOCAL_XLSX_ACCEPTANCE_TOKEN/);
  assert.match(sheet, /A1:H2/);
  console.log('synthetic OOXML fixtures: DOCX parser + XLSX package checks passed');
} finally {
  await rm(dir, { recursive: true, force: true });
}
