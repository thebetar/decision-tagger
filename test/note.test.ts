import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNote, splitFrontmatter } from '../src/note.ts';

function tagsOf(frontmatter: string): string[] {
  return parseNote(`---\n${frontmatter}\n---\nbody`).tags;
}

test('parseNote reads the tags list and strips the frontmatter', () => {
  const note = '---\ntitle: x\ntags:\n  - ai\n  - "network"\ndate: 2026-01-01\n---\n# Body\ntext\n';

  assert.deepEqual(parseNote(note), { tags: ['ai', 'network'], body: '# Body\ntext\n' });
});

test('parseNote reads every way to write tags', () => {
  assert.deepEqual(tagsOf('tags: [ai, "network/dns"]'), ['ai', 'network/dns']);
  assert.deepEqual(tagsOf('tags: ai, network'), ['ai', 'network']);
  assert.deepEqual(tagsOf('tags:\n- ai\n- network'), ['ai', 'network']);
  assert.deepEqual(tagsOf('tags:\n  - #ai\n  - "#network"'), ['ai', 'network']);
  assert.deepEqual(tagsOf('tags:\n  - 2026'), ['2026']);
  assert.deepEqual(tagsOf('tags:'), []);
  assert.deepEqual(tagsOf('title: x'), []);
});

test('parseNote without frontmatter returns the whole text', () => {
  assert.deepEqual(parseNote('just text'), { tags: [], body: 'just text' });
});

test('parseNote refuses broken frontmatter instead of losing the tags', () => {
  assert.throws(() => tagsOf('title: "x\ntags: [ai'));
});

test('splitFrontmatter: Windows line ends, empty and only frontmatter', () => {
  assert.equal(splitFrontmatter('---\r\ntags: [ai]\r\n---\r\nbody').body, 'body');
  assert.equal(splitFrontmatter('---\n---\nbody').body, 'body');
  assert.equal(splitFrontmatter('---\ntags: [ai]\n---').body, '');
});

test('splitFrontmatter leaves horizontal rules alone', () => {
  for (const text of ['---\nJust a paragraph.\n---\nMore.', '---\nnever closed: yes', 'Text\n---\ntags: x\n---\n']) {
    assert.equal(splitFrontmatter(text).body, text);
  }
});
