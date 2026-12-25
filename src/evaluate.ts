// The eval's core: read labelled notes, tag them, and score the result.
// eval.ts is the command line around it.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseNote } from './note.ts';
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

    const source = await readFile(join(folder, file), 'utf8');
    let parsed;

    try {
      parsed = parseNote(source);
    } catch (error) {
      throw new Error(`${file}: the frontmatter is not valid YAML: ${error instanceof Error ? error.message : error}`);
    }

    const { tags: noteTags, body } = parsed;
    const answerKey = label ? label.topics : noteTags;
    const expected = answerKey.filter((t) => t in tags);

    notes.push({ file, expected, expectedType: label?.type, body });
  }

  return notes;
}

// What a model answered for one note. Everything that is scored comes from
// these, so saved records can be scored again without running the model.
export interface NoteRecord {
  model: string;
  file: string;
  probabilities: Record<string, number>; // per tag
  type?: string; // the answer to the type question
  category?: string; // the tag picked by one choice question over all tags
  ms: number; // for the tags, and the type if asked
  categoryMs?: number;
  maxChars?: number;
  criteria?: boolean;
}

export interface AskOptions {
  types?: Tags; // also ask which type each note is
  category?: boolean; // also ask for the best tag as one choice question
  onRecord?: (record: NoteRecord) => void | Promise<void>; // called after every note, e.g. to save it
  onError?: (note: Note, error: unknown) => void; // the note is skipped
}

// Asks the model about every note. It is warmed up first, so loading it is not
// counted in the time. A note that fails is reported and skipped; a failed
// warm-up (no Ollama, no model) throws.
export async function askNotes(tagger: DecisionTagger, notes: Note[], tags: Tags, options: AskOptions = {}): Promise<NoteRecord[]> {
  const records: NoteRecord[] = [];

  await tagger.warmUp();

  for (const note of notes) {
    let record: NoteRecord;

    try {
      const start = performance.now();
      const results = await tagger.tag(note.body, tags);
      const type = options.types && note.expectedType ? (await tagger.choose(note.body, options.types)).choice : undefined;
      const ms = performance.now() - start;

      record = {
        model: tagger.model,
        file: note.file,
        probabilities: Object.fromEntries(results.map((r) => [r.tag, r.probability])),
        type,
        ms,
        maxChars: tagger.maxChars,
        criteria: tagger.criteria,
      };

      if (options.category) {
        const categoryStart = performance.now();
        record.category = (await tagger.choose(note.body, tags)).choice;
        record.categoryMs = performance.now() - categoryStart;
      }
    } catch (error) {
      options.onError?.(note, error);
      continue;
    }

    records.push(record);
    await options.onRecord?.(record);
  }

  return records;
}

// Reads records saved as one JSON object per line.
export function parseRecords(source: string): NoteRecord[] {
  return source
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as NoteRecord);
}

export interface ScoreOptions {
  thresholds: number[];
  maxTags: number;
  minTags: number;
}

interface Tally {
  right: number;
  total: number;
}

// The top tag counts as sure from this probability on.
export const SURE = 0.95;

// Scores one model's records against the notes' answer key.
export function scoreRecords(records: NoteRecord[], notes: Note[], tags: Tags, { thresholds, maxTags, minTags }: ScoreOptions) {
  const names = Object.keys(tags);
  const byFile = new Map(notes.map((n) => [n.file, n]));

  const byThreshold = thresholds.map((threshold) => ({
    threshold,
    total: { tp: 0, fp: 0, fn: 0 } as Counts,
    perTag: Object.fromEntries(names.map((t) => [t, { tp: 0, fp: 0, fn: 0 }])) as Record<string, Counts>,
    applied: 0, // tags applied, over all notes
    nonePassed: 0, // notes where no tag reached the threshold
  }));

  // These only count notes that have an answer.
  const top1: Tally = { right: 0, total: 0 };
  const top3: Tally = { right: 0, total: 0 };
  const sure: Tally = { right: 0, total: 0 };
  const unsure: Tally = { right: 0, total: 0 };
  const category: Tally = { right: 0, total: 0 };
  const type: Tally = { right: 0, total: 0 };

  // confusion[expected][predicted] = number of notes
  const confusion: Record<string, Record<string, number>> = {};
  let ms = 0;
  let categoryMs = 0;
  let scored = 0;

  function add(tally: Tally, right: boolean): void {
    tally.total++;
    tally.right += right ? 1 : 0;
  }

  for (const record of records) {
    const note = byFile.get(record.file);

    if (!note) {
      continue; // not in the folder or the labels
    }

    const results = names
      .map((tag) => {
        const probability = record.probabilities[tag];

        if (probability === undefined) {
          throw new Error(`${record.file}: no saved probability for tag "${tag}". Use the tags file of that run.`);
        }

        return { tag, probability, applied: false, forced: false };
      })
      .sort((a, b) => b.probability - a.probability);

    scored++;
    ms += record.ms;
    categoryMs += record.categoryMs ?? 0;

    const best = results[0];

    if (best && note.expected.length > 0) {
      const right = note.expected.includes(best.tag);

      add(top1, right);
      add(top3, results.slice(0, 3).some((r) => note.expected.includes(r.tag)));
      add(best.probability >= SURE ? sure : unsure, right);

      if (record.category !== undefined) {
        add(category, note.expected.includes(record.category));
      }
    }

    if (record.type !== undefined && note.expectedType) {
      add(type, record.type === note.expectedType);

      const row = (confusion[note.expectedType] ??= {});
      row[record.type] = (row[record.type] ?? 0) + 1;
    }

    for (const score of byThreshold) {
      const applied = pickTags(results, score.threshold, maxTags, minTags);

      score.applied += applied.length;
      score.nonePassed += best && best.probability >= score.threshold ? 0 : 1;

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

  return {
    scored,
    byThreshold,
    top1,
    top3,
    sure,
    unsure,
    category,
    type,
    confusion,
    meanMs: ms / Math.max(scored, 1),
    meanCategoryMs: categoryMs / Math.max(category.total, 1),
  };
}
