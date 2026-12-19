import { readFileSync } from 'node:fs';
import { parsePdf } from '../src/modules/parser/pdf.js';
import { splitAnswerKey, splitPaper } from '../src/modules/importer/index.js';

const files = readFileSync('_tools/pdf-list.txt', 'utf8').split(/\r?\n/).filter(Boolean);
for (const f of files) {
  try {
    const p = await parsePdf(new Uint8Array(readFileSync(f)), { tables: true });
    const sp = splitPaper(splitAnswerKey(p.text).body);
    console.log(JSON.stringify({
      file: f.split('\\').pop(),
      pages: p.pages,
      questions: sp.questions.length,
      tables: p.tables.length,
      shapes: p.tables.map((t) => [t.rows.length, t.rows[0]?.length ?? 0]),
      chars: p.text.length,
    }));
  } catch (e) {
    console.log(JSON.stringify({ file: f.split('\\').pop(), error: e.message }));
  }
}
