import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configDir, realPlace } from '../platform';
import { escapeRegex, OPEN_NAMES, PROTECTED_NAMES } from './sandbox-profile';
import { readCommands } from './shell-commands';
import { readLine } from './shell-line';
import { trimmed } from './shell-quotes';
import { NULL_DEVICES } from './shell-words';

export function expandHome(p: string): string {
  return p.replace(/^~(?=$|\/)/, os.homedir()).replace(/^\$\{?HOME\}?(?=$|\/)/, os.homedir());
}

/** True when `target` is the working directory or inside it (both resolved). */
export function insideCwd(target: string, cwd: string): boolean {
  const abs = path.resolve(cwd, expandHome(target));
  const root = path.resolve(cwd);
  return abs === root || abs.startsWith(root + path.sep);
}

/** The most places of the disk that are looked up for one command; the guard asks about one that names more (MANY_REASON) */
const MOST_PLACES = 5000;
/** What a look at one command asks the disk, each place once */
export class Places {
  /** There were more, which nobody has looked at */
  over = false;
  private readonly had = new Map<string, string>();
  /** The files that hold rules, as they are named and where they are */
  readonly rules = ruleFiles().flatMap((f) => [f, realPlace(f)]);
  real(p: string): string {
    let real = this.had.get(p);
    if (real !== undefined) return real;
    if (this.had.size >= MOST_PLACES) this.over = true;
    real = this.over ? p : realPlace(p);
    this.had.set(p, real);
    return real;
  }
}

/** The same of where a path really is: a link in the project (a repository can bring one) may lead out of it */
export const reallyInside = (abs: string, cwd: string): boolean => holds(realPlace(path.resolve(cwd)), realPlace(abs));

const TMP_RE = /^(\/private)?\/tmp(\/|$)|^\/var\/folders\//;

function isAbsolutePathArg(a: string): boolean {
  return a.startsWith('/') || a.startsWith('~') || a.startsWith('$HOME') || a.startsWith('${HOME}');
}

export function pathArgsOutsideCwd(args: string[], cwd: string): string[] {
  return args.filter((a) => isAbsolutePathArg(a) && !insideCwd(a, cwd) && !TMP_RE.test(expandHome(a)) && !NULL_DEVICES.has(a));
}

/**
 * The folders a command line may be in: the session's folder, and each literal `cd` / `pushd` / `chdir` target
 * resolved against every folder already in the set (a set, not one current folder: subshells, loops and sh -c are
 * flattened, so the guard cannot tell which cd is still in effect). `unknown`: a cd whose target is not literal.
 */
export interface LineFolders {
  dirs: string[];
  unknown: boolean;
}

const CD_PROGRAMS = new Set(['cd', 'pushd', 'chdir']);
const MAX_FOLDERS = 16;

export function lineFolders(command: string, cwd: string): LineFolders {
  const out: LineFolders = { dirs: [path.resolve(cwd)], unknown: false };
  const add = (d: string) => {
    if (out.dirs.includes(d)) return;
    if (out.dirs.length >= MAX_FOLDERS) out.unknown = true;
    else out.dirs.push(d);
  };
  for (const { argv, prog } of readLine(command).all) {
    // (nothing more can be said of it)
    if (out.unknown && out.dirs.length >= MAX_FOLDERS) break;
    if (!CD_PROGRAMS.has(prog)) continue;
    const args = argv.slice(1);
    const dash = args.indexOf('--');
    const ops = dash >= 0 ? args.slice(dash + 1) : args.filter((a) => !/^-[A-Za-z@]+$/.test(a));
    // cd - and popd go back to a folder already in the set; cd -2 / pushd +1 turn the folder stack
    if (ops[0] === '-' || (ops.length === 1 && /^[+-]\d+$/.test(ops[0]))) continue;
    if (!ops.length) {
      if (prog !== 'pushd') add(os.homedir());
      continue;
    }
    const e = expandHome(ops[0]);
    if (ops.length > 1 || /[$`*?[{]/.test(e) || e.startsWith('~')) {
      out.unknown = true;
      continue;
    }
    for (const d of [...out.dirs]) add(path.resolve(d, e));
  }
  return out;
}

/** A path's brace alternatives (a{b,c} → ab, ac), or null past a bounded number */
function braceVariants(p: string, limit = 32): string[] | null {
  const m = /\{([^{},]*,[^{}]*)\}/.exec(p);
  if (!m) return [p];
  const out: string[] = [];
  for (const alt of m[1].split(',')) {
    const more = braceVariants(p.slice(0, m.index) + alt + p.slice(m.index + m[0].length), limit);
    if (!more || out.length + more.length > limit) return null;
    out.push(...more);
  }
  return out;
}

/**
 * Where a path a command names may be: absolute, or resolved against each folder the line may be in. Null when the
 * guard cannot place it: an expansion it cannot resolve ($X/…, ${D}, $(…), ~user; ~ and $HOME are resolved), or a
 * relative path after a cd it could not follow.
 */
export function placements(p: string, folders: LineFolders): string[] | null {
  const out: string[] = [];
  const variants = braceVariants(p);
  if (!variants) return null;
  for (const v of variants) {
    const e = expandHome(v);
    if (/[$`]/.test(e) || e.startsWith('~')) return null;
    if (path.isAbsolute(e)) out.push(path.resolve(e));
    else if (folders.unknown) return null;
    else for (const d of folders.dirs) out.push(path.resolve(d, e));
  }
  return [...new Set(out)];
}

