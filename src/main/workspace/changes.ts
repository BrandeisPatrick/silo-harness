// Change tracker: what the agent changed in a session (snapshots taken before the first write/edit of each
// file) plus anything else git sees as changed in the repositories of the session's folders.

import fs from 'node:fs';
import path from 'node:path';
import type { ChangeDiff, ChangeEntry, ChangePart } from '../../shared/types';
import { diskOf, git } from '../machines';
import { isOfficePath } from '../office';
import { decodeText, encodeText, isBinary, machinePath, onMachine, type TextEncoding, trashCopy } from '../platform';
import { undoPart } from './change-parts';
import { type Lines, officeLines } from './office-text';
import { MAX_COPY } from './copies';
import { asLeft, isKept, markOf, MAX_SNAPSHOT, originalMark, originalOf, readNow, realFile as canon, replaceFile, setLeft, type Snapshot, snapshotOf } from './snapshots';

export interface TrackedSession {
  id: string;
  changes?: Record<string, Snapshot>;
  /** Files its commands wrote (Session.byCommand) */
  byCommand?: string[];
  /** Other folders it works in (Session.folders) */
  folders?: string[];
  /** Its checkpoints: which files something else changed after them (sessions/checkpoints.ts) */
  turns?: { others?: string[] }[];
}

/**
 * A file's text now: undefined when it is missing, null when it is binary or too large. `office`: a Word, Excel or
 * PowerPoint file, whose bytes `text` has here (as a snapshot does); the text in it is another question (shown())
 */
type Text = { text: string; encoding: TextEncoding; office?: Buffer } | null | undefined;

/** The most of a file that is read to compare it. A document is mostly its pictures: its text is little, whatever its size */
const most = (file: string, documents: number): number => (isOfficePath(file) ? documents : MAX_SNAPSHOT);

const asText = (file: string, buf: Buffer, documents = MAX_SNAPSHOT): Text => {
  if (buf.length > most(file, documents)) return null;
  if (!isBinary(buf)) return decodeText(buf);
  return isOfficePath(file) ? { text: buf.toString('latin1'), encoding: 'latin1', office: buf } : null;
};

/** The text to compare and to show of one side: null when it has none */
const shown = async (file: string, t: NonNullable<Text>): Promise<Lines | null> => (t.office ? officeLines(file, t.office) : { text: t.text });

function readText(file: string, documents = MAX_SNAPSHOT): Text {
  try {
    if (fs.statSync(file).size > most(file, documents)) return null;
    return asText(file, fs.readFileSync(file), documents);
  } catch {
    return undefined;
  }
}

/**
 * The same for a file that may be on another machine. One that cannot be reached throws: it is not missing. `documents`:
 * how large a document may be, which is more for one the session changed than for all that git sees
 */
async function contentOf(file: string, documents = MAX_SNAPSHOT): Promise<Text> {
  if (!onMachine(file)) return readText(file, documents);
  const { disk, at } = diskOf(file);
  const st = await disk.stat(at);
  if (!st) return undefined;
  if (st.kind !== 'file' || st.size > most(file, documents)) return null;
  return asText(file, await disk.read(at), documents);
}

export const textOf = async (file: string): Promise<string | null | undefined> => {
  const c = await contentOf(file);
  return c && ((await shown(file, c))?.text ?? null);
};

export function splitLines(s: string): string[] {
  if (!s) return [];
  return s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

/** Added/removed line counts between two texts (LCS for moderate sizes, line-multiset otherwise). */
export function countDiff(a: string, b: string): { additions: number; deletions: number } {
  const x = splitLines(a);
  const y = splitLines(b);
  if (x.length * y.length <= 4_000_000) {
    const m = x.length;
    const n = y.length;
    let prev = new Uint32Array(n + 1);
    let cur = new Uint32Array(n + 1);
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
      [prev, cur] = [cur, prev];
    }
    const lcs = prev[n];
    return { additions: n - lcs, deletions: m - lcs };
  }
  const counts = new Map<string, number>();
  for (const l of x) counts.set(l, (counts.get(l) ?? 0) + 1);
  let same = 0;
  for (const l of y) {
    const c = counts.get(l) ?? 0;
    if (c > 0) {
      same++;
      counts.set(l, c - 1);
    }
  }
  return { additions: y.length - same, deletions: x.length - same };
}

