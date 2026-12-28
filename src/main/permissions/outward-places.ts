// Where a command line writes and works, for outward.ts: in the folder it may change and the temp folder, or anywhere else.
// Every cd, git -C and link on the way is followed as far as the line and the disk show it.

import os from 'node:os';
import path from 'node:path';
import { writtenPaths } from './command-guard';
import { namingWords } from './only-text';
import { gitWords, type LineFolders, lineFolders, MAX_FOLDERS, operands, placements, protectedWrite, realish, searchWalk } from './paths';
import { isReadOnlyCommand } from './read-only';
import { escapeRegex } from './sandbox-profile';
import { codeOf, type Simple } from './shell-line';
import { spelledLine } from './shell-values';
import { ASSIGNMENT, NULL_DEVICES } from './shell-words';

/** Where the work is, when its folder is not all there is to say */
export interface Ground {
  /** All that it may change, the folder it starts in included (default: that folder) */
  root?: string;
  /** Folders it must not change wherever they are, in the temp folder too: what `root` is a copy of. What changes something may not even name them */
  not?: readonly string[];
}

const TEMP = [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
/** A temp file by the command that makes it, and what stands for it: a folder of nobody's */
const MKTEMP = /\$\(\s*mktemp((?:\s+(?:-[dqtu]+|--directory|--tmpdir|"?(?:\/tmp\/|\$\{?TMPDIR(?::-\/tmp)?\}?\/)?[\w.-]+"?))*)\s*(?:2>\s*\/dev\/null\s*)?\)|`\s*mktemp(\s+-[dqtu]+)*(\s+[\w.-]+)?\s*`/g;
const MADE = '/tmp/made-by-mktemp';
const TOPLEVEL = /\$\(\s*git rev-parse --show-toplevel\s*(?:2>\s*\/dev\/null\s*)?\)|`\s*git rev-parse --show-toplevel\s*`/g;

/** The line with the folders put in that two commands print whose answer is known */
export const withKnownFolders = (line: string, root: string): string => line.replace(MKTEMP, () => MADE).replace(TOPLEVEL, () => root);

const holds = (dir: string, p: string): boolean => p === dir || p.startsWith(dir === '/' ? dir : `${dir}/`);
/** (On a Mac /tmp and /var are links into /private, and both names are written) */
const written = (dir: string): string[] => [...new Set([dir, dir.replace(/^\/private(?=\/(?:tmp|var)\/)/, '')])];

const CHANGES_FOLDER = new Set(['cd', 'pushd', 'chdir', 'popd']);
/** The shell's own words that change nothing on the disk */
const OF_THE_SHELL = new Set([...CHANGES_FOLDER, 'export', 'declare', 'typeset', 'local', 'readonly', 'set', 'setopt', 'unset', 'shopt', 'trap', 'wait', ':']);
/** They only read what they name, unless they take it away (takesAway). Where they write is in writesOf */
const COPIES = new Set(['cp', 'rsync', 'install', 'tar', 'bsdtar', 'gtar']);

/** Options that say where a program writes or works: its short ones that take a value, then those that name a place */
const INTO: Record<string, [takes: string, ...places: string[]]> = {
  curl: ['AbcCdDeEFHKmoPQrtTuUwxXyYz', '-o', '-D', '-c', '--output', '--output-dir', '--dump-header', '--cookie-jar'],
  wget: ['oaeiBtOTwQPUlARDIX', '-O', '-P', '-o', '-a', '--output-document', '--directory-prefix', '--output-file'],
  make: ['CfIloW', '-C', '--directory'],
  gmake: ['CfIloW', '-C', '--directory'],
  ninja: ['Cfdt', '-C'],
  npm: ['Cw', '-C', '--prefix'],
  pnpm: ['CF', '-C', '--dir', '--prefix'],
  yarn: ['', '--cwd'],
  cargo: ['Cp', '-C', '--manifest-path', '--target-dir'],
  patch: ['dioprFDBzY', '-d', '-o', '--directory', '--output'],
  unzip: ['dx', '-d'],
};
/** Programs that change every file they are given */
const CHANGE_THEIRS = new Set(['chmod', 'chown', 'chgrp', 'gzip', 'gunzip', 'bzip2', 'bunzip2', 'xz', 'unxz', 'unlink', 'mkdir', 'touch']);
const TAR = new Set(['tar', 'bsdtar', 'gtar']);

/** rsync and tar that delete what they have copied, cp that makes a second name of the same file */
const takesAway = ({ prog, argv }: Simple): boolean => argv.some((a) => /^--(remove-source-files|remove-files|link)$/.test(a) || (prog === 'cp' && /^-[a-zA-Z]*l/.test(a)));

/** The places a command writes as far as its words show */
function writesOf(c: Simple): string[] {
  const prog = c.prog.toLowerCase();
  const args = c.argv.slice(1);
  const out = writtenPaths(prog, args, c.lexed);
  if (Object.hasOwn(INTO, prog)) {
    const [takes, ...places] = INTO[prog];
    const { values } = operands(args, takes, places.filter((p) => p.startsWith('--')));
    out.push(...places.flatMap((p) => values.get(p) ?? []));
  }
  if (CHANGE_THEIRS.has(prog) && !args.some((a) => ((/^-[a-zA-Z]+$/.test(a) && /[clt]/.test(a)) || /^--(stdout|to-stdout|list|test)$/.test(a)) && /z/.test(prog))) out.push(...args.filter((a) => !a.startsWith('-')));
  if (COPIES.has(prog) && takesAway(c)) out.push(...args.filter((a) => !a.startsWith('-')));
  if (prog === 'zip') out.push(...operands(args, 'bintxP').ops.slice(0, 1));
  // (an archive that is made is written, one that is unpacked is read)
  if (TAR.has(prog) && args.some((a, i) => /^-[a-zA-Z]*[cru]/.test(a) || /^--(create|append|update)$/.test(a) || (!i && /^[a-zA-Z]*[cru]/.test(a)))) {
    args.forEach((a, i) => (a.startsWith('--file=') ? out.push(a.slice(7)) : (a === '--file' || /^-?[a-zA-Z]*f$/.test(a)) && out.push(args[i + 1] ?? '')));
  }
  if (prog === 'find' && !isReadOnlyCommand(quoted(c.argv))) out.push(...(searchWalk('find', args)?.roots ?? []));
  return out;
}

const quoted = (argv: readonly string[]): string => argv.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(' ');

/** A command that only looks, wherever it does. (What it is redirected into is asked about apart.) */
function onlyLooks(c: Simple): boolean {
  if (!c.argv.length || OF_THE_SHELL.has(c.prog)) return true;
  if (c.prog !== 'git') return isReadOnlyCommand(quoted(c.argv));
  const { sub, rest } = gitWords(c.argv);
  return !sub || isReadOnlyCommand(quoted(['git', sub, ...rest]));
}

/** What a git command makes beside its repository */
function gitMakes(sub: string, rest: string[]): string[] {
  const { values } = operands(rest, 'of', ['--output', '--output-directory', '--file', '--separate-git-dir']);
  const named = (...names: string[]): string[] => names.flatMap((n) => values.get(n) ?? []);
  switch (sub) {
    case 'clone':
      return [...operands(rest, 'bocju', ['--branch', '--origin', '--config', '--depth', '--jobs', '--reference', '--separate-git-dir', '--template', '--filter', '--upload-pack', '--shallow-since', '--shallow-exclude', '--server-option']).ops.slice(1), ...named('--separate-git-dir')];
    case 'init':
      return [...operands(rest, 'b', ['--initial-branch', '--template', '--object-format', '--separate-git-dir']).ops, ...named('--separate-git-dir')];
    case 'worktree':
      return /^(add|move|remove)$/.test(rest[0] ?? '') ? operands(rest.slice(1), 'bB', ['--reason']).ops.slice(0, rest[0] === 'add' ? 1 : 2) : [];
    case 'bundle':
      return rest[0] === 'create' ? operands(rest.slice(1), '').ops.slice(0, 1) : [];
    case 'archive':
    case 'format-patch':
      return named('-o', '--output', '--output-directory');
    case 'config':
      return named('-f', '--file');
    default:
      return named('--output');
  }
}

const GIT_PLACE = /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY)=(.*)$/s;
const ANOTHER = 'works in another folder';
const UNKNOWN = 'works in a folder that only the shell knows';
/** A program that a project keeps for itself, which git ignores, so a copy has none: started from there it works here */
const KEPT_PROGRAM = /\/(?:node_modules\/\.bin|\.?venv\/bin)\/[^/]+$/;

