// Helpers for the eval: reading Obsidian-style frontmatter tags and scoring.

// Splits "---\n...\n---\n" frontmatter off a note and reads its `tags:` list
// (a "tags:" line followed by "- a/b" lines). Not a full YAML parser.
export function parseNote(source: string): { tags: string[]; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  if (!match) return { tags: [], body: source };
  const tags: string[] = [];
  let inTags = false;
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    if (/^tags:\s*$/.test(line)) {
      inTags = true;
      continue;
    }
    const item = /^\s*-\s+(.+?)\s*$/.exec(line);
    if (inTags && item?.[1]) tags.push(item[1].replace(/^["']|["']$/g, '').replace(/^#/, ''));
    else inTags = false;
  }
  return { tags, body: source.slice(match[0].length) };
}

export interface Counts {
  tp: number;
  fp: number;
  fn: number;
}

export function count(expected: string[], predicted: string[]): Counts {
  const want = new Set(expected);
  const got = new Set(predicted);
  const tp = [...got].filter((t) => want.has(t)).length;
  return { tp, fp: got.size - tp, fn: want.size - tp };
}

// Micro-averaged scores over summed counts. 0 when undefined (no predictions etc.).
export function scores({ tp, fp, fn }: Counts): { precision: number; recall: number; f1: number } {
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1 };
}