const topCache = new Map<string, { at: number; top: string | null }>();

/** The repository root for a directory, or null (cached for a few seconds). */
export async function gitTop(cwd: string): Promise<string | null> {
  const hit = topCache.get(cwd);
  if (hit && Date.now() - hit.at < 3000) return hit.top;
  let top: string | null = null;
  try {
    top = (await git(['rev-parse', '--show-toplevel'], cwd)).trim() || null;
    const there = onMachine(cwd);
    if (top && there) top = machinePath(there.host, top);
  } catch {
    top = null;
  }
  topCache.set(cwd, { at: Date.now(), top });
  return top;
}

export interface GitInfo {
  /** The repository's root folder, or null when the folder is not in a git repository */
  root: string | null;
  /** "owner/name" from the origin remote's URL, when it has that shape */
  repository: string | null;
  /** The branch checked out, or null (no repository, or a detached HEAD) */
  branch: string | null;
}

/** "owner/name" from a remote URL: https://host/owner/name(.git), git@host:owner/name(.git), ssh://git@host/owner/name */
export function repoFromRemote(url: string): string | null {
  const s = String(url || '').trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?[^/]+\/|[^@/\s]+@[^:/\s]+:)([^\s]+)$/i.exec(s);
  if (!m) return null;
  const parts = m[1].split('/').filter(Boolean);
  if (parts.length < 2) return null;
  return parts.slice(-2).join('/');
}

const infoCache = new Map<string, { at: number; info: GitInfo }>();

/** A branch was made or switched to: what gitInfo() keeps is old */
export const forgetGitInfo = (): void => infoCache.clear();

/** The repository, its origin as owner/name and the branch, for the Environment section (cached for a few seconds). */
export async function gitInfo(cwd: string): Promise<GitInfo> {
  const none: GitInfo = { root: null, repository: null, branch: null };
  if (!cwd) return none;
  const hit = infoCache.get(cwd);
  if (hit && Date.now() - hit.at < 3000) return hit.info;
  const root = await gitTop(cwd);
  let info = none;
  if (root) {
    const [branch, origin] = await Promise.all([
      git(['symbolic-ref', '--quiet', '--short', 'HEAD'], root).then((s) => s.trim() || null, () => null),
      git(['config', '--get', 'remote.origin.url'], root).then((s) => s.trim(), () => ''),
    ]);
    info = { root, repository: origin ? repoFromRemote(origin) : null, branch };
  }
  infoCache.set(cwd, { at: Date.now(), info });
  return info;
}

export interface GitFile {
  abs: string;
  status: ChangeEntry['status'];
  untracked: boolean;
  /** Added to git's index (or in a conflict): the last commit may not have it */
  staged?: true;
}

export async function gitChangedFiles(top: string): Promise<GitFile[]> {
  const out = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], top);
  const files: GitFile[] = [];
  for (const entry of out.split('\0')) {
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const rel = entry.slice(3);
    if (!rel || rel.endsWith('/')) continue;
    const abs = path.join(top, rel);
    if (xy === '??') files.push({ abs, status: 'added', untracked: true });
    else if (xy.includes('D')) files.push({ abs, status: 'deleted', untracked: false, ...(/[AU]/.test(xy) ? { staged: true } : {}) });
    else if (/[AU]/.test(xy)) files.push({ abs, status: xy.includes('A') ? 'added' : 'modified', untracked: false, staged: true });
    else if (xy === '!!') continue;
    else files.push({ abs, status: 'modified', untracked: false });
  }
  return files;
}

