import { test } from 'node:test';
import assert from 'node:assert/strict';
import { count, scores } from '../src/evaluate.ts';
import { jsxToText, parseBlogs } from '../scripts/export-blogs.ts';

test('count and micro scores', () => {
  assert.deepEqual(count(['a', 'b'], ['b', 'c']), { tp: 1, fp: 1, fn: 1 });

  const s = scores({ tp: 3, fp: 1, fn: 2 });

  assert.equal(s.precision, 0.75);
  assert.equal(s.recall, 0.6);
  assert.ok(Math.abs(s.f1 - (2 * 0.75 * 0.6) / 1.35) < 1e-12);

  assert.deepEqual(scores({ tp: 0, fp: 0, fn: 0 }), { precision: 0, recall: 0, f1: 0 });
});

test('export-blogs: JSX to text', () => {
  const jsx = [
    '<>',
    '  <p>',
    '    Hello <code>x</code>{" "}',
    "    world&#39;s",
    '  </p>',
    '  <pre>{`const a = {b: 1};`}</pre>',
    '  <h2 id="n">Next</h2>',
    '</>',
  ].join('\n');

  assert.equal(jsxToText(jsx), "Hello x world's\n\nNext");
});

test('export-blogs: blog metadata', () => {
  const source = [
    'export const blogs = [',
    '  {',
    '    id: 1,',
    '    title: "A post",',
    '    tags: [BlogTags.Development, BlogTags.Career],',
    '    link: "/blogs/a-post",',
    '  },',
    '];',
  ].join('\n');

  assert.deepEqual(parseBlogs(source), [{ slug: 'a-post', title: 'A post', tags: ['development', 'career'] }]);
});
