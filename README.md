# decision-tagger

Tag text (a note, a summary, a transcript) with tags from a list, using a local
**decision model** in [Ollama](https://ollama.com). The model generates no text.
It answers one yes/no question per tag with a probability, so tagging is fast
and gives the same result every time. Works as a CLI and as a TypeScript library.

![How it works: text → one yes/no question per tag → decision model → p(yes) per tag → tags at or above the threshold, max 3, at least 1](docs/how-it-works.svg)

## Quick start

Needs Node.js 23.6+ (it runs the `.ts` files directly, no build step) and Ollama.

```sh
ollama pull tev1:4b                 # default model, 4.6 GB, handles whole posts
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
| `-m, --model <name>` | `tev1:4b` | decision model |
| `--threshold <p>` | `0.8` | minimum probability to apply a tag |
| `--max-tags <n>` | `3` | apply at most n tags, the most likely ones |
| `--min-tags <n>` | `1` | apply at least n tags, even below the threshold |
| `--max-chars <n>` | | cut the text first (for models with a short context) |
| `-a, --all` | | show every tag, not only the applied ones |
| `--json` | | print JSON |

The description is what the model judges ("Is this text about *description*?"),
so a clear description matters more than the tag name.

## Library

```ts
import { DecisionTagger, loadTags } from './src/tagger.ts';

const tagger = new DecisionTagger(); // tev1:4b, threshold 0.8

// a list built at runtime (from a database, from steno-bot, ...)
const tags = await tagger.tag(text, ['network', 'ai']);

// or a tags file, with descriptions
const fromFile = await tagger.tag(text, await loadTags('examples/tags.json'));

// [{ tag: 'network', probability: 0.93, applied: true }, ...] highest first

// exactly one of several options: one choice question
const type = await tagger.choose(text, { explainer: 'explains how something works', story: null });
// { choice: 'explainer', probabilities: { explainer: 0.83, story: 0.17 } }
```

Constructor options: `model` (default `tev1:4b`), `host`, `threshold` (default 0.8),
`maxTags` (default 3: of the tags at or above the threshold, only the 3 most likely
are applied), `minTags` (default 1: if no tag passes, the most likely one is applied
anyway), `maxChars` and `keepAlive` (how long Ollama keeps the model loaded, e.g. `'10m'`;
the CLI and eval use 10 minutes). `tag()` takes a `string[]` or a `{ name: description | null }` map and
returns every tag with its probability (multi-label: one yes/no question per tag;
over 64 tags are split into several requests). `choose()` takes 2–26 options.

## Eval

`src/eval.ts` compares a model's tags with tags you already gave your notes and
prints micro precision, recall and F1, and the mean time per note (after one
warm-up request). The answer key is the frontmatter `tags:` list of each `.md`
note, or a labels file (`--labels`). Only tags in the tags file count. `--types`
also asks a choice question per note (which post type is it?) and prints the
accuracy and a small confusion count. `--thresholds 0.3,0.5,0.8` scores several
thresholds from one run (the model is asked once per note). `--per-tag` adds scores
per tag.

```sh
node src/eval.ts --tags examples/tags.json examples/notes

# my blog: export the site's JSX posts to .md notes (in the git-ignored data/)
node scripts/export-blogs.ts ../VonkProgrammingSolid/src/data data/blogs
node src/eval.ts --tags examples/blog-topics.json --types examples/blog-types.json \
  --labels data/blog-labels.json data/blogs --thresholds 0.3,0.5,0.8
```

### Results on my blog

All 39 posts, run on 2026-12-20 on a laptop with a 6 GB RTX 4050, one model at a time.
8 topics ([blog-topics.json](examples/blog-topics.json), multi-label, 1–3 tags per
post) and 4 post types ([blog-types.json](examples/blog-types.json), one choice
question). Claude Haiku labelled the posts against the definitions in those files.
Each model is asked once per post; the thresholds are scored from that one run, so
type accuracy and time per post (all questions for one post) are per model.

| Model | Size | Text | Threshold | Precision | Recall | F1 | Type | ms/post |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| tev1:0.8b | 0.8 GB | full post | 0.3 | 45.7% | 88.9% | 60.4% | 69.2% | 453 |
| | | | 0.5 | 50.6% | 79.6% | 61.9% | | |
| | | | 0.8 | 60.0% | 66.7% | 63.2% | | |
| **tev1:4b** | 4.6 GB | full post | 0.3 | 67.1% | 87.0% | 75.8% | **82.1%** | 3587 |
| | | | 0.5 | 78.0% | 85.2% | 81.4% | | |
| | | | **0.8** | **95.3%** | 75.9% | **84.5%** | | |
| nemotron-3.5-decision | 8.9 GB | first 1000 chars | 0.3 | 83.7% | 75.9% | 79.6% | 76.9% | 15473 |
| | | | 0.5 | 89.1% | 75.9% | 82.0% | | |
| | | | 0.8 | 90.9% | 74.1% | 81.6% | | |

**Min-tags effect** (each model at its best threshold, `--min-tags 0` → default 1):
tev1:4b 72.1% → 84.5% F1, nemotron 75.3% → 82.0%, tev1:0.8b 64.8% → 63.2%. The big
models are careful and sometimes apply no tag at all; forcing their top tag fixes that.

- **tev1:4b is the default:** it has the best F1 (84.5%) and type accuracy (82%), reads
  whole posts, fits in the GPU, and is about 4× faster than nemotron (3.6 s against
  15.5 s per post). tev1:0.8b is 8× faster still, for when speed matters most.
- **Threshold:** tev1 models say yes too easily, so they do best at 0.8 (tev1:4b then has
  95% precision). nemotron hardly changes between 0.3 and 0.8.
- **Post types** are harder than topics: every model mixes up project, opinion and story.
- **Earlier runs** (not repeated here): on the site's original 9 tags, the best F1 was
  68%, as vague tags like `guide` and `education` were applied to almost every post.
  Rewriting the tag descriptions to be concrete, with "not ..." exclusions, raised
  tev1:0.8b's F1 by 5–6 points.

## Models and limits

- **tev1:4b** (the default, 4.6 GB) fits fully in a 6 GB GPU and handles whole posts
  (the longest one is 13.6K characters).
- **tev1:0.8b** (0.8 GB) is about 8× faster and less accurate; it handles whole posts too.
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
