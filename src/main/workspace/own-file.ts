// A file of a project that the window may write, by a click of the user's: never through a link of the repository's own.

import type { Disk } from '../machines';

/** Throws when `at` leads out of the folder `top`: it would show, and overwrite, a file that is not the project's */
export async function refuseLinkOut(disk: Disk, top: string, at: string, name: string): Promise<void> {
  const root = await disk.real(top);
  if (!(await disk.real(at)).startsWith(root.endsWith('/') ? root : `${root}/`)) throw new Error(`${name} is a link to a file outside this project. Open it in your editor.`);
}
