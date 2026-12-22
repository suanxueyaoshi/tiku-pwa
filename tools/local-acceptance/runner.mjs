#!/usr/bin/env node
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadSampleManifest } from './sample-loader.mjs';
import { writeReport } from './report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const value = (name, fallback = '') => {
  const arg = args.find((item) => item.startsWith(`--${name}=`));
  return arg ? arg.slice(name.length + 3) : fallback;
};
const has = (name) => args.includes(`--${name}`);
const help = has('help') || has('h');

if (help) {
  console.log(`Local acceptance runner (safe manifest preflight)

Usage:
  node tools/local-acceptance/runner.mjs --root="D:\\提库PWA-标准测试样本库"
    [--manifest="D:\\提库PWA-标准测试样本库\\manifest.json"]
    [--report-dir=".local-acceptance-reports"]

This first version performs local manifest/path/SHA-256 preflight only.
It does not open the PWA, import documents, or transmit sample data.
Dry-run is the only supported mode; browser execution is intentionally not enabled yet.`);
  process.exit(0);
}

const root = value('root');
if (!root) {
  console.error('BLOCKED: --root is required. No sample data was accessed.');
  process.exit(2);
}
const manifestPath = value('manifest', path.join(root, 'manifest.json'));
const reportDir = value('report-dir', path.join(tmpdir(), 'tiku-local-acceptance-reports'));

try {
  const result = await loadSampleManifest({ root, manifestPath });
  const report = { ...result, mode: 'preflight-dry-run' };
  const reportPath = await writeReport(report, reportDir);
  console.log(JSON.stringify({
    mode: report.mode,
    total: report.total,
    counts: report.counts,
    report: path.relative(process.cwd(), reportPath),
    sampleContentsRead: false,
    networkAccess: false,
    browserStarted: false,
  }, null, 2));
  if ((result.counts.invalid || 0) + (result.counts.mismatch || 0) + (result.counts.missing || 0)) process.exitCode = 1;
} catch (error) {
  console.error(`BLOCKED: ${error?.message || 'preflight failed'}`);
  process.exitCode = 2;
}
