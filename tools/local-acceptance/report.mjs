import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Reports intentionally contain IDs/status codes only, never sample paths or contents. */
export async function writeReport(report, outputDir) {
  const dir = path.resolve(outputDir);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `local-acceptance-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const safe = {
    version: 1,
    generatedAt: new Date().toISOString(),
    mode: report.mode,
    total: report.total,
    counts: report.counts,
    results: report.results.map(({ id, status, reason }) => ({ id, status, reason: reason ?? null })),
  };
  await writeFile(file, JSON.stringify(safe, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return file;
}