/**
 * True when a path written by the line may be outside the session's folder (not /tmp, not a null device), or cannot be
 * placed. A link counts as where it leads; one that the command takes for itself (`self`: rm link, mv link x) does not.
 */
export function writesOutside(paths: string[], folders: LineFolders, cwd: string, self: (p: string) => boolean = () => false, places = new Places()): boolean {
  const root = places.real(path.resolve(cwd));
  return [...new Set(paths)].some((p) => {
    if (!p || NULL_DEVICES.has(p) || places.over) return false;
    const at = placements(p, folders);
    if (at === null) return true;
    return at.some((a) => {
      if (!insideCwd(a, cwd)) return !TMP_RE.test(a) && !NULL_DEVICES.has(a);
      const real = self(p) && !p.endsWith('/') ? path.join(places.real(path.dirname(a)), path.basename(a)) : places.real(a);
      return !holds(root, real) && !TMP_RE.test(real);
    });
  });
}

/**
 * True when a path the line names is a secret at any folder the line may be in. At a folder a cd moved to, the path is
 * also judged where it lands (cd ~/.docker && cat config.json reads ~/.docker/config.json); at the session's own
 * folder (dirs[0]) by its text, as before.
 */
export function secretAt(p: string, folders: LineFolders): boolean {
  return folders.dirs.some((d, i) => isSecretPath(p, d) || (i > 0 && SECRET_PATH_RE.test(path.resolve(d, expandHome(p)))));
}

/** A word `cd` may take as one plain literal folder: bare (no expansion, glob or escape), or one quoted word */
const CD_LINE = /^(?:cd|pushd)[ \t]+(?:([A-Za-z0-9_@%+=:,./~-]+)|'([^']*)'|"([^"$`\\!]*)")[ \t]*$/;

/**
 * The folder of a simple command that is exactly `cd <dir>` or `pushd <dir>` with one plain literal path, or null:
 * not for a variable, glob, brace, substitution, escape, ~user (~+, ~-, ~1 …), a leading - or +, =word, an option,
 * a second argument, a redirection, or a quoted ~ (literal to the shell, the home folder to the guard). `~` and `~/…`
 * are the home folder, as the shell and the guard both read them.
 */