/** Which places are elsewhere */
interface Reach {
  /** `real`: where it really is, when that is not to be looked up */
  far(p: string, real?: string): boolean;
  /** A word that has one of the folders in it that must not be changed (Ground.not) */
  names(word: string): boolean;
}

function reachOf({ root, not = [] }: Ground & { root: string }): Reach {
  const both = (dirs: readonly string[]): string[] => [...new Set(dirs.flatMap((d) => [path.resolve(d), realish(path.resolve(d))]))];
  const [ours, others] = [both([root]), both(not)];
  const free = [...ours, ...TEMP, realish(os.tmpdir())];
  const among = (dirs: string[], p: string): boolean => dirs.some((d) => holds(d, p));
  const far = (p: string, real = realish(p)): boolean => [p, real].some((x) => !among(ours, x) && (among(others, x) || !among(free, x)));
  // As they are written: whole, on a Mac without /private, from the home folder
  const home = os.homedir();
  const forms = (dirs: string[]): string[] => dirs.flatMap(written).flatMap((d) => [d, ...(holds(home, d) && d !== home ? ['~', '$HOME', '${HOME}'].map((h) => h + d.slice(home.length)) : [])]);
  const anyOf = (dirs: string[]): RegExp => new RegExp(`(?:${forms(dirs).sort((a, b) => b.length - a.length).map(escapeRegex).join('|')})(?![\\w.-])`, 'g');
  const [own, theirs] = [anyOf(ours), anyOf(others)];
  // (the copy may lie in a folder that must not be changed)
  return { far, names: (word) => others.length > 0 && word.replace(own, '').search(theirs) >= 0 };
}