export async function gitNumstat(top: string): Promise<Map<string, { additions: number; deletions: number; binary: boolean }>> {
  const map = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  let out = '';
  try {
    out = await git(['diff', '--numstat', '-z', '--no-renames', 'HEAD', '--'], top);
  } catch {
    try {
      out = await git(['diff', '--numstat', '-z', '--no-renames', '--'], top); // no commits yet
    } catch {
      return map;
    }
  }
  // (-z: git quotes a name with an accent or a space otherwise)
  for (const line of out.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t([^]+)$/.exec(line);
    if (!m) continue;
    const binary = m[1] === '-';
    map.set(path.join(top, m[3]), { additions: binary ? 0 : Number(m[1]), deletions: binary ? 0 : Number(m[2]), binary });
  }
  return map;
}

/** A file's text in the last commit ('' when it is not there), null when it has none */
async function gitHeadContent(top: string, rel: string): Promise<Lines | null> {
  const bytes = isOfficePath(rel);
  try {
    const said = await git(['show', `HEAD:${rel.split(path.sep).join('/')}`], top, { bytes });
    if (!bytes) return isBinary(Buffer.from(said, 'utf8')) ? null : { text: said };
    const was = asText(rel, Buffer.from(said, 'latin1'), MAX_COPY);
    return was ? await shown(rel, was) : null;
  } catch (err) {
    // (more than git is let say: it is there, and has no text here)
    return /maxBuffer/.test((err as Error).message) ? null : { text: '' };
  }
}

const holds = (dir: string, abs: string): boolean => abs === dir || abs.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** A file by its path from the working directory, in the session's other folders too (../api/main.ts); any other whole */
function relTo(session: TrackedSession, cwd: string, abs: string): string {
  const rel = path.relative(cwd, abs);
  return rel && (!rel.startsWith('..') || session.folders?.some((f) => holds(canon(f), abs))) ? rel : abs;
}

/** The repositories of the session's folders, that of `cwd` first */
export async function repositories(session: Pick<TrackedSession, 'folders'>, cwd: string): Promise<string[]> {
  const tops = await Promise.all([canon(cwd), ...(session.folders ?? []).map(canon)].map((d) => gitTop(d).catch(() => null)));
  return [...new Set(tops.filter((t): t is string => !!t))];
}

/** The one of them a file is in: the innermost */
async function repositoryFor(session: TrackedSession, cwd: string, abs: string): Promise<string> {
  const top = (await repositories(session, cwd)).filter((t) => holds(t, abs)).sort((a, b) => b.length - a.length)[0];
  if (!top) throw new Error(`${relTo(session, cwd, abs)} is not tracked in this session.`);
  return top;
}

/** What stood in a session's file and what does now, to compare; null when one of the two has no text */
async function sidesOf(abs: string, snap: Snapshot, current: Text): Promise<[Lines, Lines] | null> {
  if (!isKept(snap) || current === null) return null;
  let before: Text;
  try {
    const was = originalOf(snap);
    before = was ? asText(abs, was, MAX_COPY) : undefined;
  } catch {
    return null;
  }
  const [a, b] = await Promise.all([before, current].map((t) => (t ? shown(abs, t) : t === null ? null : { text: '' })));
  return a && b ? [a, b] : null;
}

/** `current`: the file's text now (contentOf). `sides`: both texts, for the counts; without them the entry has none */
function sessionEntry(session: TrackedSession, cwd: string, abs: string, snap: Snapshot, current: Text, sides: [Lines, Lines] | null): ChangeEntry | null {
  const exists = current !== undefined;
  if (!isKept(snap)) {
    // unknown baseline: show it as modified if it exists, deleted otherwise, without counts
    return { path: abs, relPath: relTo(session, cwd, abs), status: exists ? 'modified' : 'deleted', additions: 0, deletions: 0, source: 'session' };
  }
  if (snap.original === null && !snap.copy) {
    if (!exists) return null; // created and removed again
    const { additions } = countDiff('', sides?.[1].text ?? '');
    return { path: abs, relPath: relTo(session, cwd, abs), status: 'added', additions, deletions: 0, source: 'session' };
  }
  if (!exists) return { path: abs, relPath: relTo(session, cwd, abs), status: 'deleted', additions: 0, deletions: splitLines(sides?.[0].text ?? '').length, source: 'session' };
  if (current === null) {
    // Not text, or too large: it is as it was when the session itself put it back (Undo)
    if (snap.wrote && snap.wrote === originalMark(snap)) return null;
    return { path: abs, relPath: relTo(session, cwd, abs), status: 'modified', additions: 0, deletions: 0, source: 'session' };
  }
  if (snap.copy ? current.office && markOf(current.office) === originalMark(snap) : current.text === snap.original && (current.encoding === 'latin1') === Boolean(snap.latin1)) return null;
  const { additions, deletions } = countDiff(sides?.[0].text ?? '', sides?.[1].text ?? '');
  return { path: abs, relPath: relTo(session, cwd, abs), status: 'modified', additions, deletions, source: 'session' };
}

