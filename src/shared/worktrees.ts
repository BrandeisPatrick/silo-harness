// Git worktrees for sessions (app/worktrees.ts): what the window asks. Types only.

/** A worktree at <home>/.claude/worktrees/<name> */
export interface WorktreeInfo {
  name: string;
  root: string;
  /** The project's own folder, the one that holds .claude/worktrees */
  home: string;
  /** '' when it is on no branch */
  branch: string;
  /** Commits that the branch checked out in the project does not have */
  ahead: number;
  /** Files with changes that are not committed */
  uncommitted: number;
}

export type WorktreeStart = { ok: true; name: string; branch: string; /** Changed files that stayed in the project's folder */ uncommitted: number; /** What it got besides the commit, in sentences (' It has copies of .env.'), or '' */ extras: string } | { ok: false; error: string };

export interface WorktreesRpc {
  /** Why the session on screen cannot start in a worktree of its folder, or null when it can */
  'worktrees.unavailable': () => string | null;
  /** Moves the session, which has no message yet, into a new worktree named after `text` */
  'worktrees.start': (session: string, text: string) => WorktreeStart;
}