/** The links a line makes to places that are elsewhere, by where they are: `ln -s ../other o && touch o/x`. A file under a second name (`ln` without -s) is one too */
function linksMade(commands: Iterable<Simple>, folders: LineFolders, { far }: Reach): { by: string; hard: boolean }[] {
  const out: { by: string; hard: boolean }[] = [];
  for (const c of commands) {
    if (c.prog !== 'ln') continue;
    const { ops, values } = operands(c.argv.slice(1), 'tS', ['--target-directory', '--suffix']);
    const into = [values.get('-t'), values.get('--target-directory')].flat().filter((x) => x !== undefined);
    const [from, to] = into.length || ops.length < 2 ? [ops, into.length ? into : ['.']] : [ops.slice(0, -1), ops.slice(-1)];
    const hard = !values.has('-s') && !values.has('--symbolic');
    for (const f of from) {
      if (!(placements(f, folders) ?? []).some((x) => far(x))) continue;
      for (const at of to.flatMap((t) => placements(t, folders) ?? [])) out.push({ by: at, hard }, { by: path.join(at, path.basename(f)), hard });
    }
  }
  return out;
}

/** Why this line (withKnownFolders) changes something elsewhere on this computer, or null */
export function changesElsewhere(line: string, cwd: string, ground: Ground = {}): string | null {
  const reach = reachOf({ ...ground, root: ground.root ?? cwd });
  const { names } = reach;
  const { commands, distinct } = spelledLine(line);
  const folders = lineFolders(line, cwd);
  const links = linksMade(distinct, folders, reach);
  if (links.some((l) => l.hard)) return ANOTHER;
  const far: Reach['far'] = (p, real) => reach.far(p, real) || (real === undefined && links.some((l) => holds(l.by, p)));
  /** `itself`: a link by this name is what is written or taken away, not what it leads to */
  const goes = (p: string, from: LineFolders = folders, itself = false): boolean => {
    if (!p || p === '-' || NULL_DEVICES.has(p)) return false;
    const at = placements(p, from);
    return !at || at.some((x) => far(x, itself ? path.join(realish(path.dirname(x)), path.basename(x)) : undefined));
  };
  const outside = (p: string): string => ((placements(p, folders) ?? []).some((x) => protectedWrite(x, cwd)) ? 'changes this computer' : 'writes outside the working directory');

  const gitIn = [...distinct].flatMap((c) => c.lexed.words).flatMap((w) => GIT_PLACE.exec(w)?.[1] ?? []);
  for (const c of distinct) {
    const itself = /^(rm|rmdir|unlink|ln)$/i.test(c.prog);
    const p = writesOf(c).find((x) => goes(x, folders, itself && !x.endsWith('/')));
    if (p !== undefined) return outside(p);
    if (c.prog === 'git') {
      const said = gitElsewhere(c, folders, gitIn, far, goes);
      if (said) return typeof said === 'string' ? said : outside(said.made);
    }
    // What works on the other folder by naming it: prettier --write <it>, node -e "…", python3 build.py <it>, <it>/build.sh
    if (!onlyLooks(c) && !(COPIES.has(c.prog) && !takesAway(c)) && [...namingWords(c).words, ...c.given].some((w) => !KEPT_PROGRAM.test(w) && names(ASSIGNMENT.test(w) ? w.slice(w.indexOf('=') + 1) : w))) return ANOTHER;
  }
  if (codeOf(line).some(names)) return ANOTHER;

  // What runs after a cd that leaves runs there. (Which cd is still in effect a flat list of commands does not tell: any)
  const dirs = [path.resolve(cwd)];
  let left: string | null = null;
  for (const c of commands) {
    let here = left;
    if (!left && (CHANGES_FOLDER.has(c.prog) || c.into.length)) {
      const to = dirs.map((d) => lineFolders(c.text, d));
      const gone = to.some((t) => t.dirs.slice(1).some((d) => far(d))) ? ANOTHER : to.some((t) => t.unknown) ? UNKNOWN : null;
      here ??= gone;
      if (CHANGES_FOLDER.has(c.prog)) {
        left ??= gone;
        for (const d of to.flatMap((t) => t.dirs)) if (!dirs.includes(d)) dirs.push(d);
        if (dirs.length > MAX_FOLDERS) left ??= UNKNOWN;
      }
    }
    if (here && !onlyLooks(c)) return here;
  }
  return null;
}

