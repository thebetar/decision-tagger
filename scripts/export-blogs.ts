// node scripts/export-blogs.ts <srcDataDir> <outDir>
// Turns the blog data of a website (blogs.jsx + blog-content/<slug>.jsx) into
// .md notes with `tags:` frontmatter, so src/eval.ts can use them. The JSX is
// read with regexes, not imported.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Removes `{...}` expressions and JSX tags and keeps the text, one paragraph
// per block.
export function jsxToText(jsx: string): string {
  // Drop everything inside (balanced) braces.
  let text = '';
  let depth = 0;

  for (const ch of jsx) {
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      text += ch;
    }
  }

  // Closing block tags end a paragraph; other tags disappear.
  text = text.replace(/<\/(p|h\d|li|pre|ul|ol)>/g, '\n\n');
  text = text.replace(/<[^>]*>/g, ' ');

  text = text
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p !== '');

  return paragraphs.join('\n\n');
}

// Reads every blog object in blogs.jsx: `link: "/blogs/<slug>"`, `title` and
// `tags: [BlogTags.X, ...]` (the lowercase names are the BlogTags values).
export function parseBlogs(source: string): { slug: string; title: string; tags: string[] }[] {
  const blocks = source.split(/\n\s*\{\s*\n/).slice(1);
  const blogs = [];

  for (const block of blocks) {
    const slug = /link:\s*["'`]\/blogs\/([^"'`]+)/.exec(block)?.[1];
    const title = /title:\s*["'`]([^"'`]+)/.exec(block)?.[1];
    const tagList = /tags:\s*\[([^\]]*)\]/.exec(block)?.[1];

    if (!slug || !title || tagList === undefined) {
      continue;
    }

    const tags = [...tagList.matchAll(/BlogTags\.(\w+)/g)].map((m) => m[1]!.toLowerCase());

    blogs.push({ slug, title, tags });
  }

  return blogs;
}

async function main(): Promise<void> {
  const [src, out] = process.argv.slice(2);

  if (!src || !out) {
    console.error('Usage: node scripts/export-blogs.ts <srcDataDir> <outDir>');
    process.exitCode = 2;

    return;
  }

  await mkdir(out, { recursive: true });

  const blogs = parseBlogs(await readFile(join(src, 'blogs.jsx'), 'utf8'));
  let written = 0;

  for (const blog of blogs) {
    let jsx;

    try {
      jsx = await readFile(join(src, 'blog-content', `${blog.slug}.jsx`), 'utf8');
    } catch {
      console.error(`skipped ${blog.slug}: no blog-content/${blog.slug}.jsx`);
      continue;
    }

    // Skip "export const content = () => (" and keep the JSX after it.
    const body = jsxToText(jsx.replace(/^[\s\S]*?=>\s*\(/, ''));
    const frontmatter = ['---', 'tags:', ...blog.tags.map((t) => `  - ${t}`), '---'].join('\n');

    await writeFile(join(out, `${blog.slug}.md`), `${frontmatter}\n# ${blog.title}\n\n${body}\n`);
    written++;
  }

  console.log(`wrote ${written} of ${blogs.length} blogs to ${out}`);
}

// Only run when started directly, not when a test imports this file.
if (import.meta.filename === process.argv[1]) {
  await main();
}
