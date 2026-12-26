// The instruction files for Settings → Instructions: those in effect in a folder, in the order they are read, and the
// ones that could be written; and reading and saving one. The window can name no other file than these.

import path from 'node:path';
import type { InstructionFileInfo, InstructionsInfo } from '../../shared/instructions';
import { diskOf } from '../machines';
import { onMachine, readOnlyHere, textLike, textOf } from '../platform';
import { claudeInstructionsFile, INSTRUCTION_FILES, type InstructionFile, INSTRUCTIONS_BUDGET, loadInstructions, readInstructionsThere, userInstructionsFile } from './instructions';
import { refuseLinkOut } from './own-file';

/** Bigger than any instructions; the budget cuts them long before */
const MAX_BYTES = 256 * 1024;

/** Whose a file is that loadInstructions gives */
export function scopeOf(f: Pick<InstructionFile, 'path' | 'label' | 'plugin'>): InstructionFileInfo['scope'] {
  return f.plugin ? 'plugin' : f.path === userInstructionsFile().path || f.label.startsWith('~/') ? 'user' : 'project';
}

export async function instructionFiles(cwd: string, folders?: string[]): Promise<InstructionsInfo> {
  // (one of a machine that cannot be reached now: the others are shown)
  if (onMachine(cwd)) await readInstructionsThere(cwd).catch(() => undefined);
  const mine = userInstructionsFile();
  const sent = new Map(loadInstructions(cwd, { folders }).map((f) => [f.path, f]));
  const files = loadInstructions(cwd, { folders, budget: Number.MAX_SAFE_INTEGER }).map((f): InstructionFileInfo => {
    const now = sent.get(f.path);
    const cut = !now?.text ? 'left out' : now.truncated ? 'shortened' : undefined;
    const scope = scopeOf(f);
    return { path: f.path, label: f.label, scope, ...(f.plugin ? { plugin: f.plugin } : {}), ...(scope === 'user' && readOnlyHere(f.path) ? { shared: true } : {}), size: f.text.length, ...(f.folder ? { folder: f.folder } : {}), ...(cut ? { cut } : {}) };
  });
  const open: InstructionFileInfo[] = [];
  // (Claude Code's file is yours too, but not the one for what you say to this app)
  if (!files.some((f) => f.scope === 'user' && !f.shared && f.path !== claudeInstructionsFile().path)) open.push({ ...mine, scope: 'user', size: 0 });
  if (!files.some((f) => f.scope === 'project' && !f.folder)) {
    const { disk, at } = diskOf(cwd);
    open.push({ path: disk.full(path.join(at, INSTRUCTION_FILES[0])), label: INSTRUCTION_FILES[0], scope: 'project', size: 0 });
  }
  return { files, open, budget: INSTRUCTIONS_BUDGET };
}

/** One of the files instructionFiles names; any other path is refused */
async function known(cwd: string, folders: string[] | undefined, file: string) {
  const info = await instructionFiles(cwd, folders);
  const f = [...info.files, ...info.open].find((x) => x.path === file);
  if (!f) throw new Error('This file is not one of the instructions here.');
  if (f.plugin) throw new Error(`${f.label} is the plugin's. What you want otherwise goes into a file of your own.`);
  const name = path.basename(file);
  const { disk, at } = diskOf(file);
  if (f.scope === 'project') {
    const rel = f.folder ? f.label.slice(f.label.indexOf('/') + 1) : f.label;
    await refuseLinkOut(disk, at.slice(0, at.length - rel.length), at, name);
  }
  const st = await disk.stat(at);
  if (st && st.kind !== 'file') throw new Error(`${name} is not a file.`);
  if (st && st.size > MAX_BYTES) throw new Error(`${name} is too long to edit here. Open it in your editor.`);
  return { disk, at, was: st ? await disk.read(at) : null, shared: f.shared };
}

export async function readInstructionFile(cwd: string, folders: string[] | undefined, file: string): Promise<string> {
  const { was } = await known(cwd, folders, file);
  return was ? textOf(was, path.basename(file)) : '';
}

export async function writeInstructionFile(cwd: string, folders: string[] | undefined, file: string, text: string, opened: string): Promise<void> {
  const { disk, at, was, shared } = await known(cwd, folders, file);
  if (shared) throw new Error(`${path.basename(file)} is yours in every space. Change it outside this space.`);
  const name = path.basename(file);
  const same = (was ? textOf(was, name) : '') === opened;
  if (!same || !(await disk.swap(at, was, textLike(was, text && !text.endsWith('\n') ? `${text}\n` : text, name)))) throw new Error(`${name} changed while you were writing. Copy your text, close it and open it again.`);
}
