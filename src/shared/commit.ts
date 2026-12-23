// Committing from the Diff pane and opening a pull request (app/commit.ts): what the window asks. Types only.

/** A file git sees as changed */
export interface CommitFile {
  /** From the repository's root, with "/" */
  path: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  /** Looks like it holds keys or passwords: not ticked, and never shown to the model */
  secret?: boolean;
}

export interface CommitInfo {
  /** The branch checked out; null when it is on none */
  branch: string | null;
  /** The repository's main branch; null when it cannot be told */
  main: string | null;
  files: CommitFile[];
  /** Commits here that the main branch on the remote does not have */
  ahead: number;
  /** "owner/name" when a pull request can be opened there */
  github: string | null;
  /** What git is in the middle of ("a merge"), when that has to be finished first */
  unfinished: string | null;
  /** Changed files that are git hooks of the project, which run at a commit */
  hooks: string[];
  /** Whether the model writes a message without being asked (the setting for titles) */
  suggests: boolean;
}

export interface CommitRequest {
  files: string[];
  message: string;
  /** Another name than the branch checked out: that branch is made first */
  branch: string;
}

export type CommitResult = { ok: true; hash: string; branch: string | null; files: number } | { ok: false; error: string; /** What git or a hook printed */ output?: string };

export type PullRequestResult = { ok: true; url: string; /** The branch had one: the commits went to it */ existed: boolean } | { ok: false; error: string; output?: string };

export interface CommitRpc {
  /** Null when the session's folder is in no git repository */
  'commit.info': () => CommitInfo | null;
  /** A message for these files, written by the session's model ('' when nothing usable came back) */
  'commit.suggest': (files: string[]) => string;
  'commit.run': (req: CommitRequest) => CommitResult;
  /** Pushes the branch checked out and opens its pull request with gh */
  'commit.pullRequest': () => PullRequestResult;
}
