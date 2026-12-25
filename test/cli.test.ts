// Runs cli.ts and eval.ts as real processes, against a fake Ollama server.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { json } from 'node:stream/consumers';
import type { SystemOneRequest } from 'ollama';
import { DecisionTagger, describeError } from '../src/tagger.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const notes = join(root, 'test/fixtures/notes');
const tagsFile = join(root, 'test/fixtures/tags.json');

let server: Server;
let host = '';
let folder = '';
let requests: SystemOneRequest[] = [];

// Answers every yes/no question with 0.6, 0.5, ... and every choice with the
// first option. A text that says "hang" gets no answer.
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'decision-tagger-'));
  server = createServer(async (req, res) => {
    const request = (await json(req)) as SystemOneRequest;
    requests.push(request);

    if (request.state === 'hang') {
      return;
    }

    const answers = Object.entries(request.questions).map(([key, q], i) => {
      if (q.type === 'choice') {
        return [key, { type: 'choice', choice: Object.keys(q.criteria)[0], probabilities: {}, confidence: 1 }];
      }

      return [key, { type: 'noul', noul: 0.6 - i / 10 }];
    });

    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ model: request.model, answers: Object.fromEntries(answers), usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await rm(folder, { recursive: true });
});

function run(script: string, ...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  requests = [];

  return new Promise((resolve) => {
    const env = { ...process.env, OLLAMA_HOST: host };

    execFile(process.execPath, [join(root, 'src', script), ...args], { env }, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code) : 0, stdout, stderr });
    });
  });
}

test('cli: the tags in the frontmatter are not sent to the model', async () => {
  const { code, stdout } = await run('cli.ts', '--tags', tagsFile, '--threshold', '0.5', join(notes, 'dns.md'));

  assert.equal(code, 0);
  assert.match(String(requests[0]?.state), /^My router hands out/);
  assert.match(stdout, /✓ 0\.600 {2}network/);
});

test('cli: a tag below the threshold is marked with ~', async () => {
  const { stdout } = await run('cli.ts', '--tags', tagsFile, join(notes, 'dns.md'));

  assert.equal(stdout, '~ 0.600  network\n');
});

test('cli and eval: bad numbers are usage errors', async () => {
  const cli = await run('cli.ts', '--tag', 'a', '--max-tags', 'abc', join(notes, 'dns.md'));
  assert.equal(cli.code, 2);
  assert.match(cli.stderr, /--max-tags must be a whole number/);

  for (const bad of [['--max-tags', 'abc'], ['--thresholds', '0.5,x'], ['--threshold', ''], ['--min-tags', '1.5'], ['--max-chars', '0']]) {
    const { code, stderr } = await run('eval.ts', '--tags', tagsFile, notes, ...bad);
    assert.equal(code, 2, bad.join(' '));
    assert.ok(stderr.includes(`${bad[0]} must be`), stderr);
  }

  assert.equal(requests.length, 0);
});

test('eval: --save, then --from gives the same scores without a model', async () => {
  const file = join(folder, 'run.jsonl');
  const first = await run('eval.ts', '--tags', tagsFile, notes, '--choose', '--save', file, '--thresholds', '0.5,0.8');

  assert.equal(first.code, 0, first.stderr);
  assert.equal(requests.length, 9); // warm-up, then 2 per note
  assert.equal((await readFile(file, 'utf8')).trim().split('\n').length, 4);
  assert.match(first.stdout, /right tag first +50\.0% \(2\/4\)/);
  assert.match(first.stdout, /one choice question +50\.0% \(2\/4\)/);
  assert.match(first.stdout, /none passed on 4/);

  const again = await run('eval.ts', '--tags', tagsFile, notes, '--from', file, '--thresholds', '0.5,0.8');

  assert.equal(requests.length, 0);
  assert.equal(again.stdout, first.stdout);

  const twice = await run('eval.ts', '--tags', tagsFile, notes, '--save', file);

  assert.equal(twice.code, 1); // never overwrites a run
  assert.match(twice.stderr, /EEXIST/);
});

test('a request that takes too long gives a clear error', async () => {
  const tagger = new DecisionTagger({ host, timeoutMs: 100 });

  await assert.rejects(tagger.tag('hang', ['a']), (error) => {
    assert.match(describeError(error, 'm', host), /did not answer in time/);

    return true;
  });
});
