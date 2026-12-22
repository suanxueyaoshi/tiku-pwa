import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseMarkdown } from '../src/modules/importer/md.js';
import { detectSubjectDetailed } from '../src/modules/importer/profiles.js';
import { splitPaper } from '../src/modules/importer/split-rules.js';
import { parsePdf } from '../src/modules/parser/pdf.js';

const manifest = JSON.parse(readFileSync('test-data/local-sample-corpus/manifest.json', 'utf8'));
const sample = manifest.samples.find((x) => x.sample_id === 'S33');
assert.ok(sample, 'S33 fixture must exist');
const bytes = readFileSync(path.resolve('test-data/local-sample-corpus', sample.relative_path));
const parsed = parseMarkdown(new Uint8Array(bytes));
const detection = detectSubjectDetailed(parsed.text);
assert.equal(detection.id, 'math', 'LaTeX command names and formula variables must not make a math paper look like English');
const split = splitPaper(parsed.text);
assert.equal(split.questions.length, 2, 'S33 must split into two questions with automatic subject detection');
console.log('S33 auto subject detection: 2 questions, math profile, passed');
