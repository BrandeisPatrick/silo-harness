// The words of one simple command, by the one reader of shell text (shell-commands.ts, shell-quotes.ts): its program and
// arguments, where its output goes, and the commands inside it.

import path from 'node:path';
import { programFile } from '../platform';
import { lookedUp } from './disk';
import { LIST, NUMBERS, ShellReader } from './shell-commands';
import { type Dialect, matchAt, spend } from './shell-quotes';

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
    } else if (cur !== null || !cmd.startsWith('\\\n', p.at)) cur = (cur ?? '') + r.said(p);
  }
  if (cur !== null) out.push(cur);
  return out;
}

/**
 * The command texts inside substitutions: $(…), backticks, <(…), >(…) and zsh's =(…). `found` is also true for
 * ${…@P}, ${!…} and zsh's ${(e)…}-style flags, which expand to code or to other variables. $((…)) arithmetic and
 * plain $VAR / ${VAR} are not substitutions here. Text in single quotes is literal. `s`: one simple command. `reads`: a
 * >(…), which is given what the command prints.
 */
export function substitutions(s: string, dialect?: Dialect): { inner: { text: string; tick: boolean; reads: boolean }[]; found: boolean } {
  const inner: { text: string; tick: boolean; reads: boolean }[] = [];
  let found = false;
  if (!/[`$(]/.test(s)) return { inner, found };
  const r = new ShellReader(s, dialect);
  r.walk((p, place) => {
    if (p.kind === 'param' && /^[!(]|@P/.test(s.slice(p.from, p.to))) found = true;
    if (p.kind !== 'command' && p.kind !== 'process' && p.kind !== 'tick') return true;
    const tick = p.kind === 'tick';
    inner.push({ text: tick ? r.tickText(p, place !== 'code' && place !== 'brace') : s.slice(p.from, p.to), tick, reads: p.kind === 'process' && s[p.at] === '>' });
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

/**
 * What the shell looks at twice in a command, quotes and all: arithmetic, and what is between the brackets of x['…']=1
 * and ${x['…']}. A $(…) in single quotes is run there (docCommands).
 */
export function readTwice(cmd: string, dialect: Dialect): string[] {
  const out: string[] = [];
  if (!/\(\(|\$\[|\$\{/.test(cmd)) return out;
  new ShellReader(cmd, dialect).walk((p) => {
    const text = cmd.slice(p.from, p.to);
    if (p.kind === 'sum') out.push(text);
    else if (p.kind === 'param' && /^(?:\([^)]*\))?[#!^=~+]*\w+\[/.test(text)) out.push(text.slice(text.indexOf('[')));
    return p.kind !== 'command' && p.kind !== 'process' && p.kind !== 'tick';
  });
  return out;
}

/** A text of the same length in which only what stands outside quotes, escapes and expansions is left; \0 for the rest */
export function bare(text: string, dialect?: Dialect): string {
  if (!/["'`$\\<>=]/.test(text)) return text;
  return new ShellReader(text, dialect).pieces(0, text.length, 'code').map((p) => (p.kind === 'text' ? text.slice(p.at, p.end) : '\0'.repeat(p.end - p.at))).join('');
}

/** What ends the argument of a flag that starts with one of these; any other sign ends its own */
const ENDS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };
/** The place after an argument of a flag that starts at `i`: (j:, :) after its second colon. -1 when it has no end */
function argumentEnd(s: string, i: number): number {
  const end = i < s.length ? s.indexOf(ENDS[s[i]] ?? s[i], i + 1) : -1;
  return end < 0 ? -1 : end + 1;
}

