// End-to-end tests on the mock data in test/fixtures: real notes and tags
// files, with a fake client that returns the canned System One responses.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { SystemOneRequest, SystemOneResponse } from 'ollama';
import { DecisionTagger, loadTags, type ChoiceResult } from '../src/tagger.ts';
import { askNotes, loadNotes, parseRecords, scoreRecords, scores, type Labels } from '../src/evaluate.ts';

const dir = fileURLToPath(new URL('fixtures/', import.meta.url));

const responses: Record<string, SystemOneResponse> = JSON.parse(await readFile(dir + 'responses.json', 'utf8'));
const choices: Record<string, ChoiceResult> = JSON.parse(await readFile(dir + 'choices.json', 'utf8'));
const labels: Labels = JSON.parse(await readFile(dir + 'labels.json', 'utf8'));
const tags = await loadTags(dir + 'tags.json');
const types = await loadTags(dir + 'types.json');
const notes = await loadNotes(dir + 'notes', tags);
const limits = { maxTags: 3, minTags: 1 };

// Finds the note by its text and answers with that note's canned response:
// responses.json for the tag questions, choices.json for a choice question.
// The warm-up request gets a fixed answer.
function fakeClient() {
  const sent: SystemOneRequest[] = [];

  async function systemone(request: SystemOneRequest): Promise<SystemOneResponse> {
    sent.push(request);

    if (request.state === 'Warm-up.') {
      return { model: 'fake', answers: { t0: { type: 'noul', noul: 0.5 } }, usage: { input_tokens: 1, output_tokens: 1 } };
    }

    const note = notes.find((n) => n.body === request.state);

    if (note && request.questions.choice) {
      const choice = choices[note.file]!;

      return { model: 'fake', answers: { choice: { type: 'choice', ...choice, confidence: 0.5 } }, usage: { input_tokens: 1, output_tokens: 1 } };
    }

    const response = note ? responses[note.file] : undefined;

    if (!response) {
      throw new Error('no fixture for this text');
    }

    return response;
  }

  return { sent, systemone };
}

test('loadNotes strips frontmatter and keeps only known tags', () => {
  const files = notes.map((n) => n.file);
  const cssGrid = notes.find((n) => n.file === 'css-grid.md');

  assert.deepEqual(files, ['chatbot-xss.md', 'css-grid.md', 'dns.md', 'phishing.md']);
  assert.deepEqual(cssGrid?.expected, ['webdevelopment']); // "personal" is not in tags.json
  assert.ok(!notes[0]?.body.includes('---'));
});

test('DecisionTagger.tag() on a fixture note: questions, mapping back, sorting, threshold', async () => {
  const client = fakeClient();
  const note = notes.find((n) => n.file === 'chatbot-xss.md')!;

  const tagger = new DecisionTagger({ model: 'fake', client, threshold: 0.5 });
  const results = await tagger.tag(note.body, tags);

  // A null description uses the tag name.
  assert.equal(client.sent[0]?.questions.t3?.instructions, 'Is this text about ai?');
  assert.deepEqual(
    results.map((r) => [r.tag, r.probability, r.applied]),
    [
      ['ai', 0.91, true],
      ['security', 0.72, true],
      ['webdevelopment', 0.64, true],
      ['network', 0.55, false], // above the threshold, but only 3 tags are applied
    ],
  );

  const strictTagger = new DecisionTagger({ model: 'fake', client, threshold: 0.7 });
  const strict = await strictTagger.tag(note.body, tags);
  const applied = strict.filter((r) => r.applied).map((r) => r.tag);

  assert.deepEqual(applied, ['ai', 'security']);
});

test('askNotes() and scoreRecords() score the fixture notes end to end', async () => {
  const client = fakeClient();

  const tagger = new DecisionTagger({ model: 'fake', client, threshold: 0.5 });
  const records = await askNotes(tagger, notes, tags);
  const result = scoreRecords(records, notes, tags, { ...limits, thresholds: [0.5] });

  assert.equal(client.sent.length, notes.length + 1); // + 1 warm-up request
  const score = result.byThreshold[0]!;

  assert.equal(score.threshold, 0.5);
  assert.deepEqual(score.total, { tp: 6, fp: 0, fn: 1 });
  assert.deepEqual(score.perTag, {
    network: { tp: 1, fp: 0, fn: 1 },
    webdevelopment: { tp: 2, fp: 0, fn: 0 },
    security: { tp: 2, fp: 0, fn: 0 },
    ai: { tp: 1, fp: 0, fn: 0 },
  });

  const s = scores(score.total);

  assert.equal(s.precision, 1);
  assert.equal(s.recall, 6 / 7);
});

