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

/** A repository of the session's folders */
export interface CommitRepository {
  /** Its root folder, which the other calls take */
  root: string;
  /** Changed files */
  files: number;
}

export interface CommitInfo {
  /** The repository this is about: its root folder */
  root: string;
  /** All of the session's, when its folders are in more than one */
  repositories: CommitRepository[];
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
  /** The session it is committed from */
  session: string;
  /** The repository (CommitInfo.root) */
  root: string;
  files: string[];
  message: string;
  /** Another name than the branch checked out: that branch is made first */
  branch: string;
}

export type CommitResult = { ok: true; hash: string; branch: string | null; files: number } | { ok: false; error: string; /** What git or a hook printed */ output?: string };

export type PullRequestResult = { ok: true; url: string; /** The branch had one: the commits went to it */ existed: boolean } | { ok: false; error: string; output?: string };

export interface CommitRpc {
  /** About the repository named, else the first of the session's with something to commit; null when its folders are in none */
  'commit.info': (session: string, root?: string) => CommitInfo | null;
  /** A message for these files, written by the session's model ('' when nothing usable came back) */
  'commit.suggest': (session: string, files: string[], root: string) => string;
  'commit.run': (req: CommitRequest) => CommitResult;
  /** Pushes the branch checked out and opens its pull request with gh */
  'commit.pullRequest': (session: string, root: string) => PullRequestResult;
}