/** ${(e)x}: zsh runs what the variable holds. An e in an argument of another flag is none: ${(j:e:)x} */
function flagsRun(param: string): boolean {
  if (param[0] !== '(') return false;
  for (let i = 1; i < param.length && param[i] !== ')'; ) {
    const c = param[i++];
    if (c === 'e') return true;
    if (!'gIjlrsZ_'.includes(c)) continue;
    const from = i;
    for (let left = c === 'l' || c === 'r' ? 3 : 1; left && param[i] === param[from]; left--) {
      i = argumentEnd(param, i);
      if (i < 0) return false;
    }
    // (what a quote or a backslash makes of the end of one is not followed)
    if (/[\\'"$`]/.test(param.slice(from, i))) return param.includes('e', i);
  }
  return false;
}

/** Qualifiers of a file pattern that take a number or nothing more: *(.), *(Lk+10), *(om[1,3]) */
const QUALIFIER = /[-^,.\/F@=p*rwxAIERWXsStTMUGNDn]|%[bc]?|d\d+|l[-+]?\d+|L[kKmMgGtTpP]?[-+]?\d+|[amc][Mwhmsd]?[-+]?\d+|[ugY]\d+|f[-+=]?[0-7?]+|[oO][nNLlamcd]|\[[^[\]]*\]/y;

/** True for the qualifiers of a file pattern that run something for each file: (e:'cmd':), (+cmd), (oe:'cmd':). (home-page) are none. `cut`: `q` is only their start */
function qualifiersRun(q: string, cut = false): boolean {
  for (let i = q.startsWith('#q') ? 2 : 0; i < q.length; ) {
    const c = q[i];
    const sorts = (c === 'o' || c === 'O') && (q[i + 1] === 'e' || q[i + 1] === '+') ? 1 : 0;
    if (q[i + sorts] === '+') return /[\w\0]/.test(q[i + sorts + 1] ?? '');
    if (q[i + sorts] === 'e') return q[i + sorts + 1] === '\0' || (cut && /[^\w\s]/.test(q[i + sorts + 1] ?? '')) || argumentEnd(q, i + sorts + 1) > 0;
    const plain = matchAt(QUALIFIER, q, i).length;
    if (plain) i += plain;
    else {
      // (u:name:, f:spec:, P:words:; anything else is no qualifier, and an error)
      const end = 'ugfP'.includes(c) ? argumentEnd(q, i + 1) : -1;
      if (end < 0) return false;
      i = end;
    }
  }
  return false;
}

/** … in a command: at the end of a word, or (#q…) anywhere */
function patternsRun(cmd: string, dialect: Dialect): boolean {
  const open = bare(cmd, dialect);
  const only = /^[\s({!]*(?:case|\[\[)\s/.test(open);
  // (x=(+a b) is a list, before the program and after typeset)
  let setting = true;
  let list = false;
  let at = -1;
  let word = open.search(/[^\s({!]/);
  if (word < 0) return false;
  for (let i = word; i < open.length; i++) {
    if (/\s/.test(open[i])) {
      if (setting && !list && i > word) setting = ASSIGNMENT.test(open.slice(word, i)) || SETTERS.has(open.slice(word, i));
      word = i + 1;
    }
    if (open[i] === '(' && setting && !list && open[i - 1] === '=' && LIST.test(open.slice(word, i))) list = true;
    else if (open[i] === '(') at = i;
    else if (open[i] === '|') at = -1;
    else if (open[i] === ')') {
      const q = at < 0 ? '' : open.slice(at + 1, i);
      if (q && (q.startsWith('#q') || (!only && /[\s;|&<>)]|^$/.test(open[i + 1] ?? ''))) && qualifiersRun(q)) return true;
      if (at < 0) list = false;
      at = -1;
    }
  }
  // (a line's end in the brackets of a(e:'cmd'⏎:) ends no word, though it ended the command here)
  return !only && at > word && qualifiersRun(open.slice(at + 1), true);
}

/** The shells' own lists of what a name runs: after functions[ls]='rm x', hash ls=/bin/rm or NULLCMD=rm another command is not what it says */
const TABLE = '(?:(?:dis_)?(?:functions|[gs]?aliases|commands)|BASH_ALIASES|BASH_CMDS)';
const TABLES = new RegExp(`${TABLE}|NULLCMD|hash|\\$\\{\\([^)P$]*P`);
const A_TABLE = new RegExp(`^${TABLE}$`);
const SETS_TABLE = new RegExp(`^(?:${TABLE}(?:\\[|\\+?=\\()|(?:READ)?NULLCMD\\+?=)|^[A-Za-z_]\\w*=${TABLE}\\[`);
const PUTS_IN_TABLE = new RegExp(`^(?:\\([^)]*\\))?${TABLE}\\[[^\\]]*\\]:{0,2}=|^\\([^)P]*P[^)]*\\)\\w+(?:\\[[^\\]]*\\])?:{0,2}=`);
/** Commands that set the variables they are given by name */
const SETTERS = new Set(['typeset', 'declare', 'local', 'export', 'readonly', 'integer', 'float', 'read', 'printf', 'print', 'set', 'getopts', 'mapfile', 'readarray', 'vared']);
function renames(cmd: string, dialect: Dialect): boolean {
  if (!TABLES.test(cmd)) return false;
  const { argv, lexed } = argvOf(cmd, dialect);
  const prog = programName(argv[0]);
  if (prog === 'hash') return argv.some((a) => /^-[a-z]*p/.test(a)) || (argv.some((a) => /^[^-].*=/.test(a)) && !argv.some((a) => /^-[a-z]*d/.test(a)));
  const names = SETTERS.has(prog) ? lexed.words : lexed.words.slice(0, lexed.words.length - argv.length);
  let puts = names.some((w) => SETS_TABLE.test(w)) || (prog === 'set' && names.some((w) => A_TABLE.test(w)));
  if (cmd.includes('${')) {
    new ShellReader(cmd, dialect).walk((p) => {
      puts ||= p.kind === 'param' && PUTS_IN_TABLE.test(cmd.slice(p.from, p.to));
      return true;
    });
  }
  return puts;
}

/** True when a command makes the shell run a text that is not there to read, or another command than a later one names */
export function runsHidden(cmd: string, dialect: Dialect): boolean {
  if (renames(cmd, dialect)) return true;
  const zsh = dialect === 'zsh' || dialect === 'tab';
  let hidden = false;
  if (cmd.includes(zsh ? '${(' : '@P')) {
    new ShellReader(cmd, dialect).walk((p) => {
      if (p.kind === 'param') hidden ||= zsh ? flagsRun(cmd.slice(p.from, p.to)) : dialect === 'bash' && /^(?:[A-Za-z_]\w*(?:\[[^\]]*\])?|\d+|[@*#?!$-])@P$/.test(cmd.slice(p.from, p.to));
      return true;
    });
  }
  return hidden || (zsh && cmd.includes('(') && /[e+]/.test(cmd) && patternsRun(cmd, dialect));
}

/** zsh's $x[1] and ${x}[1] */
const INDEXED = /(?:\$(\w+)|\$\{([^{}]*)\})\[[^[\]]*\]/g;
const NOT_INDEXED = '${$1$2}';
/**
 * True for a word that may come to nothing, and then the next one is the program: $x, $x$(y), "$@", a file pattern that
 * finds none, zsh's $x[1] and $=x. An empty one in quotes stays a word.
 */
export function mayVanish(raw: string, dialect: Dialect): boolean {
  if (!/[$`*?]/.test(raw)) return false;
  const text = raw.replace(/\\\n/g, '').replace(/\$[=~^]+(?=[A-Za-z_{])/g, '$').replace(INDEXED, NOT_INDEXED);
  const pieces = new ShellReader(text, dialect).pieces(0, text.length, 'code');
  if (pieces.some((p) => p.kind === 'text' && /[*?]/.test(text.slice(p.at, p.end)))) return true;
  const r = new ShellReader(text, dialect);
  const lists = (from: number, to: number): boolean => to > from && r.pieces(from, to, 'double').every((q) => (q.kind === 'name' || q.kind === 'param') && text.slice(q.at, q.end).includes('@'));
  return pieces.every((p) => ['name', 'param', 'command', 'tick'].includes(p.kind) || (p.kind === 'double' && lists(p.from, p.to)));
}

/** A word without what the shell puts into it: ${x}rm and $(true)rm are rm where that is nothing */
export function besides(written: string, dialect: Dialect): string {
  const whole = written.replace(/\\\n/g, '');
  const raw = dialect === 'bash' || dialect === 'sh' ? whole : whole.replace(INDEXED, NOT_INDEXED);
  const r = new ShellReader(raw, dialect);
  return r.pieces(0, raw.length, 'code').map((p) => (['name', 'param', 'command', 'tick'].includes(p.kind) ? '' : p.kind === 'double' ? besides(raw.slice(p.from, p.to).replace(/["']/g, ''), dialect) : r.value(p))).join('');
}

/** Something that may come to nothing, right before a sign that starts a group (or in the brackets of f()) */
const BEFORE_SIGN = /(?:\$(?:\w+|\{\w+(?::?-)?\}|[@*]|\([^()]*\))|`[^`]*`)(?=[({!])|(?<=\()\$(?:\w+|\{\w+\}|[@*])(?=\))/g;
/** sh -c "$x(rm y)": a text for a shell as it is where that is empty; without it no shell would take the bracket for one */
export function signsBare(text: string): string {
  let out = text;
  // ($x$y(rm z): one after another)
  for (let n = 0; n < 4; n++) {
    const next = out.replace(BEFORE_SIGN, '');
    if (next === out) break;
    out = next;
  }
  return out;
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
    // (${:-x}, which is x, has no name)
    const m = /^[~=^]*([A-Za-z_][A-Za-z0-9_]*|\d+|(?=:-))(\[[^\]]*\])?(:?[-=+])?([^]*)$/.exec(text.slice(p.from, p.to));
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
    // (each is read as a word again)
    spend(10);
    if (step > 2 * MOST_WORDS || out.length > MOST_WORDS) return null;
    const text = left.shift()!;
    const list = firstList(bare(text, dialect));
    if (!list) out.push(text);
    else {
      // ($x{a,b} is ${x}a ${x}b)
      const lead = text.slice(0, list[0]).replace(/\$(\w+)$/, '${$1}');
      left.unshift(...list.slice(1).map((to, k) => lead + text.slice(list[k] + 1, to) + text.slice(list[list.length - 1] + 1)));
    }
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
  /** A redirection has no file after it: an error */
  nowhere?: boolean;
}

const DOC_MARK = /\ue000(\d+)\ue001/g;
/** … and the << before it, with the number of what it goes to: cat 3<<EOF */
const DOC = /(?:(?<=^|[\s({])\d+|\{[A-Za-z_]\w*\})?<<-?(?:[ \t]|\\\n)*\ue000\d+\ue001/g;
/** A command as it is written, without its here-documents: a << left alone would take the next word for a name */
export const unmarked = (text: string): string => (text.includes('\ue000') ? text.replace(DOC, '') : text);

/**
 * What zsh makes of =ls, wherever a word may stand: the file that `ls` starts, so that `echo x >=ls` writes over it. A
 * name that only the shell can tell, or that nothing here has, still is a program's somewhere outside the folder. Not
 * for =, ==x, =~ and =./x, which stay as they are, nor for a number (x >=1), which zsh finds no program for; 7z is one.
 * x==ls is no such word either, unless the line sets x to it.
 */
const NUMBER = /^\d[\d._]*(?:$|[^\w.@+-])/;
function programNamed(word: string): string {
  const name = word.slice(1);
  const told = !/[$`]/.test(name);
  if (!name || /^[=~]/.test(name) || NUMBER.test(name) || (told && name[0] !== '/' && (name.includes('/') || /^\.+$/.test(name)))) return word;
  if (name[0] === '/') return name;
  return lookedUp('program', name, () => (told ? programFile(name, '/', process.env.PATH) : undefined) ?? `/usr/bin/${name}`);
}

/** What zsh takes for a word of its own before a > or a <: a number of two digits, and one with a line's end behind it */
const NO_NUMBER = /^\d+(?:\d|\\\n)/;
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
  /** So far every word was one that a command may start with, or a variable that is set */
  let leading = true;
  let setting = true;
  // One shell word from i: quotes removed, $(…) <(…) >(…) and x=(…) kept whole
  const word = (): string => {
    let cur = '';
    let named = false;
    let open = 0;
    /** The brackets of groups before it: (x=(a b) cmd), and whether nothing else is there yet */
    let led = 0;
    let bracketed = true;
    let shut = 0;
    let braces = 0;
    let list = 0;
    while (i < n) {
      const c = cmd[i];
      const numbers = c === '<' && r.zsh ? matchAt(NUMBERS, cmd, i) : '';
      if (numbers) {
        cur += numbers;
        i += numbers.length;
        bracketed = false;
        continue;
      }
      if (!list && (BLANK.test(c) || '|;&'.includes(c) || ((c === '<' || c === '>') && cmd[i + 1] !== '('))) break;
      // (x[a b]=1 is one word to bash)
      const end = c === '[' && !r.zsh && setting && /^[A-Za-z_]\w*$/.test(cur) ? r.subscript(i) : 0;
      if (end > 0) {
        // (no ] but the one that ends it, for whoever looks for that)
        cur += cmd.slice(i, end).replaceAll(']', '');
        i = end;
        continue;
      }
      const p = r.piece(i, 'code');
      i = p.end;
      if (p.kind === 'text') {
        // ((=rm x): the brackets of groups are before the word)
        if (c === '=' && bracketed) named = r.zsh;
        if (c === '(') {
          if (bracketed) led++;
          // (a blank in x=(a b), and in the middle of a word of zsh, ends no word)
          if (list || (open === led && !bracketed && (r.zsh || (cur.endsWith('=') && LIST.test(cur.replace(/^[({]+/, '')))))) list++;
          open++;
        } else if (c === ')') {
          if (open) open--;
          else shut++;
          if (list) list--;
        } else if (c === '{' || c === '}') braces += c === '{' ? 1 : -1;
      }
      bracketed &&= p.kind === 'text' && (c === '(' || c === '{');
      cur += r.said(p);
    }
    // The ) or } that ends a group is none of the word: (cd x; rm y), {rm y}
    const { length } = cur;
    while (shut-- > 0 && cur.endsWith(')')) cur = cur.slice(0, -1);
    while (r.zsh && braces++ < 0 && cur.length > 1 && cur.endsWith('}')) cur = cur.slice(0, -1);
    ends = length - cur.length;
    const at = named ? cur.indexOf('=') : 0;
    return named ? cur.slice(0, at) + programNamed(cur.slice(at)) : cur;
  };
  const skipSpace = () => {
    while (i < n && (BLANK.test(cmd[i]) || cmd.startsWith('\\\n', i))) i += cmd[i] === '\\' ? 2 : 1;
  };
  const spread: string[] = [];
  while (i < n) {
    skipSpace();
    if (i >= n) break;
    if (leading) i += matchAt(GROUPS, cmd, i).length;
    const found = r.zsh && cmd[i] === '<' && matchAt(NUMBERS, cmd, i) ? '' : matchAt(REDIRECTION, cmd, i);
    const m = r.zsh && (found.includes('\\\n') || NO_NUMBER.test(found)) ? '' : r.zsh ? found : found.replace(/!$/, '');
    let op = m.replace(/^(?:\d+|\{\w+\})(?:\\\n)*/, '');
    if (op && !((op === '<' || op === '>') && cmd[i + m.length] === '(')) {
      i += m.length;
      // >>(cmd): to zsh a > into a >(cmd)
      if (op === '>>' && cmd[i] === '(' && r.zsh) {
        op = '>';
        i--;
      }
      skipSpace();
      const from = i;
      const target = word();
      if (i === from) out.nowhere = true;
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
    // (git $~ push: to zsh it is no word)
    if (!w && /^\$[~=^]+$/.test(raw)) continue;
    // ({ ls }: to zsh this } ends the group too)
    if (raw === '}' && r.zsh && out.words.length) continue;
    out.words.push(w);
    out.raw.push(raw);
    leading &&= LEADERS.has(w);
    setting &&= ASSIGNMENT.test(w);
    const list = !sum && raw.includes('{') && raw.includes(',') && raw.includes('}') && !ASSIGNMENT.test(w) ? writtenOut(raw, dialect) : [];
    if (!list) out.spread = null;
    else if (list.length > 1 && out.spread !== null) out.spread = spread;
    spread.push(...(list && list.length > 1 ? list.map((x) => lex(x, dialect).words[0] ?? '') : [w]));
  }
  return out;
}

export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'rbash', 'mksh', 'ash', 'csh', 'tcsh']);
/** On a Mac the disk takes a name in any case: RM is rm */
const ANY_CASE = process.platform === 'darwin';
/** The name a program goes by: without its folder, and on a Mac in small letters */
export function programName(word: string | undefined): string {
  const name = path.basename(word ?? '');
  return ANY_CASE ? name.toLowerCase() : name;
}

/** The options of a program that take a value: by a letter (-n 5, -n5, -vn 5), by a name (--adjustment 5), or as a word (-arch x) */
interface Valued {
  short?: string;
  long?: string[];
  words?: string[];
}
/** ${x}-c is -c, where that is empty */
export const option = (word: string): string => word.replace(/^(?:\$\w+|\$\{\w+\}|\$\(\w+\))+(?=[-+])/, '');
/** Where the options at the start of `args` end. A long name may be cut short: --adj 5 */
export function afterOptions(args: string[], { short = '', long = [], words: whole = [] }: Valued): number {
  let i = 0;
  while (/^-./.test(option(args[i] ?? ''))) {
    const a = option(args[i++]);
    if (a === '--') break;
    if (whole.includes(a)) i++;
    else if (a.startsWith('--')) i += !a.includes('=') && long.some((l) => l.startsWith(a)) ? 1 : 0;
    else {
      let at = 1;
      while (at < a.length && !short.includes(a[at])) at++;
      if (at === a.length - 1) i++;
    }
  }
  return Math.min(i, args.length);
}

/** Programs that start the one their words go on to name */
const WRAPPERS: Record<string, Valued> = {
  env: { short: 'uPa', long: ['--unset', '--argv0'] }, nice: { short: 'n', long: ['--adjustment'] }, caffeinate: { short: 'tw' }, time: { short: 'of', long: ['--output', '--format'] },
  exec: { short: 'a' }, stdbuf: { short: 'ioe', long: ['--input', '--output', '--error'] }, ionice: { short: 'cn', long: ['--class', '--classdata'] },
  arch: { words: ['-arch', '-e', '-d'] }, xcrun: { words: ['--sdk', '-sdk', '--toolchain', '-toolchain'] },
  nohup: {}, command: {}, builtin: {}, setsid: {}, unbuffer: {}, noglob: {}, nocorrect: {}, '-': {},
};
/** Folders in which env is the system's own, and no file of the project */
const SYSTEM_FOLDERS = new Set(['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']);
/** The options of a program that only starts another one: env, /usr/bin/env */
function wrapperOf(word: string): Valued | null {
  const name = word.includes('/') && SYSTEM_FOLDERS.has(path.dirname(path.normalize(word))) ? programName(word) : word;
  return Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : null;
}
/** True for a program that only starts the one after it */
export const isWrapper = (word: string): boolean => wrapperOf(word) !== null;
/** Words that start a command without being its program */
export const LEADERS = new Set(['!', '{', '(', 'do', 'then', 'else', 'elif', 'if', 'while', 'until', 'coproc']);
/** x=, x[1]+= and zsh's 1= */
export const ASSIGNMENT = /^(?:[A-Za-z_][A-Za-z0-9_]*|\d+)(\[[^\]]*\])?\+?=/;

/** env's options that say where its program runs (-C dir) and that hold its words in one (-S "cat a.txt"): the option and its value, in one word or two */
const ENV_OPTION = /^(?:-[iv0]*([CS])|--(chdir|split-string)(?==|$))=?([\s\S]*)$/;

/**
 * A simple command's program and arguments: leading keywords, env assignments and wrappers (env, nohup, time …) skipped.
 * `into`: the folders env moves to first, one after another. `spread`: the same with each a{b,c} written out, when it has one.
 */
export function argvOf(simple: string, dialect?: Dialect): { argv: string[]; assigns: boolean; lexed: Lexed; into: string[]; spread?: string[] } {
  const lexed = lex(simple, dialect);
  const own = programIn(lexed.words);
  lexed.writes.push(...own.puts);
  if (!lexed.spread) return { ...own, lexed };
  const spread = programIn(lexed.spread);
  // ({git,push}: the program itself is one of them)
  return { ...(spread.argv[0] === own.argv[0] ? own : spread), lexed, spread: spread.argv };
}

/** A text without the closing brackets at its end that none in it opens: ls), rm y; } */
function unclosed(text: string, signs = text): string {
  const over: Record<string, number> = { ')': 0, '}': 0 };
  for (const c of signs) {
    if (c === ')' || c === '}') over[c]++;
    else if (c === '(' || c === '{') over[c === '(' ? ')' : '}']--;
  }
  let to = text.length;
  while (to && (over[signs[to - 1]] > 0 || /\s/.test(signs[to - 1]))) if (!/\s/.test(signs[--to])) over[signs[to]]--;
  return text.slice(0, to);
}

/** A word without the brackets of groups it starts, nor those that end them there: (ls), ({ cmd */
const ungrouped = (word: string): string => unclosed(word.replace(/^[({]+/, ''));

/** `puts`: the file that `time -o` writes */
function programIn(words_: string[]): { argv: string[]; assigns: boolean; into: string[]; puts: string[] } {
  const w = words_.slice();
  let i = 0;
  let assigns = false;
  const into: string[] = [];
  const puts: string[] = [];
  while (i < w.length) {
    // A subshell or a group: (cd x, ({ cmd
    if (/^[({]./.test(w[i]) && !/^\(\([^]*\)\)$/.test(w[i]) && !/^\{[^{},]*,/.test(w[i])) w[i] = ungrouped(w[i]);
    if (!w[i] || LEADERS.has(w[i])) {
      i++;
      continue;
    }
    if (ASSIGNMENT.test(w[i])) {
      assigns = true;
      i++;
      continue;
    }
    const valued = wrapperOf(w[i]);
    if (!valued) break;
    const env = programName(w[i]) === 'env';
    const time = programName(w[i]) === 'time';
    let j = i + 1;
    while (j < w.length) {
      w[j] = option(w[j]);
      // (env a-b=1 cmd: any name will do)
      if (env && /^[^=-][^=]*=/.test(w[j])) {
        assigns = true;
        j++;
        continue;
      }
      const given = env ? ENV_OPTION.exec(w[j]) : null;
      if (given) {
        const value = given[3] || (w[j + 1] ?? '');
        const splits = given[1] === 'S' || given[2] === 'split-string';
        // (-S$x 'ls': where there is no x, the next word is the text)
        const text = /^[$`]/.test(value) ? besides(value, 'zsh') : value;
        w.splice(j, given[3] ? 1 : 2, ...(splits ? words(text) : []));
        if (splits && !text.trim() && j < w.length) w.splice(j, 1, ...words(w[j]));
        if (given[1] === 'C' || given[2] === 'chdir') into.push(value);
        continue;
      }
      if (!w[j].startsWith('-')) break;
      const step = w[j] === '--' ? 1 : afterOptions(w.slice(j, j + 2), valued);
      const out = time ? /^(?:-[a-zA-Z]*?o|--o[a-z]*=?)(.*)$/s.exec(w[j]) : null;
      if (out) puts.push(out[1] || (w[j + 1] ?? ''));
      j += step || 1;
      if (w[j - 1] === '--' && !env) break;
    }
    if (j >= w.length) break; // `env` or `time` alone is the program
    i = j;
  }
  return { argv: w.slice(i), assigns, into, puts };
}

/** A simple command as it is written, without the brackets of the groups around it and the variables set before it: (X=1 cd x; rm y) */
export function writtenAlone(simple: string): string {
  let at = 0;
  if (!simple.startsWith('((')) {
    // ({a,b} is a word)
    while ((simple[at] === '(' || (simple[at] === '{' && !matchAt(/\{[^\s{},]*,/y, simple, at))) || (at && /\s/.test(simple[at] ?? ''))) at++;
  }
  let text = simple.slice(at);
  if (/[)}]\s*$/.test(text)) text = unclosed(text, bare(text));
  if (!ASSIGNMENT.test(text)) return text;
  for (const word of lex(text).raw) {
    const rest = text.trimStart();
    if (!ASSIGNMENT.test(rest) || !rest.startsWith(word)) break;
    text = rest.slice(word.length);
  }
  return text.trimStart();
}

/** The program and arguments of a simple command (see argvOf), quotes removed and redirections left out. */
export function commandArgv(simple: string): string[] {
  return argvOf(simple).argv;
}

/** Redirection targets that write nothing */
export const NULL_DEVICES = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);
