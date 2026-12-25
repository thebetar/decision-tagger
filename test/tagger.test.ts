import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SystemOneRequest, SystemOneResponse } from 'ollama';
import { buildQuestion, buildRequests, DecisionTagger, describeError, MAX_QUESTIONS, pickTags, readAnswers, type TagResult, type Tags } from '../src/tagger.ts';

function fakeResponse(answers: Record<string, number>): SystemOneResponse {
  const noulAnswers: SystemOneResponse['answers'] = {};

  for (const [key, p] of Object.entries(answers)) {
    noulAnswers[key] = { type: 'noul', noul: p };
  }

  return { model: 'fake', answers: noulAnswers, usage: { input_tokens: 0, output_tokens: 0 } };
}

test('tags become noul questions with safe keys', () => {
  const batches = buildRequests('hello', { ai: 'language models', network: null }, 'laya');

  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0]?.request, {
    model: 'laya',
    state: 'hello',
    questions: {
      t0: { type: 'noul', instructions: 'Is this text about language models?' },
      t1: { type: 'noul', instructions: 'Is this text about network?' },
    },
  });
  assert.deepEqual([...(batches[0]?.keys ?? [])], [
    ['t0', 'ai'],
    ['t1', 'network'],
  ]);
});

test('large tag lists are split into requests of at most 64 questions', () => {
  const tags: Tags = {};

  for (let i = 0; i < 150; i++) {
    tags[`tag-${i}`] = null;
  }

  const batches = buildRequests('x', tags, 'laya');
  const sizes = batches.map((b) => Object.keys(b.request.questions).length);

  assert.deepEqual(sizes, [MAX_QUESTIONS, MAX_QUESTIONS, 22]);
  assert.equal(batches[2]?.keys.get('t149'), 'tag-149');
});

test('readAnswers maps keys back to tags', () => {
  const keys = new Map([
    ['t0', 'a'],
    ['t1', 'b'],
  ]);

  assert.deepEqual(readAnswers(fakeResponse({ t0: 0.9, t1: 0.5 }), keys), [
    { tag: 'a', probability: 0.9, applied: false, forced: false },
    { tag: 'b', probability: 0.5, applied: false, forced: false },
  ]);

  assert.throws(() => readAnswers(fakeResponse({ t0: 0.9 }), keys), /tag "b"/);
});

test('DecisionTagger.tag() sends every batch and sorts by probability', async () => {
  const tags: Tags = {};

  for (let i = 0; i < 70; i++) {
    tags[`tag-${i}`] = null;
  }

  const sent: SystemOneRequest[] = [];
  const client = {
    systemone: async (request: SystemOneRequest) => {
      sent.push(request);

      const answers: Record<string, number> = {};

      for (const key of Object.keys(request.questions)) {
        answers[key] = key === 't65' ? 0.99 : 0.1;
      }

      return fakeResponse(answers);
    },
  };

  const tagger = new DecisionTagger({ model: 'm', client });
  const results = await tagger.tag('text', tags);

  assert.equal(sent.length, 2);
  assert.equal(results.length, 70);
  assert.deepEqual(results[0], { tag: 'tag-65', probability: 0.99, applied: true, forced: false });
  assert.equal(results.filter((r) => r.applied).length, 1);
});

test('DecisionTagger.tag() takes a plain list of names and can cut the text', async () => {
  const sent: SystemOneRequest[] = [];
  const client = {
    systemone: async (request: SystemOneRequest) => {
      sent.push(request);

      return fakeResponse({ t0: 0.7, t1: 0.2 });
    },
  };

  const tagger = new DecisionTagger({ client, maxChars: 4 });
  const results = await tagger.tag('abcdefghij', ['network', 'ai']);

  assert.equal(sent[0]?.state, 'abcd');
  assert.equal(sent[0]?.questions.t1?.instructions, 'Is this text about ai?');
  assert.deepEqual(
    results.map((r) => r.tag),
    ['network', 'ai'],
  );
});