/** Changed files: the session's snapshot entries that differ now, then git-only entries, sorted by relPath. */
export async function listChanges(session: TrackedSession, rawCwd: string): Promise<ChangeEntry[]> {
  const cwd = canon(rawCwd);
  const entries: ChangeEntry[] = [];
  const covered = new Set<string>();
  const mine = Object.entries(session.changes ?? {}).map(([key, snap]) => ({ abs: canon(key), snap }));
  const texts = await Promise.all(
    mine.map(async ({ abs, snap }) => {
      const now = await contentOf(abs, MAX_COPY);
      return { now, sides: await sidesOf(abs, snap, now) };
    }),
  );
  for (const [i, { abs, snap }] of mine.entries()) {
    covered.add(abs);
    const e = sessionEntry(session, cwd, abs, snap, texts[i].now, texts[i].sides);
    if (e) entries.push(e);
  }
  for (const top of await repositories(session, cwd)) {
    try {
      const [files, stats] = await Promise.all([gitChangedFiles(top), gitNumstat(top)]);
      for (const f of files) {
        if (covered.has(f.abs)) continue;
        covered.add(f.abs);
        let additions = 0;
        let deletions = 0;
        if (f.untracked) {
          const text = await textOf(f.abs);
          additions = typeof text === 'string' ? splitLines(text).length : 0;
        } else if (isOfficePath(f.abs)) {
          // (to git it is binary, without lines to count)
          const [was, now] = await Promise.all([gitHeadContent(top, path.relative(top, f.abs)), textOf(f.abs)]);
          if (was !== null && now !== null) ({ additions, deletions } = countDiff(was.text, now ?? ''));
        } else {
          const s = stats.get(f.abs);
          if (s) ({ additions, deletions } = s);
        }
        entries.push({ path: f.abs, relPath: relTo(session, cwd, f.abs), status: f.status, additions, deletions, source: 'git' });
      }
      // What git tracks and does not see as changed is committed (a file it ignores is neither)
      const open = new Set(files.map((f) => f.abs));
      const quietOnes = entries.filter((e) => e.source === 'session' && !open.has(e.path) && e.path.startsWith(top + path.sep));
      if (quietOnes.length) {
        const tracked = new Set((await git(['--literal-pathspecs', 'ls-files', '-z', '--', ...quietOnes.map((e) => path.relative(top, e.path))], top)).split('\0').map((p) => path.join(top, p)));
        for (const e of quietOnes) if (tracked.has(e.path)) e.committed = true;
      }
    } catch (err) {
      console.warn('[changes] git listing failed:', err);
    }
  }
  // The session's own folder first
  const away = (e: ChangeEntry) => Number(e.relPath.startsWith('..') || path.isAbsolute(e.relPath));
  return entries.sort((a, b) => away(a) - away(b) || a.relPath.localeCompare(b.relPath));
}

/** Another machine's clock may be a little behind this one's */
const CLOCKS_MS = 60_000;

/**
 * Those only git tells of that were written since: what a command of a run made, not what lay there uncommitted before
 * it. By when the file itself was changed, as a copy can bring an older date along. One that is gone was not written.
 */
