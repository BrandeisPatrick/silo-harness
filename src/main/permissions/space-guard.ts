// Whether a command reaches into another space than the one it runs in, or into a folder that space works in
// (docs/spaces.md): by a path, one the line puts together with a variable too; by one nobody can tell, when the part that
// can be read leads there; by a folder above, taken whole; by its path in the text of a program; or through the silo
// command (silo-guard.ts). A space is closed to what runs outside every space as well. By the command's text, so no wall:
// what a program does by itself is not seen.

import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR_NAME, OLD_CONFIG_DIR_NAME, othersFolders, otherSpaces, spaceName, SPACES_DIR_NAME, worksHere } from '../platform';
import { onceEach } from './disk';
import { givenWords, namingWords } from './only-text';
import { runsCode } from './doc-use';
import { depthOf, emptied, expandHome, filesNamed, gitWords, leadingCd, lineFolders, type LineFolders, operands, placements, quotedIn, reachesSpace, realish, searchWalk } from './paths';
import { codeOf } from './shell-line';
import { saysSpace, siloReaches } from './silo-guard';
import { isLoose, spelledLine } from './shell-values';

/** Programs that take a folder's name without what is in it, or fail on a folder */
const NOT_WHOLE = new Set([
  'ls', 'cd', 'pushd', 'popd', 'chdir', 'stat', 'test', '[', '[[', 'echo', 'printf', 'print', 'basename', 'dirname', 'realpath', 'readlink', 'file', 'mkdir', 'touch',
  'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'open', 'which', 'export', 'declare', 'typeset', 'local', 'readonly', 'unset', 'env', 'for', 'set', 'du', 'tree', 'find', 'fd', 'fdfind', 'rg', 'ag', 'ack', 'silo', 'silo.js',
]);

/** What a simple command takes whole: the folders, and how many levels down (undefined: all); null when it walks none */
function walked(prog: string, args: string[]): { roots: string[]; depth?: number } | null {
  const has = (values: Map<string, string[]>, ...names: string[]) => names.some((n) => values.has(n));
  const here = (roots: string[]) => (roots.length ? roots : ['.']);
  const search = searchWalk(prog, args);
  if (search) return { roots: here(search.roots), depth: search.depth };
  switch (prog) {
    case 'ls': {
      const { ops, values } = operands(args, '', []);
      return has(values, '-R', '--recursive') ? { roots: here(ops) } : null;
    }
    case 'tree': {
      const { ops, values } = operands(args, 'LPIoHT', ['--filelimit', '--charset', '--timefmt', '--sort']);
      return { roots: here(ops), depth: depthOf(values, '-L') };
    }
    case 'du': {
      const { ops, values } = operands(args, 'BdIt', ['--max-depth', '--threshold', '--exclude', '--block-size']);
      // (one number says nothing of whose folders there are)
      return has(values, '-s', '--summarize') ? null : { roots: here(ops), depth: depthOf(values, '-d', '--max-depth') };
    }
    case 'cp': {
      const { ops, values } = operands(args, 't', ['--target-directory']);
      return has(values, '-r', '-R', '-a', '--recursive', '--archive') ? { roots: has(values, '-t', '--target-directory') ? ops : ops.slice(0, -1) } : null;
    }
    case 'mv':
    case 'ditto':
    case 'rsync':
    case 'scp': {
      const { ops } = operands(args, prog === 'rsync' ? 'efBTM' : prog === 'scp' ? 'cFiJloPSX' : '', ['--exclude', '--include', '--filter', '--files-from', '--exclude-from', '--include-from', '--rsh', '--arch', '--target-directory']);
      return { roots: ops.slice(0, -1) };
    }
    case 'zip':
      return { roots: operands(args, 'bintxP', []).ops.slice(1) };
    case '7z':
    case '7za':
    case '7zz':
      return { roots: operands(args, '', []).ops.slice(2) };
    case 'tar':
    case 'bsdtar':
    case 'gtar': {
      // The old way to write them: tar cf x.tar dir, whose first word is options, each value a word after it
      const old = args[0] && !args[0].startsWith('-') ? args[0] : '';
      const given = [...old].filter((c) => 'fbCTX'.includes(c)).length;
      const { ops, values } = operands(old ? args.slice(1 + given) : args, 'fbCTX', ['--file', '--directory', '--exclude', '--files-from', '--exclude-from', '--transform']);
      return has(values, '-c', '-r', '-u', '--create', '--append', '--update') || /[cru]/.test(old) ? { roots: ops } : null;
    }
    // (deleting the home folder, or changing its permissions, has reasons of its own)
    case 'diff':
    case 'gzip':
    case 'pax': {
      const { ops, values } = operands(args, '', []);
      return prog === 'pax' || has(values, '-r', '-R', '--recursive') ? { roots: ops } : null;
    }
    case 'git': {
      const { sub, rest } = gitWords([prog, ...args]);
      const { ops, values } = operands(rest, sub === 'grep' ? 'efmABCO' : '', []);
      // (what the repository holds is its own; these take the files of the folder)
      if (sub === 'grep') return has(values, '--no-index', '--untracked') ? { roots: here(has(values, '-e', '-f') ? ops : ops.slice(1)) } : null;
      if (sub === 'diff') return has(values, '--no-index') ? { roots: ops } : null;
      if (sub === 'add') return { roots: ops.length || !has(values, '-A', '--all') ? ops : ['.'] };
      if (sub === 'ls-files') return has(values, '-o', '--others') ? { roots: here(ops) } : null;
      return sub === 'stash' && has(values, '-u', '-a', '--include-untracked', '--all') ? { roots: ['.'] } : null;
    }
    default:
      return null;
  }
}

