// What the guard looks up on the disk while it judges one call: a line names the same folders many times, and several
// rules ask about each. Kept until that one decision is made and no longer: the next call may have changed it.

import fs from 'node:fs';

let seen: Map<string, unknown> | null = null;
/** The most places that are looked up for one decision: the guard asks about a command that names more (MANY_REASON) */
const MOST_PLACES = 5000;
let places = 0;

/** Runs `judge`, which waits for nothing: what it looks up on the disk is looked up once */
export function oneLook<T>(judge: () => T): T {
  if (seen) return judge();
  seen = new Map();
  places = 0;
  try {
    return judge();
  } finally {
    seen = null;
  }
}

/** `look`, unless it was looked up for this decision already. `kind`: what is asked, about `what` */
export function lookedUp<T>(kind: string, what: string, look: () => T): T {
  if (!seen) return look();
  const key = `${kind} ${what}`;
  if (!seen.has(key)) seen.set(key, look());
  return seen.get(key) as T;
}

/** Whether one place more may be looked up; what comes after that is taken as it is written, */
export const oneMore = (): boolean => !seen || ++places <= MOST_PLACES;
/** and nobody can say of all of them where they are */
export const tooMany = (): boolean => !!seen && places > MOST_PLACES;

/** A list that is made once for a decision */
export const onceEach = <T>(kind: string, list: () => T) => (): T => lookedUp(kind, '', list);

/** The entries of a folder; none when it cannot be read */
export const entriesOf = (dir: string): fs.Dirent[] =>
  lookedUp('entries', dir, () => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  });

/** True for a folder, by a link too */
export const isFolder = (p: string): boolean =>
  lookedUp('folder', p, () => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  });

/** … by their names */
export const namedIn = (dir: string): Map<string, fs.Dirent> => lookedUp('named', dir, () => new Map(entriesOf(dir).map((e) => [e.name, e])));
