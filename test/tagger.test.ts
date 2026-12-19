import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SystemOneRequest, SystemOneResponse } from 'ollama';
import { buildRequests, describeError, MAX_QUESTIONS, readAnswers, tag, type Tags } from '../src/tagger.ts';

test('tags become noul questions with safe keys', () => {
  const [batch, ...rest] = buildRequests('hello', { 'ai/llm': 'language models', 'network/dns': null }, 'laya');
  assert.equal(rest.length, 0);
  assert.deepEqual(batch?.request, {
    model: 'laya',
    state: 'hello',
    questions: {
      t0: { type: 'noul', instructions: 'Is this text about language models?' },
      t1: { type: 'noul', instructions: 'Is this text about network/dns?' },
    },
  });
  assert.deepEqual([...(batch?.keys ?? [])], [['t0', 'ai/llm'], ['t1', 'network/dns']]);
});

test('large tag lists are split into requests of at most 64 questions', () => {
  const tags: Tags = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`tag-${i}`, null]));
  const batches = buildRequests('x', tags, 'laya');
  assert.deepEqual(batches.map((b) => Object.keys(b.request.questions).length), [MAX_QUESTIONS, MAX_QUESTIONS, 22]);
  assert.equal(batches[2]?.keys.get('t149'), 'tag-149');
});

const fakeResponse = (answers: Record<string, number>): SystemOneResponse => ({
  model: 'fake',
  answers: Object.fromEntries(Object.entries(answers).map(([k, p]) => [k, { type: 'noul', noul: p }])),
  usage: { input_tokens: 0, output_tokens: 0 },
});

test('readAnswers maps keys back to tags and applies the threshold', () => {
  const keys = new Map([['t0', 'a'], ['t1', 'b']]);
  assert.deepEqual(readAnswers(fakeResponse({ t0: 0.9, t1: 0.5 }), keys, 0.6), [
    { tag: 'a', probability: 0.9, applied: true },
    { tag: 'b', probability: 0.5, applied: false },
  ]);
  assert.throws(() => readAnswers(fakeResponse({ t0: 0.9 }), keys, 0.5), /tag "b"/);
});

test('tag() sends every batch and sorts by probability', async () => {
  const tags: Tags = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`tag-${i}`, null]));
  const sent: SystemOneRequest[] = [];
  const client = {
    systemone: async (request: SystemOneRequest) => {
      sent.push(request);
      return fakeResponse(Object.fromEntries(Object.keys(request.questions).map((k) => [k, k === 't65' ? 0.99 : 0.1])));
    },
  };
  const results = await tag('text', tags, { model: 'm', client });
  assert.equal(sent.length, 2);
  assert.equal(results.length, 70);
  assert.deepEqual(results[0], { tag: 'tag-65', probability: 0.99, applied: true });
  assert.equal(results.filter((r) => r.applied).length, 1);
});

test('errors become helpful messages', () => {
  const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
  assert.match(describeError(refused, 'm', 'http://h'), /Could not reach Ollama at http:\/\/h \(ECONNREFUSED\)/);
  const responseError = (message: string, status_code: number) => Object.assign(new Error(message), { status_code });
  assert.match(describeError(responseError('model "m" not found', 404), 'm', 'h'), /ollama pull m/);
  assert.match(describeError(responseError('model is not a decision model', 400), 'm', 'h'), /not a decision model/);
});