test('errors become helpful messages', () => {
  const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
  const notFound = Object.assign(new Error('model "m" not found'), { status_code: 404 });
  const notDecision = Object.assign(new Error('model is not a decision model'), { status_code: 400 });

  assert.match(describeError(refused, 'm', 'http://h'), /Could not reach Ollama at http:\/\/h \(ECONNREFUSED\)/);
  assert.match(describeError(notFound, 'm', 'h'), /ollama pull m/);
  assert.match(describeError(notDecision, 'm', 'h'), /not a decision model/);
});

test('DecisionTagger applies at most maxTags tags, the most likely ones', async () => {
  const client = {
    systemone: async () => fakeResponse({ t0: 0.6, t1: 0.9, t2: 0.7, t3: 0.8, t4: 0.2 }),
  };
  const names = ['a', 'b', 'c', 'd', 'e'];

  const byDefault = await new DecisionTagger({ client, threshold: 0.5 }).tag('text', names);
  const appliedByDefault = byDefault.filter((r) => r.applied).map((r) => r.tag);

  assert.deepEqual(appliedByDefault, ['b', 'd', 'c']); // default max 3; 'a' (0.6) is dropped

  const two = await new DecisionTagger({ client, threshold: 0.5, maxTags: 2 }).tag('text', names);
  const appliedTwo = two.filter((r) => r.applied).map((r) => r.tag);

  assert.deepEqual(appliedTwo, ['b', 'd']);
  assert.equal(two.length, 5); // every tag is still returned
});

test('pickTags: threshold, at most maxTags, at least minTags', () => {
  const sorted: TagResult[] = [
    { tag: 'a', probability: 0.45, applied: false, forced: false },
    { tag: 'b', probability: 0.3, applied: false, forced: false },
    { tag: 'c', probability: 0.1, applied: false, forced: false },
  ];

  assert.deepEqual(pickTags(sorted, 0.2, 3, 1), ['a', 'b']);
  assert.deepEqual(pickTags(sorted, 0.2, 1, 1), ['a']);

  // Nothing passes 0.5: minTags still applies the most likely tag(s).
  assert.deepEqual(pickTags(sorted, 0.5, 3, 1), ['a']);
  assert.deepEqual(pickTags(sorted, 0.5, 3, 2), ['a', 'b']);
  assert.deepEqual(pickTags(sorted, 0.5, 3, 0), []);
});

test('DecisionTagger sends keep_alive when it is set', async () => {
  const sent: SystemOneRequest[] = [];
  const client = {
    systemone: async (request: SystemOneRequest) => {
      sent.push(request);

      return fakeResponse({ t0: 0.9 });
    },
  };

  await new DecisionTagger({ client, keepAlive: '10m' }).tag('text', ['a']);
  await new DecisionTagger({ client }).tag('text', ['a']);

  assert.equal(sent[0]?.keep_alive, '10m');
  assert.equal(sent[1]?.keep_alive, undefined);
});

test('a tag applied only because of minTags is marked as forced', async () => {
  const client = { systemone: async () => fakeResponse({ t0: 0.4, t1: 0.2 }) };
  const results = await new DecisionTagger({ client, threshold: 0.5 }).tag('text', ['a', 'b']);

  assert.deepEqual(results, [
    { tag: 'a', probability: 0.4, applied: true, forced: true },
    { tag: 'b', probability: 0.2, applied: false, forced: false },
  ]);
});

test('buildQuestion: criteria move the "; not" part out of the question', () => {
  const description = 'networks, such as DNS; not server hosting';

  assert.deepEqual(buildQuestion('network', description), {
    type: 'noul',
    instructions: 'Is this text about networks, such as DNS; not server hosting?',
  });
  assert.deepEqual(buildQuestion('network', description, true), {
    type: 'noul',
    instructions: 'Is this text about networks, such as DNS?',
    criteria: {
      true: 'The text is about networks, such as DNS',
      false: 'The text is about something else, such as server hosting',
    },
  });

  // Nothing to move: the question stays the same.
  assert.deepEqual(buildQuestion('ai', null, true), buildQuestion('ai', null));
});