export async function writtenSince(list: ChangeEntry[], since: number): Promise<string[]> {
  const later = async ({ path: file }: ChangeEntry): Promise<boolean> => {
    if (!onMachine(file)) return (await fs.promises.stat(file)).ctimeMs >= since;
    const { disk, at } = diskOf(file);
    return ((await disk.stat(at))?.mtimeMs ?? 0) >= since - CLOCKS_MS;
  };
  const open = list.filter((e) => e.source === 'git' && e.status !== 'deleted');
  const were = await Promise.all(open.map((e) => later(e).catch(() => false)));
  return open.filter((_, i) => were[i]).map((e) => e.path);
}

/** Of what changed, what these sessions wrote, with their file tools or a command: the first is the one `list` is of */
export const writtenBy = (list: ChangeEntry[], sessions: TrackedSession[]): ChangeEntry[] =>
  list.filter((e) => e.source === 'session' || sessions.some((s) => s.byCommand?.includes(e.path) || snapshotOf(s, e.path)));

/** Number of snapshot-tracked files that currently differ from their original (cheap enough for metadata). */
export function changedFileCount(session: TrackedSession, rawCwd: string): number {
  const cwd = canon(rawCwd);
  let n = 0;
  for (const [key, snap] of Object.entries(session.changes ?? {})) if (sessionEntry(session, cwd, canon(key), snap, readText(canon(key)), null)) n++;
  return n;
}

export async function diffOf(session: TrackedSession, rawCwd: string, absPath: string): Promise<ChangeDiff> {
  const cwd = canon(rawCwd);
  const abs = canon(absPath);
  const snap = snapshotOf(session, abs);
  const now = await contentOf(abs, MAX_COPY);
  /** What is compared is the text in the file, not the file's own lines */
  const inside = isOfficePath(abs) ? { inside: true as const } : {};
  if (snap) {
    const sides = await sidesOf(abs, snap, now);
    const entry = sessionEntry(session, cwd, abs, snap, now, sides) ?? { path: abs, relPath: relTo(session, cwd, abs), status: 'modified' as const, additions: 0, deletions: 0, source: 'session' as const };
    const others = await othersIn(snap, abs).catch(() => true);
    return { ...entry, original: sides?.[0].text ?? '', current: sides?.[1].text ?? '', binary: !sides || undefined, ...inside, ...trackedIn(sides?.[0], sides?.[1]), ...(others ? { others: true as const } : {}) };
  }
  const top = await repositoryFor(session, cwd, abs);
  const rel = path.relative(top, abs);
  const original = await gitHeadContent(top, rel);
  const current = now && (await shown(abs, now));
  const binary = current === null || original === null;
  const status: ChangeEntry['status'] = now === undefined ? 'deleted' : original?.text !== '' ? 'modified' : 'added';
  const counts = binary ? { additions: 0, deletions: 0 } : countDiff(original.text, current?.text ?? '');
  return { path: abs, relPath: relTo(session, cwd, abs), status, ...counts, source: 'git', original: binary ? '' : original.text, current: binary ? '' : current?.text ?? '', binary: binary || undefined, ...inside, ...(binary ? {} : trackedIn(original, current)) };
}
const trackedIn = (was?: Lines, now?: Lines | null): Pick<ChangeDiff, 'tracked'> => (was?.tracked || now?.tracked ? { tracked: { original: was?.tracked ?? {}, current: now?.tracked ?? {} } } : {});

/** Whether the file may hold work that is not the session's own */
const othersIn = async (snap: Snapshot, abs: string): Promise<boolean> => snap.others === true || !asLeft(snap, await readNow(abs));

/**
 * Puts the file back the way it was before this session (or before the last commit for git-only entries). What is there
 * now goes to the Trash; when it cannot, the file stays. `agreed`: the user knows that something else changed it too.
 */
