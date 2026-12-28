import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closedFolders, configDir, forASecond, homes, inOtherSpace, localPart, OLD_PROJECT_DIR_NAME, otherSpaceFolders, otherSpaceTest, outerConfigDir, outerDataDir, PROJECT_DIR_NAME, projectFolder, realPlace, spaceDataDir, spaceName, spacesOf, tempDir } from '../platform';
import { entriesOf, lookedUp, namedIn, onceEach, oneMore, tooMany } from './disk';
import { escapeRegex, OPEN_NAMES, PROTECTED_NAMES } from './sandbox-profile';
import { spelledLine } from './shell-values';
import { readCommands } from './shell-commands';
import { trimmed } from './shell-quotes';
import { NULL_DEVICES } from './shell-words';

export function expandHome(p: string): string {
  return p.replace(/^(?:~|\$\{?HOME\}?)(?=$|\/)/, () => os.homedir());
}

/** True when `target` is the working directory, one of the session's other folders (`folders`), or inside one of them (all resolved). */
export function insideCwd(target: string, cwd: string, folders: readonly string[] = []): boolean {
  const abs = path.resolve(cwd, expandHome(target));
  return [cwd, ...folders].some((f) => holds(path.resolve(f), abs));
}

/** The same of where a path really is: a link in the project (a repository can bring one) may lead out of it */
export function reallyInside(abs: string, cwd: string, folders: readonly string[] = []): boolean {
  const real = realish(abs);
  return [cwd, ...folders].some((f) => holds(realish(path.resolve(f)), real));
}

/** Where a path in the project leads when that is out of it, else null */
export const leadsOut = (abs: string, cwd: string, folders: readonly string[] = []): string | null => (insideCwd(abs, cwd, folders) && !reallyInside(abs, cwd, folders) ? realish(abs) : null);

const TMP_RE = /^(\/private)?\/tmp(\/|$)|^\/var\/folders\//;

function isAbsolutePathArg(a: string): boolean {
  return a.startsWith('/') || a.startsWith('~') || a.startsWith('$HOME') || a.startsWith('${HOME}');
}

export function pathArgsOutsideCwd(args: string[], cwd: string, folders: readonly string[] = []): string[] {
  return args.filter((a) => isAbsolutePathArg(a) && !insideCwd(a, cwd, folders) && !TMP_RE.test(expandHome(a)) && !NULL_DEVICES.has(a));
}

/**
 * The folders a command line may be in: the session's folder, and each literal `cd` / `pushd` / `chdir` target
 * resolved against every folder already in the set (a set, not one current folder: subshells, loops and sh -c are
 * flattened, so the guard cannot tell which cd is still in effect), and where env -C and sudo -D run a program.
 * `unknown`: a cd whose target is not literal. `dots`: its wildcards take hidden names too (shopt -s dotglob).
 */
export interface LineFolders {
  dirs: string[];
  unknown: boolean;
  dots?: boolean;
}

const CD_PROGRAMS = new Set(['cd', 'pushd', 'chdir']);
export const MAX_FOLDERS = 16;

