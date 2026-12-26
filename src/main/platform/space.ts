// Spaces: one closed place per customer, <config folder>/spaces/<name>/. A process is in one space or in none, from its
// first line to its last: the app is started with --space=<name>, the silo command with --space <name>, and both take
// SILO_SPACE, which the terminals and commands started in a space get. In a space everything the app keeps is in that
// folder: settings.json, skills, plugins and the like as the config folder holds them, and data/ for what is the data
// folder's (sessions, config.json, sign-ins, the browser's profile). So nothing has to tell one customer's from
// another's: the folders are apart (paths.ts configDir, dataDir below), and the Keychain's names (keychain.ts).
//
// Without a space nothing here changes where anything is.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SpaceColour, SpaceGit, SpaceInfo, SpaceShares } from '../../shared/spaces';
import { isRecord } from './json';
import { readJson, writeJsonAtomic } from './json-file';
import { homes } from './machine-path';
import { CONFIG_DIR_NAME, envVar, OLD_CONFIG_DIR_NAME, outerConfigDir, SPACE_NAME, spaceFolder, spaceName, SPACES_DIR_NAME, spacesDir } from './paths';

/** The colours a space's dot can have, readable on the light and the dark window */
export const SPACE_COLOURS: Record<SpaceColour, string> = {
  grey: '#8d8b85',
  red: '#c6544c',
  orange: '#d07f3c',
  yellow: '#c2a02c',
  green: '#5b9a5d',
  teal: '#3f9a93',
  blue: '#4c80c2',
  purple: '#8c6dc0',
  pink: '#c2659a',
};
export const SPACE_SHARES: SpaceShares[] = ['skills', 'agents', 'instructions', 'mcp'];

const SPACE_FILE = 'space.json';
/** In a data folder: where its sessions have worked (space-folders.ts) */
export const FOLDERS_FILE = 'folders.json';

/** Something the user reads as it is */
export class SpaceError extends Error {}

/** Why a new space cannot have this name, or null */
export function spaceNameProblem(name: string): string | null {
  if (!name) return 'Give the space a name.';
  if (!SPACE_NAME.test(name)) return 'A name takes up to 32 letters, digits, - and _, and starts with a letter or a digit.';
  const there = known(name);
  return there ? `There is already a space "${there}".` : null;
}

/** The folder's name as it is on disk: a Mac's disk takes Acme for acme, and the Keychain does not */
function known(name: string): string | undefined {
  try {
    return fs.readdirSync(spacesDir()).find((n) => n.toLowerCase() === name.toLowerCase());
  } catch {
    return undefined;
  }
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** What space.json says; a field that is missing or wrong is as if it were not there */
export function readSpace(name: string): SpaceInfo {
  let raw: unknown;
  try {
    raw = readJson(path.join(spaceFolder(name), SPACE_FILE));
  } catch {
    console.warn(`[space] the space.json of "${name}" is not JSON: its colour, its git name and what it shares are left out`);
  }
  const r = isRecord(raw) ? raw : {};
  const git = isRecord(r.git) ? { name: text(r.git.name), email: text(r.git.email) } : null;
  return {
    name,
    colour: Object.hasOwn(SPACE_COLOURS, text(r.colour)) ? (text(r.colour) as SpaceColour) : 'grey',
    ...(git && (git.name || git.email) ? { git } : {}),
    useMine: Array.isArray(r.useMine) ? SPACE_SHARES.filter((s) => (r.useMine as unknown[]).includes(s)) : [],
    ...(text(r.createdAt) ? { createdAt: text(r.createdAt) } : {}),
  };
}

/** Every space, by name */
export function listSpaces(): SpaceInfo[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(spacesDir()).filter((n) => SPACE_NAME.test(n) && fs.existsSync(path.join(spacesDir(), n, SPACE_FILE)));
  } catch {
    /* none yet */
  }
  return names.sort((a, b) => a.localeCompare(b)).map(readSpace);
}

/** The space named so, whatever the case of its letters. Throws a SpaceError that says which there are. */
export function findSpace(name: string): SpaceInfo {
  const all = listSpaces();
  const found = all.find((s) => s.name.toLowerCase() === name.trim().toLowerCase());
  if (found) return found;
  throw new SpaceError(`There is no space "${name.trim()}". ${all.length ? `There is ${all.map((s) => s.name).join(', ')}.` : 'There are none yet.'} Make one: silo space new <name>`);
}

/** Makes the folder, readable by this user only, with its space.json in it */
export function createSpace(o: { name: string; colour?: SpaceColour; git?: SpaceGit; useMine?: SpaceShares[] }): SpaceInfo {
  const name = o.name.trim();
  const problem = spaceNameProblem(name);
  if (problem) throw new SpaceError(problem);
  const dir = spaceFolder(name);
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  writeJsonAtomic(path.join(dir, 'data', FOLDERS_FILE), { folders: [] }, { mode: 0o600, space: 2 });
  writeJsonAtomic(path.join(dir, SPACE_FILE), { name, colour: o.colour ?? 'grey', ...(o.git ? { git: o.git } : {}), useMine: o.useMine ?? [], createdAt: new Date().toISOString() }, { mode: 0o600, space: 2 });
  return readSpace(name);
}

