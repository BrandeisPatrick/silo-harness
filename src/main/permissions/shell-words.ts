// The words of one simple command, by the one reader of shell text (shell-commands.ts, shell-quotes.ts): its program and
// arguments, where its output goes, and the commands inside it.

import path from 'node:path';
import { programFile } from '../platform';
import { LIST, ShellReader } from './shell-commands';
import { type Dialect, matchAt } from './shell-quotes';

const BLANK = /[ \t\n]/;

/** Words with their quotes gone (no variable is put in); one whose quote does not end goes on to the end */
export function words(cmd: string): string[] {
  const r = new ShellReader(cmd);
  const out: string[] = [];
  let cur: string | null = null;
  for (const p of r.pieces(0, cmd.length, 'code')) {
    if (p.kind === 'text' && /\s/.test(cmd[p.at])) {
      if (cur !== null) out.push(cur);
      cur = null;
    } else if (cur !== null || !cmd.startsWith('\\\n', p.at)) cur = (cur ?? '') + r.value(p);
  }
  if (cur !== null) out.push(cur);
  return out;
}

/**
 * The command texts inside substitutions: $(…), backticks, <(…), >(…) and zsh's =(…). `found` is also true for
 * ${…@P}, ${!…} and zsh's ${(e)…}-style flags, which expand to code or to other variables. $((…)) arithmetic and
 * plain $VAR / ${VAR} are not substitutions here. Text in single quotes is literal. `s`: one simple command.
 */
export function substitutions(s: string, dialect?: Dialect): { inner: { text: string; tick: boolean }[]; found: boolean } {
  const inner: { text: string; tick: boolean }[] = [];
  let found = false;
  if (!/[`$(]/.test(s)) return { inner, found };
  const r = new ShellReader(s, dialect);
  r.walk((p, place) => {
    if (p.kind === 'param' && /^[!(]|@P/.test(s.slice(p.from, p.to))) found = true;
    if (p.kind !== 'command' && p.kind !== 'process' && p.kind !== 'tick') return true;
    const tick = p.kind === 'tick';
    inner.push({ text: tick ? r.tickText(p, place !== 'code' && place !== 'brace') : s.slice(p.from, p.to), tick });
    found = true;
    return false;
  });
  return { inner, found };
}

/**
 * The commands the shell runs in the text of a here-document before it is given on: $(…) and `…`, whatever quotes stand
 * around them. `closed`: each of them has its end.
 */
export function docCommands(body: string): { runs: string[]; closed: boolean } {
  const runs: string[] = [];
  let closed = true;
  const r = new ShellReader(body);
  if (/[`$]/.test(body)) {
    r.walk((p) => {
      closed &&= p.closed;
      if (p.kind !== 'command' && p.kind !== 'tick') return true;
      runs.push(p.kind === 'tick' ? r.tickText(p, false) : body.slice(p.from, p.to));
      return false;
    }, 'body');
  }
  return { runs, closed };
}

