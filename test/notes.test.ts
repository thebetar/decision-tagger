import { test } from 'node:test';
import assert from 'node:assert/strict';
import { count, parseNote, scores } from '../src/notes.ts';

test('parseNote reads the tags list and strips the frontmatter', () => {
  const note = '---\ntitle: x\ntags:\n  - ai/llm\n  - "network/dns"\ndate: 2026-01-01\n---\n# Body\ntext\n';
  assert.deepEqual(parseNote(note), { tags: ['ai/llm', 'network/dns'], body: '# Body\ntext\n' });
});

test('parseNote without frontmatter returns the whole text', () => {
  assert.deepEqual(parseNote('just text'), { tags: [], body: 'just text' });
});

test('count and micro scores', () => {
  assert.deepEqual(count(['a', 'b'], ['b', 'c']), { tp: 1, fp: 1, fn: 1 });
  const s = scores({ tp: 3, fp: 1, fn: 2 });
  assert.equal(s.precision, 0.75);
  assert.equal(s.recall, 0.6);
  assert.ok(Math.abs(s.f1 - (2 * 0.75 * 0.6) / 1.35) < 1e-12);
  assert.deepEqual(scores({ tp: 0, fp: 0, fn: 0 }), { precision: 0, recall: 0, f1: 0 });
});