/** The same of a git command: it works where -C, --git-dir and the variables say, and some of its commands write beside the repository */
function gitElsewhere(c: Simple, folders: LineFolders, variables: string[], far: Reach['far'], goes: (p: string, from?: LineFolders) => boolean): string | { made: string } | null {
  const { sub, rest, before } = gitWords(c.argv);
  let at = folders;
  let moved = false;
  const places = [...variables];
  for (let i = 0; i < before.length; i++) {
    const value = /^--(?:git-dir|work-tree)=(.*)$/s.exec(before[i])?.[1];
    if (value !== undefined) places.push(value);
    else if (before[i] === '-C') {
      const to = placements(before[++i] ?? '', at);
      at = to ? { ...at, dirs: to } : { ...at, unknown: true };
      moved = true;
    } else if (/^--(git-dir|work-tree)$/.test(before[i])) places.push(before[++i] ?? '');
    else if (/^(-c|--(namespace|config-env|super-prefix))$/.test(before[i])) i++;
  }
  if (!onlyLooks(c)) {
    if (moved && at.unknown) return UNKNOWN;
    if ((moved && at.dirs.some((d) => far(d))) || places.some((x) => goes(x, at))) return ANOTHER;
  }
  const made = gitMakes(sub, rest).find((x) => goes(x, at));
  return made === undefined ? null : { made };
}