// ---------- The one this process is in ----------

/** The space this process is in, as its space.json has it now; null in none */
export function currentSpace(): SpaceInfo | null {
  const name = spaceName();
  return name ? readSpace(name) : null;
}

/** The space asked for on a command line: --space=<name> or --space <name>; undefined without one */
export function spaceAsked(argv: readonly string[]): string | undefined {
  const i = argv.findIndex((a) => a === '--space' || a.startsWith('--space='));
  if (i < 0) return undefined;
  return argv[i] === '--space' ? (argv[i + 1] ?? '') : argv[i].slice('--space='.length);
}

/** The folder the window was started to open, `silo <folder>` (--folder=<path>); null without one, or when it is not there */
export function folderAsked(argv: readonly string[]): string | null {
  const dir = argv.find((a) => a.startsWith('--folder='))?.slice('--folder='.length) ?? '';
  return path.isAbsolute(dir) && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null;
}

const gitVars = (git: SpaceGit | undefined): Record<string, string> => ({
  ...(git?.name ? { GIT_AUTHOR_NAME: git.name, GIT_COMMITTER_NAME: git.name } : {}),
  ...(git?.email ? { GIT_AUTHOR_EMAIL: git.email, GIT_COMMITTER_EMAIL: git.email } : {}),
});

/** Whose name a commit carries in this process's space, as git reads it from its environment: before any config, and in none */
export const spaceGitEnv = (): Record<string, string> => gitVars(currentSpace()?.git);

/** The variables a settings file set in this process, each as name:hash of its value: every program it starts gets this one too */
const SETTINGS_ENV = 'SILO_SETTINGS_ENV';
/** What no program does without stays, whoever set it: none of them is a key */
const EVERY_PROGRAM = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TERM', 'LANG']);

/** Tells whether a variable still has the value the settings gave it, without saying the value */
const valueHash = (name: string, value: string): string => createHash('sha256').update(`${name}=${value}`).digest('hex').slice(0, 16);

/** Writes into `env` which of its variables come from a settings file (its `env` and `network` blocks), as they are now */
export function noteSettingsEnv(names: Iterable<string>, env: NodeJS.ProcessEnv = process.env): void {
  const set = [...new Set(names)].filter((n) => n !== SETTINGS_ENV && env[n] !== undefined);
  if (set.length) env[SETTINGS_ENV] = set.sort().map((n) => `${n}:${valueHash(n, env[n]!)}`).join(',');
  else delete env[SETTINGS_ENV];
}

/** (an older Silo wrote names alone) */
const noted = (env: NodeJS.ProcessEnv): { name: string; hash?: string }[] =>
  (env[SETTINGS_ENV] ?? '').split(',').filter(Boolean).map((one) => {
    const [, name, hash] = /^(.*):([0-9a-f]{16})$/.exec(one) ?? [];
    return hash ? { name, hash } : { name: one };
  });

export const settingsEnv = (env: NodeJS.ProcessEnv = process.env): string[] => noted(env).map((n) => n.name);

/**
 * Takes the variables out of `env` that the settings of the Silo this process was started from set there: they may be
 * another space's, and what is this one's own its own settings set again. Each start of Silo does so before it reads any.
 * One that has another value by now was set by the person since, in a script or a shell's profile, and stays.
 */
export function dropSettingsEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const { name, hash } of noted(env)) if (!EVERY_PROGRAM.has(name) && (!hash || hash === valueHash(name, env[name] ?? ''))) delete env[name];
  delete env[SETTINGS_ENV];
}

/** `env` as it is outside every space: for a window of the app that opens in another, or in none */
export function outsideSpaces(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  dropSettingsEnv(out);
  const was = spaceName(env);
  if (was) for (const [k, v] of Object.entries(gitVars(readSpace(was).git))) if (out[k] === v) delete out[k];
  delete out.SILO_SPACE;
  return out;
}

/**
 * Puts this process into the space, before anything reads a path: SILO_SPACE says so from here on, to every program it
 * starts too, and git takes the space's name and address. Throws a SpaceError when there is no such space.
 */
export function enterSpace(name: string): SpaceInfo {
  const space = findSpace(name);
  const clean = outsideSpaces();
  for (const k of Object.keys(process.env)) if (!(k in clean)) delete process.env[k];
  Object.assign(process.env, { SILO_SPACE: space.name }, gitVars(space.git));
  return space;
}

// ---------- Where things are ----------

/** The app's data folder outside every space, as the silo command finds it (the app asks Electron, which says the same) */
export function outerDataDir(): string {
  const override = envVar('USER_DATA');
  if (override) return path.resolve(override);
  // Elsewhere than on a Mac there is no app: what the command keeps is in ~/.local/share/silo-harness
  if (process.platform !== 'darwin') return path.resolve(process.env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), '.local', 'share'), 'silo-harness');
  const support = path.join(os.homedir(), 'Library', 'Application Support');
  const [next, old] = [path.join(support, 'Silo Harness'), path.join(support, 'Open Harness')];
  return !fs.existsSync(next) && fs.existsSync(old) ? old : next;
}