/** The folder a program is told to work in (tar -C, git -C and --work-tree, npm --prefix …), where its other words start */
function toldTo(args: string[]): string[] {
  const names = ['-C', '--directory', '--chdir', '--cwd', '--prefix', '--work-tree'];
  return args.flatMap((a, i) => (names.includes(a) ? [args[i + 1] ?? ''] : /^-C./.test(a) ? [a.slice(2)] : names.some((n) => a.startsWith(`${n}=`)) ? [a.slice(a.indexOf('=') + 1)] : [])).filter(Boolean);
}

/** The paths a word may name: itself, what follows @ or = in it, and each part of a list with colons */
function pathsOf(word: string): string[] {
  const eq = word.indexOf('=');
  const some = [word, ...(eq > 0 ? [word.slice(eq + 1)] : [])];
  return [...new Set([...some, ...some.flatMap((w) => (w.includes(':') ? w.split(':') : []))].flatMap((w) => (w.startsWith('@') ? [w, w.slice(1)] : [w])))].filter(Boolean);
}

/** True for the folder right above the spaces when another one is in it: a search below it goes through them all */
export const holdsSpaces = (p: string, cwd = '/'): boolean => aboveSpaces().has(realish(path.resolve(cwd, expandHome(p))).toLowerCase());
const others = onceEach('other spaces', otherSpaces);
const aboveSpaces = onceEach('above spaces', () => new Set(others().map(({ root }) => path.dirname(root))));

/** The folders other spaces alone work in, in lower case (platform/space-folders.ts) */
const workFolders = onceEach('work folders', () => othersFolders().map((d) => d.toLowerCase()));
/** True for a folder with one of them in it: the program that is given it may go through it. (Not one this space works in itself, nor the home folder, which says nothing) */
function holdsWork(p: string): boolean {
  if (!workFolders().length) return false;
  const at = realish(p).toLowerCase();
  return !within(at, realish(os.homedir()).toLowerCase()) && workFolders().some((d) => d !== at && within(at, d)) && !worksHere(at);
}

