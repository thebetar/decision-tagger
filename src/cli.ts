#!/usr/bin/env node
// node src/cli.ts --tags tags.json [options] [file]   (no file: read stdin)

import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { text as readStream } from 'node:stream/consumers';
import { DEFAULT_MODEL, DEFAULT_THRESHOLD, describeError, loadTags, ollamaHost, tag } from './tagger.ts';

const HELP = `Tags text with a local decision model in Ollama.

Usage:
  node src/cli.ts --tags <tags.json> [options] [file]
  cat note.md | node src/cli.ts --tags <tags.json>

Options:
  -t, --tags <file>       JSON file of "tag": "description" pairs (required)
  -m, --model <name>      Decision model (default: ${DEFAULT_MODEL})
      --threshold <p>     Minimum probability to apply a tag (default: ${DEFAULT_THRESHOLD})
  -a, --all               Show every tag, not only the applied ones
      --json              Print JSON
  -h, --help              Show this help

Environment:
  OLLAMA_HOST             Where Ollama runs (default: http://127.0.0.1:11434)`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: {
      tags: { type: 'string', short: 't' },
      model: { type: 'string', short: 'm', default: DEFAULT_MODEL },
      threshold: { type: 'string', default: String(DEFAULT_THRESHOLD) },
      all: { type: 'boolean', short: 'a', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });
  if (values.help) return console.log(HELP), 0;
  if (!values.tags) return console.error('Missing --tags <file>.\n\n' + HELP), 2;
  const threshold = Number(values.threshold);
  if (!(threshold >= 0 && threshold <= 1)) return console.error('--threshold must be between 0 and 1.'), 2;
  if (positionals.length > 1) return console.error('Give at most one file.'), 2;
  if (positionals.length === 0 && process.stdin.isTTY) return console.error('Give a file, or pipe text into stdin.\n\n' + HELP), 2;

  const tags = await loadTags(values.tags);
  const input = positionals[0] ? await readFile(positionals[0], 'utf8') : await readStream(process.stdin);
  if (!input.trim()) return console.error('The text is empty.'), 2;

  const host = ollamaHost();
  let results;
  try {
    results = await tag(input, tags, { model: values.model, threshold, host });
  } catch (error) {
    console.error(describeError(error, values.model, host));
    return 1;
  }

  const shown = values.all ? results : results.filter((r) => r.applied);
  if (values.json) {
    console.log(JSON.stringify(shown, null, 2));
  } else if (shown.length === 0) {
    console.log(`No tag reached the threshold of ${threshold}. Use --all to see every probability.`);
  } else {
    for (const r of shown) console.log(`${r.applied ? '✓' : ' '} ${r.probability.toFixed(3)}  ${r.tag}`);
  }
  return 0;
}

main().then(
  (code) => (process.exitCode = code),
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
