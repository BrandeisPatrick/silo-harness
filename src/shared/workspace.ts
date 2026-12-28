import type { PermissionMode } from './permissions';

/** A file or folder in the working directory, for @-mentions in the composer */
export interface FileHit {
  /** Relative to the working directory, with "/" separators */
  path: string;
  /** Base name */
  name: string;
  /** Parent directory relative to the working directory ('' at the root) */
  dir: string;
  isDir: boolean;
}

export interface InstructionsApi {
  /**
   * Appends a bullet to the project's instructions file (the first of SILOHARNESS.md, OPENHARNESS.md, OPENCODER.md, AGENTS.md, CLAUDE.md
   * in the session's folder; SILOHARNESS.md is created when none exists). Returns the file and its short label.
   */
  append(session: string, text: string): Promise<{ path: string; label: string }>;
}

export interface FilesApi {
  /** Fuzzy search over the files and folders of the session's folder (ignores node_modules, .git, build output …); best matches first */
  search(session: string, query: string, limit?: number): Promise<FileHit[]>;
}

export interface CommandInfo {
  name: string;
  description: string;
  source: 'app' | 'mod';
  /** Shown after the name in the menu, e.g. "<task>" */
  argsHint?: string;
}

/** What running a slash command asks the window to do. */
export interface CommandResult {
  notice?: string;
  /** A notice card rendered from Markdown (the /report card) */
  card?: string;
  /** With `card`: what stands under it behind a click, Markdown too */
  fold?: { label: string; card: string };
  error?: string;
  /** Send this text as the user's message */
  send?: string;
  /** With `send`: the message stands for the command, whose own row goes */
  replace?: boolean;
  /** Put this text into the composer */
  insert?: string;
  /** Start the inline rename of the session's title in the top bar */
  editTitle?: boolean;
}

/** One file changed in the session's working directory. */
export interface ChangeEntry {
  /** Absolute path */
  path: string;
  /** Path relative to the working directory (for display) */
  relPath: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  /** session: snapshot taken before the agent's first write/edit; git: seen in `git status` but not snapshotted (e.g. changed by a command) */
  source: 'session' | 'git';
  /** Changed in this session, and git has it committed as it is now */
  committed?: boolean;
}

/** A piece of a line of a Word document: text as it stands, or text that somebody added or took out as a tracked change */
export interface TrackedPart {
  text: string;
  change?: 'ins' | 'del';
  by?: string;
}
/** The lines of a text that have tracked changes, by their number from 1, in their pieces */
export type TrackedLines = Record<number, TrackedPart[]>;

export interface ChangeDiff extends ChangeEntry {
  /** Content before the session's first change ('' for an added file or when git has no base) */
  original: string;
  /** Content now ('' when deleted) */
  current: string;
  /** True when either side is not text; original/current are then empty */
  binary?: boolean;
  /** A Word, Excel or PowerPoint file: original and current are the text in it, not lines that can be written back */
  inside?: true;
  /** The tracked changes in the lines of a Word document. The texts have marks for them, which somebody may have typed too */
  tracked?: { original: TrackedLines; current: TrackedLines };
  /** It may hold changes by something else since the session first wrote it (a session from before 0.24 cannot tell) */
  others?: true;
}

/** Some lines of a file's change: each has ' ' (unchanged), '-' or '+' before it */
export interface FileHunk {
  /** 1-based: where its first line stands in the file as it was, and as it will be */
  old: number;
  new: number;
  lines: string[];
}

/**
 * What one write or edit does to the file on the disk, in whole lines: what its card asks about, and what its row says
 * afterwards. `new`: no file is there; `overwrite`: write_file replaces one.
 */
export interface FileChange {
  kind: 'new' | 'overwrite' | 'edit';
  added: number;
  removed: number;
  /** The changed lines with three unchanged ones around them. None of a new file's once it is written: the call has its text */
  hunks: FileHunk[];
  /** So many added and removed lines are in no hunk: it was too long to keep, or to send to a phone */
  cut?: number;
  /** It was not compared, and why: the counts are then 0 and mean nothing */
  unshown?: 'large' | 'binary';
  /** Its line ends change (Windows or not); with no line added or removed it is all that changes, or the end of the last line */
  ends?: true;
}

/** One change of a file's diff: the lines that stood there and those there now. Either may be none. */
export interface ChangePart {
  /** 1-based: the first of `oldLines` in the original, or the line they would stand before */
  oldStart: number;
  /** The same for `newLines` in the file now */
  newStart: number;
  oldLines: string[];
  newLines: string[];
}

export interface ChangesApi {
  /** Changed files of a session, session snapshots first then git-only entries, sorted by relPath */
  list(session: string): Promise<ChangeEntry[]>;
  diff(session: string, path: string): Promise<ChangeDiff>;
  /**
   * Restore the file to its original content (remove it if it was added); what is there now goes to the Trash. `agreed`: the
   * user knows that something else changed it too (ChangeDiff.others), else that is refused. Returns the updated list.
   */
  revert(session: string, path: string, agreed?: boolean): Promise<ChangeEntry[]>;
  /** Undo one change of a file and leave the others. Fails when the file has changed since the diff. Returns the updated list. */
  undoPart(session: string, path: string, part: ChangePart): Promise<ChangeEntry[]>;
  /** Put back the change undone last in the session, if the file is still as that left it. Returns the updated list. */
  putBack(session: string): Promise<ChangeEntry[]>;
  /** Open the file with the system's default editor */
  openInEditor(path: string): Promise<void>;
}

