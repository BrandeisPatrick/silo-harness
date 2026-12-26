// What a signature is for: exactly what the person was shown, by a hash of the results and of the files the run has
// changed. The hash is worked out again when they sign, and one for anything else is refused.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlowFileChange, FlowFiles, FlowLeftOut, FlowOthers } from '../../shared/flows';
import { type Changed, changedSince, contentHash, holds, type Listing, type markProject, NAMED_LEFT, type ProjectMark } from '../workspace';
import type { AskWhy } from './journal';
import { shownFor, throughLines } from './material';
import { type Others, othersOf } from './meanwhile';
import { type RunState, signedBefore } from './state';

/** More names than anybody reads. The page has the whole list too, and the hash is of all of it */
const MAX_NAMED = 200;
/** So many files of a folder git ignores are named; of more, only the folder and their number: they come from a build */
const NAMED_IGNORED = 5;
const MAX_FOLDERS = 50;
/** By how likely they matter to who signs */
const HOW = ['changed', 'new', 'deleted'];

/**
 * Who sits here, as far as the app can tell: the name of the user account. Nobody proves more to it than that, and the
 * record says so. An account without a name (a container's) has its number: a variable that says who one is can say
 * anything.
 */
export function localUser(): string {
  let name: string;
  try {
    name = os.userInfo().username;
  } catch {
    name = `uid ${process.getuid?.() ?? '?'}`;
  }
  return mapped() ? `${name}${MAPPED}` : name;
}

/** On Linux anybody can start a program as whatever account they like, in a user namespace of their own (`unshare`): the name is worth nothing there */
export const MAPPED = ' (user namespace)';
function mapped(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    return !/^\s*0\s+0\s+4294967295\s*$/.test(fs.readFileSync('/proc/self/uid_map', 'utf8'));
  } catch {
    return false;
  }
}

export interface Shown extends FlowFiles {
  hash: string;
  /** Which changes the signature does not cover, in words */
  uncovered?: string;
  /** What is installed, or what the flow's file says, is not what the run goes by (release.ts) */
  flowNow?: string;
}

/** A changed file, with what stands for its contents ('' where they do not count) */
export type Listed = FlowFileChange & { sum: string };

/** What the files of the project were when the run began, beside its journal: too much for a line of it. Gone when the run is over. */
const LISTING = 'files.json';
/** Every file that changed, as the person who is asked now was shown it. Goes with the list above */
export const CHANGED = 'changed.json';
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

/** The one another run began with, for a run that goes on from it; its list of files is copied, if that run has it still */
export function sameBase(from: string, to: string, base: Base | undefined): Base | undefined {
  if (base?.listing) {
    try {
      fs.copyFileSync(path.join(from, LISTING), path.join(to, LISTING));
    } catch {
      /* it is gone with the end of that run: the signature says what it does not cover */
    }
  }
  return base;
}

export function dropListing(dir: string): void {
  for (const f of [LISTING, CHANGED]) fs.rmSync(path.join(dir, f), { force: true });
}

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

/** From the run's folder; whole when it lies outside */
export function named(cwd: string, p: string): string {
  const rel = path.relative(cwd, p);
  return rel.startsWith('..') ? p.replace(/\/$/, '') : rel;
}

