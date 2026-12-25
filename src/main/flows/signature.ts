// What a signature is for: exactly what the person was shown, by a hash of the results and of the files the run has
// changed. The hash is worked out again when they sign, and one for anything else is refused.

import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { changedSince } from '../workspace';
import type { AskWhy } from './journal';
import { shownFor } from './material';
import type { RunState } from './state';

/** More names than anybody reads; the hash is of all of them */
const MAX_NAMED = 200;

/**
 * Who sits here, as far as the app can tell: the name of the user account. Nobody proves more to it than that, and the
 * record says so.
 */
export function localUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    return process.env.USER ?? '';
  }
}

export interface Shown {
  hash: string;
  /** The changed files, from the run's folder */
  files?: string[];
}

/** `edited`: the files the steps' own tools changed (git may not know them) */
export async function whatIsShown(state: RunState, step: string, why: AskWhy, edited: Iterable<string>): Promise<Shown> {
  const files = await changedSince(state.cwd, state.base ?? { dirty: {} }, edited);
  const { shows } = shownFor(state, step, why);
  const hash = createHash('sha256').update(JSON.stringify([step, why, shows, files])).digest('hex').slice(0, 32);
  const names = Object.keys(files).map((f) => {
    const rel = path.relative(state.cwd, f);
    return rel.startsWith('..') ? f : rel;
  });
  return { hash, ...(names.length ? { files: names.length > MAX_NAMED ? [...names.slice(0, MAX_NAMED), `and ${names.length - MAX_NAMED} more`] : names } : {}) };
}
