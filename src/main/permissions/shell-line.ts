// A command line read once: its commands, those inside others too, without the text of its here-documents but for what
// of that is run (doc-use.ts). Where zsh, bash and a terminal tab do not read it alike, it holds what each of them would run. The rules, the guard and the audit log all ask here, and several of them for
// each call, so the last few lines are kept as they were read.

import path from 'node:path';
import { DocUse, PASS_ON, type Placed, PRINT, type Use } from './doc-use';
import { type HereDoc, readCommands, type Reading } from './shell-commands';
import { type Dialect, LEAD, trimmed } from './shell-quotes';
import { argvOf, ASSIGNMENT, docCommands, lex, type Lexed, MOST_WORDS, programName, runsHidden, substitutions, unmarked } from './shell-words';

/** One command of a line */
export interface Simple {
  text: string;
  /** Its program and arguments, see argvOf; '' for a line that only sets variables */
  argv: string[];
  /** … with each a{b,c} written out, when it has one */
  spread?: string[];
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
}

export interface Line {
  /** Every command the line runs as far as its text shows: see allSimpleCommands */
  commands: Simple[];
  /** … and after each sudo or doas what it runs */
  all: Simple[];
  /** Whether that is every one, and what not when it is not: there are too many, or a quote, bracket or here-document has no end */
  whole: boolean;
  unread: Unread | null;
  /** Its here-documents, with what becomes of them and where they are in it (not those inside a quoted text); `puts`: the shell puts what a command prints into it */
  docs: { at: number; end: number; sure: boolean; use: Use; body: string; puts: boolean }[];
  /** The commands of the line itself, not those inside others, and the operator before each; '' where another shell's reading of it starts */
  parts: (Simple & { op: string })[];
}