/** One shell tab in the Terminal pane. Tabs are app-wide (not per session) and outlive renderer reloads. */
export interface TerminalTabInfo {
  /** Short stable id, e.g. "tab-3"; the agent's terminal_* tools take it as tab_id */
  id: string;
  /** Shown on the tab: the running command's program while one runs, else the shell's name */
  title: string;
  /** The shell's current directory as far as it is known (starts as the working directory; zsh reports changes) */
  cwd: string;
  /** Shell binary name, e.g. "zsh" */
  shell: string;
  pid: number;
  /** The command that is running now, when shell integration (zsh) reported it and it has not finished */
  running?: string;
  /** Set once the shell process has ended; the tab stays until it is closed */
  exitCode?: number;
  /** True for tabs the agent opened with terminal_run */
  agent: boolean;
  createdAt: number;
}

export interface TerminalApi {
  list(): Promise<TerminalTabInfo[]>;
  /** Opens a new shell in the working directory with the given size */
  create(cols: number, rows: number): Promise<TerminalTabInfo>;
  /** Raw output the tab produced so far (bounded), to replay into a fresh xterm after a reload or when the pane is first shown */
  history(id: string): Promise<string>;
  /** Keyboard input (xterm's onData) */
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  /** Kills the shell and forgets the tab */
  close(id: string): Promise<void>;
  /** Output from the pty, in order, as it arrives */
  onData(cb: (id: string, data: string) => void): () => void;
  /** The full tab list whenever a tab is created, closed, retitled, starts or finishes a command, or exits */
  onTabs(cb: (tabs: TerminalTabInfo[]) => void): () => void;
}

/** What create_artifact can produce. html renders as a page, svg as an image, markdown and code in a styled viewer. */
export type ArtifactKind = 'html' | 'markdown' | 'svg' | 'code';

/** A self-contained deliverable the model made with create_artifact; stored per session and shown in the Browser pane. */
export interface ArtifactInfo {
  /** Stable id the model reuses to update the artifact, e.g. "art-1" */
  id: string;
  sessionId: string;
  title: string;
  kind: ArtifactKind;
  /** For code artifacts: the language label (also used for highlighting) */
  language?: string;
  /** Starts at 1; each update increments it */
  version: number;
  createdAt: number;
  updatedAt: number;
  /** Size of the source in bytes */
  bytes: number;
  /** URL for the Browser pane (artifact://view/<session>/<id>) */
  url: string;
  /** Absolute path of the stored source file */
  path: string;
}

export interface ArtifactsApi {
  /** The current session's artifacts, newest last */
  list(): Promise<ArtifactInfo[]>;
  /** The artifact's source text */
  content(id: string): Promise<string>;
  /** Shows the artifact in the Browser pane (the renderer brings the Browser tab forward) */
  open(id: string): Promise<void>;
  /** Save dialog; returns the chosen path or null */
  saveAs(id: string): Promise<string | null>;
  /** Reveals the stored file in Finder */
  reveal(id: string): Promise<void>;
}

export interface SkillInfo {
  name: string;
  description: string;
  /** The SKILL.md (or command file) */
  path: string;
  /** `plugin`: of an installed plugin; its name is plugin:skill */
  source: 'project' | 'user' | 'plugin' | 'bundled';
  /** The skill's folder */
  dir?: string;
  /** Shown after /name in the slash menu (`argument-hint`) */
  argumentHint?: string;
  /** False when `user-invocable: false`: left out of the slash menu */
  userInvocable?: boolean;
  /** What is wrong with the file, one short line each (docs/skills.md) */
  problems?: string[];
  /** The permission rules it lists (`allowed-tools`): they count while it is in use, once the user agreed to them */
  allowedTools?: string[];
  /** …and the user did, on a card (Settings → Skills takes it back) */
  toolsAgreed?: boolean;
  /** The files it is for (`paths`): offered to the model with such a file, not in its list */
  paths?: string[];
  /** The user turned it off (Settings → Skills): not offered to the model, not in the slash menu */
  off?: boolean;
  /** In a space: yours in every space, which this one only reads */
  shared?: boolean;
}

/** A custom agent's file (docs/agents.md) as the window shows it */
export interface AgentInfo {
  name: string;
  description: string;
  /** '' for one that comes with the app */
  path: string;
  /** `plugin`: of an installed plugin; its name is plugin:agent. `builtin`: comes with the app */
  source: 'project' | 'user' | 'plugin' | 'builtin';
  /** The model its file asks for, as written: "haiku", an id, "<provider>:<model>", "inherit"; '' for none */
  model: string;
  /** The permission mode its file asks for */
  mode?: PermissionMode;
  /** This app's tool names (or patterns with *) it is limited to, and those it goes without */
  tools?: string[];
  disallowedTools?: string[];
  /** In a space: yours in every space, which this one only reads */
  shared?: boolean;
  /** What is wrong with the file, one short line each */
  problems: string[];
}

export interface SkillsApi {
  list(): Promise<SkillInfo[]>;
}
