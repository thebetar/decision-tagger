// node src/eval.ts --tags tags.json <folder> [--model a --model b] [--threshold p] [--max-chars n] [--per-tag]
// Compares the model's tags with the `tags:` frontmatter of the .md notes in a
// folder. Only tags that are in the tags file count as ground truth.

import { parseArgs } from 'node:util';
import { DecisionTagger, DEFAULT_MODEL, DEFAULT_THRESHOLD, describeError, loadTags, ollamaHost } from './tagger.ts';
import { evaluate, loadNotes, scores, type Counts } from './evaluate.ts';

const USAGE = 'Usage: node src/eval.ts --tags <tags.json> <folder> [--model a --model b] [--threshold p] [--max-chars n] [--per-tag]';

const { values, positionals } = parseArgs({
  options: {
    tags: { type: 'string', short: 't' },
    model: { type: 'string', short: 'm', multiple: true },
    threshold: { type: 'string', default: String(DEFAULT_THRESHOLD) },
    'max-chars': { type: 'string' },
    'per-tag': { type: 'boolean', default: false },
  },
  allowPositionals: true,
});

const folder = positionals[0];

if (!values.tags || !folder) {
  console.error(USAGE);
  process.exit(2);
}

const tags = await loadTags(values.tags);
const notes = await loadNotes(folder, tags);
const threshold = Number(values.threshold);
const maxChars = values['max-chars'] ? Number(values['max-chars']) : undefined;
const models = values.model ?? [DEFAULT_MODEL];

const cut = maxChars ? `, text cut to ${maxChars} chars` : '';
console.log(`${notes.length} notes, ${Object.keys(tags).length} tags, threshold ${threshold}${cut}\n`);

function percent(n: number): string {
  return (n * 100).toFixed(1).padStart(5) + '%';
}

function scoreLine(c: Counts): string {
  const s = scores(c);

  return `P ${percent(s.precision)}  R ${percent(s.recall)}  F1 ${percent(s.f1)}  (tp ${c.tp}, fp ${c.fp}, fn ${c.fn})`;
}

const host = ollamaHost();

for (const model of models) {
  const tagger = new DecisionTagger({ model, host, threshold, maxChars });
  let result;

  try {
    result = await evaluate(tagger, notes, tags);
  } catch (error) {
    console.log(`${model}: ${describeError(error, model, host)}\n`);
    continue;
  }

  console.log(`${model.padEnd(24)} ${scoreLine(result.total)}  mean ${Math.round(result.meanMs)} ms/note`);

  if (values['per-tag']) {
    for (const [t, c] of Object.entries(result.perTag)) {
      console.log(`  ${t.padEnd(22)} ${scoreLine(c)}`);
    }

    console.log();
  }
}