export function lineFolders(command: string, cwd: string): LineFolders {
  const out: LineFolders = { dirs: [path.resolve(cwd)], unknown: false, dots: /\b(?:dotglob|glob_?dots)\b/i.test(command) };
  const add = (d: string) => {
    if (out.dirs.includes(d)) return;
    if (out.dirs.length >= MAX_FOLDERS) out.unknown = true;
    else out.dirs.push(d);
  };
  const go = (target: string) => {
    const e = expandHome(target);
    if (/[$`*?[{]/.test(e) || e.startsWith('~')) out.unknown = true;
    else for (const d of [...out.dirs]) add(path.resolve(d, e));
  };
  for (const { argv, prog, into } of spelledLine(command).commands) {
    into.forEach(go);
    if (prog === 'sudo') argv.forEach((a, i) => (a === '-D' ? go(argv[i + 1] ?? '') : a.startsWith('--chdir=') && go(a.slice(8))));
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
    if (ops.length > 1) out.unknown = true;
    else go(ops[0]);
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
 * Where a path with a .. in it is for the disk, which follows a link before it goes up: out/../f lies beside the folder
 * that out leads to. Null where that is what it looks like.
 */
function pastLinks(p: string, from: string, own: string): string | null {
  if (!/(?:^|\/)\.\.(?:\/|$)/.test(p)) return null;
  let cur = path.isAbsolute(p) ? '/' : from;
  for (const part of p.split('/')) cur = part === '..' ? path.dirname(realish(cur)) : path.join(cur, part);
  const real = (f: string) => path.join(realish(path.dirname(f)), path.basename(f));
  if (real(cur) === real(path.resolve(from, p))) return null;
  // (named as the session names its folder, which may be reached through a link itself)
  return holds(realish(own), real(cur)) ? path.join(own, path.relative(realish(own), real(cur))) : real(cur);
}

/**
 * Where a path a command names may be: absolute, or resolved against each folder the line may be in. Null when the
 * guard cannot place it: an expansion it cannot resolve ($X/…, ${D}, $(…), ~user; ~ and $HOME are resolved, and the
 * guard reads a command also with the line's own variables put in, shell-values.ts), or a relative path after a cd it
 * could not follow. Null is not "harmless": what asks about a place says what it makes of one nobody can tell.
 */
export function placements(p: string, folders: LineFolders): string[] | null {
  const out: string[] = [];
  const variants = braceVariants(p);
  if (!variants) return null;
  for (const v of variants) {
    const e = expandHome(v) + (folders.dots && WILD.test(v) ? '(D)' : '');
    if (/[$`]/.test(e) || e.startsWith('~')) return null;
    if (!path.isAbsolute(e) && folders.unknown) return null;
    for (const d of path.isAbsolute(e) ? folders.dirs.slice(0, 1) : folders.dirs) {
      const past = pastLinks(e, d, folders.dirs[0]);
      out.push(path.resolve(d, e), ...(past ? [past] : []));
    }
  }
  return [...new Set(out)];
}

/** The place of a link itself, not of what it leads to */
export const itself = (at: string): string => path.join(realish(path.dirname(at)), path.basename(at));

/**
 * True when a path written by the line may be outside the session's folder and its other ones (not /tmp, not a null
 * device), or cannot be placed. A link counts as where it leads, unless `lands` says otherwise of the path and its place:
 * rm link takes the link itself. Null: nothing is written there.
 */
export function writesOutside(paths: string[], line: LineFolders, cwd: string, folders: readonly string[] = [], lands: (p: string, at: string) => string | null = (_, at) => realish(at)): boolean {
  const ours = [cwd, ...folders].map((f) => realish(path.resolve(f)));
  return [...new Set(paths)].some((p) => {
    if (!p || NULL_DEVICES.has(p) || tooMany()) return false;
    const at = placements(p, line);
    if (at === null) return true;
    return at.some((a) => {
      if (!insideCwd(a, cwd, folders)) return !TMP_RE.test(a) && !NULL_DEVICES.has(a);
      const real = p.endsWith('/') ? realish(a) : lands(p, a);
      return real !== null && !ours.some((f) => holds(f, real)) && !TMP_RE.test(real);
    });
  });
}

/**
 * True when a path the line names is a secret at any folder the line may be in. At a folder a cd moved to, the path is
 * also judged where it lands (cd ~/.docker && cat config.json reads ~/.docker/config.json); at the session's own
 * folder (dirs[0]) by its text, as before.
 */
export function secretAt(p: string, folders: LineFolders): boolean {
  // (what the command itself has open: where Silo's own /dev/fd/0 leads says nothing of it)
  if (/^\/dev\/fd\/\d+$/.test(p)) return false;
  if (folders.dirs.some((d, i) => isSecretPath(p, d) || (i > 0 && SECRET_PATH_RE.test(path.resolve(d, expandHome(p)))))) return true;
  // The files themselves, which may be links; one that is in the session's folder after all is judged by its path there
  const own = realish(folders.dirs[0]);
  return (placements(p, folders) ?? emptied(p, '', folders)).flatMap(filesNamed).some((f) => {
    const real = realish(f);
    return holds(own, real) ? isSecretPath(path.relative(own, real)) || inSpace(real) : leadsToSecret(f, '/', real);
  });
}

