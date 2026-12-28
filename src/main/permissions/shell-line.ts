// A command line read once: its commands, those inside others too, without the text of its here-documents but for what
// of that is run (doc-use.ts). Where zsh, bash and a terminal tab do not read it alike, it holds what each of them would
// run. The rules, the guard and the audit log all ask here, and several of them for each call, so the last few lines are
// kept as they were read.

import path from 'node:path';
import { plainShell } from '../platform';
import { oneLook } from './disk';
import { DocUse, noScript, PASS_ON, type Placed, PRINT, type Use } from './doc-use';
import { type HereDoc, readCommands, type Reading } from './shell-commands';
import { Functions } from './shell-functions';
import { type Dialect, LEAD, type Opened, spend, trimmed, within } from './shell-quotes';
import { afterOptions, argvOf, ASSIGNMENT, besides, docCommands, lex, type Lexed, mayVanish, MOST_WORDS, NULL_DEVICES, option, programName, readTwice, runsHidden, SHELLS, signsBare, substitutions, unmarked, type Variable, variablesIn } from './shell-words';

/** One command of a line */
export interface Simple {
  text: string;
  /** Its program and arguments, see argvOf; '' for a line that only sets variables */
  argv: string[];
  /** … with each a{b,c} written out, when it has one */
  spread?: string[];
  /** … as they are where what the shell puts into them is empty, when that makes other words: git push$x, git $x push */
  bare?: string[];
  prog: string;
  /** The folders `env -C` moves to for it, one after another */
  into: string[];
  assigns: boolean;
  lexed: Lexed;
  /** What it prints is only shown or filed away: nothing in the line runs it, or takes it for a name */
  kept: boolean;
  /** It loads something, which a shell or another interpreter in the line then runs: curl … | sh */
  runsLoaded: boolean;
  /** The texts it is given to read (<<< "x") that are more than words: a list of files, a program */
  given: string[];
  /** ((a)) for a plain sh, which runs the line where there is no zsh and no bash: to those it is arithmetic */
  plainSh?: boolean;
}

export interface Line {
  /** Every command the line runs as far as its text shows: see allSimpleCommands */
  commands: Simple[];
  /** … and after each sudo or doas what it runs */
  all: Simple[];
  /** What keeps that from being every one; `typed`: when it is typed into a terminal tab */
  unread: Unread | null;
  typed: Unread | null;
  /** A text that the line only puts in a file or gives to no shell holds more than was read: the guard asks */
  deep: boolean;
  /** Its here-documents, with what becomes of them and where they are in it (not those inside a quoted text); `puts`: the shell puts what a command prints into it */
  docs: { at: number; end: number; sure: boolean; use: Use; body: string; puts: boolean }[];
  /** The commands of the line itself, not those inside others, and the operator before each; '' where another shell's reading of it starts */
  parts: (Simple & { op: string })[];
}

/** What keeps a line from being read whole: too many commands, a quote with no end, a text that is run and not there to read */
interface Unread {
  why: 'many' | 'open' | 'hidden' | 'broken';
  /** What has no end, and in which line of which text */
  open?: string;
}

/** Commands of the shell itself that run the text they are given */
const RUNNERS = new Set(['eval', '.', 'source']);
const LOADS = new Set(['curl', 'wget']);
/** They run what they read, unless they are told a program */
const INTERPRETER = /^(?:python[\d.]*|node|perl|ruby|php)$/;
/** They look into the brackets of a word in quotes, and run what they find: [[ 'a[$(cmd)]' -eq 0 ]] */
const EVALUATES = new Set(['[[', '[', 'test', 'let', 'unset', 'declare', 'typeset', 'local', 'export', 'readonly', 'integer', 'float', 'read', 'printf', 'print', 'getopts', 'mapfile', 'readarray']);
/** xargs options that take a value */
const XARGS_OPTIONS = { short: 'IJLnPsEdaRS', long: ['--max-args', '--max-procs', '--max-chars', '--delimiter', '--arg-file', '--process-slot-var'] };
const TIMEOUT = { short: 'sk', long: ['--signal', '--kill-after'], own: 1 };
/** Programs that run the rest of their words, after their options and as many words of `own` */
const RUNS_REST: Record<string, { short?: string; long?: string[]; own: number }> = {
  timeout: TIMEOUT, gtimeout: TIMEOUT, flock: { short: 'wE', long: ['--timeout', '--wait', '--conflict-exit-code'], own: 1 }, script: { short: 'tTIOBoEm', own: 1 },
  taskset: { own: 1 }, chrt: { short: 'TPD', own: 1 }, setarch: { own: 1 }, unshare: { short: 'SGRw', long: ['--setuid', '--setgid', '--root', '--wd'], own: 0 },
  prlimit: { own: 0 }, setpriv: { own: 0 }, 'sandbox-exec': { short: 'fnpD', own: 0 },
};
/** Programs that run the word after their -c as a shell does */
const RUNS_TEXT = new Set(['su', 'emulate', 'flock', 'script']);

