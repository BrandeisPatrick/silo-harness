// What a signature is for: exactly what the person was shown, by a hash of the results and of the files the run has
// changed. The hash is worked out again when they sign, and one for anything else is refused.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changedSince, contentHash, type Listing, type markProject, type ProjectMark } from '../workspace';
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
  /** For each of `files`, a few letters of what it holds, to say later which of them changed */
  sums?: string[];
  /** Which changes the signature does not cover, in words */
  uncovered?: string;
}

/** What the files of the project were when the run began, beside its journal: too much for a line of it. Gone when the run is over. */
const LISTING = 'files.json';
/** The records written of this run, by their path, and the hash of each: what the app wrote is no change of the project */
const WRITTEN = 'records.json';

const sum = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

const readJson = <T>(file: string): T | undefined => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
};

export type Base = ProjectMark & { listing?: string };

/** The project as it is now, for the first line of a run (or of its copy); `dir`: the run's folder. What cannot be kept is not covered, and the signature says so. */
export function keepBase(dir: string, { mark, listing }: Awaited<ReturnType<typeof markProject>>): Base {
  if (!listing) return mark;
  const text = JSON.stringify(listing);
  try {
    fs.writeFileSync(path.join(dir, LISTING), text, { mode: 0o600 });
    return { ...mark, listing: sum(text) };
  } catch (err) {
    console.warn('[flows] could not keep the list of files:', err);
    return mark;
  }
}

export const dropListing = (dir: string): void => fs.rmSync(path.join(dir, LISTING), { force: true });

function listingFor(dir: string, base: Base): Listing | undefined {
  if (!base.listing) return undefined;
  try {
    const text = fs.readFileSync(path.join(dir, LISTING), 'utf8');
    return sum(text) === base.listing ? (JSON.parse(text) as Listing) : undefined;
  } catch {
    return undefined;
  }
}

/** A record of the run in `dir` was written to `file` */
export function noteRecord(dir: string, file: string, text: string): void {
  const all = path.join(dir, WRITTEN);
  try {
    fs.writeFileSync(all, JSON.stringify({ ...readJson<Record<string, string>>(all), [fs.realpathSync(file)]: contentHash(text) }), { mode: 0o600 });
  } catch (err) {
    console.warn('[flows] could not note where a record is:', err);
  }
}

/** `dir`: the run's folder; `edited`: the files the steps' own tools changed (git may not know them); `skip`: the app's own folders */
export async function whatIsShown(state: RunState, step: string, why: AskWhy, o: { dir: string; edited: Iterable<string>; skip: string[] }): Promise<Shown> {
  const base = state.base ?? { dirty: {} };
  const { files, uncovered } = await changedSince(state.cwd, base, listingFor(o.dir, base), o.edited, o.skip);
  for (const [file, hash] of Object.entries(readJson<Record<string, string>>(path.join(o.dir, WRITTEN)) ?? {})) if (files[file] === hash) delete files[file];
  const { shows } = shownFor(state, step, why);
  const hash = sum(JSON.stringify([step, why, shows, files, ...(uncovered ? [uncovered] : [])]));
  const all = Object.entries(files).map(([f, held]) => {
    const rel = path.relative(state.cwd, f);
    return { name: rel.startsWith('..') ? f : rel, sum: sum(held).slice(0, 12) };
  });
  const names = all.slice(0, MAX_NAMED);
  return {
    hash,
    ...(all.length ? { files: [...names.map((f) => f.name), ...(all.length > MAX_NAMED ? [`and ${all.length - MAX_NAMED} more`] : [])], sums: names.map((f) => f.sum) } : {}),
    ...(uncovered ? { uncovered } : {}),
  };
}

/** What is new since a person was shown it, by name as far as names were kept: "a.csv and b.csv changed" */
export function whatChanged(before: Shown, now: Shown): string {
  const sums = (s: Shown) => new Map((s.sums ?? []).map((x, i) => [s.files![i], x]));
  const [was, is] = [sums(before), sums(now)];
  const names = [...new Set([...was.keys(), ...is.keys()])].filter((f) => was.get(f) !== is.get(f));
  if (!names.length) return before.uncovered === now.uncovered ? 'A file changed' : 'Something changed';
  return `${names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more files` : names.join(' and ')} changed`;
}
