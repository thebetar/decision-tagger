# decision-tagger

Tag text (a note, a summary, a transcript) with tags from a list, using a local
**decision model** in [Ollama](https://ollama.com). The model generates no text.
It answers one yes/no question per tag with a probability, so tagging is fast
and gives the same result every time. Works as a CLI and as a TypeScript library.

![How it works: text, one yes/no question per tag, the decision model, p(yes) per tag, tags above the threshold](docs/how-it-works.svg)

## Quick start

Needs Node.js 23.6+ (it runs the `.ts` files directly, no build step) and Ollama.

```sh
ollama pull nemotron-3.5-decision   # default model, 8B
ollama pull laya                    # small and fast, English only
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
| `-m, --model <name>` | `nemotron-3.5-decision` | decision model |
| `--threshold <p>` | `0.5` | minimum probability to apply a tag |
| `--max-chars <n>` | | cut the text first (for small-context models) |
| `-a, --all` | | show every tag, not only the applied ones |
| `--json` | | print JSON |

The description is what the model judges ("Is this text about *description*?"),
so a clear description matters more than the tag name.

## Library

```ts
import { DecisionTagger, loadTags } from './src/tagger.ts';

const tagger = new DecisionTagger({ model: 'nemotron-3.5-decision' });

// a list built at runtime (from a database, from steno-bot, ...)
const tags = await tagger.tag(text, ['network', 'ai']);

// or a tags file, with descriptions
const fromFile = await tagger.tag(text, await loadTags('examples/tags.json'));

// [{ tag: 'network', probability: 0.93, applied: true }, ...] highest first
```

Constructor options: `model`, `host`, `threshold` (default 0.5) and `maxChars`.
`tag()` takes a `string[]` or a `{ name: description | null }` map and returns
every tag with its probability. Over 64 tags are split into several requests.

## Eval

`src/eval.ts` compares models against tags you already gave your notes. It reads
the `.md` files in a folder, uses their frontmatter `tags:` list as the answer key
(only tags in the tags file count), and prints micro precision, recall and F1, and
the mean time per note (after one warm-up request). `--per-tag` adds one line per tag.

```sh
node src/eval.ts --tags examples/tags.json examples/notes --model laya --model tev1:0.8b
```

My own blog is a real test set: 39 posts, each with 1–3 of 9 site tags
([examples/blog-tags.json](examples/blog-tags.json)). `scripts/export-blogs.ts` turns
the site's JSX blog data into `.md` notes (written to the git-ignored `data/`):

```sh
node scripts/export-blogs.ts ../VonkProgrammingSolid/src/data data/blogs
node src/eval.ts --tags examples/blog-tags.json data/blogs --model nemotron-3.5-decision --model tev1:0.8b --model laya --max-chars 1200 --per-tag
```

Results on the 39 blog posts (9 tags, run on 2026-12-19). Every model got the same
input: the first 1200 characters of each post (see the limits below). Time per post
is on a laptop with a 6 GB RTX 4050, where nemotron does not fit fully in GPU memory.

| Model | Threshold | Precision | Recall | F1 | ms/post |
| --- | --- | --- | --- | --- | --- |
| nemotron-3.5-decision (8B) | 0.5 | **78.1%** | 54.9% | 64.5% | 7062 |
| nemotron-3.5-decision (8B) | 0.8 | **84.8%** | 42.9% | 56.9% | 6899 |
| tev1:0.8b | 0.5 | 52.3% | 74.7% | 61.5% | 409 |
| tev1:0.8b | 0.8 | 70.0% | 61.5% | **65.5%** | 171 |
| laya (421M) | 0.5 | 41.7% | 69.2% | 52.1% | 313 |
| laya (421M) | 0.8 | 59.6% | 34.1% | 43.4% | 322 |

- **nemotron is careful:** when it applies a tag it is usually right (productivity,
  lifestyle, innovation: 100% precision), but it misses many tags. A threshold below
  0.5 is worth trying.
- **The small models say yes too easily:** tev1 needs threshold 0.8 to be good, laya
  applies `guide` and `education` to almost every post and never applies `lifestyle`.
- **Concrete tags work, vague ones do not:** `development` gets 80–91% F1 with every
  model; `guide`, `business` and `education` stay near 0–35% for all of them.

## Models and limits

- **About 512 tokens per question.** In Ollama, laya and nemotron both reject a
  question longer than about 512 tokens (the text plus the question together), even
  though nemotron's model page lists 128K context; a larger `num_ctx` does not help.
  Use `--max-chars 1200` (long tag descriptions take part of the budget).
- **laya** (421M) knows English only.
- **tev1:0.8b** is small too, with a longer context.
- **nemotron-3.5-decision** (8B) needs Ollama 0.40.23 or later.
- **Probabilities only compare the options you gave.** p(yes) says how the model
  leans between yes and no for that question. It is not a calibrated confidence,
  and different models are not on the same scale, so tune the threshold per model.

## Tests

```sh
npm test            # no Ollama needed: mock notes and canned responses in test/fixtures
npm run typecheck
```

MIT license.