/**
 * Why a call that reaches into another space than this one asks, or into a folder that space works in: what is there is
 * another customer's (platform/space.ts, space-folders.ts). The names of the files say a lot already, so ls asks too. What a
 * command reaches is in space-guard.ts.
 */
export const SPACE_REASON = 'belongs to another space';

const spaceTest = onceEach('space test', otherSpaceTest);
const inSpace = (abs: string): boolean => lookedUp('space', abs, () => spaceTest()(abs) || spacesOf(abs).length > 0);

/** True for a path in another space or a folder that is its, and for the folder of them all (not the one above it) */
export function reachesSpace(p: string, cwd = '/'): boolean {
  const abs = path.resolve(cwd, expandHome(p));
  return inSpace(path.join(realish(abs), '.in'));
}

/** Where a path may be that has a variable or a substitution in it, with `as` for what nobody can tell: a variable nothing sets is empty */
export function emptied(p: string, as: string, folders: LineFolders): string[] {
  const guess = p.replace(/^\$\{?HOME\}?(?=$|\/)/, '~').replace(/\$\([^()]*\)|`[^`]*`|\$\{[^{}]*\}|\$(?:[A-Za-z_]\w*|[\d@*#?!$-])/g, as);
  return guess === p || /^\/?$/.test(guess) ? [] : (placements(guess, folders) ?? []);
}

/** The words in quotes of a program's text that may be paths: open('notes/a.md') */
export const quotedIn = (text: string): string[] => [...new Set([...text.matchAll(/(["'`])([^"'`\s\\]{1,300})\1/g)].map((m) => m[2]).filter((w) => /[./~]/.test(w)))];

/** Files looked at for one word of a command, at most */
const MAX_NAMED = 500;
/** Entries looked at below one folder, at most (`**`, and links.ts) */
export const MAX_BELOW = 5000;
/** Folders looked at after all others */
export const LOOKED_LAST = new Set(['.git', 'node_modules']);

/** The files a word with wildcards names (docs/*.md, src/**\/*.md), as the shell does: links too, dotfiles only when asked for */
export const filesNamed = (abs: string): string[] => (WILD.test(abs) ? lookedUp('files', abs, () => matching(abs)) : [abs]);

/** What makes a pattern of a name, zsh's groups too: s(p|q)aces */
const WILD = /[*?[(]/;
/** Its parts: any text, any one character, one of a set ([a-z], [[:alpha:]], []x]), one of a group. After a set that is too long to look for its end, any text */
const PATTERN = /(\*+|\?|\[[!^]?\]?(?:\[[:.=][^\]]{0,99}[:.=]\]|[^\]]){0,999}\]|\[[^]{999,}|\([^()]*\)?)/;

function matching(abs: string): string[] {
  // (*(N) and *(.om[1]) are zsh's, and only choose among them; a D in it takes the hidden ones too)
  const chosen = /\([^()|/]*\)$/.exec(abs)?.[0] ?? '';
  const dots = chosen.includes('D');
  const segs = abs.slice(0, abs.length - chosen.length).split('/').filter(Boolean);
  if (/^\*{2,}$/.test(segs[segs.length - 1])) segs.push('*');
  let at = ['/'];
  let deep = false;
  for (const [i, seg] of segs.entries()) {
    if (/^\*{2,}$/.test(seg)) {
      deep = true;
      at = at.flatMap((d) => foldersBelow(d, dots));
      continue;
    }
    const last = i === segs.length - 1;
    const wild = WILD.test(seg);
    if (!wild && !(deep && last)) {
      at = at.map((d) => path.join(d, seg));
      continue;
    }
    // (a set of characters counts as any one of them)
    const re = wild ? new RegExp(`^${seg.split(PATTERN).map((t, n) => (n % 2 ? (/^[*(]/.test(t) || t.length > 999 ? '.*' : '.') : escapeRegex(t))).join('')}$`, 's') : null;
    const named = (d: string): fs.Dirent[] => (re ? entriesOf(d).filter((e) => re.test(e.name) && (e.name[0] !== '.' || seg[0] === '.' || dots)) : [namedIn(d).get(seg) ?? []].flat());
    // Of the many files below a folder, only those that may be a secret (packages bring a *.pem for their tests)
    const counts = (d: string, e: fs.Dirent): boolean => !deep || !last || e.isSymbolicLink() || (!d.includes('/node_modules') && isSecretPath(path.join(d, e.name)));
    at = at.flatMap((d) => named(d).filter((e) => counts(d, e)).map((e) => path.join(d, e.name))).slice(0, deep && !last ? MAX_BELOW : MAX_NAMED);
  }
  // (a name that has brackets in it: "Photo (1).jpg")
  return /[*?[]/.test(abs) ? at : [abs, ...at];
}

/** A folder and those below it, as `**` goes through them: no link followed, no hidden one but for `dots` */
const foldersBelow = (top: string, dots: boolean): string[] => lookedUp(dots ? 'all below' : 'below', top, () => {
  const out: string[] = [];
  const next = [top];
  const last: string[] = [];
  let left = MAX_BELOW;
  for (let dir = next.shift(); dir !== undefined && left > 0; dir = next.shift() ?? last.shift()) {
    out.push(dir);
    const list = entriesOf(dir);
    left -= list.length;
    for (const e of list) if (e.isDirectory() && (dots || e.name[0] !== '.')) (LOOKED_LAST.has(e.name) ? last : next).push(path.join(dir, e.name));
  }
  return out;
});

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
  cwd = localPart(cwd);
  return name === 'bash' ? commandIn(a.command, shellStart(a.path, cwd), cwd) : a.command;
}

export const BROAD_TARGETS = new Set(['/', '~', '$HOME', '*', './*', '..', '../', '.', './', '~/', '/*']);

/** Git's global options before the subcommand that take a value as the next word */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix']);

/** `before`: the global options as they are written, values included */
export function gitWords(w: string[]): { sub: string; rest: string[]; globals: string[]; before: string[] } {
  // skip global options such as -C <dir> or --no-pager
  let i = 1;
  const globals: string[] = [];
  while (i < w.length && w[i].startsWith('-')) {
    globals.push(w[i]);
    if (GIT_VALUE_OPTIONS.has(w[i])) i++;
    i++;
  }
  return { sub: w[i] ?? '', rest: w.slice(i + 1), globals, before: w.slice(1, i) };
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
/** What a process was started with, keys included (Linux): /proc/self/environ and the folders that hold it, however they are named. Not /proc/meminfo and the like */
const PROCESS_ENV_RE = /^\/proc(?:\/(?:(?:self|thread-self|\d+|[^/]*[*?[$][^/]*)(?:\/.*)?)?)?$/;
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

/** In a space: its data folder, which is to it what APP_DATA is to the app, and what the app keeps outside every space: its data, plugins (and their secrets) and long output */
const spaceSecrets = onceEach('space secrets', forASecond(() => {
  const space = spaceName();
  if (!space) return [];
  const outside = [outerDataDir(), path.join(outerConfigDir(), 'plugins'), tempDir('', null)];
  // (a test's data folder may have the config folder in it)
  return [spaceDataDir(space), ...outside.filter((d) => !holds(d, configDir()))];
}));

/** The config folders: the one in use, and the user's under every name it has had, in each home folder. Not those of other spaces */
const configDirs = onceEach('config folders', forASecond(() => [...new Set([configDir(), outerConfigDir(), ...homes().flatMap((h) => [path.join(h, '.silo-harness'), path.join(h, '.open-harness')])])]));

/**
 * True when a path names keys or credentials: ~/.ssh, ~/.aws, .env files (not .env.example and the like), *.pem …,
 * or the app's own data (config.json holds provider keys) and the user's settings.json (its env block may), or is
 * another space's (platform/space.ts, space-folders.ts).
 */
export function isSecretPath(p: string, cwd = '/'): boolean {
  const e = expandHome(p);
  if (SECRET_PATH_RE.test(e)) return true;
  const abs = path.resolve(cwd, e);
  return lookedUp('secret', abs, () => isSecretPlace(abs));
}

function isSecretPlace(abs: string): boolean {
  if (PROCESS_ENV_RE.test(abs) || inSpace(abs) || spaceSecrets().some((d) => holds(d, abs))) return true;
  if (lookedUp('secrets at home', '', () => homes().flatMap((h) => [...APP_DATA, ...SECRET_IN_HOME].map((d) => path.join(h, d)))).some((d) => holds(d, abs))) return true;
  return path.basename(abs) === 'settings.json' && configDirs().some((dir) => abs === path.join(dir, 'settings.json'));
}

/**
 * isSecretPath for a file or folder that is about to be read: by its name, and by where it is (`real`). A link in a repository
 * leads wherever its author wrote, docs/notes.md to ~/.aws/credentials. (Given `real`, it looks at no disk.)
 */
export function leadsToSecret(p: string, cwd = '/', real = realish(path.resolve(cwd, expandHome(p)))): boolean {
  if (isSecretPath(p, cwd) || isSecretPath(real)) return true;
  // (a home folder that is itself reached through a link)
  return homes().some((h) => holds(realHome(h), real) && isSecretPath(path.join(h, path.relative(realHome(h), real))));
}

const realHomes = new Map<string, string>();
function realHome(h: string): string {
  let real = realHomes.get(h);
  if (!real) realHomes.set(h, (real = realish(h)));
  return real;
}

/** Why a walk of the home folder, /, /Users or /Volumes asks: macOS raises a row of privacy prompts in the app's name */
export const SCAN_REASON = 'scans the home folder';

/** True for a folder whose walk reaches the folders macOS guards: the home folder (any /Users/<name>), ~/Library, /, /Users, /Volumes. */
function isScanRoot(abs: string): boolean {
  const h = os.homedir();
  return abs === '/' || abs === '/Users' || abs === '/Volumes' || abs === h || abs === realHome(h) || abs === path.join(h, 'Library') || path.dirname(abs) === '/Users';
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
export function operands(args: string[], shortValue: string, longValue: string[] = []): { ops: string[]; values: Map<string, string[]> } {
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

/** The least a depth option says (fd -d 1, tree -L 1, find -maxdepth 1), of its names' values; undefined: no limit */
export const depthOf = (values: Map<string, string[]>, ...names: string[]): number | undefined => {
  const given = names.flatMap((n) => values.get(n) ?? []).filter((x) => /^\d+$/.test(x)).map(Number);
  return given.length ? Math.min(...given) : undefined;
};

export interface Walk {
  /** The folders (or files) named; none: the working directory */
  roots: string[];
  /** How many levels down it goes (find -maxdepth 1, fd -d 1, tree -L 1); undefined: all */
  depth?: number;
  /** Its options, as `operands` reads them (find: none) */
  values: Map<string, string[]>;
}

/** The words of grep, rg, ag and ack: the pattern comes first unless -e or -f gave it (rg --files lists, it takes none) */
export function searchOperands(prog: string, args: string[]): { ops: string[]; values: Map<string, string[]>; given: boolean } {
  const isGrep = prog.endsWith('grep');
  const { ops, values } = isGrep
    ? operands(args, 'efmABCdD', ['--regexp', '--file', '--max-count', '--context', '--after-context', '--before-context', '--directories', '--devices', '--include', '--exclude', '--exclude-dir', '--label', '--color', '--colour'])
    : operands(args, prog === 'rg' ? 'ABCefgmMtTjEdr' : 'ABCGgmp', ['--regexp', '--file', '--glob', '--iglob', '--type', '--type-not', '--max-count', '--max-columns', '--threads', '--encoding', '--replace', '--max-depth', '--maxdepth', '--depth', '--context', '--after-context', '--before-context', '--color', '--colors', '--sort', '--sortr', '--type-add', '--path-to-ignore', '--ignore', '--ignore-dir', '--file-search-regex']);
  return { ops, values, given: values.has('-e') || values.has('-f') || values.has('--regexp') || values.has('--file') || values.has('--files') || (!isGrep && prog !== 'rg' && values.has('-g')) };
}

/** What a simple command that searches walks: find, fd, and grep -r, rg, ag, ack; null for a grep that does not recurse, and any other */
export function searchWalk(prog: string, args: string[]): Walk | null {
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
      return { roots: starts, depth: depthOf(new Map([['-maxdepth', max >= 0 ? [args[max + 1] ?? ''] : []]]), '-maxdepth'), values: new Map() };
    }
    case 'fd':
    case 'fdfind': {
      const { ops, values } = operands(args, 'edtEcjSoxX', ['--extension', '--type', '--exclude', '--max-depth', '--min-depth', '--exact-depth', '--color', '--threads', '--size', '--changed-within', '--changed-before', '--owner', '--base-directory', '--search-path', '--path-separator', '--max-results', '--ignore-file', '--exec', '--exec-batch', '--batch-size', '--format']);
      return { roots: [...ops.slice(1), ...(values.get('--search-path') ?? []), ...(values.get('--base-directory') ?? [])], depth: depthOf(values, '-d', '--max-depth', '--exact-depth'), values };
    }
    case 'grep':
    case 'egrep':
    case 'fgrep':
    case 'rg':
    case 'ag':
    case 'ack': {
      const { ops, values, given } = searchOperands(prog, args);
      if (prog.endsWith('grep') && !(values.has('-r') || values.has('-R') || values.has('--recursive') || values.has('--dereference-recursive') || (values.get('-d') ?? values.get('--directories') ?? []).includes('recurse'))) return null;
      return { roots: given ? ops : ops.slice(1), depth: depthOf(values, ...(prog === 'rg' ? ['-d'] : []), '--max-depth', '--maxdepth', '--depth'), values };
    }
    default:
      return null;
  }
}

/**
 * True when a simple command walks a folder recursively whose root is the home folder, /, /Users, /Volumes or
 * ~/Library (isHomeScanRoot): find, fd, grep -r, rg, ag, ack, tree and du, ls -R. With no folder named it walks the
 * working directory. A depth limit of 1 lists one level only; du always walks.
 */
export function scansHome(prog: string, args: string[], cwd: string): boolean {
  let roots: string[];
  switch (prog) {
    case 'tree': {
      const { ops, values } = operands(args, 'LPIoHT', ['--filelimit', '--charset', '--timefmt', '--sort']);
      if ((depthOf(values, '-L') ?? 2) <= 1) return false;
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
    default: {
      const walk = searchWalk(prog, args);
      if (!walk || (walk.depth ?? 2) <= 1) return false;
      roots = walk.roots;
    }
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

/** Where `p` really is, or would be made (platform/real-place.ts) */
export const realish = (p: string): string => lookedUp('real', p, () => (oneMore() ? realPlace(p) : p));

/**
 * The files that hold permission rules: the user's settings.json (under every name the config folder has had), Claude
 * Code's (config/claude-settings.ts) and the app's config.json (each project's saved rules). The agent must never write
 * them itself, nor a project's own (writesRuleFile): their ask and deny rules hold.
 */
export function ruleFiles(): string[] {
  const out = configDirs().map((d) => path.join(d, 'settings.json'));
  for (const h of homes()) out.push(path.join(h, '.claude', 'settings.json'), ...APP_DATA.map((d) => path.join(h, d, 'config.json')));
  if (appDataDir) out.push(path.join(appDataDir, 'config.json'));
  return [...new Set(out.map((f) => path.resolve(f)))];
}

/** True when a write to `p` (from `cwd`) writes a file that holds permission rules, or moves or removes the folder it is in. Symlinks are followed. */
export function writesRuleFile(p: string, cwd: string): boolean {
  if (!p) return false;
  const abs = path.resolve(cwd, expandHome(p));
  const real = realish(abs);
  // The file itself, or the folder that holds it (moved or removed): not every folder above it, whose removal the
  // guard's own reasons (a critical folder, a broad path) already ask about
  const files = lookedUp('rule files', cwd, () => {
    const its = [`${PROJECT_DIR_NAME}/settings.json`, `${OLD_PROJECT_DIR_NAME}/settings.json`, '.claude/settings.json', '.claude/settings.local.json'];
    const all = [...ruleFiles(), ...its.map((f) => path.join(projectFolder(cwd), f))];
    return new Set(all.flatMap((f) => [f, realish(f)]).flatMap((f) => [f, path.dirname(f)]));
  });
  return files.has(abs) || files.has(real);
}

/** Why a command that answers a flow's sign-off asks, in every mode: a signature is a person's (silo-guard.ts) */
export const SIGN_REASON = 'signs for a person';
/** Why a line asks that puts a text away which was not read to its end */
export const DEEP_REASON = 'writes a text too nested to check';
/** … and one that names more files than were looked up */
export const MANY_REASON = 'names too many files to check';

/** The reasons no allow rule or "for this session" answer covers: a protected path, and what may hold one that nobody saw */
export const PROTECTED_REASONS: ReadonlySet<string> = new Set(['writes a protected file', 'modifies the .git directory', SPACE_REASON, SIGN_REASON, DEEP_REASON, MANY_REASON]);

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
 * Why a write to `abs` (resolved from `cwd`) is protected, or null. Inside the working directory and the session's
 * other folders, at any depth: .git, the app's and other tools' project folders (not their skills, commands, agents, flows or worktrees), .github,
 * .husky, .envrc, .gitmodules, .mcp.json. Anywhere: shell start-up files, git config, keys and credentials, launch
 * agents, the app's own data and the user's config folder (not its skills and instructions).
 */
export function protectedWrite(abs: string, cwd: string, folders: readonly string[] = []): string | null {
  const file = path.resolve(cwd, expandHome(abs));
  return lookedUp('protected', [file, cwd, ...folders].join('\n'), () => protectedPlace(file, cwd, folders));
}

function protectedPlace(file: string, cwd: string, folders: readonly string[]): string | null {
  const root = path.resolve(cwd);
  // The files that hold permission rules, wherever the session works (even inside the config folder)
  if (writesRuleFile(file, cwd)) return 'writes a protected file';
  if (reachesSpace(file)) return SPACE_REASON;
  for (const dir of [root, ...folders.map((f) => path.resolve(f))]) {
    const inProject = protectedInProject(file, dir);
    if (inProject) return inProject;
  }
  const own = configDir();
  for (const dir of configDirs()) {
    if (!holds(dir, file)) continue;
    // (a session that works inside the config folder itself edits it freely: the tests' default folder is there. In a space
    // everyone's is, <space>/Silo, so it is free only below the folder it works in)
    if (holds(dir, root) && (spaceName() ? holds(root, file) : !inOtherSpace(file))) continue;
    // In a space its own folder is judged by itself, and what is yours outside it is not for the agent to change there
    if (spaceName() && dir !== own && holds(own, file)) continue;
    const open = spaceName() && dir !== own ? [] : OPEN_IN_CONFIG;
    if (!open.some((p) => holds(path.join(dir, p), file))) return 'writes a protected file';
  }
  // (a session in a space's own folder still does not write what the app keeps beside it, nor what the space shares)
  if ([...spaceSecrets(), ...(spaceName() ? [path.join(own, 'space.json')] : [])].some((d) => holds(d, file))) return 'writes a protected file';
  for (const h of homes()) for (const p of [...PROTECTED_IN_HOME, ...APP_DATA]) if (holds(path.join(h, p), file)) return 'writes a protected file';
  // The journals of the flows' runs, where the app's data is elsewhere: a signature in one is a person's; and whose folders are whose
  if (appDataDir && ['flows', 'runs/flows', 'folders.json'].some((d) => holds(path.join(appDataDir!, d), file))) return 'writes a protected file';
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
  const both = (list: string[]) => [...new Set(list.flatMap((p) => [path.resolve(p), realish(path.resolve(p))]))];
  const configs = [...new Set([configDir(), outerConfigDir(), path.join(h, '.silo-harness'), path.join(h, '.open-harness')])];
  const data = [...APP_DATA.map((d) => path.join(h, d)), ...(appDataDir ? [appDataDir] : []), ...spaceSecrets()];
  const others = [...otherSpaceFolders(), ...closedFolders()];
  const rules = ruleFiles();
  // (a path inside another one on the same list adds nothing)
  const outermost = (list: string[]) => list.filter((p) => !list.some((q) => q !== p && holds(q, p)));
  const protectedPaths = outermost(both([...PROTECTED_IN_HOME.map((p) => path.join(h, p)), ...data, ...configs.filter((d) => !holds(d, root)), ...others, ...rules]));
  return {
    secretNames: [...SECRET_NAMES],
    secretPaths: outermost(both([...data, ...others, ...SECRET_IN_HOME.map((d) => path.join(h, d)), ...configs.map((d) => path.join(d, 'settings.json'))])),
    protectedPaths,
    protectedFolders: both(rules.map((f) => path.dirname(f))).filter((d) => !protectedPaths.some((p) => holds(p, d))),
  };
}
