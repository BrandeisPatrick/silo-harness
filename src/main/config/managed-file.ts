// The settings an organisation puts on a Mac, for everyone who uses it (docs/enterprise.md): where the file is, whether
// it may be believed, and what it says. It is above every other setting, so it is read with more care than any of them:
// it counts only when root alone can write it, the folder it is in and each file of managed-settings.d beside it. One
// that is there and does not pass, cannot be read or is not JSON is never skipped: it is "broken", and then no run starts.
//
//   macOS  /Library/Application Support/Silo Harness/managed-settings.json
//   Linux  /etc/silo-harness/managed-settings.json
//
// The place is written here and nowhere else: no variable, no setting and no folder moves it. The tests need another,
// which only code that runs beside the tests can set (useManagedPlace).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MANAGED_FILE = 'managed-settings.json';
export const MANAGED_DIR = 'managed-settings.d';

export interface ManagedPlace {
  /** The folder both are in */
  dir: string;
  /** Who must own them: root (0) */
  owner: number;
}

export interface ManagedSource {
  path: string;
  data: Record<string, unknown>;
}

export type ManagedRead =
  | { state: 'none' }
  /** `reason` ends a sentence that names `file`: "… can be changed by others than root" */
  | { state: 'broken'; file: string; reason: string }
  /** The files in the order they count (a later one over an earlier one), and the SHA-256 of what they hold together */
  | { state: 'ok'; file: string; files: ManagedSource[]; hash: string };

const ROOT = 0;
const FIXED: ManagedPlace | null =
  process.platform === 'darwin' ? { dir: '/Library/Application Support/Silo Harness', owner: ROOT } : process.platform === 'win32' ? null : { dir: '/etc/silo-harness', owner: ROOT };
let place = FIXED;

/** Beside the tests: what the app and the silo package never hold (package.json "files", scripts/cli-package.js) */
const TESTS = path.join(__dirname, '..', '..', '..', 'test', 'support', 'managed.js');

/**
 * For the tests: another folder, whose files their own user owns; null for the real one again. Refused where the tests
 * are not, which is every copy that is given to anybody.
 */
export function useManagedPlace(to: ManagedPlace | null): void {
  if (!fs.existsSync(TESTS)) throw new Error('The place of the managed settings is fixed.');
  place = to ?? FIXED;
  known = null;
}

/** Where the main file is, whether or not it exists; '' on a system that has no place for it */
export const managedFile = (): string => (place ? path.join(place.dir, MANAGED_FILE) : '');

/** What says why a file is not believed */
class Unfit extends Error {
  constructor(readonly file: string, reason: string) {
    super(reason);
  }
}

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException)?.code ?? (err instanceof Error ? err.message : String(err));