function plainCdTarget(simple: string): string | null {
  const m = CD_LINE.exec(simple);
  if (!m) return null;
  const quoted = m[1] === undefined;
  const dir = m[1] ?? m[2] ?? m[3] ?? '';
  if (!dir || /^[-+=]/.test(dir) || /[\x00-\x1f\x7f]/.test(dir)) return null;
  if (quoted ? dir.startsWith('~') : /^~[^/]|.~/.test(dir)) return null;
  const e = quoted ? dir : expandHome(dir);
  if (/[$`*?[\]{}\\]/.test(e) || e.startsWith('~')) return null;
  return e;
}

/**
 * A line that starts with `cd <dir> &&` (or pushd; several in a row chain), each <dir> one plain literal path
 * (plainCdTarget): those folders in order and the rest of the line, as its text. Null for any other join after a cd
 * (; || | & a new line), and when the rest joins its commands with anything but && and | (after ; || & or a new line a
 * command may run in the folder the line started in, when a cd failed). The shell runs the rest in the last folder.
 */
export function leadingCd(command: string): { dirs: string[]; rest: string } | null {
  const raw = trimmed(command);
  if (!/^(?:cd|pushd)[ \t]/.test(raw)) return null;
  const { commands: parts, closed } = readCommands(raw);
  if (!closed) return null;
  const dirs: string[] = [];
  let k = 0;
  while (k < parts.length && (k === 0 || parts[k].op === '&&')) {
    const d = plainCdTarget(parts[k].cmd);
    if (d === null) break;
    dirs.push(d);
    k++;
  }
  if (!dirs.length || k >= parts.length || parts[k].op !== '&&') return null;
  if (parts.slice(k + 1).some((p) => p.op !== '&&' && p.op !== '|')) return null;
  const rest = trimmed(raw.slice(parts[k].at));
  return rest ? { dirs, rest } : null;
}

/** Where a shell call starts: `folder` (the bash tool's path) against the session's folder, ~ for home; the session's folder when none is given. */
export function shellStart(folder: unknown, cwd: string): string {
  if (typeof folder !== 'string' || !folder.trim()) return path.resolve(cwd);
  return path.resolve(cwd, folder.trim().replace(/^~(?=$|\/)/, os.homedir()));
}

/**
 * The command line the rules judge for a shell call that starts in `start` (shellStart): the command itself in the
 * session's folder, else `cd '<start>' && <command>`, which the guard, the read-only check, the permission rules,
 * hooks, the safety check and the approval card all read as the command run there (leadingCd).
 */
export function commandIn(command: string, start: string, cwd: string): string {
  if (path.resolve(start) === path.resolve(cwd)) return command;
  return `cd '${start.replace(/'/g, `'\\''`)}' && ${trimmed(command)}`;
}

/** The command line the rules judge for a bash or terminal_run call's arguments (bash's path folded in by commandIn), or null without a command. */
export function judgedCommand(name: string, args: unknown, cwd: string): string | null {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  if (typeof a.command !== 'string') return null;
  return name === 'bash' ? commandIn(a.command, shellStart(a.path, cwd), cwd) : a.command;
}

export const BROAD_TARGETS = new Set(['/', '~', '$HOME', '*', './*', '..', '../', '.', './', '~/', '/*']);

/** Git's global options before the subcommand that take a value as the next word */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix']);

export function gitWords(w: string[]): { sub: string; rest: string[]; globals: string[]; before: number } {
  // skip global options such as -C <dir> or --no-pager
  let i = 1;
  const globals: string[] = [];
  while (i < w.length && w[i].startsWith('-')) {
    globals.push(w[i]);
    if (GIT_VALUE_OPTIONS.has(w[i])) i++;
    i++;
  }
  return { sub: w[i] ?? '', rest: w.slice(i + 1), globals, before: i - 1 };
}

/**
 * Secrets by name, at any depth: keys and credentials, cloud and cluster sign-ins, shell and REPL history. The shell
 * sandbox (sandbox-profile.ts) refuses to read the same names, with the .env files and *.pem, *.p12, *.key.
 */