/** What keeps a line from being read whole: too many commands, a quote with no end, a text that is run and not there to read */
type Unread = 'many' | 'open' | 'hidden';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
/** Commands of the shell itself that run the text they are given */
const RUNNERS = new Set(['eval', '.', 'source']);
const LOADS = new Set(['curl', 'wget']);
/** They run what they read, unless they are told a program */
const INTERPRETER = /^(?:python[\d.]*|node|perl|ruby|php)$/;
/** They look into the brackets of a word in quotes, and run what they find: [[ 'a[$(cmd)]' -eq 0 ]] */
const EVALUATES = new Set(['[[', '[', 'test', 'let', 'unset', 'declare', 'typeset', 'local', 'integer', 'read', 'printf']);
/** xargs options that take a value as the next word */
const XARGS_VALUE_FLAGS = new Set(['-I', '-J', '-L', '-n', '-P', '-s', '-E', '-d', '-a', '-R', '-S', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--max-lines', '--replace']);

/** A word list back into a command line; as they were written, when they are the last ones of a command */
function joinWords(w: string[], of?: Lexed): string {
  const all = of?.words ?? [];
  const from = all.length - w.length;
  if (from >= 0 && w.every((x, i) => x === all[from + i])) return of!.raw.slice(from).join(' ');
  return w.map((x) => (/^[\w@%+=:,./~-]+$/.test(x) ? x : `'${x.replace(/'/g, `'\\''`)}'`)).join(' ');
}

/** What echo or printf prints, as far as its words show */
export function printedText(argv: string[]): string {
  let words = argv.slice(1);
  while (/^-[a-zA-Z]+$/.test(words[0] ?? '')) words = words.slice(1);
  let out = '';
  if (programName(argv[0]) === 'printf' && /%[^%]/.test(words[0] ?? '')) {
    const [form, ...rest] = words;
    do out += form.replace(/%%|%[-+ #0-9.]*[a-zA-Z]/g, (m) => (m === '%%' ? '%' : (rest.shift() ?? ''))); while (rest.length && out.length < 100_000);
  } else out = words.join(' ');
  return out.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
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
/** The commands before one in the text it stands in, with those inside them */
const earlier = (node: Node): Node[] => node.among.list.slice(0, node.at).flatMap(withInner);
const withInner = (node: Node): Node[] => [node, ...node.inside.flatMap((a) => a.list.flatMap(withInner))];
const GROUP_ENDS = /^(?:\}|\)|done|fi|esac)/;

/**
 * What a command may be given to run by a pipe that starts further back, or in a file: { echo x; } | sudo sh, echo x > a;
 * sh a. Which of the texts that the line prints it is does not show, so each counts, and none has to be a script.
 */
function mayRun(node: Node, file?: string): string[] {
  const out: string[] = [];
  for (let n: Node | null = node; n; n = n.among.outer) {
    // (a text that came this way is not asked again: it would find itself)
    if (n.among.printed) return [];
    if (file === undefined) {
      if (n.lexed.strings.length) out.push(...n.lexed.strings.map(unmarked));
      if (n.among.list.slice(0, n.at + 1).some((m) => m.op === '|')) out.push(...prints(earlier(n)));
      if (out.length) break;
    } else {
      const same = (f: string): boolean => path.normalize(f) === path.normalize(file);
      for (const m of earlier(n)) if ([...m.lexed.writes, ...(m.prog === 'tee' ? m.argv.slice(1) : [])].some(same)) out.push(...(PRINT.has(m.prog) ? prints([m]) : givenTo(m)));
    }
  }
  return (node.scripts = [...new Set(out)]);
}

/** What the $(…) and <(…) in a command's words print, as far as the line shows it: bash <(echo x), $(echo x) */
const printedIn = (node: Node): string[] => node.inside.flatMap((a) => a.list).flatMap((n) => (PRINT.has(n.prog) ? [printedText(n.argv)] : PASS_ON.has(n.prog) ? givenTo(n) : []));

/** True when what a program loads is run by the next one in the line, or by the one whose words it is in */
function runsLoaded(node: Node): boolean {
  const { list, outer, as } = node.among;
  const runs = ({ argv: own, inner }: Node, piped: boolean): boolean => {
    const argv = inner ? argvOf(inner).argv : own;
    const prog = programName(argv[0]);
    const args = argv.slice(1);
    if (piped) return SHELLS.has(prog) ? readsScript(args) : INTERPRETER.test(prog) && args.every((a) => a.startsWith('-') && !/^-[a-zA-Z]*[cempr]/.test(a));
    if (/^(?:\$\(|`)/.test(argv[0] ?? '') || prog === 'eval') return true;
    // (its script, or what -c is given: other words are only words to it)
    const at = args.findIndex((a) => /^\s*(?:\$\(|`|<\()/.test(a));
    return (SHELLS.has(prog) || RUNNERS.has(prog) || INTERPRETER.test(prog)) && at >= 0 && args.slice(0, at).every((a) => /^[-+]/.test(a));
  };
  for (let k = node.at + 1; k < list.length; k++) {
    // (a group's output goes on where the group ends: { curl x; } | sh)
    if (list[k].op === '|' && runs(list[k], true)) return true;
    if (list[k].op !== '|' && !list.slice(k).some((n, i, rest) => /^(?:\}|\)|done|fi|esac)/.test(n.text) && rest[i + 1]?.op === '|')) break;
  }
  return !!outer && (as === 'run' ? runsLoaded(outer) : runs(outer, false) || (PRINT.has(outer.prog) && runsLoaded(outer)));
}

/** The file a shell is told to run */
function scriptOf(args: string[]): string {
  let i = 0;
  while (/^[-+]./.test(args[i] ?? '')) i += /^[-+][a-zA-Z]*[oO]$/.test(args[i]) ? 2 : 1;
  return args[i] ?? '';
}

/** True for a shell that is given no script to run: it runs what it reads */
function readsScript(args: string[]): boolean {
  const file = scriptOf(args);
  return ['', '-', '/dev/stdin'].includes(file) || args.slice(0, args.indexOf(file)).some((a) => /^-[a-zA-Z]*s/.test(a));
}

/** What a shell runs that is told no command: what it reads, or a file */
function givenToRun(node: Node, args: string[], file: string): string[] {
  if (!readsScript(args)) return mayRun(node, file);
  const given = givenTo(node);
  return given.length ? given : mayRun(node);
}

/** The shell that runs what the command reads: sh, sudo bash */
function readerOf(node: Node): string | null {
  const [name, ...args] = node.inner ? argvOf(node.inner).argv : node.argv;
  const prog = programName(name);
  return SHELLS.has(prog) && !args.some((a) => /^-[a-zA-Z]*c/.test(a)) && readsScript(args) ? prog : null;
}

/** The most commands xargs is taken to run with -I, one for each line it reads */
const LINES_READ = 50;

/** The commands a simple command runs from its arguments: sh -c and eval strings, what a shell reads, xargs and find -exec programs, timeout's command. */
function nestedCommands(node: Node, bodies: string[]): string[] {
  const argv = node.spread ?? node.argv;
  const prog = programName(argv[0]);
  const args = argv.slice(1);
  // $(echo git) push
  if (/^(?:\$\(|`)/.test(argv[0] ?? '')) return printedIn(node).map((t) => [t, joinWords(args, node.lexed)].join(' '));
  // … | while read l; do $l; done
  if (/^\$\{?[A-Za-z_]\w*\}?$/.test(argv[0] ?? '')) return mayRun(node);
  // ${x}rm: rm, where there is no x
  const alone = /\$[^/]*$/.test(argv[0] ?? '') ? argv[0].replace(/\$(?:\{[^{}]*\}|[A-Za-z_]\w*|[\d@*#?!$-])/g, '') : '';
  if (/^[\w./-]+$/.test(alone)) return [[alone, joinWords(args, node.lexed)].join(' ')];
  if (SHELLS.has(prog)) {
    const c = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    if (c >= 0) {
      const script = args.slice(c + 1).find((a) => !a.startsWith('-'));
      return script !== undefined ? [script, ...(script.includes('$') ? mayRun(node) : [])] : [];
    }
    return [...givenToRun(node, args, scriptOf(args)), ...printedIn(node)];
  }
  if (prog === 'eval') return [args.join(' '), ...(args.some((a) => a.includes('$')) ? mayRun(node) : [])];
  if (RUNNERS.has(prog)) return [...givenToRun(node, args, args[0] ?? ''), ...printedIn(node)];
  if (prog === 'trap') return args.length > 1 && !args[0].startsWith('-') && args[0] ? [args[0]] : [];
  if (prog === 'su') return args.flatMap((a, i) => (/^(?:-[a-zA-Z]*c|--command)$/.test(a) ? [args[i + 1] ?? ''] : a.startsWith('--command=') ? [a.slice(10)] : []));
  if (prog === 'watch') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += /^(?:-n|--interval)$/.test(args[i]) ? 2 : 1;
    return args.length > i ? [args.slice(i).join(' ')] : [];
  }
  if (prog === 'timeout' || prog === 'gtimeout') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += args[i] === '-s' || args[i] === '-k' || args[i] === '--signal' || args[i] === '--kill-after' ? 2 : 1;
    return args.length > i + 1 ? [joinWords(args.slice(i + 1), node.lexed)] : [];
  }
  if (prog === 'xargs') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += XARGS_VALUE_FLAGS.has(args[i]) ? 2 : 1;
    const run = args.slice(i);
    if (!run.length) run.push('echo');
    // `echo ~ | xargs rm -rf`: the words it reads are its arguments, or stand where -I says
    const group = node.op === '|' && GROUP_ENDS.test(node.among.list[node.at - 1]?.text ?? '');
    const read = [...givenTo(node), ...(group ? prints(earlier(node)) : []), ...bodies];
    const at = args.slice(0, i).findIndex((a) => /^(?:-[IiJ]|--replace(?=$|=))/.test(a));
    // (one line may be one word to it: xargs -0 sh -c)
    if (at < 0) return [joinWords([...run, ...read.flatMap((t) => t.split(/\s+/)).filter(Boolean)]), ...(run.some((w) => SHELLS.has(programName(w))) ? read.flatMap((t) => t.split('\n')).filter(Boolean).slice(0, LINES_READ).map((l) => joinWords([...run, l.replace(/^(["'])(.*)\1$/, '$2')])) : [])];
    const mark = /^(?:-[IiJ]|--replace=)(.+)$/.exec(args[at])?.[1] ?? (/^-[IJ]$/.test(args[at]) ? args[at + 1] : '{}');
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
/** The most commands read in one line; what has more is not run at all (readsWhole) */
const MAX_COMMANDS = 5000;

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
  /** Whose reading of the line it is in */
  way: Dialect;
  among: Among;
  inside: Among[];
}
interface Among extends How {
  list: Node[];
  outer: Node | null;
  as: 'words' | 'run';
}
/** How a text inside others is read */
interface How {
  /** The shells that have to follow it to its end */
  must: Dialect[];
  /** A shell runs it for certain: no text of another program, which may be prose */
  sure: boolean;
  /** It is a text that others print, and may be no script (mayRun) */
  printed?: boolean;
}

/** Lines of a client's script that a shell gets: \\! rm x, .shell rm x */
const SHELL_LINE = /^[ \t]*(?:\\!|\.shell|\.system)[ \t]+(.+)$/gm;

/** The shells that may run a line: zsh on a Mac (tools/shell.ts), bash or zsh on Linux and on another machine (machines/ssh.ts) */
const RUN_BY: Dialect[] = ['zsh', 'bash'];
/** … and a text that a program is given to run: sh is bash or a plain one */
const RUNS_WITH: Record<string, Dialect[]> = { zsh: ['zsh'], bash: ['bash'], ksh: ['bash'], sh: ['bash'], dash: ['sh'], fish: [] };

/** How the shells split a text: one way, but for one that they do not read alike. `ways`: whose readings are asked for, the first in any case */
function readings(text: string, ways: Dialect[], numbered: number): { way: Dialect; read: Reading }[] {
  const out: { way: Dialect; read: Reading; key: string }[] = [];
  let taken = numbered;
  for (const way of ways) {
    const first = out[0]?.read;
    if (first && !(way === 'tab' ? first.commented : way === 'sh' ? text.includes("$'") : first.odd)) continue;
    const read = readCommands(text, way, taken);
    const key = JSON.stringify([read.closed, read.commands.map((c) => [c.op, unmarked(c.cmd), first ?? read.odd ? [substitutions(c.cmd, way).inner, lex(c.cmd, way).words] : []]), read.docs.map((d) => d.body)]);
    if (out.some((o) => o.key === key)) continue;
    out.push({ way, read, key });
    taken += read.docs.length;
  }
  return out;
}

/** readLine for a text that is not asked for again */
export function readNew(line: string): Line {
  /** `sure`: every shell ends it at the same place */
  const taken: (HereDoc & { sure?: boolean })[] = [];
  let unread: Unread | null = null;
  const count: Partial<Record<Dialect, number>> = {};
  const every: Node[] = [];
  /** The commands of a text, `depth` inside others, once for each way it is read */
  const build = (text: string, depth: number, outer: Node | null, as: 'words' | 'run', ways: Dialect[], how: How): Among[] => {
    const { must, sure } = how;
    const all = readings(text, ways, taken.length);
    // (one that has no reading of its own reads it as the first does)
    if (must.some((shell) => !(all.find((r) => r.way === shell) ?? all[0]).read.closed)) unread ??= 'open';
    return all.map(({ way, read }, nth) => {
      const among: Among = { ...how, list: [], outer, as };
      // (a here-document is in the line where the line itself has it)
      taken.push(...(outer || nth || every.length ? read.docs.map((d) => ({ ...d, at: -1 })) : read.docs.map((d) => ({ ...d, sure: all.every((r) => r.read.docs.some((x) => x.at === d.at && x.end === d.end)) }))));
      for (const p of read.commands) {
        count[way] = (count[way] ?? 0) + 1;
        if (count[way]! > MAX_COMMANDS) {
          unread = 'many';
          break;
        }
        const { argv, assigns, lexed, into, spread } = argvOf(p.cmd, way);
        const clean = p.cmd.includes('\ue000') ? (list: string[]) => list.map(unmarked) : (list: string[]) => list;
        const node: Node = {
          way, text: unmarked(p.cmd), op: p.op, argv: clean(argv), prog: programName(argv[0]), into: clean(into), assigns, writes: lexed.writes, kept: false, runsLoaded: false, given: [], ...(spread ? { spread } : {}),
          lexed: { ...lexed, words: clean(lexed.words), raw: clean(lexed.raw) }, order: every.length, at: among.list.length, among, inside: [], inner: sudoInner(argv, lexed),
        };
        among.list.push(node);
        every.push(node);
        if (sure && lexed.spread === null) unread = 'many';
        // (what is inside the commands of a line that no shell follows to its end is not asked for)
        if (unread === 'open') continue;
        if (sure && runsHidden(p.cmd, way)) unread ??= 'hidden';
        const inside = substitutions(p.cmd, way).inner;
        if (EVALUATES.has(node.prog) || p.cmd.includes('((')) {
          const had = new Set(inside.map((x) => x.text));
          for (const w of p.cmd.includes('((') ? [p.cmd] : lexed.words.filter((x) => /\[[^]*[$`]/.test(x))) for (const t of docCommands(w).runs) if (!had.has(t)) inside.push({ text: t, tick: true });
        }
        // (what is in a $(…) was read with the line; the text of a `…` was not)
        for (const { text: t, tick } of depth < MAX_DEPTH ? inside : []) node.inside.push(...build(t, depth + 1, node, 'words', tick && way === 'zsh' ? ['zsh', 'bash', 'tab'] : [way], { ...how, must: tick ? must : [] }));
        const given = nestedCommands(node, lexed.docs.map((n) => taken[n].body));
        if (depth >= MAX_DEPTH && (inside.length || given.some((t) => !node.scripts?.includes(t)))) unread = 'many';
        const by = sure && SHELLS.has(node.prog) ? RUNS_WITH[node.prog] : must;
        for (const t of depth < MAX_DEPTH && unread !== 'many' ? new Set(given) : []) {
          const printed = !!node.scripts?.includes(t);
          node.inside.push(...build(t, depth + 1, node, 'run', [...new Set<Dialect>(['zsh', 'bash', ...by])], printed ? { ...how, must: [], sure: false, printed } : { ...how, must: by }));
        }
      }
      return among;
    });
  };
  const top = build(line.replace(/[\ue000\ue001]/g, '\ufffd'), 0, null, 'run', ['zsh', 'bash', 'tab', 'sh'], { must: RUN_BY, sure: true });

  const users = new Map<Dialect, DocUse>();
  const usesOf = (way: Dialect): DocUse => {
    if (!users.has(way)) users.set(way, new DocUse(every.filter((n) => n.way === way), line));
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
      const use = unread !== 'open' && taken[n].closed ? uses.read(node) : 'commands';
      if (becomes.get(n) !== 'commands') becomes.set(n, use);
    }
  }

  const out: Line = { commands: [], all: [], whole: true, unread: null, docs: [], parts: top.flatMap((a) => a.list) };
  const seen = new Set<number>();
  const add = (among: Among, depth: number, sudo: number, alone: boolean): void => {
    for (const node of among.list) {
      out.all.push(node);
      if (alone) out.commands.push(node);
      for (const inner of node.inside) add(inner, depth + 1, sudo, alone);
      for (const n of node.lexed.docs) {
        if (seen.has(n)) continue;
        seen.add(n);
        const { body, literal } = taken[n];
        const use = becomes.get(n) ?? 'commands';
        const puts = literal ? null : docCommands(body);
        const shell = use === 'commands' ? readerOf(node) : null;
        // (what is put into it runs whatever quotes stand around it, also where the whole is a script)
        const runs = [...(use === 'commands' ? [body] : use === 'code' ? [...body.matchAll(SHELL_LINE)].map((m) => m[1]) : []), ...(use !== 'commands' || /['"\\#]/.test(body) ? (puts?.runs ?? []) : [])];
        if (puts && !puts.closed) unread ??= 'open';
        if (runs.length && depth >= MAX_DEPTH) unread = 'many';
        // (only of a shell is it known that it runs the text as it stands: what others are given may be prose)
        else for (const t of runs) for (const a of build(t, depth + 1, null, 'run', ['zsh', 'bash'], { must: shell && among.sure ? RUNS_WITH[shell] : [], sure: !!shell && among.sure })) add(a, depth + 1, sudo, alone);
      }
      if (node.inner === null) continue;
      if (sudo >= MAX_DEPTH) unread = 'many';
      else for (const a of build(node.inner, 0, node, 'run', [node.way], { must: [], sure: among.sure })) add(a, 0, sudo + 1, false);
    }
  };
  for (const a of top) add(a, 0, 0, true);
  out.docs = [...taken.map((d, n) => ({ at: d.at, end: d.end, sure: !!d.sure, body: d.body, use: becomes.get(n) ?? 'commands', puts: !d.literal && docCommands(d.body).runs.length > 0 })), ...strings.map((body) => ({ at: -1, end: -1, sure: false, body, use: 'code' as const, puts: false }))];
  Object.assign(out, { whole: !unread, unread });
  return out;
}

/** Lines kept as they were read, newest last. What is read is the text alone, so none of it gets old */
const KEPT = 12;

/** `make`, with its last few results kept by the text they are of */
export function kept<T>(make: (text: string) => T): (text: string) => T {
  const last = new Map<string, T>();
  return (text) => {
    const had = last.get(text);
    const value = had ?? make(text);
    last.delete(text);
    last.set(text, value);
    if (last.size > KEPT) last.delete(last.keys().next().value!);
    return value;
  };
}

/** The texts of a line that a program of another language runs, or may load: not read as commands, but looked through */
export const codeOf = (command: string): string[] => readLine(command).docs.filter((d) => d.use === 'code').map((d) => d.body);

const lineOf = kept(readNew);
/** A command line, read (its spaces at both ends left out) */
export const readLine = (command: string): Line => lineOf(trimmed(command));

/**
 * Where a line has the text of its here-documents, and whether that is only stored: in a file, a commit or a message, with
 * nothing in the line that starts it, or a program that may read such a file. One that the shell puts what a command
 * prints into is not, nor one that zsh and bash do not end at the same place.
 */
export function hereTexts(command: string): { at: number; end: number; stored: boolean }[] {
  const { docs, whole } = readLine(command);
  const from = LEAD.exec(command)![0].length;
  return docs.filter((d) => d.at >= 0).map((d) => ({ at: d.at + from, end: d.end + from, stored: whole && d.sure && d.use === 'kept' && !d.puts }));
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
  const { unread } = readLine(command);
  if (unread === 'many') return `Not run: this holds more commands than Silo can check in one call (${MAX_COMMANDS}, ${MAX_DEPTH} inside each other, or ${MOST_WORDS} words out of one {a,b}), so the user's permission rules could not be held to it. Split it into several calls.`;
  if (unread === 'open') return 'Not run: a quote, a bracket or a here-document in this has no end, so nobody can tell what a shell makes of it. Close it, or put a backslash before a lone \' " ` or ( that is only text. Long text goes into a file with write_file first.';
  if (unread === 'hidden') return 'Not run: ${(e)…}, ${…@P} and a wildcard with (e…) or (+…) after it make the shell run a text that is not there to read. Write the commands themselves.';
  if (!tab) return null;
  const line = trimmed(command);
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(line) || line.split('\n').some((l) => l.trim().includes('\t'))) return 'Not run: a terminal tab takes a control character or a tab in the middle of a line for a key, which changes what was typed before it. Leave it out, or use bash.';
  const typed = readCommands(line, 'tab');
  if (!typed.closed) return 'Not run: typed into a terminal tab, a quote or bracket in this has no end. There a # starts no comment, so an apostrophe after one opens a quote. Leave the comment out, or use bash.';
  if (typed.recalls) return 'Not run: in a terminal tab a ! before a word or a quote, and a ^ at the start of a line, put an earlier command into this one. Put the text in single quotes, or use bash.';
  return null;
}

/** Whether every command of a line was read, to its end (unreadReason) */
export const readsWhole = (command: string): boolean => readLine(command).whole;

/** Programs of every simple command in a command line, those inside substitutions and sh -c strings included, deduplicated, in order. */
export const programsOf = (command: string): string[] => [...new Set(readLine(command).commands.map((s) => path.basename(s.argv[0] ?? '')).filter(Boolean))];
