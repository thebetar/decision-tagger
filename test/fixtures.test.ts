// End-to-end tests on the mock data in test/fixtures: real notes and tags
// files, with a fake client that returns the canned System One responses.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { SystemOneRequest, SystemOneResponse } from 'ollama';
import { loadTags, tag } from '../src/tagger.ts';
import { evaluate, loadNotes, scores } from '../src/evaluate.ts';

const dir = new URL('fixtures/', import.meta.url).pathname;

const responses: Record<string, SystemOneResponse> = JSON.parse(await readFile(dir + 'responses.json', 'utf8'));
const tags = await loadTags(dir + 'tags.json');
const notes = await loadNotes(dir + 'notes', tags);

// Finds the note by its text and answers with that note's canned response.
function fakeClient() {
  const sent: SystemOneRequest[] = [];

  async function systemone(request: SystemOneRequest): Promise<SystemOneResponse> {
    sent.push(request);

    const note = notes.find((n) => n.body === request.state);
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

test('tag() on a fixture note: questions, mapping back, sorting, threshold', async () => {
  const client = fakeClient();
  const note = notes.find((n) => n.file === 'chatbot-xss.md')!;

  const results = await tag(note.body, tags, { model: 'fake', client });

  // A null description uses the tag name.
  assert.equal(client.sent[0]?.questions.t3?.instructions, 'Is this text about ai?');
  assert.deepEqual(
    results.map((r) => [r.tag, r.probability, r.applied]),
    [
      ['ai', 0.91, true],
      ['security', 0.72, true],
      ['webdevelopment', 0.64, true],
      ['network', 0.55, true],
    ],
  );

  const strict = await tag(note.body, tags, { model: 'fake', client, threshold: 0.7 });
  const applied = strict.filter((r) => r.applied).map((r) => r.tag);

  assert.deepEqual(applied, ['ai', 'security']);
});

test('evaluate() scores the fixture notes end to end', async () => {
  const client = fakeClient();

  const result = await evaluate(notes, tags, { model: 'fake', client });

  assert.equal(client.sent.length, notes.length + 1); // + 1 warm-up request
  assert.deepEqual(result.total, { tp: 6, fp: 1, fn: 1 });
  assert.deepEqual(result.perTag, {
    network: { tp: 1, fp: 1, fn: 1 },
    webdevelopment: { tp: 2, fp: 0, fn: 0 },
    security: { tp: 2, fp: 0, fn: 0 },
    ai: { tp: 1, fp: 0, fn: 0 },
  });

  const s = scores(result.total);

  assert.equal(s.precision, 6 / 7);
  assert.equal(s.recall, 6 / 7);
});
