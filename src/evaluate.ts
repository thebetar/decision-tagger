// The eval's core: read labelled notes, tag them, and score the result.
// eval.ts is the command line around it.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pickTags, type DecisionTagger, type Tags } from './tagger.ts';

export interface Counts {
  tp: number;
  fp: number;
  fn: number;
}

export interface Note {
  file: string;
  expected: string[]; // only tags that exist in the tags file
  expectedType?: string; // from a labels file, if given
  body: string; // the text without frontmatter
}

// A labels file: slug (the file name without .md) -> the right answers.
export type Labels = Record<string, { topics: string[]; type?: string }>;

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

// Reads the .md notes in a folder. The expected tags come from each note's
// frontmatter, or, when `labels` is given, from the labels: then only the
// notes in the labels are read.
export async function loadNotes(folder: string, tags: Tags, labels?: Labels): Promise<Note[]> {
  const files = (await readdir(folder)).filter((f) => f.endsWith('.md')).sort();
  const notes: Note[] = [];

  for (const file of files) {
    const label = labels?.[file.replace(/\.md$/, '')];

    if (labels && !label) {
      continue;
    }

    const { tags: noteTags, body } = parseNote(await readFile(join(folder, file), 'utf8'));
    const answerKey = label ? label.topics : noteTags;
    const expected = answerKey.filter((t) => t in tags);

    notes.push({ file, expected, expectedType: label?.type, body });
  }

  return notes;
}

// Tags every note and compares with its expected tags, at each of the given
// thresholds: the model is asked once per note, and its probabilities are
// scored at every threshold. With `types`, it also asks which type each note
// is. The model is warmed up first, so loading it is not counted in the time.
export async function evaluate(tagger: DecisionTagger, notes: Note[], tags: Tags, types?: Tags, thresholds = [tagger.threshold]) {
  const byThreshold = thresholds.map((threshold) => {
    const perTag: Record<string, Counts> = {};

    for (const t of Object.keys(tags)) {
      perTag[t] = { tp: 0, fp: 0, fn: 0 };
    }

    return { threshold, total: { tp: 0, fp: 0, fn: 0 }, perTag };
  });

  // confusion[expected][predicted] = number of notes
  const confusion: Record<string, Record<string, number>> = {};
  let typeCorrect = 0;
  let typeTotal = 0;

  await tagger.warmUp();

  let ms = 0;

  for (const note of notes) {
    const start = performance.now();
    const results = await tagger.tag(note.body, tags);

    let predictedType: string | undefined;

    if (types && note.expectedType) {
      predictedType = (await tagger.choose(note.body, types)).choice;
    }

    ms += performance.now() - start;

    if (predictedType && note.expectedType) {
      typeTotal++;

      if (predictedType === note.expectedType) {
        typeCorrect++;
      }

      confusion[note.expectedType] ??= {};
      const row = confusion[note.expectedType]!;
      row[predictedType] = (row[predictedType] ?? 0) + 1;
    }

    for (const score of byThreshold) {
      const applied = pickTags(results, score.threshold, tagger.maxTags, tagger.minTags);

      const c = count(note.expected, applied);
      score.total.tp += c.tp;
      score.total.fp += c.fp;
      score.total.fn += c.fn;

      for (const [t, counts] of Object.entries(score.perTag)) {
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
  }

  const meanMs = notes.length > 0 ? ms / notes.length : 0;

  return { byThreshold, meanMs, typeCorrect, typeTotal, confusion };
}