export async function revertChange(session: TrackedSession, rawCwd: string, absPath: string, agreed = false): Promise<ChangeEntry[]> {
  const cwd = canon(rawCwd);
  const abs = canon(absPath);
  const name = relTo(session, cwd, abs);
  const snap = snapshotOf(session, abs);
  const putBack = async (next: Buffer | null) => {
    if (!(await replaceFile(abs, await readNow(abs), next, true))) throw new Error(`${name} has changed since. Look at the diff again.`);
  };
  if (snap) {
    // (throws when there is nothing to put back)
    const original = originalOf(snap);
    if (!agreed && (await othersIn(snap, abs))) throw new Error(`Something else has changed ${name} since. Look at the diff again.`);
    await putBack(original);
    setLeft(snap, original);
    // What others did to it is in the Trash: nothing of theirs is left there to ask about
    delete snap.others;
    for (const t of session.turns ?? []) if (t.others) t.others = t.others.filter((f) => f !== abs);
    return listChanges(session, cwd);
  }
  const top = await repositoryFor(session, cwd, abs);
  const rel = path.relative(top, abs);
  const files = await gitChangedFiles(top);
  const f = files.find((x) => x.abs === abs);
  if (!f) throw new Error(`${name} has no git changes to undo.`);
  if (f.untracked) await putBack(null);
  else if (f.staged && !(await git(['cat-file', '-e', `HEAD:${rel.split(path.sep).join('/')}`], top).then(() => true, () => false))) {
    // A new file that is staged: the last commit has none to check out
    await putBack(null);
    await git(['--literal-pathspecs', 'rm', '--cached', '--quiet', '--force', '--', rel], top);
  } else {
    const now = await readNow(abs);
    if (now) await trashCopy(path.basename(diskOf(abs).at), now);
    await git(['--literal-pathspecs', 'checkout', 'HEAD', '--', rel], top, { asked: true });
  }
  return listChanges(session, cwd);
}

/** The file as it was before a change was undone, per session (the last one only, in memory) */
const undone = new Map<string, { abs: string; before: Buffer; after: Buffer }>();

/** Undoes one change of a file, against the version diffOf() compares it with, and leaves its other changes. */
export async function undoChangePart(session: TrackedSession, rawCwd: string, absPath: string, part: ChangePart): Promise<ChangeEntry[]> {
  const { path: abs, relPath, status, original, binary, inside } = await diffOf(session, rawCwd, absPath);
  if (inside) throw new Error(`One change of ${relPath} cannot be undone here: undo the whole file, or change it in its own app.`);
  if (binary) throw new Error(`${relPath} is not text.`);
  if (status !== 'modified') throw new Error(`${relPath} was ${status}: undo the whole file.`);
  const { disk, at } = diskOf(abs);
  const before = await disk.read(at);
  const { text, encoding } = decodeText(before);
  const next = undoPart(original, text, part);
  if (next === null) throw new Error(`${relPath} has changed since. Look at the diff again.`);
  // (git's version of a file in another encoding was read as UTF-8: its characters have no byte to go back to)
  const after = encodeText(next, encoding);
  if (!after) throw new Error(`${relPath} is not UTF-8 text, so one change of it cannot be undone here. Undo the whole file.`);
  // Written only over what was read: nothing the agent writes meanwhile is lost
  if (!(await disk.swap(at, before, after))) throw new Error(`${relPath} has changed since. Look at the diff again.`);
  stillOwn(session, abs, before, after);
  undone.set(session.id, { abs, before, after });
  return listChanges(session, rawCwd);
}

/** The user undid a change in the window: a file that held only the session's work still does */
function stillOwn(session: TrackedSession, abs: string, before: Buffer, after: Buffer): void {
  const snap = snapshotOf(session, abs);
  if (snap && asLeft(snap, before)) setLeft(snap, after);
}

/** Puts back what undoChangePart() last undid in the session. */
export async function putChangeBack(session: TrackedSession, rawCwd: string): Promise<ChangeEntry[]> {
  const u = undone.get(session.id);
  undone.delete(session.id);
  if (!u) throw new Error('There is nothing to put back.');
  const { disk, at } = diskOf(u.abs);
  if (!(await disk.swap(at, u.after, u.before))) throw new Error(`${relTo(session, canon(rawCwd), u.abs)} has changed since.`);
  stillOwn(session, u.abs, u.after, u.before);
  return listChanges(session, rawCwd);
}
