// Files of yours over a plugin's whose own one an update changed as well. Yours is used, so what its makers put right in
// theirs is not, and once the update is done nothing on the screen would say so: each is marked until you look at both
// changes or take the plugin's. <plugins>/.moved/<plugin>.json has the plugin's file as it was when yours was last held
// against it, since the version it is from may be gone by the time you look.

import fs from 'node:fs';
import path from 'node:path';
import type { PluginEdit, PluginMoved } from '../../shared/plugins';
import { isRecord, readJson, writeJsonAtomic } from '../platform';
import { digestOf, localFiles, localLayer, movedPath, PluginError, readInstalledFiles, versionDir } from '../workspace';
import { copyFiles, dropEmpty, type Edits, MAX_FILE_LINES, textAt } from './edits';
import { plain } from './plain';
import { textDiff } from './text-diff';

interface Mark {
  /** The plugin's own file then (digestOf); null: it had none of that name */
  was: string | null;
  /** … and its text, when it was one */
  text?: string;
  /** The version that changed it */
  version: string;
  /** You looked at both changes since */
  seen?: true;
}
export type Marks = Record<string, Mark>;

function readMarks(dir: string, name: string): Marks {
  try {
    const raw = readJson(movedPath(dir, name));
    return isRecord(raw) ? (raw as Marks) : {};
  } catch {
    return {};
  }
}

export function writeMarks(dir: string, name: string, marks: Marks): void {
  const file = movedPath(dir, name);
  if (!Object.keys(marks).length) return fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeJsonAtomic(file, marks, { mode: 0o600 });
}

function digestAt(file: string): string | undefined {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  return st?.isFile() ? digestOf(fs.readFileSync(file), st.mode) : undefined;
}

/**
 * The marks as an update leaves them; read before it, while the copy it replaces is there. `hash`: that copy's. `take`:
 * where the plugin's own is used from now on.
 */
export function marksAfter(dir: string, name: string, hash: string, edits: Edits | null, take: readonly string[], version: string): Marks {
  const marks = readMarks(dir, name);
  for (const file of take) delete marks[file];
  for (const { file, theirs } of edits && edits.files !== 'all' ? edits.files : []) {
    if (theirs === 'same' || take.includes(file)) continue;
    // (one you have not looked at yet is held against what it was before the first of these updates)
    if (marks[file] && !marks[file].seen) marks[file].version = version;
    else {
      const copy = versionDir(dir, name, hash);
      const was = readInstalledFiles(dir, name);
      const text = textAt(copy, file);
      marks[file] = { was: digestAt(path.join(copy, file)) ?? (was?.hash === hash ? was.files[file] : undefined) ?? null, ...(typeof text === 'string' ? { text } : {}), version };
    }
  }
  return marks;
}

/** Those that count: yours is still there, and the plugin's own is another than it was, and than yours */
export function movedIn(dir: string, name: string, hash: string): PluginMoved[] {
  const marks = Object.entries(readMarks(dir, name));
  if (!marks.length) return [];
  const own = readInstalledFiles(dir, name);
  const layer = localFiles(dir, name).map((f) => f.file);
  return marks.flatMap(([file, m]): PluginMoved[] => {
    const now = own?.hash === hash ? (own.files[file] ?? null) : undefined;
    if (!layer.includes(file) || now === undefined || now === m.was || now === digestAt(path.join(localLayer(dir, name), file))) return [];
    return [{ file: plain(file), theirs: now === null ? 'gone' : 'changed', version: plain(m.version), ...(m.seen ? { seen: true } : {}) }];
  });
}

/** One of them by its name, as movedIn gives it */
function mustFind(dir: string, name: string, hash: string, file: string): { at: string; moved: PluginMoved } {
  const moved = movedIn(dir, name, hash).find((m) => m.file === file);
  const at = Object.keys(readMarks(dir, name)).find((f) => plain(f) === file);
  if (!moved || at === undefined) throw new PluginError(`There is no file "${plain(file)}" of yours over ${name} whose own one is another now.`);
  return { at, moved };
}

/** Both changes to one, yours and the plugin's; it is marked no longer */
export function lookAt(dir: string, name: string, hash: string, file: string): PluginEdit {
  const { at, moved } = mustFind(dir, name, hash, file);
  const marks = readMarks(dir, name);
  const mark = marks[at];
  const was = mark.was === null ? '' : mark.text;
  const against = (root: string): string | undefined => {
    const now = textAt(root, at);
    return was === undefined || typeof now !== 'string' ? undefined : plain(textDiff(was, now, MAX_FILE_LINES));
  };
  const [yours, diff] = [against(localLayer(dir, name)), moved.theirs === 'changed' ? against(versionDir(dir, name, hash)) : undefined];
  if (!mark.seen) writeMarks(dir, name, { ...marks, [at]: { ...mark, seen: true } });
  return { file, kept: true, theirs: moved.theirs, ...(yours ? { yours } : {}), ...(diff ? { diff } : {}) };
}

/** The plugin's own is used from now on: yours goes to `away` */
export async function giveWay(dir: string, name: string, hash: string, file: string, away: string): Promise<void> {
  const { at } = mustFind(dir, name, hash, file);
  const layer = localLayer(dir, name);
  await copyFiles(layer, [at], away);
  fs.rmSync(path.join(layer, at), { force: true });
  dropEmpty(layer);
  const { [at]: _gone, ...marks } = readMarks(dir, name);
  writeMarks(dir, name, marks);
}
