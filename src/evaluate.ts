// The eval's core: read labelled notes, tag them, and score the result.
// eval.ts is the command line around it.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tag, type Tags, type TagOptions } from './tagger.ts';

export interface Counts {
  tp: number;
  fp: number;
  fn: number;
}

export interface Note {
  file: string;
  expected: string[]; // only tags that exist in the tags file
  body: string; // the text without frontmatter
}

// Splits "---\n...\n---\n" frontmatter off a note and reads its `tags:` list
// (a "tags:" line followed by "- a" lines). Not a full YAML parser.
export function parseNote(source: string): { tags: string[]; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);

  if (!match) {
    return { tags: [], body: source };
  }

  const frontmatter = match[1] ?? '';
  const tags: string[] = [];
  let inTags = false;

  for (const line of frontmatter.split(/\r?\n/)) {
    if (/^tags:\s*$/.test(line)) {
      inTags = true;
      continue;
    }

    const item = /^\s*-\s+(.+?)\s*$/.exec(line);

    if (inTags && item?.[1]) {
      const name = item[1].replace(/^["']|["']$/g, '').replace(/^#/, '');
      tags.push(name);
    } else {
      inTags = false;
    }
  }

  return { tags, body: source.slice(match[0].length) };
}

export function count(expected: string[], predicted: string[]): Counts {
  const want = new Set(expected);
  const got = new Set(predicted);

  const tp = [...got].filter((t) => want.has(t)).length;

  return { tp, fp: got.size - tp, fn: want.size - tp };
}

// Precision, recall and F1 from (summed) counts. 0 when a score is undefined.
export function scores({ tp, fp, fn }: Counts): { precision: number; recall: number; f1: number } {
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return { precision, recall, f1 };
}

export async function loadNotes(folder: string, tags: Tags): Promise<Note[]> {
  const files = (await readdir(folder)).filter((f) => f.endsWith('.md')).sort();
  const notes: Note[] = [];

  for (const file of files) {
    const { tags: noteTags, body } = parseNote(await readFile(join(folder, file), 'utf8'));
    const expected = noteTags.filter((t) => t in tags);

    notes.push({ file, expected, body });
  }

  return notes;
}

// Tags every note and compares with its expected tags. The first note is sent
// once before timing starts, so loading the model is not counted.
export async function evaluate(notes: Note[], tags: Tags, options: TagOptions = {}) {
  const total: Counts = { tp: 0, fp: 0, fn: 0 };
  const perTag: Record<string, Counts> = {};

  for (const t of Object.keys(tags)) {
    perTag[t] = { tp: 0, fp: 0, fn: 0 };
  }

  if (notes[0]) {
    await tag(notes[0].body, tags, options);
  }

  let ms = 0;

  for (const note of notes) {
    const start = performance.now();
    const results = await tag(note.body, tags, options);
    ms += performance.now() - start;

    const applied = results.filter((r) => r.applied).map((r) => r.tag);

    const c = count(note.expected, applied);
    total.tp += c.tp;
    total.fp += c.fp;
    total.fn += c.fn;

    for (const [t, counts] of Object.entries(perTag)) {
      const want = note.expected.includes(t);
      const got = applied.includes(t);

      if (want && got) {
        counts.tp++;
      } else if (got) {
        counts.fp++;
      } else if (want) {
        counts.fn++;
      }
    }
  }

  const meanMs = notes.length > 0 ? ms / notes.length : 0;

  return { total, perTag, meanMs };
}
