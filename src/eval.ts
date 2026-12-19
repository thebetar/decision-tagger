// node src/eval.ts --tags tags.json <folder> [--model a --model b] [--threshold p]
// Compares the model's tags with the `tags:` frontmatter of the .md notes in a
// folder. Only tags that are in the tags file count as ground truth.

import { parseArgs } from 'node:util';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_MODEL, DEFAULT_THRESHOLD, describeError, loadTags, ollamaHost, tag } from './tagger.ts';
import { count, parseNote, scores } from './notes.ts';

const { values, positionals } = parseArgs({
  options: {
    tags: { type: 'string', short: 't' },
    model: { type: 'string', short: 'm', multiple: true },
    threshold: { type: 'string', default: String(DEFAULT_THRESHOLD) },
  },
  allowPositionals: true,
});
const folder = positionals[0];
if (!values.tags || !folder) {
  console.error('Usage: node src/eval.ts --tags <tags.json> <folder> [--model a --model b] [--threshold p]');
  process.exit(2);
}

const tags = await loadTags(values.tags);
const threshold = Number(values.threshold);
const files = (await readdir(folder)).filter((f) => f.endsWith('.md')).sort();
const notes = await Promise.all(
  files.map(async (f) => {
    const { tags: noteTags, body } = parseNote(await readFile(join(folder, f), 'utf8'));
    return { file: f, expected: noteTags.filter((t) => t in tags), body };
  }),
);
console.log(`${notes.length} notes, ${Object.keys(tags).length} tags, threshold ${threshold}\n`);

const host = ollamaHost();
for (const model of values.model ?? [DEFAULT_MODEL]) {
  const total = { tp: 0, fp: 0, fn: 0 };
  let ms = 0;
  try {
    for (const note of notes) {
      const start = performance.now();
      const results = await tag(note.body, tags, { model, threshold, host });
      ms += performance.now() - start;
      const c = count(note.expected, results.filter((r) => r.applied).map((r) => r.tag));
      total.tp += c.tp;
      total.fp += c.fp;
      total.fn += c.fn;
    }
  } catch (error) {
    console.log(`${model}: ${describeError(error, model, host)}\n`);
    continue;
  }
  const s = scores(total);
  const pct = (n: number) => (n * 100).toFixed(1).padStart(5) + '%';
  console.log(
    `${model.padEnd(24)} precision ${pct(s.precision)}  recall ${pct(s.recall)}  F1 ${pct(s.f1)}  ` +
      `mean latency ${Math.round(ms / Math.max(notes.length, 1))} ms  (tp ${total.tp}, fp ${total.fp}, fn ${total.fn})`,
  );
}
