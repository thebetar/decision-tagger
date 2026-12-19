# decision-tagger

Tags a piece of text (a note, a summary, a transcript) with tags from a fixed
list, using a local **decision model** in [Ollama](https://ollama.com).

A decision model generates no text. You send it the text and a set of typed
questions through Ollama's System One API (`POST /v1/systemone`), and it
returns probabilities. Here every tag becomes one yes/no question,
"Is this text about <description>?", and the answer is the probability of yes.
See the [Ollama decision docs](https://docs.ollama.com/capabilities/decision.md).

## Requirements

- Node.js 23.6 or later (it runs the `.ts` files directly; there is no build step)
- Ollama with a decision model, e.g.

  ```sh
  ollama pull nemotron-3.5-decision   # default, 8B, ~7 GB
  ollama pull laya                    # small (421M), English only
  ```

## Setup

```sh
npm install
npm test            # no Ollama needed
npm run typecheck
```

Set `OLLAMA_HOST` if Ollama does not run on `http://127.0.0.1:11434`.

## Tags file

A JSON object of tag name to description. The description goes into the
question; `null` means "use the name". See [examples/tags.json](examples/tags.json).

```json
{ "ai/llm": "large language models or AI chatbots", "network/dns": null }
```

Clear descriptions matter more than tag names.

## CLI

```sh
node src/cli.ts --tags examples/tags.json examples/notes/pihole.md
cat summary.txt | node src/cli.ts --tags examples/tags.json --model laya --all
```

| Option | Default | |
| --- | --- | --- |
| `-t, --tags <file>` | (required) | tags file |
| `-m, --model <name>` | `nemotron-3.5-decision` | decision model |
| `--threshold <p>` | `0.5` | minimum probability to apply a tag |
| `-a, --all` | | show every tag, not only the applied ones |
| `--json` | | print JSON |

## Library

```ts
import { loadTags, tag } from './src/tagger.ts';

const tags = await loadTags('examples/tags.json');
const results = await tag(text, tags, { model: 'laya', threshold: 0.5 });
// [{ tag: 'network/dns', probability: 0.83, applied: true }, ...] highest first
```

`tag()` returns every tag with its probability; `applied` is
`probability >= threshold`. A request holds at most 64 questions, so larger
tag lists are split over several requests.

## Eval

Compares models with the tags you already gave your notes. It reads the `.md`
files in a folder, takes the `tags:` list from their frontmatter as ground
truth (only tags that are in the tags file count), removes the frontmatter,
and prints micro precision, recall and F1 and the mean latency per note.

```sh
node src/eval.ts --tags examples/tags.json examples/notes --model laya --model tev1:0.8b
```

The latency of the first note includes loading the model.

## Caveats

- **The probabilities only compare the options you gave.** A yes/no answer
  says how the model leans between those two answers for this question, not
  how sure it is in general. Probabilities from different models (or with
  different descriptions) are not on the same scale, so tune the threshold
  per model.
- **laya has a context of 512 tokens per question** and understands English
  only. Longer text gets cut, so use it for short summaries, or use
  `nemotron-3.5-decision` (128K context) for whole notes and transcripts.

## License

MIT