export const SECRET_NAMES = [
  '.ssh', '.aws', '.gnupg', '.netrc', '.npmrc', '.pypirc', '.docker/config.json', '.config/gh', '.config/gcloud', '.kube', '.azure',
  '.git-credentials', '.cargo/credentials', '.cargo/credentials.toml', '.terraform.d/credentials.tfrc.json', 'id_rsa', 'id_ed25519',
  '.zsh_history', '.zhistory', '.bash_history', '.sh_history', '.zsh_sessions', '.local/share/fish/fish_history',
  '.python_history', '.node_repl_history', '.irb_history', '.psql_history', '.mysql_history', '.sqlite_history',
];
const SECRET_PATH_RE = new RegExp(`(^|\\/)(${SECRET_NAMES.map(escapeRegex).join('|')}|\\.env(\\.(?!(example|sample|template|dist)(\\/|$))[\\w-]+)?|[^/]*\\.pem|[^/]*\\.p12|[^/]*\\.key)(\\/|$)`);
/** The app's own data under the home folder: sessions, and config.json with the provider keys */
export const APP_DATA = ['Library/Application Support/Silo Harness', 'Library/Application Support/Open Harness'];
/** Secrets under the home folder: the keychains and the browsers' profiles (cookies, saved passwords) */
export const SECRET_IN_HOME = [
  'Library/Keychains', 'Library/Cookies', 'Library/Safari',
  ...['Google/Chrome', 'Google/Chrome Beta', 'Google/Chrome Canary', 'Chromium', 'BraveSoftware', 'Microsoft Edge', 'Arc', 'Vivaldi', 'com.operasoftware.Opera', 'Firefox'].map((b) => `Library/Application Support/${b}`),
];

/** a is b or a folder that holds b */
function holds(a: string, b: string): boolean {
  return a === b || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
}

/**
 * True when a path names keys or credentials: ~/.ssh, ~/.aws, .env files (not .env.example and the like), *.pem …,
 * or the app's own data (config.json holds provider keys) and the user's settings.json (its env block may).
 */
export function isSecretPath(p: string, cwd = '/'): boolean {
  const e = expandHome(p);
  if (SECRET_PATH_RE.test(e)) return true;
  const abs = path.resolve(cwd, e);
  const h = os.homedir();
  if (holds(h, abs) && [...APP_DATA, ...SECRET_IN_HOME].some((d) => holds(path.join(h, d), abs))) return true;
  if (path.basename(abs) !== 'settings.json') return false;
  for (const dir of [configDir(), path.join(h, '.silo-harness'), path.join(h, '.open-harness')]) if (abs === path.join(dir, 'settings.json')) return true;
  return false;
}

/** Why a walk of the home folder, /, /Users or /Volumes asks: macOS raises a row of privacy prompts in the app's name */
export const SCAN_REASON = 'scans the home folder';

/** True for a folder whose walk reaches the folders macOS guards: the home folder (any /Users/<name>), ~/Library, /, /Users, /Volumes. */
function isScanRoot(abs: string): boolean {
  const h = os.homedir();
  return abs === '/' || abs === '/Users' || abs === '/Volumes' || abs === h || abs === path.join(h, 'Library') || path.dirname(abs) === '/Users';
}

/**
 * True when walking `p` (from `cwd`) walks the home folder, ~/Library, /, /Users or /Volumes, or every child of one
 * (`~/*`, `*` in the home folder). A named folder in it (~/Desktop, ~/projects) is not: macOS's own prompt names it.
 */
export function isHomeScanRoot(p: string, cwd: string): boolean {
  const e = expandHome(p);
  const base = e === '*' ? '.' : e.endsWith('/*') ? e.slice(0, -2) || '/' : e;
  return isScanRoot(path.resolve(cwd, base));
}

/**
 * A command's operands and option values: short clusters (-rn) and `--long=value` read, a value taken from the rest of
 * the cluster or the next word for the letters in `shortValue` and the names in `longValue`; after `--` all are operands.
 */
function operands(args: string[], shortValue: string, longValue: string[] = []): { ops: string[]; values: Map<string, string[]> } {
  const ops: string[] = [];
  const values = new Map<string, string[]>();
  const put = (k: string, v: string | undefined) => values.set(k, [...(values.get(k) ?? []), v ?? '']);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      ops.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(0, eq) : a;
      if (eq > 0) put(name, a.slice(eq + 1));
      else if (longValue.includes(name)) put(name, args[++i]);
      else put(name, '');
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (!shortValue.includes(c)) {
          put('-' + c, '');
          continue;
        }
        put('-' + c, j + 1 < a.length ? a.slice(j + 1) : args[++i]);
        break;
      }
      continue;
    }
    ops.push(a);
  }
  return { ops, values };
}

