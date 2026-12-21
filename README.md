# decision-tagger

Give it a tags file and a text file, and it tells you which tags fit. Made for
tagging notes, summaries and transcripts with your own list of tags, on your own
machine.

It uses a local **decision model** in [Ollama](https://ollama.com). The model
generates no text: it answers one yes/no question per tag with a probability, so
tagging is fast and never invents a tag. Works as a CLI and as a TypeScript library.

![How it works: text → one yes/no question per tag → decision model → p(yes) per tag → tags at or above the threshold, max 3, at least 1](docs/how-it-works.svg)

## Quick start

Needs Node.js 23.6+ (it runs the `.ts` files directly, no build step) and Ollama.

```sh
ollama pull tev1:4b    # default model, 4.6 GB
npm install
```

**1. The tags file:** a JSON object with your tags and what each one means.

```json
{
  "network": "computer networking, such as routers, DNS, Wi-Fi, VPNs or firewall rules; not server hosting",
  "selfhosting": "running your own services on your own hardware or home server instead of a commercial cloud",
  "databases": "databases and data storage, such as SQL queries, schemas, PostgreSQL or backups",
  "ai": null
}
```

- **The key** is the tag you get back. Any name works, also `network/dns`.
- **The value** is what the model judges: "Is this text about *description*?" Say
  what the tag covers, give a few examples, and say what it is *not* when two tags
  are close.
- **`null`** means the name says enough.

[examples/tags.json](examples/tags.json) is a full example with 13 tags.

**2. The text file:** any text or Markdown file, such as [pihole.md](examples/notes/pihole.md).

**3. Run it:**

```sh
node src/cli.ts --tags examples/tags.json examples/notes/pihole.md
```

```
✓ 0.917  network
✓ 0.913  selfhosting
✓ 0.867  hardware
```

## CLI

```sh
# tags given at runtime, with or without a tags file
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

Set `OLLAMA_HOST` if Ollama does not run on `http://127.0.0.1:11434`.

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
the CLI uses 10 minutes). `tag()` takes a `string[]` or a `{ name: description | null }` map and
returns every tag with its probability (multi-label: one yes/no question per tag;
over 64 tags are split into several requests). `choose()` takes 2–26 options.

## Results

Tested on 39 longer texts (articles) with 8 topic tags, at most 3 tags per text, each
model at its best threshold, on a laptop with a 6 GB RTX 4050. Claude Haiku made the
answer key.

| Model | Size | Text | Threshold | Precision | Recall | F1 | Time per text |
| --- | --- | --- | --- | --- | --- | --- | --- |
| tev1:0.8b | 0.8 GB | full | 0.8 | 60.0% | 66.7% | 63.2% | 0.5 s |
| **tev1:4b** | 4.6 GB | full | 0.8 | **95.3%** | 75.9% | **84.5%** | 3.6 s |
| nemotron-3.5-decision | 8.9 GB | first 1000 chars | 0.5 | 89.1% | 75.9% | 82.0% | 15.5 s |

**tev1:4b is the default:** it scores best, reads the whole text, and is about 4× faster
than nemotron. The time covers all questions for one text, including one extra
question about the type of text.

## Models and limits

- **tev1:4b** (the default, 4.6 GB) fits fully in a 6 GB GPU and handles whole notes
  (tested up to 13.6K characters).
- **tev1:0.8b** (0.8 GB) is about 8× faster and less accurate; it handles whole notes too.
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
