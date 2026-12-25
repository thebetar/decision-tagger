// Tags text with a decision model: every tag becomes one yes/no ("noul")
// question, and the answer is the model's probability of "yes".

import { Ollama } from 'ollama';
import type { SystemOneNoulQuestion, SystemOneRequest, SystemOneResponse } from 'ollama';
import { readFile } from 'node:fs/promises';

export const DEFAULT_MODEL = 'tev1:4b';
export const DEFAULT_THRESHOLD = 0.8;
export const DEFAULT_MAX_TAGS = 3;
export const DEFAULT_MIN_TAGS = 1;
export const DEFAULT_HOST = 'http://127.0.0.1:11434';
export const DEFAULT_TIMEOUT_MS = 120_000; // per request, including loading the model
export const MAX_QUESTIONS = 64; // per System One request

// Tag name -> description. A null description means "use the name".
export type Tags = Record<string, string | null>;

export interface TagResult {
  tag: string;
  probability: number; // p(text is about this tag)
  applied: boolean; // see pickTags()
  forced: boolean; // applied only because of minTags: it is below the threshold
}

export interface ChoiceResult {
  choice: string; // the most likely option
  probabilities: Record<string, number>; // per option, they add up to 1
}

export interface TaggerOptions {
  model?: string;
  host?: string;
  threshold?: number;
  maxTags?: number; // apply at most this many tags (the most likely ones)
  minTags?: number; // apply at least this many tags, even below the threshold
  keepAlive?: string | number; // how long Ollama keeps the model loaded, e.g. '10m'
  maxChars?: number; // cut the text to this many characters (small models have short contexts)
  criteria?: boolean; // experimental: see buildQuestion()
  timeoutMs?: number; // give up on a request after this long
  client?: Pick<Ollama, 'systemone'>; // tests pass a fake client here
}

// The ollama library does not read OLLAMA_HOST by itself, so we pass it on.
export function ollamaHost(env: NodeJS.ProcessEnv = process.env): string {
  return env.OLLAMA_HOST || DEFAULT_HOST;
}

export async function loadTags(path: string): Promise<Tags> {
  const tags: unknown = JSON.parse(await readFile(path, 'utf8'));

  if (typeof tags !== 'object' || tags === null || Array.isArray(tags)) {
    throw new Error(`${path}: expected a JSON object of "tag": "description" pairs.`);
  }

  for (const [name, description] of Object.entries(tags)) {
    if (description !== null && typeof description !== 'string') {
      throw new Error(`${path}: the description of "${name}" must be a string or null.`);
    }
  }

  if (Object.keys(tags).length === 0) {
    throw new Error(`${path}: no tags.`);
  }

  return tags as Tags;
}

// One yes/no question for a tag. With `criteria`, the "; not ..." part of a
// description moves out of the question and into the meaning of "no".
export function buildQuestion(tag: string, description: string | null, criteria = false): SystemOneNoulQuestion {
  const full = description ?? tag;
  const [, about, not] = /^(.+?);\s*not\s+(.+)$/s.exec(full) ?? [];

  if (!criteria || !about || !not) {
    return { type: 'noul', instructions: `Is this text about ${full}?` };
  }

  return {
    type: 'noul',
    instructions: `Is this text about ${about}?`,
    criteria: { true: `The text is about ${about}`, false: `The text is about something else, such as ${not}` },
  };
}

// Question names must be short ASCII, so tags get the keys t0, t1, ... and are
// split into requests of at most MAX_QUESTIONS questions.
export function buildRequests(text: string, tags: Tags, model: string, criteria = false) {
  const entries = Object.entries(tags);
  const batches: { request: SystemOneRequest; keys: Map<string, string> }[] = [];

  for (let start = 0; start < entries.length; start += MAX_QUESTIONS) {
    const questions: SystemOneRequest['questions'] = {};
    const keys = new Map<string, string>(); // key -> tag

    entries.slice(start, start + MAX_QUESTIONS).forEach(([tag, description], i) => {
      const key = `t${start + i}`;
      keys.set(key, tag);
      questions[key] = buildQuestion(tag, description, criteria);
    });

    batches.push({ request: { model, state: text, questions }, keys });
  }

  return batches;
}

// Reads p(yes) per tag. `applied` and `forced` are set later, by tag().
export function readAnswers(response: SystemOneResponse, keys: Map<string, string>): TagResult[] {
  const results: TagResult[] = [];

  for (const [key, tag] of keys) {
    const answer = response.answers[key];

    if (answer?.type !== 'noul') {
      throw new Error(`The model gave no yes/no answer for tag "${tag}".`);
    }

    results.push({ tag, probability: answer.noul, applied: false, forced: false });
  }

  return results;
}

// Picks the tags to apply from results sorted by probability (highest first):
// those at or above the threshold, at most `maxTags` of them. If fewer than
// `minTags` pass, the most likely ones are applied anyway.
export function pickTags(sorted: TagResult[], threshold: number, maxTags: number, minTags: number): string[] {
  const passing = sorted.filter((r) => r.probability >= threshold).slice(0, maxTags);

  if (passing.length < minTags) {
    return sorted.slice(0, Math.min(minTags, maxTags)).map((r) => r.tag);
  }

  return passing.map((r) => r.tag);
}