/** A word list back into a command line; as they were written, when they are the last ones of a command */
function joinWords(w: string[], of?: Lexed): string {
  const from = of ? of.words.length - w.length : -1;
  if (of && from >= 0 && w.every((x, i) => x === of.words[from + i])) return of.raw.slice(from).join(' ');
  return w.map((x) => (/^(?:[\w@%+=:,./~-]+|\$\w+|\$\{\w+\})$/.test(x) ? x : `'${x.replace(/'/g, `'\\''`)}'`)).join(' ');
}

/** What a \ means to echo and printf: \n, \040, \x20 */
const SAID = /\\(?:0([0-7]{1,3})|([0-7]{1,3})|x([0-9a-fA-F]{1,2})|([abefnrtv\\]))/g;
const SIGNS: Record<string, string> = { a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' };

/** What echo or printf prints, as far as its words show */
export function printedText(argv: string[]): string {
  let from = 1;
  // (print $x -r y: an empty word is none)
  while (/^[$`*]/.test(argv[from] ?? '') && argv[from + 1]?.startsWith('-')) from++;
  // (zsh's print has more of them: -u1, -C 2, --r)
  if (argv[0] === 'print') from += afterOptions(argv.slice(from).map(option), { short: 'uCvfxX' });
  else while (/^-[a-zA-Z]+$/.test(option(argv[from] ?? ''))) from++;
  if (argv[from] === '--') from++;
  const form = argv[from] ?? '';
  let out = '';
  if (programName(argv[0]) === 'printf' && /%[^%]/.test(form)) {
    let k = from + 1;
    do out += form.replace(/%%|%[-+ #0-9.]*[a-zA-Z]/g, (m) => (m === '%%' ? '%' : (argv[k++] ?? ''))); while (k > from + 1 && k < argv.length && out.length < 100_000);
  } else out = argv.slice(from).join(' ');
  return out.replace(SAID, (_, zero, octal, hex, sign) => (sign ? SIGNS[sign] : String.fromCharCode((zero ?? octal) ? parseInt(zero ?? octal, 8) & 255 : parseInt(hex, 16))));
}

/** The texts a command is given on its standard input, as far as the line shows them: <<< "x", echo x | */
function givenTo(node: Node): string[] {
  if (node.lexed.strings.length) return node.lexed.strings.map(unmarked);
  const before = node.op === '|' ? node.among.list[node.at - 1] : null;
  if (!before) return [];
  if (PRINT.has(before.prog)) return prints([before]);
  return PASS_ON.has(before.prog) ? givenTo(before) : [];
}

const prints = (nodes: Node[]): string[] => nodes.filter((n) => PRINT.has(n.prog)).map((n) => (n.prints ??= printedText(n.argv)));
const GROUP_ENDS = /^(?:\}|\)|done|fi|esac)/;
/** A word that opens a group or a loop */
const OPENS = /^(?:[({](?!\})|(?:while|until|if|for|select|case|foreach|repeat|function|coproc|do|then|else|always)$)/;

/** What the commands read so far print and write, for those after them */
interface Seen {
  printers: Node[];
  writers: Map<string, Node[]>;
}
const copied = ({ printers, writers }: Seen): Seen => {
  spend(printers.length + writers.size);
  return { printers: [...printers], writers: new Map([...writers].map(([file, nodes]) => [file, [...nodes]])) };
};

/**
 * What a command may be given to run by a pipe that starts further back, or in a file: { echo x; } | sudo sh, echo x > a;
 * sh a. Which of the texts that the line prints it is does not show, so each counts, and none has to be a script.
 */
function mayRun(node: Node, file?: string): string[] {
  const out: string[] = [];
  const { seen } = node.among;
  /** What `n` has for `node` in it to read. Not for one in its $(…): that ran before n had anything */
  let gives = true;
  for (let n: Node | null = node; n; n = n.among.outer) {
    spend(1);
    // (a text that came this way is not asked again: it would find itself)
    if (n.among.printed) return [];
    if (file === undefined && !out.length) {
      if (gives) out.push(...n.lexed.strings.map(unmarked));
      // { sh; } <<< x
      out.push(...n.among.fed);
      if (n.piped) out.push(...prints(seen.printers));
      // echo x > >(sh)
      else if (gives && n !== node && PRINT.has(n.prog)) out.push(...prints([n]));
    }
    gives = n.among.as !== 'words';
  }
  if (file !== undefined) for (const m of seen.writers.get(path.normalize(file)) ?? []) out.push(...(PRINT.has(m.prog) ? prints([m]) : givenTo(m)));
  spend(out.length);
  return (node.scripts = [...new Set(out)]);
}

/** What the $(…) and <(…) in a command's words print, as far as the line shows it: bash <(echo x), $(echo x) */
const printedIn = (node: Node): string[] => node.inside.flatMap((a) => a.list).flatMap((n) => (PRINT.has(n.prog) ? [printedText(n.argv)] : PASS_ON.has(n.prog) ? givenTo(n) : []));

/** True when what a program loads is run by the next one in the line, or by the one whose words it is in */
function runsLoaded(node: Node): boolean {
  const { list, outer, as } = node.among;
  const runs = ({ argv: own, inner, test }: Node, piped: boolean): boolean => {
    const argv = inner ? argvOf(inner).argv : own;
    const prog = programName(argv[0]);
    const args = argv.slice(1);
    if (piped) return SHELLS.has(prog) ? shellRuns(prog, args).reads : INTERPRETER.test(prog) && args.every((a) => a.startsWith('-') && !/^-[a-zA-Z]*[cempr]/.test(a));
    if ((/^(?:\$\(|`)/.test(argv[0] ?? '') && !test) || prog === 'eval') return true;
    // (its script, or what -c is given: other words are only words to it)
    const at = args.findIndex((a) => /^\s*(?:\$\(|`|<\()/.test(a));
    return (SHELLS.has(prog) || RUNNERS.has(prog) || INTERPRETER.test(prog)) && at >= 0 && args.slice(0, at).every((a) => /^[-+]/.test(a));
  };
  // (a group's output goes on where the group ends: { curl x; } | sh)
  node.among.pipedEnd ??= list.reduce((last, n, i) => (GROUP_ENDS.test(n.text) && list[i + 1]?.op === '|' ? i : last), -1);
  for (let k = node.at + 1; k < list.length; k++) {
    spend(1);
    if (list[k].op === '|' && runs(list[k], true)) return true;
    if (list[k].op !== '|' && node.among.pipedEnd < k) break;
  }
  return !!outer && (as === 'run' ? runsLoaded(outer) : runs(outer, false) || (PRINT.has(outer.prog) && runsLoaded(outer)));
}

/** bash's options by name: with one - too, and no letters then */
const BASH_NAMES = /^-(?:-|(?:rcfile|init-file|login|norc|noprofile|noediting|posix|restricted|verbose|debugger|dump-strings|dump-po-strings|pretty-print|protected|help|version)$)/;

/** A word that is nothing but a variable or a $(…): it may be empty, and then the next one stands in its place */
const MAY_BE_NONE = /^(?:\$\w+|\$\{\w+\}|\$\(\w+\)|`\w+`)$/;
/** The words by which a shell goes on reading what it is given */
const INPUT = new Set(['', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0']);
const isInput = (file: string): boolean => INPUT.has(file && path.normalize(file));

/** What a shell is told to run: a text after -c, or a file. `reads`: neither, so it runs what it reads. `also`: what it is told where a word before it is empty */
function shellRuns(prog: string, args: string[]): { text?: string; file: string; reads: boolean; also: string; later?: string } {
  let told = false;
  let stdin = false;
  /** sh $x -c ls: options, or nothing, or the file */
  let unsure = '';
  let i = 0;
  while (/^[-+$`]./.test(args[i] ?? '')) {
    const a = option(args[i++]);
    if (a === '--') break;
    if (!/^[-+]/.test(a)) {
      if (!MAY_BE_NONE.test(a)) {
        i--;
        break;
      }
      unsure ||= a;
      continue;
    }
    if (prog === 'zsh' ? a.startsWith('--') : BASH_NAMES.test(a)) {
      if (/^--?(?:rcfile|init-file|emulate)$/.test(a)) i++;
      continue;
    }
    // (-o takes the next word, wherever it stands: -co errexit. zsh also takes what is left of its own: -oerrexit)
    const o = a.search(/o/i);
    if (o > 0) i += prog !== 'zsh' ? a.replace(/[^o]/gi, '').length : o === a.length - 1 ? 1 : 0;
    const letters = prog === 'zsh' && o > 0 ? a.slice(0, o) : a;
    if (a[0] === '-') told ||= letters.includes('c');
    if (a[0] === '-') stdin ||= letters.includes('s');
  }
  if (args[i] === '-') i++;
  const next = args[i] ?? '';
  // (a -c further on, behind an option that this does not know, is asked for too)
  const later = told ? -1 : args.findIndex((a) => /^-[a-zA-Z]*c/.test(option(a)));
  const also = unsure ? next : '';
  if (told) return { text: unsure || next, file: '', reads: false, also };
  return { file: unsure || next, reads: stdin || isInput(next), also, later: later < 0 ? '' : (args[later + 1] ?? '') };
}

/** What a shell runs that is told no command: what it reads, or a file */
function givenToRun(node: Node, file: string, reads: boolean): string[] {
  if (!reads) return mayRun(node, file);
  const given = givenTo(node);
  return given.length ? given : mayRun(node);
}

/** The shell that runs what the command reads: sh, sudo bash */
function readerOf(node: Node): string | null {
  const [name, ...args] = node.inner ? argvOf(node.inner).argv : node.argv;
  const prog = programName(name);
  return SHELLS.has(prog) && shellRuns(prog, args).reads ? prog : null;
}

/** A word with what stands in for its variables: ${GIT:-git} is git where GIT is empty, and ${GIT:+git} where it is not */
function instead(raw: string, said: Variable[]): string {
  let out = '';
  let at = 0;
  for (const v of said) {
    out += raw.slice(at, v.start) + (v.word === undefined ? raw.slice(v.start, v.end) : v.word);
    at = v.end;
  }
  return out + raw.slice(at);
}

/** See Simple.bare. A word that is nothing then is left out only before others: npm install $x is not the bare npm install */
function bareWords(argv: string[], { words, raw }: Lexed, way: Dialect): string[] | undefined {
  if (!argv.some((w) => /[$`]/.test(w))) return undefined;
  const from = words.length - argv.length;
  const own = from >= 0 && argv.every((w, i) => w === words[from + i]) ? raw.slice(from) : argv;
  let last = own.length - 1;
  while (last > 0 && mayVanish(own[last], way)) last--;
  const out = argv.flatMap((w, i) => (!i || !/[$`]/.test(own[i]) ? [w] : mayVanish(own[i], way) ? (i < last ? [] : [w]) : [besides(own[i], way) || w]));
  return out.length === argv.length && out.every((w, i) => w === argv[i]) ? undefined : out;
}

/** The most commands xargs is taken to run with -I, one for each line it reads */
const LINES_READ = 50;

/** The commands a simple command runs from its arguments: sh -c and eval strings, what a shell reads, xargs and find -exec programs, timeout's command. */
function nestedCommands(node: Node, bodies: string[]): string[] {
  const argv = node.spread ?? node.argv;
  const prog = programName(argv[0]);
  const args = argv.slice(1);
  // $x rm: rm, where $x is empty; $(echo git) push
  // (( ($x rm) ): the brackets of groups are none of the word)
  const raws = node.lexed.raw.slice(node.lexed.raw.length - node.argv.length).map((r, i) => (i || /^\(\([^]*\)\)$/.test(r) ? r : r.replace(/^[({]+/, '')));
  const first = raws.findIndex((r) => !mayVanish(r, node.way));
  const after = first > 0 ? [joinWords(node.argv.slice(first), node.lexed)] : [];
  const own = (texts: string[]): string[] => (node.rejoined = texts);
  // … ${x}rm, and $x{rm,-rf}
  if (/[$`]/.test((argv[0] ?? '').slice((argv[0] ?? '').lastIndexOf('/') + 1))) {
    const alone = besides(node.spread ? argv[0] : (raws[0] ?? ''), node.way).replace(/^=(?=[\w/])/, '');
    if (/^[\w./-]+$/.test(alone)) after.push([alone, node.spread ? joinWords(args.map((a) => besides(a, node.way))) : joinWords(args, node.lexed)].join(' '));
  }
  // ${GIT:-git} push
  const said = variablesIn(raws[0] ?? '');
  if (said.some((v) => v.word)) after.push([instead(raws[0], said), joinWords(args, node.lexed)].join(' '));
  if (/^(?:\$\(|`)/.test(argv[0] ?? '')) return own([...printedIn(node).map((t) => [t, joinWords(args, node.lexed)].join(' ')), ...after]);
  // … | while read l; do $l; done
  if (/^\$\{?[A-Za-z_]\w*\}?$/.test(argv[0] ?? '')) return [...mayRun(node), ...own(after)];
  if (after.length) return own(after);
  if (SHELLS.has(prog)) {
    const { text, file, reads, also, later } = shellRuns(prog, args);
    if (text === undefined) {
      const files = [...givenToRun(node, file, reads), ...(also ? mayRun(node, also) : []), ...printedIn(node)];
      if (later) (node.scripts ??= []).push(later);
      return later ? [...files, later] : files;
    }
    const may = text.includes('$') ? mayRun(node) : [];
    if (also) (node.scripts ??= []).push(also);
    return [text, ...may, ...(also ? [also] : [])];
  }
  if (prog === 'alias') return args.filter((a) => /^[^=]+=./.test(a)).map((a) => a.slice(a.indexOf('=') + 1));
  // (eval -- 'ls', trap -- 'ls' EXIT)
  const [told = '', ...rest] = args[0] === '--' ? args.slice(1) : args;
  if (prog === 'eval') return [[told, ...rest].join(' '), ...(args.some((a) => a.includes('$')) ? mayRun(node) : [])];
  if (RUNNERS.has(prog)) return [...givenToRun(node, told, isInput(told)), ...printedIn(node)];
  if (prog === 'trap') return rest.length && told && (args[0] === '--' || told[0] !== '-') ? [told] : [];
  if (RUNS_TEXT.has(prog)) {
    const texts = args.flatMap((a, i) => (/^(?:-[a-zA-Z]*c|--command)$/.test(a) ? [args[i + 1] ?? ''] : a.startsWith('--command=') ? [a.slice(10)] : []));
    if (texts.length) return texts;
  }
  if (prog === 'watch') return [args.slice(afterOptions(args, { short: 'nq', long: ['--interval', '--equexit'] })).join(' ')].filter(Boolean);
  if (Object.hasOwn(RUNS_REST, prog)) {
    const from = afterOptions(args, RUNS_REST[prog]) + RUNS_REST[prog].own;
    const run = args.slice(from);
    // (setarch i386 -R ls)
    const words = prog === 'setarch' ? run.slice(afterOptions(run, {})) : run;
    return words.length ? own([joinWords(words, node.lexed)]) : [];
  }
  if (prog === 'xargs') {
    const i = afterOptions(args, XARGS_OPTIONS);
    const run = args.slice(i);
    if (!run.length) run.push('echo');
    // `echo ~ | xargs rm -rf`: the words it reads are its arguments, or stand where -I says
    const group = node.op === '|' && GROUP_ENDS.test(node.among.list[node.at - 1]?.text ?? '');
    const read = [...givenTo(node), ...(group ? prints(node.among.seen.printers) : []), ...bodies];
    const at = args.slice(0, i).findIndex((a) => /^(?:-[0prtx]*[IiJ]|--replace(?=$|=))/.test(a));
    // (one line may be one word to it: xargs -0 sh -c)
    if (at < 0) return [joinWords([...run, ...read.flatMap((t) => t.split(/\s+/)).filter(Boolean)]), ...(run.some((w) => SHELLS.has(programName(w))) ? read.flatMap((t) => t.split('\n')).filter(Boolean).slice(0, LINES_READ).map((l) => joinWords([...run, l.replace(/^(["'])(.*)\1$/, '$2')])) : [])];
    const mark = /^(?:-[0prtx]*[IiJ]|--replace=)(.+)$/.exec(args[at])?.[1] ?? (/^-[0prtx]*[IJ]$/.test(args[at]) ? args[at + 1] : '{}');
    const lines = read.flatMap((t) => t.split('\n')).map((l) => l.trim()).filter(Boolean).slice(0, LINES_READ);
    return lines.length && mark ? lines.map((l) => joinWords(run.map((w) => w.split(mark).join(l)))) : [joinWords(run)];
  }
  if (prog === 'find') {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[i])) continue;
      const run: string[] = [];
      let j = i + 1;
      while (j < args.length && args[j] !== ';' && args[j] !== '+') run.push(args[j++]);
      if (run.length) out.push(joinWords(run));
      i = j;
    }
    return out;
  }
  // ./x.sh, which the line wrote
  return argv[0]?.includes('/') ? mayRun(node, argv[0]) : [];
}

export const MAX_DEPTH = 4;
/** Programs that start one another in one command: timeout 9 timeout 9 ls. More than this nobody writes, and each is read anew */
const MOST_WRAPS = 20;
/** The most commands read in one line; what has more is not run at all (readsWhole) */
const MAX_COMMANDS = 5000;
/** The most work for one line, in signs, words and commands looked at: a script of a thousand lines takes a tenth of it */
const MAX_STEPS = 2_000_000;

/** sudo's options that take a value (the rest of the cluster or the next word); doas has -u and -C */
const SUDO_VALUE_SHORT = 'ugpCDrtTUhR';
const SUDO_VALUE_LONG = new Set(['--user', '--group', '--prompt', '--close-from', '--chdir', '--role', '--type', '--command-timeout', '--other-user', '--host', '--chroot']);

/** The command sudo or doas runs, its options and VAR=value words skipped; null when it is not one or runs none (sudo -s, sudo -e). */
export function sudoInner(argv: string[], lexed?: Lexed): string | null {
  const prog = programName(argv[0]);
  if (prog !== 'sudo' && prog !== 'doas') return null;
  const valued = prog === 'sudo' ? SUDO_VALUE_SHORT : 'uC';
  let i = 1;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--') {
      i++;
      break;
    }
    if (a.startsWith('--')) {
      if (a === '--edit') return null;
      i += SUDO_VALUE_LONG.has(a) ? 2 : 1;
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      let next = i + 1;
      for (let j = 1; j < a.length; j++) {
        if (prog === 'sudo' && a[j] === 'e') return null; // sudoedit: edits a file, runs no command
        if (valued.includes(a[j])) {
          if (j + 1 === a.length) next = i + 2;
          break;
        }
      }
      i = next;
      continue;
    }
    if (ASSIGNMENT.test(a)) {
      i++;
      continue;
    }
    break;
  }
  const rest = argv.slice(i);
  return rest.length ? joinWords(rest, lexed) : null;
}

interface Node extends Simple, Placed {
  /** What echo or printf prints, once it was asked */
  prints?: string;
  /** What it may run of what others print (mayRun) */
  scripts?: string[];
  /** What it runs, or may run, of its own words. Those were read: a bracket with no end in it is one that was cut there, no deeper place */
  rejoined?: string[];
  /** Whose reading of the line it is in */
  way: Dialect;
  among: Among;
  inside: Among[];
  /** It is after a |, or in a group or a loop that is */
  piped: boolean;
  /** It is part of a [[ … ]] for certain: a variable where its program would be is only compared */
  test: boolean;
}
interface Among extends How {
  /** The shells that read it so */
  alike: Dialect[];
  list: Node[];
  outer: Node | null;
  /** 'reads': in a >(…), 'words': in another place of its words */
  as: 'words' | 'reads' | 'run';
  seen: Seen;
  /** The commands from here on may be given what one before them prints: they stand in a group or a loop after a | */
  opened: boolean;
  /** The texts that are given to a group in it: { sh; } <<< x */
  fed: string[];
  /** The last end of a group whose output goes on: { …; } | */
  pipedEnd?: number;
}
/** How a text inside others is read */
interface How {
  /** The shells that have to follow it to its end */
  must: Dialect[];
  /** … and those that run it */
  by: Dialect[];
  /** Only a terminal tab reads it so, where a # starts no comment */
  typed?: boolean;
  /** A shell runs it for certain: no text of another program, which may be prose */
  sure: boolean;
  /** It is a text that others print, and may be no script (mayRun) */
  printed?: boolean;
  /** It is one of the texts in `rejoined` */
  own?: boolean;
  /** … inside so many others of its kind */
  wraps?: number;
  /** A plain sh may run it, to which [[ is a program */
  plain?: boolean;
  /** Nothing in the line is seen to run it (mayStart), though something may: the same there is a question, no refusal */
  put?: boolean;
}

/** Lines of a client's script that a shell gets: \\! rm x, .shell rm x */
const SHELL_LINE = /^[ \t]*(?:\\!|\.shell|\.system)[ \t]+(.+)$/gm;

/** They keep, show or pass on what they are given, or read it as something else than a shell's text */
const KEEPS = new Set(['', 'cat', 'tee', 'echo', 'printf', 'head', 'tail', 'grep', 'rg', 'wc', 'sort', 'diff', 'ls', 'mkdir', 'cd', 'pwd', 'touch', 'true', 'false', 'test', '[', 'date', 'git', 'gh', 'python', 'python3', 'node', 'ruby', 'perl', 'php', 'psql', 'mysql', 'sqlite3', 'jq', 'awk', 'sed', 'for', 'done', 'fi', 'esac', '}']);
/** They change or show a file they are given and run nothing of it; what timeout runs is a command of its own here */
const ONLY_NAME = new Set([...KEEPS, '[[', ':', 'timeout', 'gtimeout', 'chmod', 'rm', 'stat', 'file', 'shellcheck', 'cut', 'uniq', 'cmp', 'less', 'open', 'code', 'prettier']);
const PLAIN_NAME = /^[\w.+@%-]+$/;
const nameOf = (file: string): string => path.basename(file).toLowerCase();

/**
 * Whether something in `line` is seen to run the here-document of `node`: a shell that reads it, or one that is told a
 * file of that name or of a name that does not show. With another program it is, when that is given the file at all.
 */
function mayStart(node: Node, line: Node[]): boolean {
  const { list } = node.among;
  const pipe = [node];
  while (list[node.at + pipe.length]?.op === '|') pipe.push(list[node.at + pipe.length]);
  const own = pipe.map((n) => (n.inner ? argvOf(n.inner) : { argv: n.argv, lexed: n.lexed }));
  if (own.some(({ argv }) => !KEEPS.has(programName(argv[0])) && !PASS_ON.has(programName(argv[0])))) return true;
  // (python - <<EOF: nobody else gets to see it)
  if (INTERPRETER.test(node.prog)) return false;
  const files = own.flatMap(({ argv, lexed }) => [...lexed.writes, ...(programName(argv[0]) === 'tee' ? argv.slice(1).filter((a) => !a.startsWith('-')) : [])]).filter((f) => !NULL_DEVICES.has(f)).map(nameOf);
  if (!files.every((f) => PLAIN_NAME.test(f))) return true;
  spend(line.length);
  return line.some((n) => {
    if (pipe.includes(n)) return false;
    const [name = '', ...args] = n.inner ? argvOf(n.inner).argv : (n.spread ?? n.argv);
    const prog = programName(name);
    if (!name || GROUP_ENDS.test(name) || name.startsWith('((')) return false;
    if (!ONLY_NAME.has(prog) && !PLAIN_NAME.test(nameOf(name))) return true;
    if (files.includes(nameOf(name))) return true;
    if (SHELLS.has(prog) || RUNNERS.has(prog)) {
      const { text, file, reads } = shellRuns(prog, args);
      if (prog === 'eval' || text !== undefined) return args.some((a) => /[$`]/.test(a) || files.some((f) => a.toLowerCase().includes(f)));
      const script = nameOf(file);
      return reads || !PLAIN_NAME.test(script) || files.includes(script);
    }
    // (python x.py runs no shell's text)
    if (ONLY_NAME.has(prog)) return INTERPRETER.test(prog) && files.some((f) => !noScript(f) && args.some((a) => a.toLowerCase().includes(f)));
    return n.lexed.words.some((w) => files.some((f) => w.toLowerCase().includes(f))) || n.lexed.reads.some((r) => files.includes(nameOf(r)));
  });
}

/** The shells that may run a line: zsh on a Mac (tools/shell.ts), bash or zsh on Linux and on another machine (machines/ssh.ts) */
const RUN_BY: Dialect[] = ['zsh', 'bash'];
/** … and a text that a program is given to run: sh is bash or a plain one */
const RUNS_WITH: Record<string, Dialect[]> = { zsh: ['zsh'], bash: ['bash'], rbash: ['bash'], ksh: ['bash'], mksh: ['bash'], sh: ['bash'], dash: ['sh'], ash: ['sh'], fish: [], csh: [], tcsh: [] };
const PLAIN_SHELLS = new Set(['sh', 'dash', 'ash']);
/** True when a plain sh may run the text a program is given */
const runsPlain = (prog: string): boolean => PLAIN_SHELLS.has(prog) || RUNS_TEXT.has(prog) || prog === 'watch';
/** On a Linux sh is often dash, to which these are what they are to no other: ((a)) runs a */
const PLAIN_SH = /\$['[]|\(\(/;

/** Two signs of the shell on two lines, which it reads as one: $\⏎(cmd). Not all do so everywhere, so both ways count */
const APART = /(?<=[$<>=(&|;[\]])(?:\\\n)+(?=[^\w\s])/g;

/** How the shells split a text: one way, but for one that they do not read alike. `ways`: whose readings are asked for, the first in any case. `sure`: a shell runs it */
function readings(text: string, ways: Dialect[], numbered: number, sure: boolean): { way: Dialect; alike: Dialect[]; read: Reading; joined: boolean }[] {
  const out: { way: Dialect; alike: Dialect[]; read: Reading; joined: boolean; key: string }[] = [];
  let taken = numbered;
  const whole = text.replace(APART, '');
  const todo = [text, ...(whole === text ? [] : [whole])].flatMap((from) => ways.map((way) => ({ way, joined: false, from })));
  for (const { way, joined, from } of todo) {
    const first = out[0]?.read;
    if (first && !joined && (from === text || !['zsh', 'bash'].includes(way)) && !(way === 'tab' ? first.commented : way === 'sh' ? PLAIN_SH.test(text) : first.odd)) continue;
    const read = readCommands(from, way, taken, joined);
    // (the | in *.(js|map), a line end in the same place: what follows may be a command or the rest of this one, and is read as both)
    if (read.patterns && sure && !joined) todo.push({ way, joined: true, from });
    const key = JSON.stringify([read.closed, read.commands.map((c) => [c.op, unmarked(c.cmd), first ?? read.odd ? [substitutions(c.cmd, way).inner, lex(c.cmd, way).words] : []]), read.docs.map((d) => d.body)]);
    const same = out.find((o) => o.key === key);
    // (what is in a $(…) of it they may read otherwise)
    same?.alike.push(way);
    if (same) continue;
    out.push({ way, alike: [way], read, joined, key });
    taken += read.docs.length;
  }
  return out;
}

/** What stands open in a text, for whoever wrote it: the ' in line 3 (before: s here) has no end */
function whatIsOpen(text: string, open: Opened | undefined): string {
  if (!open) return 'a quote, a bracket or a here-document in this has no end';
  const next = text.slice(open.at + open.sign.length, open.at + open.sign.length + 30).replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim();
  return `the ${open.sign} in line ${text.slice(0, open.at).split('\n').length}${next ? ` (before: ${next})` : ''} ${open.sign === ')' ? 'closes nothing' : 'has no end'}`;
}

/** A line that takes more work than one may */
const TOO_LONG: Line = { commands: [], all: [], unread: { why: 'many' }, typed: null, deep: true, docs: [], parts: [] };
export const readNew = (line: string): Line => within({ left: MAX_STEPS }, () => readAll(line), TOO_LONG);

export function readAll(line: string): Line {
  /** `sure`: every shell ends it at the same place */
  const taken: (HereDoc & { sure?: boolean })[] = [];
  const out: Line = { commands: [], all: [], unread: null, typed: null, deep: false, docs: [], parts: [] };
  const refuse = (how: How, unread: Unread): void => {
    const which = how.typed ? 'typed' : 'unread';
    if (!out[which] || unread.why === 'many') out[which] = unread;
  };
  const stopped = (how: How): Unread['why'] | undefined => out[how.typed ? 'typed' : 'unread']?.why;
  const tooMuch = (how: How): void => {
    if (how.put) out.deep = true;
    else refuse(how, { why: 'many' });
  };
  const count: Partial<Record<Dialect | 'put' | 'joined', number>> = {};
  const every: Node[] = [];
  let seen: Seen = { printers: [], writers: new Map() };
  const aliases = new Map<string, string>();
  const functions = new Functions();
  /** The commands of a text, `depth` inside others, once for each way it is read */
  const build = (text: string, depth: number, outer: Node | null, as: Among['as'], ways: Dialect[], asked: How): Among[] => {
    const all = readings(text, ways, taken.length, asked.sure);
    // (one that has no reading of its own reads it as the first does)
    const readBy = (shell: Dialect): (typeof all)[number] => all.find((r) => r.way === shell) ?? all[0];
    const open = asked.own ? undefined : asked.must.map(readBy).find((r) => !r.read.closed);
    if (open) refuse(asked, { why: 'open', open: whatIsOpen(text, open.read.open) });
    // (a second reading has the same commands again: what they print or write is not there before they come)
    const before = all.some((r) => r.joined) ? copied(seen) : seen;
    return all.map(({ way, alike, read, joined }, nth) => {
      const whole = seen;
      if (joined) seen = copied(before);
      const how: How = { ...asked, own: false, ...(way === 'tab' ? { typed: true, by: asked.by.length ? ['tab'] : [] } : { by: asked.by.filter((d) => readBy(d).way === way) }) };
      const { must, by: runBy, sure } = how;
      const among: Among = { ...how, alike, list: [], outer, as, seen, opened: false, fed: read.commands.filter((c) => c.cmd.includes('<<<') && /^(?:\}|\)|done|fi|esac|<)|(?:^|\s)[^\s${}'"`]*\}\s*<<</.test(c.cmd)).flatMap((c) => lex(c.cmd, way).strings.map(unmarked)) };
      // (a here-document is in the line where the line itself has it)
      taken.push(...(outer || nth || every.length ? read.docs.map((d) => ({ ...d, at: -1 })) : read.docs.map((d) => ({ ...d, sure: all.every((r) => r.read.docs.some((x) => x.at === d.at && x.end === d.end)) }))));
      for (const p of read.commands) {
        const of = how.put ? 'put' : joined ? 'joined' : way;
        count[of] = (count[of] ?? 0) + 1;
        if (count[of]! > MAX_COMMANDS) {
          tooMuch(how);
          break;
        }
        const { argv, assigns, lexed, into, spread } = argvOf(p.cmd, way);
        const clean = p.cmd.includes('\ue000') ? (list: string[]) => list.map(unmarked) : (list: string[]) => list;
        const bare = bareWords(spread ?? argv, lexed, way);
        const node: Node = {
          way, text: unmarked(p.cmd), op: p.op, argv: clean(argv), prog: programName(argv[0]), into: clean(into), assigns, writes: lexed.writes, kept: false, runsLoaded: false, given: [], piped: false, ...(spread ? { spread } : {}), ...(bare ? { bare: clean(bare) } : {}),
          lexed: { ...lexed, words: clean(lexed.words), raw: clean(lexed.raw) }, order: every.length, at: among.list.length, among, inside: [], inner: sudoInner(argv, lexed), test: p.test && !how.plain, ...(way === 'sh' && !depth && !outer && !line.includes("$'") ? { plainSh: true } : {}),
        };
        among.list.push(node);
        node.piped = among.opened || p.op === '|';
        among.opened ||= p.op === '|' && node.lexed.raw.some((r) => OPENS.test(r));
        every.push(node);
        if (sure && lexed.spread === null) refuse(how, { why: 'many' });
        // (what is inside the commands of a line that no shell follows to its end is not asked for)
        if (stopped(how) === 'open') continue;
        if (sure && runBy.some((shell) => runsHidden(p.cmd, shell))) refuse(how, { why: 'hidden' });
        const inside: { text: string; tick: boolean; reads?: boolean; twice?: boolean }[] = substitutions(p.cmd, way).inner;
        const twice = [...readTwice(p.cmd, way), ...lexed.raw.filter((w) => w.startsWith('((')), ...(EVALUATES.has(node.prog) || assigns ? lexed.words.filter((w) => /[$`]/.test(w.slice(w.indexOf('[') + 1)) && w.includes('[')) : [])];
        const had = new Set(twice.length ? inside.map((x) => x.text) : []);
        for (const w of twice) for (const t of docCommands(w).runs) if (!had.has(t)) inside.push({ text: t, tick: true, twice: true });
        // (what is in a $(…) was read with the line; the text of a `…` was not, and what is read twice may be prose)
        for (const { text: t, tick, reads, twice: prose } of depth < MAX_DEPTH ? inside : []) node.inside.push(...build(t, depth + 1, node, reads ? 'reads' : 'words', tick && way === 'zsh' ? ['zsh', 'bash', 'tab'] : alike, { ...how, must: tick && !prose ? must : [], ...(prose ? { sure: false } : {}) }));
        if (PRINT.has(node.prog)) seen.printers.push(node);
        for (const f of new Set([...lexed.writes, ...(node.prog === 'tee' ? argv.slice(1) : [])].map((x) => path.normalize(x)))) {
          if (!seen.writers.has(f)) seen.writers.set(f, []);
          seen.writers.get(f)!.push(node);
        }
        functions.meets(among.list);
        // (in a test, a variable where a program would be is compared. All else is read: what is a test to one shell may be none to another)
        const given = node.test && /[$`]/.test(node.argv[0] ?? '') ? [] : nestedCommands(node, lexed.docs.map((n) => taken[n].body));
        // (alias g=git, and g push on the next line; one for its own name is not asked for again: alias ls='ls -l')
        if (node.prog === 'alias') for (const a of node.argv.slice(1)) aliases.set(a.split('=', 1)[0], a.slice(a.indexOf('=') + 1));
        else if (aliases.has(node.argv[0]) && outer?.argv[0] !== node.argv[0]) given.push([aliases.get(node.argv[0])!, joinWords(node.argv.slice(1), node.lexed)].join(' '));
        // (as what others print: it may be no command at all, and what is too deep in it is not asked for)
        const called = functions.runs(node, node.lexed.raw.slice(node.lexed.raw.length - node.argv.length + 1));
        if (called.length) node.scripts = [...(node.scripts ?? []), ...called];
        given.push(...called);
        const bared = given.filter((t) => !node.rejoined?.includes(t) && signsBare(t) !== t).map(signsBare);
        if (bared.length) node.scripts = [...(node.scripts ?? []), ...bared];
        given.push(...bared);
        if (depth >= MAX_DEPTH && (inside.length || given.some((t) => !node.scripts?.includes(t) && !node.rejoined?.includes(t)))) tooMuch(how);
        const shell = sure && SHELLS.has(node.prog) ? RUNS_WITH[node.prog] : null;
        for (const t of stopped(how) !== 'many' ? new Set(given) : []) {
          const printed = !!node.scripts?.includes(t);
          const own = !printed && !!node.rejoined?.includes(t);
          if (depth >= MAX_DEPTH && !own) continue;
          const wraps = own ? (how.wraps ?? 0) + 1 : 0;
          if (wraps > MOST_WRAPS) spend(Infinity);
          const plain = how.plain || runsPlain(node.prog);
          const as_: How = printed ? { ...how, plain, wraps, must: [], by: [], sure: false, printed } : { ...how, plain, own, wraps, must: shell ?? must, by: shell ?? asked.by };
          node.inside.push(...build(t, own ? depth : depth + 1, node, 'run', [...new Set<Dialect>(['zsh', 'bash', ...as_.must, ...(runsPlain(node.prog) ? ['sh' as const] : [])])], as_));
        }
      }
      seen = whole;
      return among;
    });
  };
  const top = build(line.replace(/[\ue000\ue001]/g, '\ufffd'), 0, null, 'run', ['zsh', 'bash', 'tab', ...(plainShell() ? ['sh' as const] : [])], { must: RUN_BY, by: RUN_BY, sure: true, plain: plainShell() });
  out.parts = top.flatMap((a) => a.list);

  const own = [...every];
  const users = new Map<Dialect, DocUse>();
  const usesOf = (way: Dialect): DocUse => {
    if (!users.has(way)) users.set(way, new DocUse(every.filter((n) => n.way === way)));
    return users.get(way)!;
  };
  const becomes = new Map<number, Use>();
  const strings: string[] = [];
  for (const node of every) {
    const uses = usesOf(node.way);
    if (LOADS.has(node.prog)) node.runsLoaded = runsLoaded(node);
    // (printf -v and print -z put it elsewhere)
    if (PRINT.has(node.prog)) node.kept = !(node.prog !== 'echo' && /^-\w*[vzsSu]/.test(node.argv[1] ?? '')) && uses.printed(node) === 'kept';
    if (node.lexed.strings.length) {
      const use = uses.read(node);
      if (use !== 'kept') node.given = node.lexed.strings;
      if (use === 'code') strings.push(...node.lexed.strings);
    }
    for (const n of node.lexed.docs) {
      const use = out.unread?.why !== 'open' && taken[n].closed ? uses.read(node) : 'commands';
      if (becomes.get(n) !== 'commands') becomes.set(n, use);
    }
  }

  const read = new Set<number>();
  const add = (among: Among, depth: number, sudo: number, alone: boolean): void => {
    for (const node of among.list) {
      out.all.push(node);
      if (alone) out.commands.push(node);
      for (const inner of node.inside) add(inner, depth + 1, sudo, alone);
      for (const n of node.lexed.docs) {
        if (read.has(n)) continue;
        read.add(n);
        const { body, literal } = taken[n];
        const use = becomes.get(n) ?? 'commands';
        const puts = literal ? null : docCommands(body);
        const shell = use === 'commands' ? readerOf(node) : null;
        // (what is put into it runs whatever quotes stand around it, also where the whole is a script)
        const puttings = use !== 'commands' || /['"\\#]/.test(body) ? (puts?.runs ?? []) : [];
        const bare = literal || use !== 'commands' ? body : signsBare(body);
        const runs = [...(use === 'commands' ? new Set([body, bare]) : use === 'code' ? [...body.matchAll(SHELL_LINE)].map((m) => m[1]) : []), ...puttings];
        if (puts && !puts.closed) refuse(among, { why: 'open', open: 'a $( or ` in the text of a here-document has no end (<<\'EOF\' keeps a text as it is)' });
        // (in a text that is read for itself, what stands beside it)
        const put = among.put || (use === 'commands' && !mayStart(node, own.includes(node) ? own : every));
        if (depth >= MAX_DEPTH && puttings.length) tooMuch(among);
        if (depth >= MAX_DEPTH && runs.length) tooMuch({ ...among, put });
        // (only of a shell is it known that it runs the text as it stands: what others are given may be prose)
        const known = (text: string) => (shell && among.sure && (text === body || text !== bare) ? { must: RUNS_WITH[shell], by: RUNS_WITH[shell], sure: true } : { must: [], by: [], sure: false });
        if (depth < MAX_DEPTH) for (const t of runs) for (const a of build(t, depth + 1, null, 'run', ['zsh', 'bash', ...(puttings.includes(t) ? ['tab' as const] : []), ...(shell && PLAIN_SHELLS.has(shell) ? ['sh' as const] : [])], { ...known(t),  typed: among.typed, plain: among.plain || !shell || PLAIN_SHELLS.has(shell), put: t === body || t === bare ? put : among.put })) add(a, depth + 1, sudo, alone);
      }
      if (node.inner === null) continue;
      if (sudo >= MAX_DEPTH) tooMuch(among);
      else for (const a of build(node.inner, 0, node, 'run', among.alike, { must: [], by: among.by, sure: among.sure, typed: among.typed, plain: among.plain, put: among.put })) add(a, 0, sudo + 1, false);
    }
  };
  for (const a of top) add(a, 0, 0, true);
  out.docs = [...taken.map((d, n) => ({ at: d.at, end: d.end, sure: !!d.sure, body: d.body, use: becomes.get(n) ?? 'commands', puts: !d.literal && docCommands(d.body).runs.length > 0 })), ...strings.map((body) => ({ at: -1, end: -1, sure: false, body, use: 'code' as const, puts: false }))];
  return out;
}

/** Lines kept as they were read, newest last. What is read is the text alone, and by which shells, so none of it gets old */
const KEPT = 12;

/** `make`, with its last few results kept by the text they are of */
export function kept<T>(make: (text: string) => T): (text: string) => T {
  const last = new Map<string, T>();
  return (text) => {
    const key = `${plainShell()} ${text}`;
    const had = last.get(key);
    const value = had ?? oneLook(() => make(text));
    last.delete(key);
    last.set(key, value);
    if (last.size > KEPT) last.delete(last.keys().next().value!);
    return value;
  };
}

/** The texts of a line that a program of another language runs, or may load: not read as commands, but looked through */
export const codeOf = (command: string): string[] => readLine(command).docs.filter((d) => d.use === 'code').map((d) => d.body);

/** A line the reader broke on: nothing of it is known, so it is run in no mode */
const BROKEN: Line = { commands: [], all: [], unread: { why: 'broken' }, typed: { why: 'broken' }, deep: false, docs: [], parts: [] };
/** What the model reads of a line that could not be judged, whatever went wrong in here (a mistake of Silo's own) */
export const NOT_READ = "Not run: Silo could not read this line, so the user's permission rules could not be applied to it. Write it more simply, or as several commands.";
/** … and what the records name in a rule's place */
export const UNREAD_RULE = 'against lines Silo cannot read';

const lineOf = kept((line: string): Line => {
  try {
    return readNew(line);
  } catch {
    return BROKEN;
  }
});
/** A command line, read (its spaces at both ends left out) */
export const readLine = (command: string): Line => lineOf(trimmed(command));

/**
 * Where a line has the text of its here-documents, and whether that is only stored: in a file, a commit or a message, with
 * nothing in the line that starts it, or a program that may read such a file. One that the shell puts what a command
 * prints into is not, nor one that zsh and bash do not end at the same place.
 */
export function hereTexts(command: string): { at: number; end: number; stored: boolean }[] {
  const { docs, unread } = readLine(command);
  const from = LEAD.exec(command)![0].length;
  return docs.filter((d) => d.at >= 0).map((d) => ({ at: d.at + from, end: d.end + from, stored: !unread && d.sure && d.use === 'kept' && !d.puts }));
}

/** The commands of a line as it is written: split on newlines, ;, &, &&, |, ||, without the text of here-documents */
export const splitCommands = (command: string): string[] => readLine(command).parts.map((p) => p.text);

/**
 * Every simple command a command line runs as far as its text shows: the top-level ones, then (to a bounded depth)
 * those inside substitutions, sh/bash/zsh -c and eval strings and here-documents a shell reads, and the program xargs or
 * find -exec runs.
 */
export const allSimpleCommands = (command: string): string[] => readLine(command).commands.map((s) => s.text);

/** allSimpleCommands, and after each sudo or doas command the commands it runs (what deny rules and the guard look through). */
export const lineCommands = (command: string): string[] => readLine(command).all.map((s) => s.text);

/**
 * Why a line is not run in any mode, in words for the model (agent/tool-run.ts); null for one that was read to its end.
 * The rules and the guard see only what was read: not all of a line with too many commands in it or some too deep inside
 * others, and what comes after a quote that does not end is an error in a real shell, or a sign that this reads it
 * otherwise. `tab`: it is typed into a terminal, where the keys and the past commands of an interactive zsh count too.
 */
export function unreadReason(command: string, tab = false): string | null {
  const { unread: any, typed: there } = readLine(command);
  const unread = any ?? (tab ? there : null);
  if (unread?.why === 'broken') return NOT_READ;
  if (unread?.why === 'many') return `Not run: this holds more commands than Silo can check in one call (${MAX_COMMANDS}, ${MAX_DEPTH} inside each other, or ${MOST_WORDS} words out of one {a,b}), so the user's permission rules could not be held to it. Do not put them so deep inside each other, or split it into several calls.`;
  if (unread?.why === 'open') return `Not run: ${unread.open}, so nobody can tell what a shell makes of what follows. Close it, or put a backslash before a lone ' " \` or ( that is only text. Inside '…' a backslash does nothing: write '\\'' for an apostrophe there, or use double quotes. Long text goes into a file with write_file first.`;
  if (unread?.why === 'hidden') return 'Not run: ${(e)…}, ${…@P}, a wildcard with (e…) or (+…) after it, functions[x]=…, commands=(…) and hash x=… make the shell run a text that is not there to read, or another command than the one it names. Write the commands themselves. If the brackets are part of a file\'s name, put the path in quotes.';
  if (!tab) return null;
  const line = trimmed(command);
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(line) || line.split('\n').some((l) => l.trim().includes('\t'))) return 'Not run: a terminal tab takes a control character or a tab in the middle of a line for a key, which changes what was typed before it. Leave it out, or use bash.';
  const typed = readCommands(line, 'tab');
  if (!typed.closed) return 'Not run: typed into a terminal tab, a quote or bracket in this has no end. There a # starts no comment, so an apostrophe after one opens a quote. Leave the comment out, or use bash.';
  if (typed.commands.some((c) => lex(c.cmd, 'tab').nowhere)) return 'Not run: a < or > in this has no file after it, and a terminal tab then takes the next line for a new command. Write the file, or leave the sign out.';
  if (typed.recalls) return 'Not run: in a terminal tab a ! before a word or a quote, and a ^ at the start of a line, put an earlier command into this one. Put the text in single quotes, or use bash.';
  return null;
}

/** Whether every command of a line was read, to its end (unreadReason) */
export const readsWhole = (command: string): boolean => readLine(command).unread === null;

/** Programs of every simple command in a command line, those inside substitutions and sh -c strings included, deduplicated, in order. */
export const programsOf = (command: string): string[] => [...new Set(readLine(command).commands.map((s) => path.basename(s.argv[0] ?? '')).filter(Boolean))];