test('DecisionTagger.choose() sends one choice question and returns the pick', async () => {
  const client = fakeClient();
  const tagger = new DecisionTagger({ model: 'fake', client, threshold: 0.5 });
  const note = notes.find((n) => n.file === 'dns.md')!;

  const result = await tagger.choose(note.body, types);

  assert.deepEqual(client.sent[0]?.questions, {
    choice: { type: 'choice', instructions: 'Which of these best describes this text?', criteria: types },
  });
  assert.equal(result.choice, 'explainer');
  assert.equal(result.probabilities.explainer, 0.81);

  await assert.rejects(tagger.choose(note.body, { only: null }), /2 to 26 options/);
});

test('scoreRecords() with a labels file and types', async () => {
  const labelled = await loadNotes(dir + 'notes', tags, labels);

  // Only the notes in labels.json, with the labels as the answer key.
  assert.deepEqual(
    labelled.map((n) => [n.file, n.expected, n.expectedType]),
    [
      ['chatbot-xss.md', ['security', 'webdevelopment'], 'incident'],
      ['css-grid.md', ['webdevelopment'], 'project'],
      ['phishing.md', ['security'], 'incident'],
    ],
  );

  const tagger = new DecisionTagger({ model: 'fake', client: fakeClient(), threshold: 0.5 });
  const records = await askNotes(tagger, labelled, tags, { types });
  const result = scoreRecords(records, labelled, tags, { ...limits, thresholds: [0.5] });

  assert.deepEqual(result.byThreshold[0]?.total, { tp: 4, fp: 1, fn: 0 });
  assert.deepEqual(result.type, { right: 2, total: 3 });
  assert.deepEqual(result.confusion, {
    incident: { project: 1, incident: 1 },
    project: { project: 1 },
  });
});

test('scoreRecords() scores several thresholds from one run', async () => {
  const client = fakeClient();
  const tagger = new DecisionTagger({ model: 'fake', client, threshold: 0.5 });

  const records = await askNotes(tagger, notes, tags);
  const result = scoreRecords(records, notes, tags, { ...limits, thresholds: [0.5, 0.9] });

  assert.equal(client.sent.length, notes.length + 1); // the model is asked once per note
  assert.deepEqual(
    result.byThreshold.map((s) => [s.threshold, s.total]),
    [
      [0.5, { tp: 6, fp: 0, fn: 1 }],
      // At 0.9 only dns (0.93), phishing (0.95) and chatbot-xss (0.91) pass;
      // css-grid passes nothing, so min 1 tag applies its top tag (0.88).
      [0.9, { tp: 4, fp: 0, fn: 3 }],
    ],
  );
  assert.deepEqual(
    result.byThreshold.map((s) => [s.applied, s.nonePassed]),
    [
      [6, 0],
      [4, 1],
    ],
  );
});

test('scoreRecords(): top tag, top 3, confidence and saved records', () => {
  const answers = [
    { file: 'a.md', expected: ['network'], body: '' },
    { file: 'b.md', expected: ['ai'], body: '' },
    { file: 'c.md', expected: [], body: '' }, // no answer: only counted in the thresholds
  ];
  const lines = [
    { model: 'm', file: 'a.md', ms: 10, category: 'network', probabilities: { network: 0.97, webdevelopment: 0.1, security: 0.2, ai: 0.3 } },
    { model: 'm', file: 'b.md', ms: 30, category: 'ai', probabilities: { network: 0.9, webdevelopment: 0.1, security: 0.8, ai: 0.7 } },
    { model: 'm', file: 'c.md', ms: 20, category: 'ai', probabilities: { network: 0.1, webdevelopment: 0.1, security: 0.1, ai: 0.2 } },
  ];
  const records = parseRecords(lines.map((r) => JSON.stringify(r) + '\n').join(''));
  const result = scoreRecords(records, answers, tags, { ...limits, thresholds: [0.5] });

  assert.equal(result.scored, 3);
  assert.equal(result.meanMs, 20);
  assert.deepEqual(result.top1, { right: 1, total: 2 });
  assert.deepEqual(result.top3, { right: 2, total: 2 });
  assert.deepEqual(result.sure, { right: 1, total: 1 });
  assert.deepEqual(result.unsure, { right: 0, total: 1 });
  assert.deepEqual(result.category, { right: 2, total: 2 });

  // Saved with another tags file.
  assert.throws(() => scoreRecords(records, answers, { ...tags, cloud: null }, { ...limits, thresholds: [0.5] }), /no saved probability for tag "cloud"/);
});

test('askNotes() skips a note that fails and keeps the others', async () => {
  const fake = fakeClient();
  const client = {
    systemone: async (request: SystemOneRequest) => {
      if (request.state === notes[1]!.body) {
        throw new Error('Context size has been exceeded');
      }

      return fake.systemone(request);
    },
  };
  const failed: string[] = [];
  const saved: string[] = [];

  const records = await askNotes(new DecisionTagger({ model: 'fake', client }), notes, tags, {
    onRecord: (r) => void saved.push(r.file),
    onError: (note) => failed.push(note.file),
  });

  assert.deepEqual(failed, ['css-grid.md']);
  assert.deepEqual(saved, ['chatbot-xss.md', 'dns.md', 'phishing.md']);
  assert.equal(records.length, 3);
});