// A fetch that gives up after `ms`.
function fetchWithTimeout(ms: number): typeof fetch {
  return (input, init) => {
    const timeout = AbortSignal.timeout(ms);

    return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
  };
}

// A decision model in Ollama that tags text.
export class DecisionTagger {
  readonly model: string;
  readonly threshold: number;
  readonly maxTags: number;
  readonly minTags: number;
  readonly maxChars: number | undefined;
  readonly keepAlive: string | number | undefined;
  readonly criteria: boolean;
  private readonly client: Pick<Ollama, 'systemone'>;

  constructor(options: TaggerOptions = {}) {
    this.model = options.model ?? DEFAULT_MODEL;
    this.threshold = options.threshold ?? DEFAULT_THRESHOLD;
    this.maxTags = options.maxTags ?? DEFAULT_MAX_TAGS;
    this.minTags = options.minTags ?? DEFAULT_MIN_TAGS;
    this.maxChars = options.maxChars;
    this.keepAlive = options.keepAlive;
    this.criteria = options.criteria ?? false;
    this.client =
      options.client ??
      new Ollama({
        host: options.host ?? ollamaHost(),
        fetch: fetchWithTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
  }

  // Returns every tag with its probability, highest first. `tags` is a tags
  // map, or just a list of names (for example built at runtime). Which tags
  // are applied follows the threshold, maxTags and minTags (see pickTags).
  async tag(text: string, tags: Tags | string[]): Promise<TagResult[]> {
    const state = this.maxChars ? text.slice(0, this.maxChars) : text;
    const tagMap: Tags = Array.isArray(tags) ? Object.fromEntries(tags.map((name) => [name, null])) : tags;

    const results: TagResult[] = [];

    for (const { request, keys } of buildRequests(state, tagMap, this.model, this.criteria)) {
      if (this.keepAlive !== undefined) {
        request.keep_alive = this.keepAlive;
      }

      const response = await this.client.systemone(request);
      results.push(...readAnswers(response, keys));
    }

    results.sort((a, b) => b.probability - a.probability);

    const applied = pickTags(results, this.threshold, this.maxTags, this.minTags);

    for (const result of results) {
      result.applied = applied.includes(result.tag);
      result.forced = result.applied && result.probability < this.threshold;
    }

    return results;
  }

  // Asks one choice question: which of the options fits the text best.
  // `options` maps a name (ASCII) to a description; null uses the name.
  async choose(text: string, options: Tags, question = 'Which of these best describes this text?'): Promise<ChoiceResult> {
    const count = Object.keys(options).length;

    if (count < 2 || count > 26) {
      throw new Error(`A choice question needs 2 to 26 options, got ${count}.`);
    }

    const state = this.maxChars ? text.slice(0, this.maxChars) : text;
    const request: SystemOneRequest = {
      model: this.model,
      state,
      questions: { choice: { type: 'choice', instructions: question, criteria: options } },
    };

    if (this.keepAlive !== undefined) {
      request.keep_alive = this.keepAlive;
    }

    const response = await this.client.systemone(request);
    const answer = response.answers.choice;

    if (answer?.type !== 'choice') {
      throw new Error('The model gave no answer to the choice question.');
    }

    return { choice: answer.choice, probabilities: answer.probabilities };
  }

  // Sends one tiny request, so the model is loaded before anything is timed.
  async warmUp(): Promise<void> {
    await this.tag('Warm-up.', ['test']);
  }
}

const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN']);

// Turns errors from Ollama into a message a person can act on.
export function describeError(error: unknown, model: string, host: string): string {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof Error && error.name === 'TimeoutError') {
    return `Ollama at ${host} did not answer in time.\nLoading a big model can take a while: try again, or raise --timeout.`;
  }

  // Node's fetch fails with "fetch failed" and puts the network error in `cause`.
  const cause = error instanceof Error ? error.cause : undefined;
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? String(cause.code) : '';

  if (message === 'fetch failed' || CONNECTION_ERROR_CODES.has(code)) {
    return (
      `Could not reach Ollama at ${host}${code ? ` (${code})` : ''}.\n` +
      `Is it running? Start it with "ollama serve" or open the Ollama app.\n` +
      `If Ollama runs somewhere else, set OLLAMA_HOST, e.g. OLLAMA_HOST=http://otherhost:11434`
    );
  }

  // The ollama library's ResponseError carries the HTTP status in status_code.
  const status = typeof error === 'object' && error !== null && 'status_code' in error ? Number(error.status_code) : 0;

  if (status === 404 && /model .* not found/.test(message)) {
    return `Model "${model}" is not downloaded.\nGet it with:  ollama pull ${model}`;
  }

  if (status === 404) {
    return `Ollama at ${host} has no decision endpoint (/v1/systemone): ${message}\nUpdate Ollama.`;
  }

  if (status === 400 && message.includes('decision model')) {
    return `"${model}" is not a decision model (${message}).\nDecision models: https://ollama.com/search?c=decision`;
  }

  if (status === 500 && /llama-server process has terminated|unsupported/.test(message)) {
    return `Ollama could not load "${model}": ${message}\nYour Ollama may be too old for this model. Update Ollama and try again.`;
  }

  if (status) {
    return `Ollama returned an error (HTTP ${status}): ${message}`;
  }

  return message;
}
