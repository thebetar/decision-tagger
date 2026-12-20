#!/usr/bin/env node
// node src/cli.ts --tags tags.json [options] [file]   (no file: read stdin)

import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { text as readStream } from 'node:stream/consumers';
import { DecisionTagger, DEFAULT_MAX_TAGS, DEFAULT_MIN_TAGS, DEFAULT_MODEL, DEFAULT_THRESHOLD, describeError, loadTags, ollamaHost, type Tags } from './tagger.ts';

const HELP = `Tags text with a local decision model in Ollama.

Usage:
  node src/cli.ts --tags <tags.json> [options] [file]
  node src/cli.ts --tag dns --tag "homelab=self-hosted servers at home" [file]
  cat note.md | node src/cli.ts --tags <tags.json>

Options:
  -t, --tags <file>       JSON file of "tag": "description" pairs
      --tag <name[=desc]> Add one tag; repeat it. Works with or without --tags
  -m, --model <name>      Decision model (default: ${DEFAULT_MODEL})
      --threshold <p>     Minimum probability to apply a tag (default: ${DEFAULT_THRESHOLD})
      --max-tags <n>      Apply at most n tags, the most likely ones (default: ${DEFAULT_MAX_TAGS})
      --min-tags <n>      Apply at least n tags, even below the threshold (default: ${DEFAULT_MIN_TAGS})
      --max-chars <n>     Cut the text to n characters first (e.g. 1000 for nemotron)
  -a, --all               Show every tag, not only the applied ones
      --json              Print JSON
  -h, --help              Show this help

Environment:
  OLLAMA_HOST             Where Ollama runs (default: http://127.0.0.1:11434)`;

// Prints a usage mistake and returns exit code 2.
function usageError(message: string): number {
  console.error(message);

  return 2;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: {
      tags: { type: 'string', short: 't' },
      tag: { type: 'string', multiple: true, default: [] },
      model: { type: 'string', short: 'm', default: DEFAULT_MODEL },
      threshold: { type: 'string', default: String(DEFAULT_THRESHOLD) },
      'max-tags': { type: 'string', default: String(DEFAULT_MAX_TAGS) },
      'min-tags': { type: 'string', default: String(DEFAULT_MIN_TAGS) },
      'max-chars': { type: 'string' },
      all: { type: 'boolean', short: 'a', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    console.log(HELP);

    return 0;
  }

  // Check the options.
  if (!values.tags && values.tag.length === 0) {
    return usageError('Give --tags <file> or at least one --tag.\n\n' + HELP);
  }

  const threshold = Number(values.threshold);

  if (!(threshold >= 0 && threshold <= 1)) {
    return usageError('--threshold must be between 0 and 1.');
  }

  const maxTags = Number(values['max-tags']);

  if (!(Number.isInteger(maxTags) && maxTags > 0)) {
    return usageError('--max-tags must be a positive whole number.');
  }

  const minTags = Number(values['min-tags']);

  if (!(Number.isInteger(minTags) && minTags >= 0)) {
    return usageError('--min-tags must be 0 or a positive whole number.');
  }

  const maxChars = values['max-chars'] === undefined ? undefined : Number(values['max-chars']);

  if (maxChars !== undefined && !(Number.isInteger(maxChars) && maxChars > 0)) {
    return usageError('--max-chars must be a positive whole number.');
  }

  if (positionals.length > 1) {
    return usageError('Give at most one file.');
  }

  if (positionals.length === 0 && process.stdin.isTTY) {
    return usageError('Give a file, or pipe text into stdin.\n\n' + HELP);
  }

  // Collect the tags: first the file, then every --tag.
  const tags: Tags = values.tags ? await loadTags(values.tags) : {};

  for (const arg of values.tag) {
    const [name = '', ...description] = arg.split('=');

    if (!name.trim()) {
      return usageError(`Bad --tag "${arg}": the name is empty.`);
    }

    tags[name.trim()] = description.length > 0 ? description.join('=').trim() : null;
  }

  // Read the text.
  const file = positionals[0];
  const input = file ? await readFile(file, 'utf8') : await readStream(process.stdin);

  if (!input.trim()) {
    return usageError('The text is empty.');
  }

  // Ask the model.
  const host = ollamaHost();
  const tagger = new DecisionTagger({ model: values.model, host, threshold, maxTags, minTags, maxChars, keepAlive: '10m' });
  let results;

  try {
    results = await tagger.tag(input, tags);
  } catch (error) {
    console.error(describeError(error, values.model, host));

    return 1;
  }

  // Print.
  const shown = values.all ? results : results.filter((r) => r.applied);

  if (values.json) {
    console.log(JSON.stringify(shown, null, 2));
  } else if (shown.length === 0) {
    console.log(`No tag reached the threshold of ${threshold}. Use --all to see every probability.`);
  } else {
    for (const r of shown) {
      const mark = r.applied ? '✓' : ' ';
      console.log(`${mark} ${r.probability.toFixed(3)}  ${r.tag}`);
    }
  }

  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
