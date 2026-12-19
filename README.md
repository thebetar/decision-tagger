# decision-tagger

Tag text (a note, a summary, a transcript) with tags from a list, using a local
**decision model** in [Ollama](https://ollama.com). The model generates no text.
It answers one yes/no question per tag with a probability, so tagging is fast
and gives the same result every time. Works as a CLI and as a TypeScript library.

![How it works: text, one yes/no question per tag, the decision model, p(yes) per tag, tags above the threshold](docs/how-it-works.svg)

## Quick start

Needs Node.js 23.6+ (it runs the `.ts` files directly, no build step) and Ollama.

```sh
ollama pull tev1:0.8b               # default model: small, fast, 8K context
ollama pull nemotron-3.5-decision   # optional, 8B: more careful, much slower
npm install
node src/cli.ts --tags examples/tags.json examples/notes/pihole.md
```

Set `OLLAMA_HOST` if Ollama does not run on `http://127.0.0.1:11434`.

## CLI

```sh
# tags from a file: { "tag": "description" }, null = use the name
node src/cli.ts --tags examples/tags.json note.md

# or tags given at runtime, with or without a file
node src/cli.ts --tag network --tag "selfhosting=running your own services at home" note.md

# text from stdin, every probability, JSON output
cat summary.txt | node src/cli.ts --tags examples/tags.json --all --json
```

| Option | Default | |
| --- | --- | --- |
| `-t, --tags <file>` | | JSON tags file |
| `--tag <name[=description]>` | | add a tag; repeat it |
| `-m, --model <name>` | `tev1:0.8b` | decision model |
| `--threshold <p>` | `0.5` | minimum probability to apply a tag |
| `--max-tags <n>` | `3` | apply at most n tags, the most likely ones |
| `--max-chars <n>` | | cut the text first (for models with a short context) |
| `-a, --all` | | show every tag, not only the applied ones |
| `--json` | | print JSON |

The description is what the model judges ("Is this text about *description*?"),
so a clear description matters more than the tag name.

## Library

```ts
import { DecisionTagger, loadTags } from './src/tagger.ts';

const tagger = new DecisionTagger({ model: 'tev1:0.8b', threshold: 0.8 });

// a list built at runtime (from a database, from steno-bot, ...)
const tags = await tagger.tag(text, ['network', 'ai']);

// or a tags file, with descriptions
const fromFile = await tagger.tag(text, await loadTags('examples/tags.json'));

// [{ tag: 'network', probability: 0.93, applied: true }, ...] highest first

// exactly one of several options: one choice question
const type = await tagger.choose(text, { explainer: 'explains how something works', story: null });
// { choice: 'explainer', probabilities: { explainer: 0.83, story: 0.17 } }
```

Constructor options: `model` (default `tev1:0.8b`), `host`, `threshold` (default 0.5),
`maxTags` (default 3: of the tags at or above the threshold, only the 3 most likely
are applied) and `maxChars`. `tag()` takes a `string[]` or a `{ name: description | null }` map and
returns every tag with its probability (multi-label: one yes/no question per tag;
over 64 tags are split into several requests). `choose()` takes 2–26 options.

## Eval

`src/eval.ts` compares a model's tags with tags you already gave your notes and
prints micro precision, recall and F1, and the mean time per note (after one
warm-up request). The answer key is the frontmatter `tags:` list of each `.md`
note, or a labels file (`--labels`). Only tags in the tags file count. `--types`
also asks a choice question per note (which post type is it?) and prints the
accuracy and a small confusion count. `--per-tag` adds scores per tag.

```sh
node src/eval.ts --tags examples/tags.json examples/notes

# my blog: export the site's JSX posts to .md notes (in the git-ignored data/)
node scripts/export-blogs.ts ../VonkProgrammingSolid/src/data data/blogs
node src/eval.ts --tags examples/blog-topics.json --types examples/blog-types.json \
  --labels data/blog-labels.json data/blogs --threshold 0.8
```

### Results on my blog

Run on 2026-12-19 on a laptop with a 6 GB RTX 4050 (nemotron does not fit fully in
GPU memory). At most 3 tags per post. Time per post covers every question for it.

**New tag set:** 30 posts, 8 topics ([blog-topics.json](examples/blog-topics.json),
multi-label) and 4 post types ([blog-types.json](examples/blog-types.json), one
choice question). Claude Haiku labelled the posts against the definitions in those
two files. "Draft" and "improved" are two versions of the tag descriptions.

| Model | Text | Descriptions | Threshold | Precision | Recall | F1 | Type | ms/post |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| tev1:0.8b | full post | draft | 0.5 | 41.8% | 82.5% | 55.5% | 73.3% | 418 |
| tev1:0.8b | full post | draft | 0.8 | 44.9% | 77.5% | 56.9% | 73.3% | 415 |
| tev1:0.8b | full post | improved | 0.5 | 48.5% | 80.0% | 60.4% | 66.7% | 429 |
| tev1:0.8b | full post | improved | 0.8 | 58.7% | 67.5% | **62.8%** | 66.7% | 436 |
| nemotron-3.5-decision | first 1000 chars | improved | 0.3 | 80.6% | 72.5% | 76.3% | 73.3% | 19728 |
| nemotron-3.5-decision | first 1000 chars | improved | 0.5 | 87.5% | 70.0% | **77.8%** | 73.3% | 19366 |
| nemotron-3.5-decision | first 1000 chars | improved | 0.8 | **90.0%** | 67.5% | 77.1% | 73.3% | 20255 |

**Old tag set:** all 39 posts with the 9 tags the site used
([blog-tags.json](examples/blog-tags.json)); no type question.

| Model | Text | Threshold | Precision | Recall | F1 | ms/post |
| --- | --- | --- | --- | --- | --- | --- |
| tev1:0.8b | full post | 0.5 | 62.4% | 74.7% | **68.0%** | 280 |
| tev1:0.8b | full post | 0.8 | 65.3% | 68.1% | 66.7% | 355 |
| nemotron-3.5-decision | first 1200 chars | 0.5 | 79.4% | 54.9% | 64.9% | 12312 |
| nemotron-3.5-decision | first 1200 chars | 0.8 | 86.7% | 42.9% | 57.4% | 19749 |

- **Why tev1 is the default:** nemotron is more accurate (F1 76–78% against 63%), but on
  this laptop it takes about 20 s per post against 0.4 s (about 45× slower), and it only
  sees the first ~1000 characters. tev1 tags whole posts in under half a second. Use
  nemotron with `--max-chars 1000` when accuracy matters more than time.
- **Better descriptions help:** tev1's F1 rose 5–6 points (55.5 → 60.4, 56.9 → 62.8),
  mostly because it applied fewer wrong tags. Its type accuracy dropped (73% → 67%): it
  now calls more project posts an opinion or an explainer.
- **Max 3 tags helps the small model:** on the old tag set, tev1 at 0.5 went from 60.2%
  F1 without a limit (an earlier run) to 68.0% with it.
- **Threshold:** tev1 says yes too easily and does better at 0.8. nemotron hardly changes
  between 0.3 and 0.8. The old and new tag sets use different posts and answer keys
  (29 of the 39 old labels are the easy `development`), so compare within a table.

## Models and limits

- **tev1:0.8b** (the default) has an 8K context and handles whole blog posts.
- **nemotron-3.5-decision** (8B) needs Ollama 0.40.23 or later. In Ollama it rejects
  a question longer than about 512 tokens (the text plus the question), even though
  its model page lists 128K context, and a larger `num_ctx` does not help. Use
  `--max-chars 1000` with it (long tag descriptions take part of the budget).
- **Probabilities only compare the options you gave.** p(yes) says how the model
  leans between yes and no for that question. It is not a calibrated confidence,
  and different models are not on the same scale, so tune the threshold per model.

## Tests

```sh
npm test            # no Ollama needed: mock notes and canned responses in test/fixtures
npm run typecheck
```

MIT license.
