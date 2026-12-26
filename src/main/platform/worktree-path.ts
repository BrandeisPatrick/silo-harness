// Where a session's git worktree lives: <project>/.claude/worktrees/<name>, the folder Claude Code keeps its own in.
// Everything the app keys by project (permission rules, trust, recent folders, MCP servers, dreams) goes by the
// project's folder, so a session in a worktree has what the project has. Reads the path alone, never the disk (but for
// folderNamed).

import fs from 'node:fs';
import path from 'node:path';
import { onMachine } from './machine-path';

/** The worktrees' folder below the repository's root */
export const WORKTREES_DIR = '.claude/worktrees';

export interface WorktreePath {
  /** The folder that holds .claude/worktrees */
  home: string;
  name: string;
  /** The worktree's own root */
  root: string;
  /** The folder in the project that `dir` is a copy of */
  project: string;
}

/** The worktree a folder is in (or is the root of), or null */
export function worktreeOf(dir: string | undefined): WorktreePath | null {
  const m = /^(.*?)\/\.claude\/worktrees\/([^/]+)(\/.*)?$/.exec(String(dir ?? '').replace(/\/+$/, ''));
  if (!m) return null;
  const home = m[1] || '/';
  return { home, name: m[2], root: path.join(home, WORKTREES_DIR, m[2]), project: path.join(home, m[3] ?? '') };
}

/** The project a folder belongs to: for a folder in a worktree the one it is a copy of, any other as it is */
export function projectFolder(dir: string): string {
  let at = dir;
  for (let w = worktreeOf(at); w; w = worktreeOf(at)) at = w.project;
  return at;
}

// A form for "this project" may be left open while another project comes on screen. It says which one it was opened in, and
// what it writes goes there or nowhere, never into the one on screen by then: they may be two customers'.

/** The project a form names; undefined when it names none. Throws when its folder is gone. */
export function folderNamed(named: unknown): string | undefined {
  if (typeof named !== 'string' || !named) return undefined;
  if (!onMachine(named) && !(path.isAbsolute(named) && fs.existsSync(named))) throw new Error(`${path.basename(named)} is not there any more. Nothing was written.`);
  return named;
}

/** For what can only be written for the project on screen (`here`): throws when the form was opened in another */
export function mustBeHere(named: unknown, here: string): void {
  const from = folderNamed(named);
  if (from && projectFolder(from) !== projectFolder(here)) throw new Error(`This form is for ${path.basename(projectFolder(from))}, and another project is on screen now. Nothing was written. Open a session there first, or close the form.`);
}
