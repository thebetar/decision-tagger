// node src/eval.ts --tags tags.json <folder> [options]
// Compares the model's tags with the `tags:` frontmatter of the .md notes in a
// folder, or with a labels file (--labels). Only tags that are in the tags file
// count as ground truth. With --types it also asks the post type per note.

import { parseArgs } from 'node:util';
import { DecisionTagger, DEFAULT_MAX_TAGS, DEFAULT_MIN_TAGS, DEFAULT_MODEL, DEFAULT_THRESHOLD, describeError, loadTags, ollamaHost } from './tagger.ts';
import { readFile } from 'node:fs/promises';
import { evaluate, loadNotes, scores, type Counts, type Labels } from './evaluate.ts';

const USAGE = `Usage: node src/eval.ts --tags <tags.json> <folder> [options]

Options:
  -m, --model <name>    Model to test; repeat it to compare (default: ${DEFAULT_MODEL})
  --threshold <p>       Minimum probability to apply a tag (default: ${DEFAULT_THRESHOLD})
  --thresholds <list>   Score several thresholds from one run, e.g. 0.3,0.5,0.8
  --max-tags <n>        Apply at most n tags per note (default: ${DEFAULT_MAX_TAGS})
  --min-tags <n>        Apply at least n tags per note (default: ${DEFAULT_MIN_TAGS})
  --max-chars <n>       Cut each text to n characters first
  --labels <file>       Answer key: { "<slug>": { "topics": [...], "type": "..." } }
  --types <file>        Also ask which of these types each note is (needs --labels)
  --per-tag             Print scores per tag`;

const { values, positionals } = parseArgs({
  options: {
    tags: { type: 'string', short: 't' },
    model: { type: 'string', short: 'm', multiple: true },
    threshold: { type: 'string', default: String(DEFAULT_THRESHOLD) },
    thresholds: { type: 'string' },
    'max-tags': { type: 'string', default: String(DEFAULT_MAX_TAGS) },
    'min-tags': { type: 'string', default: String(DEFAULT_MIN_TAGS) },
    'max-chars': { type: 'string' },
    'per-tag': { type: 'boolean', default: false },
    labels: { type: 'string' },
    types: { type: 'string' },
  },
  allowPositionals: true,
});

const folder = positionals[0];

if (!values.tags || !folder) {
  console.error(USAGE);
  process.exit(2);
}

if (values.types && !values.labels) {
  console.error('--types needs --labels, which holds the right type per note.');
  process.exit(2);
}

const tags = await loadTags(values.tags);
const types = values.types ? await loadTags(values.types) : undefined;
const labels: Labels | undefined = values.labels ? JSON.parse(await readFile(values.labels, 'utf8')) : undefined;
const notes = await loadNotes(folder, tags, labels);
const thresholds = (values.thresholds ?? values.threshold).split(',').map(Number);
const maxTags = Number(values['max-tags']);
const minTags = Number(values['min-tags']);
const maxChars = values['max-chars'] ? Number(values['max-chars']) : undefined;
const models = values.model ?? [DEFAULT_MODEL];

const cut = maxChars ? `, text cut to ${maxChars} chars` : '';
console.log(`${notes.length} notes, ${Object.keys(tags).length} tags, ${minTags}-${maxTags} tags per note${cut}\n`);

function percent(n: number): string {
  return (n * 100).toFixed(1).padStart(5) + '%';
}

function scoreLine(c: Counts): string {
  const s = scores(c);

  return `P ${percent(s.precision)}  R ${percent(s.recall)}  F1 ${percent(s.f1)}  (tp ${c.tp}, fp ${c.fp}, fn ${c.fn})`;
}

const host = ollamaHost();

for (const model of models) {
  const tagger = new DecisionTagger({ model, host, maxTags, minTags, maxChars, keepAlive: '10m' });
  let result;

  try {
    result = await evaluate(tagger, notes, tags, types, thresholds);
  } catch (error) {
    console.log(`${model}: ${describeError(error, model, host)}\n`);
    continue;
  }

  const time = `mean ${Math.round(result.meanMs)} ms/note`;
  let typeText = '';

  if (types) {
    typeText = `  type ${percent(result.typeCorrect / Math.max(result.typeTotal, 1))} (${result.typeCorrect}/${result.typeTotal})`;
  }

  for (const score of result.byThreshold) {
    console.log(`${model.padEnd(24)} t=${score.threshold}  ${scoreLine(score.total)}${typeText}  ${time}`);
  }

  if (types) {
    for (const [expected, row] of Object.entries(result.confusion)) {
      const predicted = Object.entries(row)
        .map(([name, n]) => `${name} ${n}`)
        .join(', ');

      console.log(`  type ${expected.padEnd(17)} -> ${predicted}`);
    }
  }

  if (values['per-tag']) {
    for (const score of result.byThreshold) {
      console.log(`  per tag at t=${score.threshold}:`);

      for (const [t, c] of Object.entries(score.perTag)) {
        console.log(`    ${t.padEnd(22)} ${scoreLine(c)}`);
      }
    }

    console.log();
  }
}
