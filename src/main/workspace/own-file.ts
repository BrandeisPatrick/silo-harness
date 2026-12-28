// A file of the user's or a project's that the window may write, by a click of the user's: never through a link of the
// repository's own, and never over a change somebody else made meanwhile.

import path from 'node:path';
import { type Disk, diskOf } from '../machines';

/** Throws when `at` leads out of the folder `top`: it would show, and overwrite, a file that is not the project's */
export async function refuseLinkOut(disk: Disk, top: string, at: string, name: string): Promise<void> {
  const root = await disk.real(top);
  if (!(await disk.real(at)).startsWith(root.endsWith('/') ? root : `${root}/`)) throw new Error(`${name} is a link to a file outside this project. Open it in your editor.`);
}

/** Saves a text over the one that was shown (`was`; null: a new file). `top`: the project's folder, for a file of its own. */
export async function saveOwn(file: string, text: string, was: string | null, top?: string): Promise<void> {
  const name = path.basename(file);
  const { disk, at } = diskOf(file);
  if (top) await refuseLinkOut(disk, diskOf(top).at, at, name);
  const bytes = was === null ? null : await disk.read(at);
  // A text field has no \r: the file keeps the line ends it had
  const next = was?.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text;
  if ((bytes && bytes.toString('utf8') !== was) || !(await disk.swap(at, bytes, Buffer.from(next)))) throw new Error(was === null ? `There is a file ${name} already.` : `${name} changed while you were writing. Copy your text, close it and open it again.`);
}
