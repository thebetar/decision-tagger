// Number options shared by cli.ts and eval.ts.

export class UsageError extends Error {}

export function parseProbability(option: string, value: string): number {
  const n = value.trim() === '' ? NaN : Number(value);

  if (!(n >= 0 && n <= 1)) {
    throw new UsageError(`${option} must be between 0 and 1, got "${value}".`);
  }

  return n;
}

export function parseWhole(option: string, value: string, min: number): number {
  const n = value.trim() === '' ? NaN : Number(value);

  if (!(Number.isInteger(n) && n >= min)) {
    throw new UsageError(`${option} must be a whole number of at least ${min}, got "${value}".`);
  }

  return n;
}
