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
YAML frontmatter at the top is not sent to the model, so tags that a note already has
do not give the answer away.

**3. Run it:**

```sh
node src/cli.ts --tags examples/tags.json examples/notes/pihole.md
```

Every applied tag is printed with its probability. `✓` means it reached the threshold, `~`
that it did not and is only there because of `--min-tags`:

```
✓ 0.917  network
✓ 0.913  selfhosting
```

(Example numbers, to show the format.)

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
| `--criteria` | | experimental: send the "; not ..." part of a description as the meaning of "no" |
| `--timeout <s>` | `120` | give up on a request after s seconds |
| `-a, --all` | | show every tag, not only the applied ones |
| `--json` | | print JSON |

Set `OLLAMA_HOST` if Ollama does not run on `http://127.0.0.1:11434`.

## Library

```sh
npm install github:thebetar/decision-tagger
```

```ts
import { DecisionTagger, loadTags } from 'decision-tagger';

const tagger = new DecisionTagger(); // tev1:4b, threshold 0.8

// a list built at runtime (from a database, from steno-bot, ...)
const tags = await tagger.tag(text, ['network', 'ai']);

// or a tags file, with descriptions
const fromFile = await tagger.tag(text, await loadTags('examples/tags.json'));

// [{ tag: 'network', probability: 0.93, applied: true, forced: false }, ...] highest first

// exactly one of several options: one choice question
const type = await tagger.choose(text, { explainer: 'explains how something works', story: null });
// { choice: 'explainer', probabilities: { explainer: 0.83, story: 0.17 } }
```

Constructor options: `model` (default `tev1:4b`), `host`, `threshold` (default 0.8),
`maxTags` (default 3: of the tags at or above the threshold, only the 3 most likely
are applied), `minTags` (default 1: if no tag passes, the most likely one is applied
anyway, with `forced: true`), `maxChars`, `criteria`, `timeoutMs` (default 2 minutes) and `keepAlive` (how long Ollama keeps the model loaded, e.g. `'10m'`;
the CLI uses 10 minutes). `tag()` sends the text as it is: use the CLI, or strip
frontmatter yourself. It takes a `string[]` or a `{ name: description | null }` map and
returns every tag with its probability (multi-label: one yes/no question per tag;
over 64 tags are split into several requests). `choose()` takes 2–26 options.

## Results

Tested on 130 of my own notes with 13 categories (`infrastructure`, `frontend`, `ai`,
`business`, `life`, ...). Claude Haiku read every note and picked the best category as
the answer key, without seeing the models' answers. The test is how often a model picks
the same one. Run on a laptop with a 6 GB RTX 4050.

| Model | Size | Text used | Right category first | In the top 3 | Time per note |
| --- | --- | --- | --- | --- | --- |
| tev1:0.8b | 0.8 GB | full note | 78% | 98% | 0.3 s |
| **tev1:4b** (default) | 4.6 GB | full note | 80% | 96% | 1.8 s |
| nemotron-3.5-decision | 8.9 GB | first 1000 chars or less | **84%** | **98%** | 9.7 s |

- **The models are close.** Nemotron is first by 5 notes out of 130, which can be chance,
  and takes about 5× longer than tev1:4b.
- **tev1:0.8b is surprisingly good** at putting the right category first, but it applies
  more wrong tags next to it (see the thresholds below).
- **tev1:4b stays the default:** it is fast, reads the whole note, and did best on longer
  texts: on 39 articles with 8 topics, F1 was 84.5%, against 82.0% for nemotron and
  63.2% for tev1:0.8b.
- **The answer key matters.** An earlier key, made by a script from existing tags, had
  wrong answers in it and made every model look 12 to 16 points worse.

### Threshold and confidence

A tag is applied when its p(yes) is at or above the threshold. This is the same run,
scored at four thresholds (max 3 tags, at least 1). *Precision* is how many applied
tags were right, *recall* how many notes got their right category. Each note has only
one right category, so every extra tag counts as wrong, even a reasonable one.

| Model | Threshold | Precision | Recall | F1 | Tags per note | Notes where no tag passed |
| --- | --- | --- | --- | --- | --- | --- |
| tev1:0.8b | 0.3 | 44% | 93% | 60% | 2.1 | 4 |
| | 0.5 | 53% | 89% | 67% | 1.7 | 13 |
| | 0.8 | 66% | 80% | 72% | 1.2 | 34 |
| | 0.95 | 75% | 78% | 76% | 1.0 | 58 |
| tev1:4b | 0.3 | 50% | 92% | 64% | 1.8 | 5 |
| | 0.5 | 58% | 90% | 70% | 1.6 | 9 |
| | 0.8 | 69% | 84% | 75% | 1.2 | 30 |
| | 0.95 | 79% | 81% | 80% | 1.0 | 60 |
| nemotron-3.5-decision | 0.3 | 70% | 89% | 78% | 1.3 | 17 |
| | 0.5 | 75% | 89% | 81% | 1.2 | 23 |
| | 0.8 | 78% | 87% | 82% | 1.1 | 37 |
| | 0.95 | 81% | 85% | 83% | 1.1 | 54 |