/** The most paths of a program's text that are looked at on the disk */
const MOST_PATHS = 300;
const within = (dir: string, p: string): boolean => p === dir || p.startsWith(dir === '/' ? dir : `${dir}/`);
const quote = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when a command line reaches into another space, as far as its text shows */
export function reachesOtherSpace(raw: string, cwd: string): boolean {
  const folders = lineFolders(raw, cwd);
  const spaces = others();
  const names = [...new Set(spaces.flatMap((o) => o.names))];
  const siloToo = names.length > 0 || spaceName() !== null;
  // The folder a command that names none works in: the last one of cd a && cd b && …; any the line may be in, else
  const cds = leadingCd(raw);
  const inHere = cds ? { dirs: [cds.dirs.reduce((d, next) => path.resolve(d, next), path.resolve(cwd))], unknown: false } : folders;

  /** True for a folder that has other spaces in it, `depth` levels down at most: the names of the spaces already say whose they are */
  const holdsOthers = (dir: string, depth = Infinity): boolean => {
    const at = realish(dir).toLowerCase();
    return [...spaces.map(({ root }) => root), ...workFolders()].some((root) => within(at, root) && path.relative(at, root).split('/').filter(Boolean).length + 1 <= depth);
  };

  // Its path as text: in the code a program is given, in a list, in an option
  const folder = [CONFIG_DIR_NAME, OLD_CONFIG_DIR_NAME].map((d) => `${quote(d)}/+${SPACES_DIR_NAME}`);
  const roots = [...spaces.map((o) => quote(o.root)), ...folder.map((f) => `(?:~|home\\}?)/+${f}`)];
  const said = [
    ...(names.length ? [new RegExp(`(?:${[...spaces.map((o) => quote(o.root)), ...folder].join('|')})/+(?:${names.map(quote).join('|')})(?![\\w-])`), new RegExp(`silo harness \\((?:${names.map(quote).join('|')})\\)`)] : []),
    ...(spaces.length ? [new RegExp(`(?:${roots.join('|')})/*(?![\\w./-])`)] : []),
  ];
  // …and that of a folder another space works in, also below a home folder the code asks for. (It says where the path
  // begins; whose it is, the whole of it)
  const home = realish(os.homedir()).toLowerCase();
  const HOME = '(?:~/+|home(?:dir)?\\W{1,8})';
  const works = workFolders().flatMap((d) => [quote(d), ...(within(home, d) ? [HOME + quote(d.slice(home.length + 1))] : [])]);
  const worksThere = works.length ? new RegExp(`(?:${works.join('|')})(?:/[^\\s"'\`;|&()<>,:]*)?(?![\\w.-])`, 'g') : null;
  const says = (text: string): boolean => {
    const low = text.toLowerCase();
    return said.some((re) => re.test(low)) || (!!worksThere && [...low.matchAll(worksThere)].some(([p]) => reachesSpace(p.replace(new RegExp(`^${HOME}`), '~/'))));
  };
  /** A folder above, given whole */
  const above = (dir: string): boolean => holdsSpaces(dir) || holdsWork(dir);
  const last = names.length ? new RegExp(`(?:^|/)${SPACES_DIR_NAME}/+(?:${names.map(quote).join('|')})(?:/|$)`) : null;

  /** One nobody can place: what can be read of it leads into another space, or to the folder above them all */
  const leadsThere = (p: string, at: LineFolders): boolean => {
    const e = expandHome(p);
    const end = e.search(/[$`]/);
    const text = e.toLowerCase();
    if ((end >= 0 || at.unknown) && (last?.test(text) || new RegExp(folder.join('|')).test(text.slice(Math.max(end, 0))))) return true;
    // (with nothing for what nobody can tell, and with any text where it is a part of a name: .silo$X. The values there
    // was no room for were looked at above)
    const guesses = isLoose(p) ? [] : [emptied(p, '', at), /(?:^|\/)\$(?:\w+|\{\w+\})(?=\/|$)/.test(e) ? [] : emptied(p, '*', at)];
    if (guesses.some((g) => g.flatMap(filesNamed).some((f) => reachesSpace(f)))) return true;
    const slash = end < 0 ? -1 : e.lastIndexOf('/', end);
    if (slash < 0) return false;
    return (placements(e.slice(0, slash) || '/', at) ?? []).some((dir) => reachesSpace(dir) || above(dir));
  };

  /** The code of a program, which names a path there or one that leads there */
  const code = (text: string): boolean => spaces.length > 0 && quotedIn(text).slice(0, MOST_PATHS).some((p) => (placements(p, folders) ?? []).flatMap(filesNamed).some((f) => reachesSpace(f) || above(f)));
  if (codeOf(raw).some((text) => says(text) || saysSpace(text, names) || code(text))) return true;

  const { distinct, loose } = spelledLine(raw);
  // (values there was no room to put in: one that leads there is enough)
  if (loose.some((v) => names.includes(v.toLowerCase()) || says(v) || (placements(v, folders) ?? []).some((p) => reachesSpace(p) || above(p)))) return true;
  // (git's work tree, for each git command of the line)
  const trees = [...distinct].flatMap(({ lexed }) => lexed.words.flatMap((w) => /^GIT_WORK_TREE=(.+)$/s.exec(w)?.[1] ?? []));
  return [...distinct].some((c) => {
    const { argv, prog, lexed } = c;
    const args = argv.slice(1);
    const told = [...toldTo(args), ...(prog === 'git' ? trees : [])].flatMap((d) => placements(d, folders) ?? []);
    const at: LineFolders = told.length ? { dirs: [...folders.dirs, ...told], unknown: folders.unknown } : folders;
    for (const word of [...namingWords(c).words, ...lexed.reads, ...lexed.writes, ...givenWords(c), ...c.given]) {
      if (says(word)) return true;
      // (xargs and find put a name where {} is)
      for (const p of pathsOf(word).flatMap((w) => (w !== '{}' && w.includes('{}') ? [w, w.replaceAll('{}', '*')] : [w]))) {
        const places = placements(p, at);
        if (!places ? leadsThere(p, at) : places.flatMap(filesNamed).some((f) => reachesSpace(f) || ((/^[A-Za-z_]\w*=/.test(word) ? word.startsWith('GIT_WORK_TREE=') : !NOT_WHOLE.has(prog)) && above(f)))) return true;
      }
    }
    if (runsCode(prog) && args.some(code)) return true;
    const walk = spaces.length ? walked(prog, args) : null;
    if (walk) {
      const from = told.length ? { dirs: told, unknown: false } : inHere;
      if (walk.roots.some((r) => (placements(r, from) ?? []).flatMap(filesNamed).some((dir) => holdsOthers(dir, walk.depth)))) return true;
    }
    return siloToo && siloReaches(c, names);
  });
}