/** As the page tells of them: a name or a number for every one (FlowFiles), those that matter most first */
function arranged(all: Changed[], cwd: string, edited: Set<string>): { all: Listed[] } & FlowFiles {
  const found = all.map((c) => ({ name: named(cwd, c.path), how: c.how, sum: sum(c.hash), ...(c.ignored === undefined ? {} : { ignored: true as const }), of: c.ignored, own: edited.has(c.path) }));
  // A file that lies alone says more than one of a thousand in a folder that a build wrote
  const top = (f: { name: string }): string => f.name.slice(0, f.name.indexOf('/') + 1);
  const crowd = new Map<string, number>();
  for (const f of found) crowd.set(top(f), (crowd.get(top(f)) ?? 0) + 1);
  found.sort((a, b) => Number(a.ignored ?? false) - Number(b.ignored ?? false) || HOW.indexOf(a.how) - HOW.indexOf(b.how) || crowd.get(top(a))! - crowd.get(top(b))! || (a.name < b.name ? -1 : 1));
  const groups = new Map<string, typeof found>();
  for (const f of found) {
    if (f.of === undefined || f.own) continue;
    if (!groups.has(f.of)) groups.set(f.of, []);
    groups.get(f.of)!.push(f);
  }
  const many = [...groups].filter(([, l]) => l.length > NAMED_IGNORED).sort(([, a], [, b]) => b.length - a.length);
  const folders = many.slice(0, MAX_FOLDERS).map(([of, l]) => ({ folder: of ? `${named(cwd, of) || '.'}/` : './', files: l.length }));
  const counted = new Set(many.flatMap(([, l]) => l));
  const single = found.filter((f) => !counted.has(f));
  const names = single.slice(0, MAX_NAMED);
  const more = found.length - names.length - folders.reduce((n, x) => n + x.files, 0);
  const how = Object.fromEntries(names.filter((f) => f.how !== 'changed').map((f) => [f.name, f.how as 'new' | 'deleted']));
  return {
    all: found.map(({ of: _of, own: _own, ...f }) => f),
    ...(names.length ? { files: names.map((f) => f.name) } : {}),
    ...(Object.keys(how).length ? { how } : {}),
    ...(folders.length ? { folders } : {}),
    ...(more ? { more } : {}),
  };
}

/** So many files of each of the others are named */
const NAMED_OTHERS = 20;
function byOthers(files: Listed[]): FlowOthers[] {
  const groups = new Map<string, string[]>();
  for (const f of files) groups.set(f.by!, [...(groups.get(f.by!) ?? []), f.name]);
  return [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([by, all]) => ({ by, files: all.slice(0, NAMED_OTHERS), ...(all.length > NAMED_OTHERS ? { more: all.length - NAMED_OTHERS } : {}) }));
}

/**
 * `dir`: the run's folder; `edited`: the files the steps' own tools changed (git may not know them); `skip`: the app's own
 * folders; `out`: files a person left out, which counts only for those git ignores now; `others`: who else may have
 * changed one; `flowNow`: what is to be said of the version it goes by, which is part of what is signed. `all`: the whole list
 */
export async function whatIsShown(state: RunState, step: string, why: AskWhy, o: { dir: string; edited: string[]; skip: string[]; out?: FlowLeftOut[]; others: () => Promise<Others>; flowNow?: string }): Promise<{ shown: Shown; all: Listed[] }> {
  const base = state.base ?? { dirty: {} };
  const listing = listingFor(o.dir, base);
  const { files, uncovered, left = [], refs = [] } = await changedSince(state.cwd, base, listing, o.edited, o.skip);
  const records = readJson<Record<string, string>>(path.join(o.dir, WRITTEN)) ?? {};
  const found = files.filter((f) => !records[f.path] || !holds(f.hash, records[f.path]));
  const follows = new Set(found.filter((f) => f.ignored === undefined).map((f) => named(state.cwd, f.path)));
  const out = (o.out ?? []).filter((x) => !follows.has(x.name));
  const isOut = new Set(out.map((x) => x.name));
  const theirs = await othersOf(state, found.filter((f) => !isOut.has(named(state.cwd, f.path))), base, listing, o.others);
  const changed = found.filter((f) => !isOut.has(named(state.cwd, f.path)) && !theirs.has(f.path));
  const { shows } = shownFor(state, step, why);
  const through = throughLines(state);
  const before = why === 'sign' ? signedBefore(state, step) : undefined;
  const hash = sum(JSON.stringify([step, why, shows, changed.map((f) => [f.path, f.hash]), ...(left.length ? [...left, ...refs] : uncovered ? [uncovered] : []), ...(out.length ? [{ out: [...isOut].sort() }] : []), ...(through.length ? [{ through }] : []), ...(before ? [{ before }] : []), ...(o.flowNow ? [{ flowNow: o.flowNow }] : [])]));
  const { all, ...told } = arranged(changed, state.cwd, new Set(o.edited));
  const without = found.filter((f) => isOut.has(named(state.cwd, f.path))).map((f): Listed => ({ name: named(state.cwd, f.path), how: f.how, ignored: true, out: true, sum: '' }));
  const apart = found.filter((f) => theirs.has(f.path)).map((f): Listed => ({ name: named(state.cwd, f.path), how: f.how, ...(f.ignored === undefined ? {} : { ignored: true as const }), by: theirs.get(f.path)!, sum: '' }));
  const unseen = left.map((f): Listed => ({ name: `${named(state.cwd, f) || '.'}${f.endsWith('/') ? '/' : ''}`, how: 'unseen', sum: '' }));
  return { shown: { hash, ...told, ...(left.length > NAMED_LEFT ? { left: left.length } : {}), ...(out.length ? { out } : {}), ...(apart.length ? { others: byOthers(apart) } : {}), ...(uncovered ? { uncovered } : {}), ...(o.flowNow ? { flowNow: o.flowNow } : {}) }, all: [...all, ...without, ...apart, ...unseen] };
}