/** A depth option's value (fd -d 1, tree -L 1, find -maxdepth 1) is 1 or less */
const shallow = (v: string[] | undefined): boolean => !!v && v.some((x) => /^\d+$/.test(x) && Number(x) <= 1);

/**
 * True when a simple command walks a folder recursively whose root is the home folder, /, /Users, /Volumes or
 * ~/Library (isHomeScanRoot): find, fd, grep -r, rg, ag, ack, tree and du, ls -R. With no folder named it walks the
 * working directory. A depth limit of 1 (find -maxdepth 1, fd -d 1, tree -L 1) lists one level only; du always walks.
 */
export function scansHome(prog: string, args: string[], cwd: string): boolean {
  let roots: string[];
  switch (prog) {
    case 'find': {
      // options (-H -L -P -E -X -s -x, -f path), then the starting points, then the expression
      let i = 0;
      const starts: string[] = [];
      while (i < args.length && /^-[HLPEXsxd]+$/.test(args[i])) i++;
      for (; i < args.length; i++) {
        if (args[i] === '-f') starts.push(args[++i] ?? '');
        else if (args[i].startsWith('-') || args[i] === '(' || args[i] === '!') break;
        else starts.push(args[i]);
      }
      const max = args.indexOf('-maxdepth');
      if (max >= 0 && shallow([args[max + 1]])) return false;
      roots = starts.length ? starts : ['.'];
      break;
    }
    case 'fd':
    case 'fdfind': {
      const { ops, values } = operands(args, 'edtEcjSoxX', ['--extension', '--type', '--exclude', '--max-depth', '--min-depth', '--exact-depth', '--color', '--threads', '--size', '--changed-within', '--changed-before', '--owner', '--base-directory', '--search-path', '--path-separator', '--max-results', '--ignore-file', '--exec', '--exec-batch', '--batch-size', '--format']);
      if (shallow(values.get('-d')) || shallow(values.get('--max-depth')) || shallow(values.get('--exact-depth'))) return false;
      roots = [...ops.slice(1), ...(values.get('--search-path') ?? []), ...(values.get('--base-directory') ?? [])];
      break;
    }
    case 'grep':
    case 'egrep':
    case 'fgrep':
    case 'rg':
    case 'ag':
    case 'ack': {
      const isGrep = prog.endsWith('grep');
      const { ops, values } = isGrep
        ? operands(args, 'efmABCdD', ['--regexp', '--file', '--max-count', '--context', '--after-context', '--before-context', '--directories', '--devices', '--include', '--exclude', '--exclude-dir', '--label', '--color', '--colour'])
        : operands(args, prog === 'rg' ? 'ABCefgmMtTjEdr' : 'ABCGgmp', ['--regexp', '--file', '--glob', '--iglob', '--type', '--type-not', '--max-count', '--max-columns', '--threads', '--encoding', '--replace', '--max-depth', '--maxdepth', '--depth', '--context', '--after-context', '--before-context', '--color', '--colors', '--sort', '--sortr', '--type-add', '--path-to-ignore', '--ignore', '--ignore-dir', '--file-search-regex']);
      if (isGrep && !(values.has('-r') || values.has('-R') || values.has('--recursive') || values.has('--dereference-recursive') || (values.get('-d') ?? values.get('--directories') ?? []).includes('recurse'))) return false;
      if ((prog === 'rg' && shallow(values.get('-d'))) || shallow(values.get('--max-depth')) || shallow(values.get('--maxdepth')) || shallow(values.get('--depth'))) return false;
      // the pattern comes first unless -e/-f gave it (rg --files lists, it takes no pattern)
      const given = values.has('-e') || values.has('-f') || values.has('--regexp') || values.has('--file') || values.has('--files') || (!isGrep && prog !== 'rg' && values.has('-g'));
      roots = given ? ops : ops.slice(1);
      break;
    }
    case 'tree': {
      const { ops, values } = operands(args, 'LPIoHT', ['--filelimit', '--charset', '--timefmt', '--sort']);
      if (shallow(values.get('-L'))) return false;
      roots = ops;
      break;
    }
    case 'du':
      roots = operands(args, 'BdIt', ['--max-depth', '--threshold', '--exclude', '--block-size']).ops;
      break;
    case 'ls': {
      const { ops, values } = operands(args, '', []);
      if (values.has('-R') || values.has('--recursive')) {
        roots = ops;
        break;
      }
      // ls ~/* lists what is inside every folder in home (Desktop, Documents …); ls -d names them only
      return !values.has('-d') && !values.has('--directory') && ops.some((o) => o.endsWith('*') && isHomeScanRoot(o, cwd));
    }
    default:
      return false;
  }
  if (!roots.length) roots = ['.'];
  return roots.some((r) => isHomeScanRoot(r, cwd));
}