/** A text of the same length in which only what stands outside quotes, escapes and expansions is left; \0 for the rest */
export function bare(text: string, dialect?: Dialect): string {
  if (!/["'`$\\<>=]/.test(text)) return text;
  return new ShellReader(text, dialect).pieces(0, text.length, 'code').map((p) => (p.kind === 'text' ? text.slice(p.at, p.end) : '\0'.repeat(p.end - p.at))).join('');
}

/** ${(e)x} and ${x@P}: what the variable holds is run. The other flags may have an e only between their delimiters: ${(j:e:)x} */
const RUNS_VALUE = /^\((?:[gIjlrsZ_]([^\w\s]).*?\1|[^)e])*e|^[A-Za-z_]\w*(?:\[[^\]]*\])?@P$/;
/** *(e:'cmd':) and *(+cmd): zsh runs that for each file it finds */
const RUNS_FOR_EACH = /\((?:#q)?[^()|]*(?:e[^\w|()]|\+[\w\0])[^()]*\)/;

/** True when a command makes the shell run a text that is not there to read */
export function runsHidden(cmd: string, dialect: Dialect): boolean {
  if (!/[$(]/.test(cmd)) return false;
  let hidden = false;
  if (cmd.includes('${(') || cmd.includes('@P')) {
    new ShellReader(cmd, dialect).walk((p) => {
      hidden ||= p.kind === 'param' && RUNS_VALUE.test(cmd.slice(p.from, p.to));
      return true;
    });
  }
  if (hidden || dialect === 'bash' || dialect === 'sh' || !cmd.includes('(') || !/[e+]/.test(cmd)) return hidden;
  const { raw } = lex(cmd, dialect);
  return raw.some((w, i) => i > 0 && raw[0] !== '[[' && !ASSIGNMENT.test(w) && RUNS_FOR_EACH.test(bare(w, dialect)));
}

/** A variable that the shell puts in, wherever in a text: not in single quotes, not after a backslash. `word`: what stands in for an empty one, or is added or set (`op`) */
export interface Variable {
  name: string;
  start: number;
  end: number;
  quoted: boolean;
  op?: string;
  word?: string;
}

export function variablesIn(text: string): Variable[] {
  const out: Variable[] = [];
  if (!text.includes('$')) return out;
  new ShellReader(text).walk((p, place) => {
    if (p.kind !== 'name' && p.kind !== 'param') return true;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)(\[[^\]]*\])?(:?[-=+])?([^]*)$/.exec(text.slice(p.from, p.to));
    // (${S%x}, ${S/a/b} and the like: what comes out is not worked out)
    if (!m || (!m[3] && m[4])) return true;
    out.push({ name: m[1], start: p.at, end: p.end, quoted: place !== 'code' && place !== 'brace', ...(m[3] ? { op: m[3], word: m[4] } : {}) });
    return false;
  });
  return out;
}

/** The most words that one with a{b,c} in it is written out to */
export const MOST_WORDS = 256;

/** A word as it is written, once for each way its braces make: a{b,c} is ab ac. Null when there are too many */
function writtenOut(raw: string, dialect: Dialect): string[] | null {
  const out: string[] = [];
  const left = [raw];
  for (let step = 0; left.length; step++) {
    if (step > 2 * MOST_WORDS || out.length > MOST_WORDS) return null;
    const text = left.shift()!;
    const list = firstList(bare(text, dialect));
    if (!list) out.push(text);
    else left.unshift(...list.slice(1).map((to, k) => text.slice(0, list[0]) + text.slice(list[k] + 1, to) + text.slice(list[list.length - 1] + 1)));
  }
  return out;
}

/** The places of the {, each comma and the } of the first list that has none inside it */
function firstList(open: string): number[] | null {
  const starts: number[][] = [];
  for (let i = 0; i < open.length; i++) {
    if (open[i] === '{') starts.push([i]);
    else if (open[i] === ',') starts[starts.length - 1]?.push(i);
    else if (open[i] === '}') {
      const s = starts.pop();
      if (s && s.length > 1) return [...s, i];
    }
  }
  return null;
}

/** A simple command lexed: its words (quotes removed, redirections left out) and what it redirects into and from. */
export interface Lexed {
  words: string[];
  /** Each of the words as it is written, quotes and all */
  raw: string[];
  /** The words with each a{b,c} written out, when there is one; null when that makes too many */
  spread?: string[] | null;
  /** Files written by > >> >| &> &>> >&file <> */
  writes: string[];
  /** Files read by < and <> */
  reads: string[];
  /** What it is given to read as text: <<< "x" */
  strings: string[];
  /** The here-documents it opens, by the number they were given */
  docs: number[];
}

const DOC_MARK = /\ue000(\d+)\ue001/g;
/** … and the << before it, with the number of what it goes to: cat 3<<EOF */
const DOC = /(?:(?<=^|[\s({])\d+|\{[A-Za-z_]\w*\})?<<-?(?:[ \t]|\\\n)*\ue000\d+\ue001/g;
/** A command as it is written, without its here-documents: a << left alone would take the next word for a name */
export const unmarked = (text: string): string => (text.includes('\ue000') ? text.replace(DOC, '') : text);

/**
 * What zsh makes of =ls, wherever a word may stand: the file that `ls` starts, so that `echo x >=ls` writes over it. A
 * name that only the shell can tell, or that nothing here has, still is a program's somewhere outside the folder. Not
 * for =, ==x, =~ and =./x, which stay as they are; nor is x==ls such a word, unless the line sets x to it.
 */
function programNamed(word: string, found: Map<string, string>): string {
  const name = word.slice(1);
  const told = !/[$`]/.test(name);
  if (!name || /^[=~]/.test(name) || (told && /[^/].*\/|^\.+$/.test(name) && name[0] !== '/')) return word;
  if (name[0] === '/') return name;
  if (!found.has(name)) found.set(name, (told ? programFile(name, '/', process.env.PATH) : undefined) ?? `/usr/bin/${name}`);
  return found.get(name)!;
}

const REDIRECTION = /(?:(?:\d+|\{[A-Za-z_]\w*\})(?:\\\n)*)?(?:&>>?[|!]?|<<<|<<-?|<>|<&|<|>>?&?[|!]?)/y;
/** The brackets of groups before one that has a number: (2>&1 rm x) */
const GROUPS = /!?[({](?:[({]|\\\n)*(?=(?:\d+|\{[A-Za-z_]\w*\})(?:\\\n)*[<>])/y;

export function lex(cmd: string, dialect: Dialect = 'zsh'): Lexed {
  const out: Lexed = { words: [], raw: [], writes: [], reads: [], strings: [], docs: [] };
  const r = new ShellReader(cmd, dialect);
  const n = cmd.length;
  let i = 0;
  /** How many characters at the end of the last word end a group around it */
  let ends = 0;
  // One shell word from i: quotes removed, $(…) <(…) >(…) and x=(…) kept whole
  const word = (): string => {
    let cur = '';
    let named = false;
    let open = 0;
    let shut = 0;
    let braces = 0;
    let list = 0;
    while (i < n) {
      const c = cmd[i];
      if (!list && (BLANK.test(c) || '|;&'.includes(c) || ((c === '<' || c === '>') && cmd[i + 1] !== '('))) break;
      // (x[a b]=1 is one word to bash)
      const end = c === '[' && !r.zsh && /^[A-Za-z_]\w*$/.test(cur) && out.words.every((w) => ASSIGNMENT.test(w)) ? r.subscript(i) : 0;
      if (end > 0) {
        cur += cmd.slice(i, end);
        i = end;
        continue;
      }
      const p = r.piece(i, 'code');
      i = p.end;
      if (p.kind === 'text') {
        // ((=rm x): the brackets of groups are before the word)
        if (c === '=' && /^[({]*$/.test(cur)) named = r.zsh;
        if (c === '(') {
          // (a blank in x=(a b), and in the middle of a word of zsh, ends no word)
          if (list || (!open && (LIST.test(cur) || (r.zsh && /[^({]/.test(cur))))) list++;
          open++;
        } else if (c === ')') {
          if (open) open--;
          else shut++;
          if (list) list--;
        } else if (c === '{' || c === '}') braces += c === '{' ? 1 : -1;
      }
      cur += r.value(p);
    }
    // The ) or } that ends a group is none of the word: (cd x; rm y), {rm y}
    const { length } = cur;
    while (shut-- > 0 && cur.endsWith(')')) cur = cur.slice(0, -1);
    while (r.zsh && braces++ < 0 && cur.length > 1 && cur.endsWith('}')) cur = cur.slice(0, -1);
    ends = length - cur.length;
    const at = named ? cur.indexOf('=') : 0;
    return named ? cur.slice(0, at) + programNamed(cur.slice(at), found) : cur;
  };
  const skipSpace = () => {
    while (i < n && (BLANK.test(cmd[i]) || cmd.startsWith('\\\n', i))) i += cmd[i] === '\\' ? 2 : 1;
  };
  const spread: string[] = [];
  const found = new Map<string, string>();
  while (i < n) {
    skipSpace();
    if (i >= n) break;
    if (out.words.every((w) => LEADERS.has(w))) i += matchAt(GROUPS, cmd, i).length;
    const found = matchAt(REDIRECTION, cmd, i);
    const m = r.zsh && found.includes('\\\n') ? '' : found;
    let op = m.replace(/^(?:\d+|\{\w+\})(?:\\\n)*/, '');
    if (op && !((op === '<' || op === '>') && cmd[i + m.length] === '(')) {
      i += m.length;
      // >>(cmd): to zsh a > into a >(cmd)
      if (op === '>>' && cmd[i] === '(' && r.zsh) {
        op = '>';
        i--;
      }
      skipSpace();
      const target = word();
      if (op === '<<<') out.strings.push(target);
      if (op === '<<' || op === '<<-') for (const [, number] of target.matchAll(DOC_MARK)) out.docs.push(Number(number));
      if (op.startsWith('<<') || op === '<&') continue;
      if (op === '<' || op === '<>') out.reads.push(target);
      if (op !== '<' && !(/^>>?&/.test(op) && /^(\d+-?|-|p)$/.test(target))) out.writes.push(target);
      continue;
    }
    const start = i;
    const sum = cmd.startsWith('((', i) && dialect !== 'sh' ? r.sumAt(i, i + 1) : null;
    if (sum) i = sum.end;
    const w = sum ? cmd.slice(start, i) : word();
    if (i === start) {
      i++; // a stray | ; & the splitter left
      continue;
    }
    // (the ) that ends a subshell, on its own)
    if (!w && /^\)+$/.test(cmd.slice(start, i))) continue;
    const raw = cmd.slice(start, sum ? i : i - ends);
    out.words.push(w);
    out.raw.push(raw);
    const list = !sum && raw.includes('{') && raw.includes(',') && raw.includes('}') && !ASSIGNMENT.test(w) ? writtenOut(raw, dialect) : [];
    if (!list) out.spread = null;
    else if (list.length > 1 && out.spread !== null) out.spread = spread;
    spread.push(...(list && list.length > 1 ? list.map((x) => lex(x, dialect).words[0] ?? '') : [w]));
  }
  return out;
}

/** On a Mac the disk takes a name in any case: RM is rm */
const ANY_CASE = process.platform === 'darwin';
/** The name a program goes by: without its folder, and on a Mac in small letters */
export function programName(word: string | undefined): string {
  const name = path.basename(word ?? '');
  return ANY_CASE ? name.toLowerCase() : name;
}

/** Programs that start the one their words go on to name, each with its options that take a value */
const WRAPPER_VALUES: Record<string, string[]> = {
  env: ['-u', '-P', '-a', '--unset', '--argv0'], nice: ['-n', '--adjustment'], caffeinate: ['-t', '-w'], time: ['-o', '-f'], exec: ['-a'],
  stdbuf: ['-i', '-o', '-e', '--input', '--output', '--error'], ionice: ['-c', '-n', '--class', '--classdata'], arch: ['-arch', '-e', '-d'], xcrun: ['--sdk', '-sdk', '--toolchain', '-toolchain'],
  nohup: [], command: [], builtin: [], setsid: [], unbuffer: [], noglob: [], nocorrect: [], '-': [],
};
export const WRAPPERS = new Set(Object.keys(WRAPPER_VALUES));
/** Words that start a command without being its program */
export const LEADERS = new Set(['!', '{', '(', 'do', 'then', 'else', 'elif', 'if', 'while', 'until', 'coproc']);
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/;

/** env's options that say where its program runs (-C dir) and that hold its words in one (-S "cat a.txt"): the option and its value, in one word or two */
const ENV_OPTION = /^(?:-[iv0]*([CS])|--(chdir|split-string)(?==|$))=?([\s\S]*)$/;

/**
 * A simple command's program and arguments: leading keywords, env assignments and wrappers (env, nohup, time …) skipped.
 * `into`: the folders env moves to first, one after another. `spread`: the same with each a{b,c} written out, when it has one.
 */
export function argvOf(simple: string, dialect?: Dialect): { argv: string[]; assigns: boolean; lexed: Lexed; into: string[]; spread?: string[] } {
  const lexed = lex(simple, dialect);
  const own = programIn(lexed.words);
  if (!lexed.spread) return { ...own, lexed };
  const spread = programIn(lexed.spread);
  // ({git,push}: the program itself is one of them)
  return { ...(spread.argv[0] === own.argv[0] ? own : spread), lexed, spread: spread.argv };
}

/** A word without the brackets of groups it starts, nor those that end them there: (ls), ({ cmd */
function ungrouped(word: string): string {
  const [lead] = /^[({]+/.exec(word)!;
  let out = word.slice(lead.length);
  const more = (a: string, b: string): boolean => out.endsWith(b) && out.split(b).length > out.split(a).length;
  for (let i = 0; i < lead.length && (more('(', ')') || more('{', '}')); i++) out = out.slice(0, -1);
  return out;
}

function programIn(words_: string[]): { argv: string[]; assigns: boolean; into: string[] } {
  const w = words_.slice();
  let i = 0;
  let assigns = false;
  const into: string[] = [];
  while (i < w.length) {
    // A subshell or a group: (cd x, ({ cmd
    if (/^[({]./.test(w[i]) && !/^\(\([^]*\)\)$/.test(w[i]) && !/^\{[^{}]*,/.test(w[i])) w[i] = ungrouped(w[i]);
    if (!w[i] || LEADERS.has(w[i])) {
      i++;
      continue;
    }
    if (ASSIGNMENT.test(w[i])) {
      assigns = true;
      i++;
      continue;
    }
    const valued = Object.hasOwn(WRAPPER_VALUES, w[i]) ? WRAPPER_VALUES[w[i]] : null;
    if (!valued) break;
    let j = i + 1;
    while (j < w.length && (w[j].startsWith('-') || (w[i] === 'env' && ASSIGNMENT.test(w[j])))) {
      if (ASSIGNMENT.test(w[j])) assigns = true;
      const given = w[i] === 'env' ? ENV_OPTION.exec(w[j]) : null;
      if (given) {
        const value = given[3] || (w[j + 1] ?? '');
        w.splice(j, given[3] ? 1 : 2, ...(given[1] === 'S' || given[2] === 'split-string' ? words(value) : []));
        if (given[1] === 'C' || given[2] === 'chdir') into.push(value);
        continue;
      }
      j += valued.includes(w[j]) ? 2 : 1;
    }
    if (j >= w.length) break; // `env` or `time` alone is the program
    i = j;
  }
  return { argv: w.slice(i), assigns, into };
}

/** A simple command as it is written, without the brackets of the groups around it and the variables set before it: (X=1 cd x; rm y) */
export function writtenAlone(simple: string): string {
  let text = simple.startsWith('((') ? simple : simple.replace(/^(?:[({]\s*(?![^\s{}]*,))*/, '');
  for (let open = bare(text); /[)}]\s*$/.test(open); open = open.slice(0, text.length)) {
    const [a, b] = open.trimEnd().endsWith(')') ? ['(', ')'] : ['{', '}'];
    if (open.split(a).length >= open.split(b).length) break;
    text = text.trimEnd().slice(0, -1).trimEnd();
  }
  while (ASSIGNMENT.test(text)) {
    const [first] = lex(text).raw;
    text = text.slice(first.length).trimStart();
  }
  return text;
}

/** The program and arguments of a simple command (see argvOf), quotes removed and redirections left out. */
export function commandArgv(simple: string): string[] {
  return argvOf(simple).argv;
}

/** Redirection targets that write nothing */
export const NULL_DEVICES = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);