/** Before a person is asked: the whole list, for the page and to say later which of them changed. A line for each file, to be read by hand too. */
export function keepChanged(dir: string, { hash }: Shown, all: Listed[]): void {
  try {
    fs.writeFileSync(path.join(dir, CHANGED), `{"hash":"${hash}","files":[\n${all.map((f) => JSON.stringify(f)).join(',\n')}\n]}\n`, { mode: 0o600 });
  } catch (err) {
    console.warn('[flows] could not keep the list of changed files:', err);
  }
}

/** The whole list a person was shown with this hash */
export function changedOf(dir: string, hash: string): Listed[] | undefined {
  const kept = readJson<{ hash: string; files: Listed[] }>(path.join(dir, CHANGED));
  return kept?.hash === hash ? kept.files : undefined;
}

/** The same as the window lists it */
export const toldOf = (dir: string, hash: string): FlowFileChange[] | undefined => changedOf(dir, hash)?.map(({ sum: _, ...f }) => f);

/** What is not as a person was shown it, by name; undefined: what that was is not known any more */
function moved(was: Listed[] | undefined, is: Listed[]): string[] | undefined {
  if (!was) return undefined;
  const sums = (l: Listed[]) => new Map(l.map((f) => [f.name, f.sum]));
  const [old, all] = [sums(was), sums(is)];
  // (one of others' that came or went is nothing they sign for; one that was theirs to sign and no longer is, or the other way round, is)
  return [...is.filter((f) => (f.by ? old.get(f.name) : old.get(f.name) !== f.sum)), ...was.filter((f) => !f.by && !all.has(f.name))].filter((f) => f.how !== 'unseen').map((f) => f.name);
}

const inWords = (names: string[]): string => `${names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more files` : names.join(' and ')} changed`;

/** What is new since a person was shown it: "a.csv and b.csv changed". `flow`: what its flow is from, in words */
export function whatChanged(before: Shown, was: Listed[] | undefined, now: Shown, is: Listed[], flow: string): string {
  const names = moved(was, is);
  if (names?.length) return inWords(names);
  return before.flowNow !== now.flowNow ? `${flow} changed` : !names && before.uncovered === now.uncovered ? 'A file changed' : 'Something changed';
}

/** Nothing is new but that another version is installed, or that the flow's file has changed */
export const onlyFlow = (before: Shown, was: Listed[] | undefined, now: Shown, is: Listed[]): boolean => before.flowNow !== now.flowNow && before.uncovered === now.uncovered && before.left === now.left && moved(was, is)?.length === 0;

/** The same when all they asked for is that other files are left out than before: '' when nothing else is new */
export function whatElseChanged(before: Shown, was: Listed[] | undefined, now: Shown, is: Listed[]): string {
  const asked = new Set([...(before.out ?? []), ...(now.out ?? [])].map((x) => x.name));
  const names = moved(was, is)?.filter((n) => !asked.has(n));
  return names?.length ? inWords(names) : names && before.uncovered === now.uncovered && before.left === now.left && before.flowNow === now.flowNow ? '' : 'Something changed';
}

/** So many files are offered at once to be left out: whoever leaves one out has read its name */
const MAY_LEAVE = 5;
/** Files git ignores that changed under the eyes of who was to sign. A program may be writing them, and then nobody ever could. */
export function mayLeave(was: Listed[] | undefined, is: Listed[]): string[] {
  const names = new Set(moved(was, is));
  return is.filter((f) => f.ignored && !f.out && !f.by && names.has(f.name)).slice(0, MAY_LEAVE).map((f) => f.name);
}