/** What a simple command does that raises a macOS privacy prompt (screen, camera, microphone, clipboard), or null */
export function privacyReason(prog: string, args: string[]): string | null {
  if (prog === 'screencapture') return 'records the screen';
  if (prog === 'imagesnap' || prog === 'rec') return 'uses the camera or microphone';
  if (['ffmpeg', 'ffplay', 'ffprobe'].includes(prog) && args.some((a) => a.includes('avfoundation'))) return 'uses the camera or microphone';
  if (prog === 'sox' && args.some((a) => a === '-d' || a === '--default-device')) return 'uses the camera or microphone';
  if (prog === 'pbpaste') return 'reads the clipboard';
  return null;
}

/** Under the home folder: shell start-up files, git and ripgrep config, keys and credentials, launch agents */
const PROTECTED_IN_HOME = ['.zshrc', '.zprofile', '.zshenv', '.zlogin', '.bashrc', '.bash_profile', '.bash_login', '.profile', '.gitconfig', '.config/git', '.ripgreprc', '.ssh', '.aws', '.gnupg', '.netrc', '.npmrc', '.config/gh', 'Library/LaunchAgents'];
/** In the user's config folder (~/.silo-harness): skills, agents and the instructions file hold no executable configuration */
const OPEN_IN_CONFIG = ['skills', 'agents', 'SILOHARNESS.md', 'OPENHARNESS.md'];
/** The app's data folder (config.json, with every project's saved rules), when the app has told the guard (index.ts) */
let appDataDir: string | null = null;
export function setAppDataDir(dir: string | null): void {
  appDataDir = dir ? path.resolve(dir) : null;
}

/**
 * The files that hold permission rules: the user's settings.json (under every name the config folder has had) and
 * the app's config.json (each project's saved rules). The agent must never write them itself.
 */
export function ruleFiles(): string[] {
  const h = os.homedir();
  const out = [configDir(), path.join(h, '.silo-harness'), path.join(h, '.open-harness')].map((d) => path.join(d, 'settings.json'));
  for (const d of APP_DATA) out.push(path.join(h, d, 'config.json'));
  if (appDataDir) out.push(path.join(appDataDir, 'config.json'));
  return [...new Set(out.map((f) => path.resolve(f)))];
}

/** True when a write to `p` (from `cwd`) writes a file that holds permission rules, or moves or removes the folder it is in. Symlinks are followed. */
export function writesRuleFile(p: string, cwd: string, places = new Places()): boolean {
  if (!p) return false;
  const abs = path.resolve(cwd, expandHome(p));
  const real = places.real(abs);
  // The file itself, or the folder that holds it (moved or removed): not every folder above it, whose removal the
  // guard's own reasons (a critical folder, a broad path) already ask about
  return places.rules.some((t) => [abs, real].some((x) => x === t || x === path.dirname(t)));
}

/** Why a line asks that puts a text away which was not read to its end */
export const DEEP_REASON = 'writes a text too nested to check';
/** … and one that names more files than were looked up */
export const MANY_REASON = 'names too many files to check';
/** The reasons no allow rule or "for this session" answer covers: a protected path, and what may hold one that nobody saw */
export const PROTECTED_REASONS: ReadonlySet<string> = new Set(['writes a protected file', 'modifies the .git directory', DEEP_REASON, MANY_REASON]);

