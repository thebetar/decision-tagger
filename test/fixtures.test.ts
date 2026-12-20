// End-to-end tests on the mock data in test/fixtures: real notes and tags
// files, with a fake client that returns the canned System One responses.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { SystemOneRequest, SystemOneResponse } from 'ollama';
import { DecisionTagger, loadTags, type ChoiceResult } from '../src/tagger.ts';
import { evaluate, loadNotes, scores, type Labels } from '../src/evaluate.ts';

const dir = new URL('fixtures/', import.meta.url).pathname;

const responses: Record<string, SystemOneResponse> = JSON.parse(await readFile(dir + 'responses.json', 'utf8'));
const choices: Record<string, ChoiceResult> = JSON.parse(await readFile(dir + 'choices.json', 'utf8'));
const labels: Labels = JSON.parse(await readFile(dir + 'labels.json', 'utf8'));
const tags = await loadTags(dir + 'tags.json');
const types = await loadTags(dir + 'types.json');
const notes = await loadNotes(dir + 'notes', tags);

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

test('evaluate() scores the fixture notes end to end', async () => {
  const client = fakeClient();

  const tagger = new DecisionTagger({ model: 'fake', client, threshold: 0.5 });
  const result = await evaluate(tagger, notes, tags);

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

test('evaluate() with a labels file and types', async () => {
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
  const result = await evaluate(tagger, labelled, tags, types);

  assert.deepEqual(result.byThreshold[0]?.total, { tp: 4, fp: 1, fn: 0 });
  assert.equal(result.typeCorrect, 2);
  assert.equal(result.typeTotal, 3);
  assert.deepEqual(result.confusion, {
    incident: { project: 1, incident: 1 },
    project: { project: 1 },
  });
});

test('evaluate() scores several thresholds from one run', async () => {
  const client = fakeClient();
  const tagger = new DecisionTagger({ model: 'fake', client, threshold: 0.5 });

  const result = await evaluate(tagger, notes, tags, undefined, [0.5, 0.9]);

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
});
