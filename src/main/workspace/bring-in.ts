// Import… on Settings → Agents, Skills and Flows: the file the user picks, or a skill's folder, read for the form. Nothing
// is written before they have seen it there and saved it. And copying what comes along with a skill.

import fs from 'node:fs';
import path from 'node:path';
import type { Brought } from '../../shared/part-files';
import type { App } from '../app';
import { parseFrontmatter } from '../platform';

/** Bigger than any file of these a person would read */
const MAX_BYTES = 256 * 1024;
/** What a skill may bring beside its SKILL.md */
const MAX_FILES = 300;
const MAX_TOTAL = 20 * 1024 * 1024;
/** Never part of a skill */
const LEFT_OUT = new Set(['.git', 'node_modules', '.DS_Store']);

export interface Picked extends Brought {
  /** The folder the files are in; absent: there are none */
  dir?: string;
}

/** Asks for a file, or a folder where one does; null: they changed their mind */
export async function pickFile(app: App, message: string, folder = false): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { dialog } = require('electron') as typeof import('electron');
  const options: Electron.OpenDialogOptions = { message, buttonLabel: 'Import', properties: folder ? ['openFile', 'openDirectory'] : ['openFile'], filters: [{ name: 'Markdown', extensions: ['md'] }] };
  const win = app.window();
  const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}

/** The files beside a skill's SKILL.md that a copy of it needs, by their paths in the folder. Links stay behind: they may lead anywhere. */
export function filesBeside(dir: string): string[] {
  const out: string[] = [];
  let total = 0;
  const walk = (at: string) => {
    for (const e of fs.readdirSync(path.join(dir, at), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (LEFT_OUT.has(e.name)) continue;
      const file = path.join(at, e.name);
      if (e.isDirectory()) walk(file);
      else if (e.isFile() && file !== 'SKILL.md') {
        out.push(file);
        total += fs.statSync(path.join(dir, file)).size;
        if (out.length > MAX_FILES || total > MAX_TOTAL) throw new Error(`${path.basename(dir)} holds more than a skill should: over ${MAX_FILES} files or ${MAX_TOTAL / 1024 / 1024} MB. Copy the folder by hand.`);
      }
    }
  };
  walk('.');
  return out;
}

/** Copies them; what is there already stays */
export function bringAlong(from: string, to: string): void {
  for (const file of filesBeside(from)) {
    fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    fs.copyFileSync(path.join(from, file), path.join(to, file), fs.constants.COPYFILE_EXCL);
  }
}

/** What was picked, as the form gets it; a skill's folder is read by its SKILL.md */
export function readPicked(picked: string, skill = false): Picked {
  const name = path.basename(picked);
  const folder = fs.statSync(picked).isDirectory();
  if (folder && !skill) throw new Error(`${name} is a folder. Pick a file.`);
  const file = folder ? path.join(picked, 'SKILL.md') : picked;
  const st = fs.statSync(file, { throwIfNoEntry: false });
  if (!st?.isFile()) throw new Error(folder ? `${name} has no SKILL.md, so it is no skill.` : `${name} is not a file.`);
  if (st.size > MAX_BYTES) throw new Error(`${path.basename(file)} is too long for the form (${Math.round(st.size / 1024)} KB).`);
  const raw = fs.readFileSync(file, 'utf8');
  if (raw.includes('\0')) throw new Error(`${path.basename(file)} is not a text file.`);
  const dir = path.dirname(file);
  // (a SKILL.md alone in the Downloads folder does not bring that along: the folder has the skill's name when it is the skill's)
  const its = folder || (skill && path.basename(file) === 'SKILL.md' && parseFrontmatter(raw).data.name === path.basename(dir));
  const files = its ? filesBeside(dir) : [];
  return { raw, files, ...(files.length ? { dir } : {}) };
}
