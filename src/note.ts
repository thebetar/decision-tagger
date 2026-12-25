// Reading Markdown notes: frontmatter and its tags.

import { parse } from 'yaml';

// Splits "---\n...\n---\n" frontmatter off a text. A text that only starts with
// a horizontal rule has no "key:" line in that block, and is left alone.
export function splitFrontmatter(source: string): { frontmatter: string; body: string } {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?\n)??---[ \t]*(?:\r?\n|$)/.exec(source);

  if (!match) {
    return { frontmatter: '', body: source };
  }

  const frontmatter = match[1] ?? '';

  if (frontmatter.trim() !== '' && !/^[\w-]+[ \t]*:(\s|$)/m.test(frontmatter)) {
    return { frontmatter: '', body: source };
  }

  return { frontmatter, body: source.slice(match[0].length) };
}

// Reads the `tags` of a note: a list, `[a, b]`, or one string like `a, b`.
// Throws when the frontmatter is not valid YAML, so a note is never scored
// against an answer key that was silently lost.
export function parseNote(source: string): { tags: string[]; body: string } {
  const { frontmatter, body } = splitFrontmatter(source);

  // To YAML an unquoted "#ai" is a comment, but in a note it is a tag.
  const quoted = frontmatter.replace(/^(\s*-\s+)(#[^\s#]+)\s*$/gm, '$1"$2"');
  const data: unknown = parse(quoted);
  const value = typeof data === 'object' && data !== null && 'tags' in data ? data.tags : undefined;

  const list: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [value];
  const tags = list
    .filter((t) => typeof t === 'string' || typeof t === 'number')
    .map((t) => String(t).trim().replace(/^#/, ''))
    .filter((t) => t !== '');

  return { tags, body };
}
