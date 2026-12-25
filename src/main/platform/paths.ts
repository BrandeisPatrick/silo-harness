// Where the app keeps the files a person edits by hand: settings.json, skills, mods and the user-level instructions.
// (In a space, space.ts, they are in the space's own folder.)
// The app was called Open Harness before it was Silo Harness: the old folder names are still found when the new ones
// are missing, and the first launch under the new name moves ~/.open-harness to ~/.silo-harness (see migrate.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The user-level config folder's name in the home folder, and the one it had before the rename */
export const CONFIG_DIR_NAME = '.silo-harness';
export const OLD_CONFIG_DIR_NAME = '.open-harness';
/** In it: a folder per space (space.ts) */
export const SPACES_DIR_NAME = 'spaces';

/** The project folder's name, and the one it had before the rename */
export const PROJECT_DIR_NAME = '.silo-harness';
export const OLD_PROJECT_DIR_NAME = '.open-harness';

const exists = (p: string): boolean => fs.existsSync(p);

/**
 * The config folder an override names: SILO_HARNESS_CONFIG_DIR, else OPEN_HARNESS_CONFIG_DIR (its name before the
 * rename), else none. Tests point it at a temp folder so they never read or write the real one.
 */
export function configDirOverride(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.SILO_HARNESS_CONFIG_DIR?.trim() || env.OPEN_HARNESS_CONFIG_DIR?.trim();
  return v ? path.resolve(v) : null;
}

/** A space's name is a folder's and part of a Keychain item's: letters, digits, - and _ */
export const SPACE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

/** The space this process is in (space.ts enterSpace set it and knows it is there), or null */
export function spaceName(env: NodeJS.ProcessEnv = process.env): string | null {
  const name = env.SILO_SPACE?.trim();
  if (!name) return null;
  // Never on to your own folders instead: what is a customer's would be written there
  if (!SPACE_NAME.test(name)) throw new Error(`SILO_SPACE is not a space's name: "${name}"`);
  return name;
}

/** The folder of all spaces, and one's own */
export const spacesDir = (): string => path.join(outerConfigDir(), SPACES_DIR_NAME);
export const spaceFolder = (name: string): string => path.join(spacesDir(), name);

/**
 * The folder a session works in when none was chosen: ~/Documents/Silo, made at launch so it is always there.
 * SILO_HARNESS_WORK_DIR overrides it; with a config-dir override (the tests) it sits inside that folder, so a test
 * never writes to the real Documents. A space has one of its own, in its folder.
 */
export function defaultWorkDir(home: string = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  const space = spaceName(env);
  if (space) return path.join(spaceFolder(space), 'Silo');
  const own = env.SILO_HARNESS_WORK_DIR?.trim();
  if (own) return path.resolve(own);
  const override = configDirOverride(env);
  return override ? path.join(override, 'Silo') : path.join(home, 'Documents', 'Silo');
}

/** The user-level config folder: the space's own in a space, else the one outside every space. Read on every call, so a test can set the variables late. */
export function configDir(home: string = os.homedir()): string {
  const space = spaceName();
  return space ? spaceFolder(space) : outerConfigDir(home);
}

/**
 * The config folder outside every space: the override when one is set, else ~/.silo-harness, else ~/.open-harness when
 * only that one is there (the move at launch failed, or the app has not started since the rename), else ~/.silo-harness
 * for a new one.
 */
export function outerConfigDir(home: string = os.homedir()): string {
  const override = configDirOverride();
  if (override) return override;
  const next = path.join(home, CONFIG_DIR_NAME);
  const old = path.join(home, OLD_CONFIG_DIR_NAME);
  return !exists(next) && exists(old) ? old : next;
}

/**
 * The config folder of a project: <project>/.silo-harness when it exists, else <project>/.open-harness when that
 * exists, else <project>/.silo-harness for anything new.
 */
export function projectConfigDir(cwd: string): string {
  const next = path.join(cwd, PROJECT_DIR_NAME);
  const old = path.join(cwd, OLD_PROJECT_DIR_NAME);
  return !exists(next) && exists(old) ? old : next;
}

/** "/Users/me/src" → "~/src" for a path in the home folder ("~" for the folder itself), the path as it is otherwise */
export function tilde(p: string, home: string = os.homedir()): string {
  return p === home ? '~' : p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}

/**
 * The defaults.json a repackaged app ships in its Resources folder, or null when there is none to look for.
 * SILO_HARNESS_DEFAULTS (an absolute path) wins, for tests and local trials. The file may be missing: the caller
 * treats that as "no bundle". The command-line tool runs without Electron, so it sets the variable itself.
 */
export function bundledDefaultsPath(env: NodeJS.ProcessEnv = process.env, resourcesPath: string | undefined = (process as { resourcesPath?: string }).resourcesPath): string | null {
  const own = env.SILO_HARNESS_DEFAULTS?.trim();
  if (own) return path.resolve(own);
  return resourcesPath ? path.join(resourcesPath, 'defaults.json') : null;
}

/** An environment variable under its new name (SILO_HARNESS_…), else under its name before the rename (OPEN_HARNESS_…) */
export function envVar(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const v = env[`SILO_HARNESS_${name}`]?.trim();
  if (v) return v;
  return env[`OPEN_HARNESS_${name}`]?.trim() || undefined;
}