/** A space's own data folder */
export const spaceDataDir = (name: string): string => path.join(spaceFolder(name), 'data');

/** The data folder: config.json, sessions, sign-ins. No variable moves a space's */
export function dataDir(): string {
  const space = spaceName();
  return space ? spaceDataDir(space) : outerDataDir();
}

/**
 * Where the app puts files that need not last: a command's long output and copies, or `kind`. In a space they are in its own
 * folder, since the temp folder is one that everything may read; but for the `cache` of sandboxed installs, which the sandbox
 * has to write.
 */
export function tempDir(kind: '' | 'cache' | 'screenshots' = '', space: string | null = spaceName()): string {
  if (space && kind !== 'cache') return path.join(spaceFolder(space), 'tmp', kind);
  return path.join(os.tmpdir(), ['silo-harness', kind, space].filter(Boolean).join('-'));
}

/**
 * The user-level folders one kind of file is read from. `mine`: those outside every space. In a space it is the space's own
 * folder, and yours after it when its space.json says so.
 */
export function userFolders(what: SpaceShares, mine: string[]): string[] {
  const space = currentSpace();
  if (!space) return mine;
  return [spaceFolder(space.name), ...(space.useMine.includes(what) ? mine : [])];
}

/** Whether a user-level file is one of yours that this space only reads: a change would reach every other space too */
export function readOnlyHere(file: string): boolean {
  const name = spaceName();
  return !!name && !file.startsWith(spaceFolder(name) + path.sep);
}

/**
 * What `fn` finds, kept for a second while the variables it hangs on are the same: a search asks about every file it finds,
 * and these lists take a look at the disk.
 */
export function forASecond<T>(fn: () => T): () => T {
  let was: { key: string; at: number; found: T } | undefined;
  return () => {
    const key = [process.env.HOME, process.env.SILO_SPACE, envVar('CONFIG_DIR'), envVar('USER_DATA'), process.env.XDG_DATA_HOME, homes().length].join('\n');
    if (key !== was?.key || Date.now() - was.at > 1000) was = { key, at: Date.now(), found: fn() };
    return was.found;
  };
}

/** `p`, and where it really is (a Mac's temp folder is a link) */
function both(p: string): string[] {
  try {
    return [...new Set([p, fs.realpathSync(p)])];
  } catch {
    return [p];
  }
}

/** Where the audit logs of removed spaces are, when an organisation keeps them (records/kept-logs.ts): what is in them is that customer's */
const keptLogsDir = (): string => path.join(outerDataDir(), 'audit', SPACES_DIR_NAME);

/** The folders that hold spaces: here, and in the home folders of the machines connected to; and what is kept of removed ones */
const spaceRoots = forASecond(() => [...new Set([spacesDir(), ...both(keptLogsDir()), ...homes().flatMap((h) => [CONFIG_DIR_NAME, OLD_CONFIG_DIR_NAME].map((d) => path.join(h, d, SPACES_DIR_NAME)))].flatMap(both))]);

/**
 * True for a path (absolute) in a space that is not this process's own, for the folder that holds them all, and for the one
 * above it, whose reading takes them along. In any case, since a Mac's disk takes SPACES/ACME for spaces/acme.
 */
export const inOtherSpace = (p: string): boolean => otherSpaceTest()(p);

/** inOtherSpace for many paths at once: the folders of spaces are looked for a single time */
export function otherSpaceTest(): (p: string) => boolean {
  const own = spaceName()?.toLowerCase();
  const roots = spaceRoots().map((r) => r.toLowerCase());
  return (p) => {
    const at = p.toLowerCase();
    return roots.some((root) => {
      if (at.startsWith(root + path.sep)) return at.slice(root.length + 1).split(path.sep)[0] !== own;
      return at === root || (at === path.dirname(root) && fs.existsSync(path.join(p, SPACES_DIR_NAME)));
    });
  };
}

/** Where removed spaces wait for the app to send them to the Trash */
export const REMOVED_SPACES = '.removed';

/**
 * Each folder of spaces that has something of another space in it, with their names, all in lower case: for the command
 * guard. The folder of those that were removed counts while one waits there for the Trash.
 */
export function otherSpaces(): { root: string; names: string[] }[] {
  const own = spaceName()?.toLowerCase();
  const dirs = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.isFile()).map((e) => e.name);
    } catch {
      return [];
    }
  };
  return spaceRoots()
    .map((root) => ({ root: root.toLowerCase(), names: dirs(root).filter((n) => n.toLowerCase() !== own && (n !== REMOVED_SPACES || dirs(path.join(root, n)).length > 0)).map((n) => n.toLowerCase()) }))
    .filter((r) => r.names.length > 0);
}

/** The folders of the other spaces that are there now, for the shell sandbox, whose profile names each */
export function otherSpaceFolders(): string[] {
  const own = spaceName();
  const kept = fs.existsSync(keptLogsDir()) ? [keptLogsDir()] : [];
  try {
    return [...fs.readdirSync(spacesDir()).filter((n) => n !== own).map(spaceFolder), ...kept];
  } catch {
    return kept;
  }
}
