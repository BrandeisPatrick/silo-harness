// Where a session's git worktree lives: <project>/.claude/worktrees/<name>, the folder Claude Code keeps its own in.
// Everything the app keys by project (permission rules, trust, recent folders, MCP servers, dreams) goes by the
// project's folder, so a session in a worktree has what the project has. Reads the path alone, never the disk.

import path from 'node:path';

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