/** What is there, links not followed; null for nothing. One that cannot be told is not "nothing". */
function look(at: string): fs.Stats | null {
  try {
    return fs.lstatSync(at);
  } catch (err) {
    if (codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR') return null;
    throw new Unfit(at, `could not be read (${codeOf(err)})`);
  }
}

/** Throws unless `owner` alone may write it. (The last look is macOS's: a list of rights beside the mode may let you.) */
function ownedAlone(at: string, st: fs.Stats, owner: number): void {
  if (st.uid !== owner) throw new Unfit(at, owner === ROOT ? 'does not belong to root' : `does not belong to the user ${owner}`);
  if (st.mode & 0o022) throw new Unfit(at, 'can be changed by others than its owner (chmod go-w)');
  if (process.getuid?.() === owner) return;
  try {
    fs.accessSync(at, fs.constants.W_OK);
  } catch {
    return;
  }
  throw new Unfit(at, 'can be changed by the person who uses this computer');
}

function folder(at: string, owner: number): fs.Stats | null {
  const st = look(at);
  if (!st) return null;
  if (st.isSymbolicLink()) throw new Unfit(at, 'is a link');
  if (!st.isDirectory()) throw new Unfit(at, 'is not a folder');
  ownedAlone(at, st, owner);
  return st;
}

/** The file's text, read through the same open file that was looked at, so nothing can be put in its place in between */
function read(at: string, owner: number): string {
  const seen = look(at);
  if (seen?.isSymbolicLink()) throw new Unfit(at, 'is a link');
  if (!seen?.isFile()) throw new Unfit(at, 'is not a file');
  let fd: number;
  try {
    fd = fs.openSync(at, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    throw new Unfit(at, `could not be read (${codeOf(err)})`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Unfit(at, 'is not a file');
    ownedAlone(at, st, owner);
    return fs.readFileSync(fd, 'utf8');
  } catch (err) {
    if (err instanceof Unfit) throw err;
    throw new Unfit(at, `could not be read (${codeOf(err)})`);
  } finally {
    fs.closeSync(fd);
  }
}

function parse(at: string, text: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (err) {
    throw new Unfit(at, `is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Unfit(at, 'must hold a JSON object ({ … })');
  return v as Record<string, unknown>;
}

const stampOf = (st: fs.Stats | null): string => (st ? [st.mtimeMs, st.ctimeMs, st.size, st.ino, st.uid, st.mode].join(':') : '-');
/** The names of managed-settings.d that count, in the order they do */
const partsOf = (dir: string): string[] => fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Changes when anything of it does: the main file, the folder of parts and each part */
function stamp(at: ManagedPlace): string {
  const main = path.join(at.dir, MANAGED_FILE);
  const parts = path.join(at.dir, MANAGED_DIR);
  try {
    const [m, d] = [look(main), look(parts)];
    if (!m && !d) return '';
    const names = d?.isDirectory() ? partsOf(parts) : [];
    return [stampOf(look(at.dir)), stampOf(m), stampOf(d), ...names.map((n) => `${n}=${stampOf(look(path.join(parts, n)))}`)].join('|');
  } catch (err) {
    return `? ${codeOf(err)}`;
  }
}

function readAll(at: ManagedPlace): ManagedRead {
  const main = path.join(at.dir, MANAGED_FILE);
  const parts = path.join(at.dir, MANAGED_DIR);
  try {
    const has = look(main);
    const there = look(parts);
    // (a folder that holds neither is somebody else's business)
    if (!has && !there) return { state: 'none' };
    folder(at.dir, at.owner);
    let names: string[] = [];
    if (folder(parts, at.owner)) {
      try {
        names = partsOf(parts);
      } catch (err) {
        throw new Unfit(parts, `could not be read (${codeOf(err)})`);
      }
    }
    const paths = [...(has ? [main] : []), ...names.map((n) => path.join(parts, n))];
    if (!paths.length) return { state: 'none' };
    const hash = crypto.createHash('sha256');
    const files = paths.map((p) => {
      const text = read(p, at.owner);
      // (one file: its own hash, as `shasum -a 256` gives it)
      hash.update(text, 'utf8');
      return { path: p, data: parse(p, text) };
    });
    return { state: 'ok', file: paths[0], files, hash: hash.digest('hex') };
  } catch (err) {
    if (err instanceof Unfit) return { state: 'broken', file: err.file, reason: err.message };
    return { state: 'broken', file: main, reason: `could not be read (${codeOf(err)})` };
  }
}

/**
 * The text of a file the managed settings name (a part of the system prompt). It must be beside them, and pass as they
 * do: anywhere else the person who uses the Mac could write it. Throws what is wrong, as the end of a sentence that
 * names the file.
 */
export function managedText(file: string): string {
  const dirs = place ? [place.dir, path.join(place.dir, MANAGED_DIR)] : [];
  const dir = path.dirname(file);
  if (!place || !dirs.includes(dir)) throw new Error(`is not beside ${managedFile()}, where only root can write`);
  for (const d of dirs.slice(0, dirs.indexOf(dir) + 1)) folder(d, place.owner);
  if (!look(file)) throw new Error('is not there');
  return read(file, place.owner);
}

const NONE: ManagedRead = { state: 'none' };
let known: { stamp: string; read: ManagedRead } | null = null;

/** What the organisation's files say now. Read again only when one of them changed, so it can be asked at every step. */
export function readManaged(): ManagedRead {
  if (!place) return NONE;
  const now = stamp(place);
  if (known?.stamp === now) return known.read;
  known = { stamp: now, read: readAll(place) };
  return known.read;
}
