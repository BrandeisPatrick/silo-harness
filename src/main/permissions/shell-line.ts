// A command line read once: its commands, those inside others too, without the text of its here-documents but for what
// of that is run (here-docs.ts, doc-use.ts). The rules, the guard and the audit log all ask here, and several of them for
// each call, so the last few lines are kept as they were read.

import path from 'node:path';
import { DocUse, PASS_ON, type Placed, PRINT, type Use } from './doc-use';
import { docCommands, type HereDoc, takeDocs } from './here-docs';
import { argvOf, ASSIGNMENT, type Lexed, splitParts, substitutions, unmarked } from './shell-words';

/** One command of a line */
export interface Simple {
  text: string;
  /** Its program and arguments, see argvOf; '' for a line that only sets variables */
  argv: string[];
  prog: string;
  /** The folders `env -C` moves to for it, one after another */
  into: string[];
  assigns: boolean;
  lexed: Lexed;
  /** What it prints is only shown or filed away: nothing in the line runs it, or takes it for a name */
  kept: boolean;
  /** The texts it is given to read (<<< "x") that are more than words: a list of files, a program */
  given: string[];
}

export interface Line {
  /** Every command the line runs as far as its text shows: see allSimpleCommands */
  commands: Simple[];
  /** … and after each sudo or doas what it runs */
  all: Simple[];
  /** Whether that is every one */
  whole: boolean;
  /** Its here-documents, with what becomes of them and where they are in it (not those inside a quoted text); `puts`: the shell puts what a command prints into it */
  docs: { at: number; end: number; use: Use; body: string; puts: boolean }[];
  /** The commands of the line itself, not those inside others, and the operator before each */
  parts: (Simple & { op: string })[];
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
/** xargs options that take a value as the next word */
const XARGS_VALUE_FLAGS = new Set(['-I', '-J', '-L', '-n', '-P', '-s', '-E', '-d', '-a', '-R', '-S', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--max-lines', '--replace']);

/** A word list back into a command line */
function joinWords(w: string[]): string {
  return w.map((x) => (/^[\w@%+=:,./~-]+$/.test(x) ? x : `'${x.replace(/'/g, `'\\''`)}'`)).join(' ');
}

/** What echo or printf prints, as far as its words show */
export function printedText(argv: string[]): string {
  let words = argv.slice(1);
  while (/^-[a-zA-Z]+$/.test(words[0] ?? '')) words = words.slice(1);
  let out = '';
  if (path.basename(argv[0] ?? '') === 'printf' && /%[^%]/.test(words[0] ?? '')) {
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
  if (PRINT.has(before.prog)) return [printedText(before.argv)];
  return PASS_ON.has(before.prog) ? givenTo(before) : [];
}

/** True for a shell that is given no script to run: it runs what it reads */
function readsScript(args: string[]): boolean {
  let i = 0;
  while (/^[-+]./.test(args[i] ?? '')) i += /^[-+][a-zA-Z]*[oO]$/.test(args[i]) ? 2 : 1;
  return i >= args.length || args.slice(0, i).some((a) => /^-[a-zA-Z]*s/.test(a)) || ['-', '/dev/stdin'].includes(args[i]);
}

/** The most commands xargs is taken to run with -I, one for each line it reads */
const LINES_READ = 50;

/** The commands a simple command runs from its arguments: sh -c and eval strings, what a shell reads, xargs and find -exec programs, timeout's command. */
function nestedCommands(node: Node, bodies: string[]): string[] {
  const { argv } = node;
  const prog = path.basename(argv[0] ?? '');
  const args = argv.slice(1);
  if (SHELLS.has(prog)) {
    const c = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    if (c >= 0) {
      const script = args.slice(c + 1).find((a) => !a.startsWith('-'));
      return script !== undefined ? [script] : [];
    }
    return readsScript(args) ? givenTo(node) : [];
  }
  if (prog === 'eval') return [args.join(' ')];
  if (prog === 'timeout' || prog === 'gtimeout') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += args[i] === '-s' || args[i] === '-k' || args[i] === '--signal' || args[i] === '--kill-after' ? 2 : 1;
    return args.length > i + 1 ? [joinWords(args.slice(i + 1))] : [];
  }
  if (prog === 'xargs') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += XARGS_VALUE_FLAGS.has(args[i]) ? 2 : 1;
    const run = args.slice(i);
    if (!run.length) run.push('echo');
    // `echo ~ | xargs rm -rf`: the words it reads are its arguments, or stand where -I says
    const read = [...givenTo(node), ...bodies];
    const at = args.slice(0, i).findIndex((a) => /^(?:-[IiJ]|--replace(?=$|=))/.test(a));
    if (at < 0) return [joinWords([...run, ...read.flatMap((t) => t.split(/\s+/)).filter(Boolean)])];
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
  return [];
}

export const MAX_DEPTH = 4;
/** The most commands read in one line; what has more is not run at all (readsWhole) */
const MAX_COMMANDS = 5000;

/** sudo's options that take a value (the rest of the cluster or the next word); doas has -u and -C */
const SUDO_VALUE_SHORT = 'ugpCDrtTUhR';
const SUDO_VALUE_LONG = new Set(['--user', '--group', '--prompt', '--close-from', '--chdir', '--role', '--type', '--command-timeout', '--other-user', '--host', '--chroot']);

/** The command sudo or doas runs, its options and VAR=value words skipped; null when it is not one or runs none (sudo -s, sudo -e). */
export function sudoInner(argv: string[]): string | null {
  const prog = path.basename(argv[0] ?? '');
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
  return rest.length ? joinWords(rest) : null;
}

interface Node extends Simple, Placed {
  marked: string;
  among: Among;
  inside: Among[];
}
interface Among {
  list: Node[];
  outer: Node | null;
  as: 'words' | 'run';
}

/** Lines of a client's script that a shell gets: \\! rm x, .shell rm x */
const SHELL_LINE = /^[ \t]*(?:\\!|\.shell|\.system)[ \t]+(.+)$/gm;

/** readLine for a text that is not asked for again */
export function readNew(line: string): Line {
  const taken: HereDoc[] = [];
  let sure = true;
  let whole = true;
  let count = 0;
  const every: Node[] = [];
  /** The commands of a text, `depth` inside others */
  const build = (text: string, depth: number, outer: Node | null, as: 'words' | 'run'): Among => {
    const among: Among = { list: [], outer, as };
    const from = taken.length;
    const without = takeDocs(text, taken);
    if (!without.sure) sure = false;
    if (count) for (const d of taken.slice(from)) d.at = -1;
    for (const p of splitParts(without.text)) {
      if (count >= MAX_COMMANDS) {
        whole = false;
        break;
      }
      count++;
      const { argv, assigns, lexed, into } = argvOf(p.cmd);
      const clean = p.cmd.includes('\ue000') ? (list: string[]) => list.map(unmarked) : (list: string[]) => list;
      const node: Node = {
        marked: p.cmd, text: unmarked(p.cmd), op: p.op, argv: clean(argv), prog: path.basename(argv[0] ?? ''), into: clean(into), assigns, writes: lexed.writes, kept: false, given: [],
        lexed: { ...lexed, words: clean(lexed.words), raw: clean(lexed.raw) }, order: every.length, at: among.list.length, among, inside: [], inner: sudoInner(argv),
      };
      among.list.push(node);
      every.push(node);
      const nested = [...substitutions(p.cmd).inner.map((t) => [t, 'words'] as const), ...nestedCommands(node, lexed.docs.map((n) => taken[n].body)).map((t) => [t, 'run'] as const)];
      if (nested.length && depth >= MAX_DEPTH) whole = false;
      else for (const [t, how] of nested) node.inside.push(build(t, depth + 1, node, how));
    }
    return among;
  };
  const top = build(line.replace(/[\ue000\ue001]/g, '\ufffd'), 0, null, 'run');

  const uses = new DocUse(every, line);
  const becomes = new Map<number, Use>();
  const strings: string[] = [];
  for (const node of every) {
    // (printf -v and print -z put it elsewhere)
    if (PRINT.has(node.prog)) node.kept = !(node.prog !== 'echo' && /^-\w*[vzsSu]/.test(node.argv[1] ?? '')) && uses.printed(node) === 'kept';
    if (node.lexed.strings.length) {
      const use = uses.read(node);
      if (use !== 'kept') node.given = node.lexed.strings;
      if (use === 'code') strings.push(...node.lexed.strings);
    }
    for (const n of node.lexed.docs) {
      const use = sure && taken[n].closed ? uses.read(node) : 'commands';
      if (becomes.get(n) !== 'commands') becomes.set(n, use);
    }
  }

  const out: Line = { commands: [], all: [], whole: true, docs: [], parts: top.list };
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
        const runs = use === 'commands' ? [body] : [...(use === 'code' ? [...body.matchAll(SHELL_LINE)].map((m) => m[1]) : []), ...(literal ? [] : docCommands(body))];
        if (runs.length && depth >= MAX_DEPTH) whole = false;
        else for (const t of runs) add(build(t, depth + 1, null, 'run'), depth + 1, sudo, alone);
      }
      if (node.inner === null) continue;
      if (sudo >= MAX_DEPTH) whole = false;
      else add(build(node.inner, 0, null, 'run'), 0, sudo + 1, false);
    }
  };
  add(top, 0, 0, true);
  out.docs = [...taken.map((d, n) => ({ at: d.at, end: d.end, body: d.body, use: becomes.get(n) ?? 'commands', puts: !d.literal && docCommands(d.body).length > 0 })), ...strings.map((body) => ({ at: -1, end: -1, body, use: 'code' as const, puts: false }))];
  out.whole = whole;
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
export const readLine = (command: string): Line => lineOf(command.trim());

/**
 * Where a line has the text of its here-documents, and whether that is only stored: in a file, a commit or a message, with
 * nothing in the line that starts it, or a program that may read such a file. One that the shell puts what a command
 * prints into is not.
 */
export function hereTexts(command: string): { at: number; end: number; stored: boolean }[] {
  const { docs, whole } = readLine(command);
  const from = command.length - command.trimStart().length;
  return docs.filter((d) => d.at >= 0).map((d) => ({ at: d.at + from, end: d.end + from, stored: whole && d.use === 'kept' && !d.puts }));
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
 * Whether every command of a line was read: not when there are too many of them, or some too deep inside others. The
 * rules and the guard see only what was read, so such a line is not run in any mode (agent/tool-run.ts).
 */
export const readsWhole = (command: string): boolean => readLine(command).whole;

/** Programs of every simple command in a command line, those inside substitutions and sh -c strings included, deduplicated, in order. */
export const programsOf = (command: string): string[] => [...new Set(readLine(command).commands.map((s) => s.prog).filter(Boolean))];

/** What the model reads instead */
export const NOT_READ_WHOLE = `Not run: this holds more commands than Silo can check in one call (${MAX_COMMANDS}, or ${MAX_DEPTH} inside each other), so the user's permission rules could not be held to it. Split it into several calls.`;
