// The instruction files for Settings → Instructions: those in effect in a folder, in the order they are read, and the
// ones that could be written; and reading and saving one. The window can name no other file than these.

import path from 'node:path';
import type { InstructionFileInfo, InstructionsInfo } from '../../shared/instructions';
import { diskOf } from '../machines';
import { onMachine } from '../platform';
import { INSTRUCTION_FILES, INSTRUCTIONS_BUDGET, loadInstructions, readInstructionsThere, userInstructionsFile } from './instructions';

/** Bigger than any instructions; the budget cuts them long before */
const MAX_BYTES = 256 * 1024;

export async function instructionFiles(cwd: string, folders?: string[]): Promise<InstructionsInfo> {
  // (one of a machine that cannot be reached now: the others are shown)
  if (onMachine(cwd)) await readInstructionsThere(cwd).catch(() => undefined);
  const mine = userInstructionsFile();
  const sent = new Map(loadInstructions(cwd, { folders }).map((f) => [f.path, f]));
  const files = loadInstructions(cwd, { folders, budget: Number.MAX_SAFE_INTEGER }).map((f): InstructionFileInfo => {
    const now = sent.get(f.path);
    const cut = !now?.text ? 'left out' : now.truncated ? 'shortened' : undefined;
    return { path: f.path, label: f.label, scope: f.path === mine.path || f.label.startsWith('~/') ? 'user' : 'project', size: f.text.length, ...(f.folder ? { folder: f.folder } : {}), ...(cut ? { cut } : {}) };
  });
  const open: InstructionFileInfo[] = [];
  if (!files.some((f) => f.scope === 'user')) open.push({ ...mine, scope: 'user', size: 0 });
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
  const name = path.basename(file);
  const { disk, at } = diskOf(file);
  // A repository's file may be a link: one that leads out of it would show, and overwrite, a file that is not its own
  if (f.scope === 'project') {
    const rel = f.folder ? f.label.slice(f.label.indexOf('/') + 1) : f.label;
    const top = await disk.real(at.slice(0, at.length - rel.length));
    if (!(await disk.real(at)).startsWith(top.endsWith('/') ? top : `${top}/`)) throw new Error(`${name} is a link to a file outside this project. Open it in your editor.`);
  }
  const st = await disk.stat(at);
  if (st && st.kind !== 'file') throw new Error(`${name} is not a file.`);
  if (st && st.size > MAX_BYTES) throw new Error(`${name} is too long to edit here. Open it in your editor.`);
  return { disk, at, was: st ? await disk.read(at) : null };
}

export async function readInstructionFile(cwd: string, folders: string[] | undefined, file: string): Promise<string> {
  return (await known(cwd, folders, file)).was?.toString('utf8') ?? '';
}

export async function writeInstructionFile(cwd: string, folders: string[] | undefined, file: string, text: string, opened: string): Promise<void> {
  const { disk, at, was } = await known(cwd, folders, file);
  const before = was?.toString('utf8') ?? '';
  let next = text && !text.endsWith('\n') ? `${text}\n` : text;
  // A text field has no \r: the file keeps the line ends it had
  if (before.includes('\r\n')) next = next.replace(/\r?\n/g, '\r\n');
  if (before !== opened || !(await disk.swap(at, was, Buffer.from(next)))) throw new Error(`${path.basename(file)} changed while you were writing. Copy your text, close it and open it again.`);
}