- **A higher threshold gives fewer but better tags.** For tev1:4b, going from 0.3 to 0.95
  lifts precision from 50% to 79% and lowers recall from 92% to 81%.
- **Only the top tag does at least as well here.** With `--max-tags 1 --min-tags 1` every
  note gets one tag, so F1 equals "right category first": 78%, 80% and 84%. That beats 0.8
  for every model. This key has one category per note, so it cannot show whether a second
  or third tag is useful.
- **Nemotron is pickier.** At 0.3 it applies 1.3 tags per note, where the tev1 models
  apply about 2, and its F1 changes much less with the threshold.
- **At a high threshold often nothing passes.** The top tag is then applied anyway
  (`--min-tags 1`), so the note is never left without a tag.

How often the top tag is right, by how sure the model is:

| Model | p(yes) 0.95 or higher | p(yes) below 0.95 |
| --- | --- | --- |
| tev1:0.8b | 89% of 72 notes | 64% of 58 notes |
| tev1:4b | 93% of 70 notes | 65% of 60 notes |
| nemotron-3.5-decision | 93% of 76 notes | 70% of 54 notes |

So a high probability is a good sign: at 0.95 or higher the top tag is right in about
9 of 10 notes. Below that it is worth a second look.

**Which one to pick:** 0.8 (the default) is a good middle. Use 0.3–0.5 when you want
suggestions to choose from. When nobody checks the tags, use 0.95 with `--min-tags 0`:
tev1:4b is then right 90% of the time, but leaves 60 of the 130 notes without a tag.

### How it was tested

1. **Sample:** 130 random notes of 300 to 12,000 characters, spread over all 13 categories.
2. **First answer key:** categories that a script had derived from each note's existing
   tags. Both bigger models disagreed with it on 34 notes, and gave the same other answer
   on 30 of those, so the key itself looked wrong.
3. **Second answer key:** 13 Claude Haiku subagents read 10 notes each, without seeing the
   old category or the models' answers. They picked another category for 41 of the 130
   notes; for 21 of those, the old one was still their second choice.
4. **Scoring:** each model ran once per note and every probability was saved, so the new
   key and all thresholds were scored without running the models again.

| Model | Right category first, first key | Second key |
| --- | --- | --- |
| tev1:0.8b | 62% | 78% |
| tev1:4b | 66% | 80% |
| nemotron-3.5-decision | 72% | 84% |

### Run it on your own notes

```sh
# one run per model: every answer is saved, note by note
node src/eval.ts --tags tags.json notes/ --choose --save run.jsonl

# score the same answers again, at other thresholds or with another --labels file
node src/eval.ts --tags tags.json notes/ --from run.jsonl --thresholds 0.3,0.5,0.8,0.95
```

The answer key is the `tags:` in each note's frontmatter, or a `--labels` file. The output
has every number in the tables above. `--choose` also asks for the best tag as one choice
question, to compare with the yes/no questions. `--criteria` tests the other way of asking.

**Good to know:**

- Nemotron got at most 1000 characters per note (less for 8 notes that did not fit) and
  4 tags per request, because of the limits below. The tev1 models got the full note and
  all 13 tags at once.
- The second key is Haiku's judgement, not a human's. Some notes fit two categories
  equally well, so 100% is not a realistic score.
- With 130 notes, a gap of a few points between two models can be chance.

## Models and limits

- **tev1:4b** (the default, 4.6 GB) fits almost fully in a 6 GB GPU and handles whole notes
  (tested up to 13.6K characters).
- **tev1:0.8b** (0.8 GB) is 6–8× faster and less accurate; it handles whole notes too.
- **nemotron-3.5-decision** (8B) needs Ollama 0.40.23 or later. In Ollama it rejects
  a question longer than about 512 tokens (the text plus the question), even though
  its model page lists 128K context, and a larger `num_ctx` does not help. Use
  `--max-chars 1000` with it, or less for notes full of code or symbols (they have
  more tokens per character). With many tags at once it can also fail with "Context
  size has been exceeded"; then ask fewer tags per call.
- **Probabilities only compare the options you gave.** p(yes) says how the model
  leans between yes and no for that question. It is not a calibrated confidence,
  and different models are not on the same scale, so tune the threshold per model.

## Tests

```sh
npm test            # no Ollama needed: mock notes and canned responses in test/fixtures
npm run typecheck
npm run build     # JavaScript in dist/, also done by npm install
```

MIT license.