/** True when the path's segments hold `name` (one or more segments, a/b) starting at some depth, in any case (APFS ignores case). */
export function segmentsHold(segs: string[], name: string): boolean {
  const want = name.toLowerCase().split('/');
  for (let i = 0; i + want.length <= segs.length; i++) if (want.every((w, j) => segs[i + j].toLowerCase() === w)) return true;
  return false;
}

/**
 * Why a write to `abs`, a path inside `root`, is protected there at any depth (sub/.git, sub/.vscode/tasks.json), or
 * null: every .git; the protected names, unless the path is also in an open folder (.claude/skills …). The names are
 * the shell sandbox's (sandbox-profile.ts), which refuses the same writes.
 */
function protectedInProject(file: string, root: string): string | null {
  if (!holds(root, file) || file === root) return null;
  const segs = path.relative(root, file).split(path.sep);
  if (segmentsHold(segs, '.git')) return 'modifies the .git directory';
  if (PROTECTED_NAMES.some((p) => segmentsHold(segs, p)) && !OPEN_NAMES.some((p) => segmentsHold(segs, p))) return 'writes a protected file';
  return null;
}

/**
 * Why a write to `abs` (resolved from `cwd`) is protected, or null. Inside the working directory, at any depth: .git,
 * the app's and other tools' project folders (not their skills, commands, agents or worktrees), .github,
 * .husky, .envrc, .gitmodules, .mcp.json. Anywhere: shell start-up files, git config, keys and credentials, launch
 * agents, the app's own data and the user's config folder (not its skills and instructions).
 */
export function protectedWrite(abs: string, cwd: string, places = new Places()): string | null {
  const file = path.resolve(cwd, expandHome(abs));
  const root = path.resolve(cwd);
  // The files that hold permission rules, wherever the session works (even inside the config folder)
  if (writesRuleFile(file, cwd, places)) return 'writes a protected file';
  const inProject = protectedInProject(file, root);
  if (inProject) return inProject;
  const h = os.homedir();
  for (const dir of new Set([configDir(), path.join(h, '.silo-harness'), path.join(h, '.open-harness')])) {
    // (a session that works inside the config folder itself edits it freely: the tests' default folder is there)
    if (holds(dir, file) && !holds(dir, root) && !OPEN_IN_CONFIG.some((p) => holds(path.join(dir, p), file))) return 'writes a protected file';
  }
  for (const p of [...PROTECTED_IN_HOME, ...APP_DATA]) if (holds(path.join(h, p), file)) return 'writes a protected file';
  return null;
}

/**
 * What the shell sandbox's profile (sandbox-profile.ts) is given from the guard's lists, for a session working in
 * `cwd`: secret names and paths it may not read, and the paths it may not write wherever they are (shell start-up
 * files, launch agents, keys, the app's data, the user's config folder unless the session works in it, the rule files
 * and the folders that hold them). Each path also as its real path, since the sandbox sees a symlink's target.
 */
export function sandboxGuardPaths(cwd: string): { secretNames: string[]; secretPaths: string[]; protectedPaths: string[]; protectedFolders: string[] } {
  const h = os.homedir();
  const root = path.resolve(cwd);
  const both = (list: string[]) => [...new Set(list.flatMap((p) => [path.resolve(p), realPlace(path.resolve(p))]))];
  const configs = [...new Set([configDir(), path.join(h, '.silo-harness'), path.join(h, '.open-harness')])];
  const data = [...APP_DATA.map((d) => path.join(h, d)), ...(appDataDir ? [appDataDir] : [])];
  const rules = ruleFiles();
  // (a path inside another one on the same list adds nothing)
  const outermost = (list: string[]) => list.filter((p) => !list.some((q) => q !== p && holds(q, p)));
  const protectedPaths = outermost(both([...PROTECTED_IN_HOME.map((p) => path.join(h, p)), ...data, ...configs.filter((d) => !holds(d, root)), ...rules]));
  return {
    secretNames: [...SECRET_NAMES],
    secretPaths: outermost(both([...data, ...SECRET_IN_HOME.map((d) => path.join(h, d)), ...configs.map((d) => path.join(d, 'settings.json'))])),
    protectedPaths,
    protectedFolders: both(rules.map((f) => path.dirname(f))).filter((d) => !protectedPaths.some((p) => holds(p, d))),
  };
}
