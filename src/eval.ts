// node src/eval.ts --tags tags.json <folder> [options]
// Compares the model's tags with the `tags:` frontmatter of the .md notes in a
// folder, or with a labels file (--labels). Only tags that are in the tags file
// count as ground truth. With --types it also asks the post type per note.

import { parseArgs } from 'node:util';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { parseProbability, parseWhole, UsageError } from './args.ts';
import { DecisionTagger, DEFAULT_MAX_TAGS, DEFAULT_MIN_TAGS, DEFAULT_MODEL, DEFAULT_THRESHOLD, DEFAULT_TIMEOUT_MS, describeError, loadTags, ollamaHost } from './tagger.ts';
import { askNotes, loadNotes, parseRecords, scoreRecords, scores, SURE, type Counts, type Labels, type NoteRecord } from './evaluate.ts';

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
  --choose              Also ask for the best tag as one choice question (2-26 tags)
  --criteria            Experimental: "; not ..." becomes the meaning of "no"
  --timeout <s>         Give up on a request after s seconds (default: ${DEFAULT_TIMEOUT_MS / 1000})
  --save <file>         Save every answer to a new .jsonl file, note by note
  --from <file>         Score saved answers again, without running a model
  --per-tag             Print scores per tag`;

function percent(n: number): string {
  return (n * 100).toFixed(1).padStart(5) + '%';
}

function tally({ right, total }: { right: number; total: number }): string {
  return `${percent(right / Math.max(total, 1))} (${right}/${total})`;
}

function scoreLine(c: Counts): string {
  const s = scores(c);

  return `P ${percent(s.precision)}  R ${percent(s.recall)}  F1 ${percent(s.f1)}  (tp ${c.tp}, fp ${c.fp}, fn ${c.fn})`;
}

async function main(): Promise<number> {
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
      choose: { type: 'boolean', default: false },
      criteria: { type: 'boolean', default: false },
      timeout: { type: 'string', default: String(DEFAULT_TIMEOUT_MS / 1000) },
      save: { type: 'string' },
      from: { type: 'string' },
    },
    allowPositionals: true,
  });

  const folder = positionals[0];

  if (!values.tags || !folder) {
    throw new UsageError(USAGE);
  }

  if (values.types && !values.labels) {
    throw new UsageError('--types needs --labels, which holds the right type per note.');
  }

  // These only change what the model is asked, which --from does not do.
  if (values.from && (values.save || values.types || values.choose || values.criteria || values['max-chars'])) {
    throw new UsageError('--from scores saved answers: it cannot go with --save, --types, --choose, --criteria or --max-chars.');
  }

  const thresholds = values.thresholds
    ? values.thresholds.split(',').map((t) => parseProbability('--thresholds', t))
    : [parseProbability('--threshold', values.threshold)];
  const maxTags = parseWhole('--max-tags', values['max-tags'], 1);
  const minTags = parseWhole('--min-tags', values['min-tags'], 0);
  const maxChars = values['max-chars'] === undefined ? undefined : parseWhole('--max-chars', values['max-chars'], 1);
  const timeoutMs = parseWhole('--timeout', values.timeout, 1) * 1000;

  const tags = await loadTags(values.tags);
  const tagCount = Object.keys(tags).length;

  if (values.choose && (tagCount < 2 || tagCount > 26)) {
    throw new UsageError(`--choose needs 2 to 26 tags, got ${tagCount}.`);
  }

  const types = values.types ? await loadTags(values.types) : undefined;
  const labels: Labels | undefined = values.labels ? JSON.parse(await readFile(values.labels, 'utf8')) : undefined;
  const notes = await loadNotes(folder, tags, labels);
  const unlabelled = notes.filter((n) => n.expected.length === 0).length;

  const cut = maxChars ? `, text cut to ${maxChars} chars` : '';
  console.log(`${notes.length} notes, ${tagCount} tags, ${minTags}-${maxTags} tags per note${cut}`);

  if (unlabelled > 0) {
    console.log(`Warning: ${unlabelled} notes have no expected tag from the tags file, so every tag they get counts as wrong.`);
  }

  console.log();

  function report(model: string, records: NoteRecord[]): void {
    const result = scoreRecords(records, notes, tags, { thresholds, maxTags, minTags });
    const n = Math.max(result.scored, 1);

    console.log(`${model}: ${result.scored} notes, mean ${Math.round(result.meanMs)} ms/note`);
    console.log(`  right tag first     ${tally(result.top1)}`);
    console.log(`  right tag in top 3  ${tally(result.top3)}`);
    console.log(`  top tag right when p >= ${SURE}: ${tally(result.sure)}, below: ${tally(result.unsure)}`);

    if (result.category.total > 0) {
      console.log(`  one choice question ${tally(result.category)}, mean ${Math.round(result.meanCategoryMs)} ms/note`);
    }

    for (const score of result.byThreshold) {
      const perNote = (score.applied / n).toFixed(1);
      console.log(`  t=${score.threshold}  ${scoreLine(score.total)}  ${perNote} tags/note, none passed on ${score.nonePassed}`);
    }

    if (result.type.total > 0) {
      console.log(`  type ${tally(result.type)}`);

      for (const [expected, row] of Object.entries(result.confusion)) {
        const predicted = Object.entries(row)
          .map(([name, count]) => `${name} ${count}`)
          .join(', ');

        console.log(`    ${expected.padEnd(17)} -> ${predicted}`);
      }
    }

    if (values['per-tag']) {
      for (const score of result.byThreshold) {
        console.log(`  per tag at t=${score.threshold}:`);

        for (const [t, c] of Object.entries(score.perTag)) {
          console.log(`    ${t.padEnd(22)} ${scoreLine(c)}`);
        }
      }
    }

    console.log();
  }

  if (values.from) {
    const saved = parseRecords(await readFile(values.from, 'utf8'));
    const models = values.model ?? [...new Set(saved.map((r) => r.model))];

    for (const model of models) {
      report(model, saved.filter((r) => r.model === model));
    }

    return 0;
  }

  // 'wx' fails when the file exists, so two runs never end up in one file.
  const save = values.save;

  if (save) {
    await writeFile(save, '', { flag: 'wx' });
  }

  const host = ollamaHost();
  let failures = 0;

  for (const model of new Set(values.model ?? [DEFAULT_MODEL])) {
    const tagger = new DecisionTagger({ model, host, maxTags, minTags, maxChars, criteria: values.criteria, timeoutMs, keepAlive: '10m' });

    try {
      const records = await askNotes(tagger, notes, tags, {
        types,
        category: values.choose,
        onRecord: save ? (record) => appendFile(save, JSON.stringify(record) + '\n') : undefined,
        onError: (note, error) => {
          failures++;
          console.error(`${model}: skipped ${note.file}: ${describeError(error, model, host)}`);
        },
      });

      report(model, records);
    } catch (error) {
      failures++;
      console.error(`${model}: ${describeError(error, model, host)}\n`);
    }
  }

  return failures > 0 ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  },
);
