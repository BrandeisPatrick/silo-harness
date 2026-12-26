// The variables a command line sets for itself (S=~/notes; cat $S/a.md, for f in a b, export D=x) and its commands with
// the values put in, so that the guard reads the paths the shell will. Only what the line itself shows: a value from the
// environment, from `read` or from a substitution stays a $NAME, which the guard cannot place. All of a line is worked
// out once (spelledLine), with one budget: the app does nothing else meanwhile.

import os from 'node:os';
import { kept, type Line, printedText, readLine, readNew, type Simple } from './shell-line';
import { ASSIGNMENT, LEADERS, lex, WRAPPERS } from './shell-words';

/** What a line may put into one variable */
interface LineValue {
  /** Each value as it is written, quotes and all: every one of them, since the guard does not follow which holds when */
  src: Set<string>;
  /** … as the shell puts them in, see formsOf */
  forms?: { src: string; value: string }[];
  /** The line sets it for certain before it is used; else what it held before may still count */
  sure: boolean;
}
type LineValues = Map<string, LineValue>;

const EXPORTERS = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'integer', 'float']);
/** Programs that put what they read or make into the variables they are given */
const FILLERS = new Set(['read', 'mapfile', 'readarray', 'getopts', 'vared', 'printf']);
const LOOPS = new Set(['for', 'select', 'foreach']);
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** What stands for a value the line does not show: a variable nothing sets, so that it stays one */
const NOT_SHOWN = '${_}';
/** True for a word that has one in it: any of the values there was no room for (Spelled.loose) may stand there */
export const isLoose = (word: string): boolean => word.includes(NOT_SHOWN);

/** The values an assignment's right side may have: its text, or the elements of a list */
const listed = (src: string): string[] => (/^\(.*\)$/s.test(src) ? lex(src.slice(1, -1)).raw : [src]);

/** The variables a simple command sets, and whether setting them is all it does (`S=x`, `export S=x`) */
function setBy(simple: Simple): { sets: { name: string; src: string[]; adds: boolean }[]; only: boolean } {
  const words = simple.lexed.words.slice();
  const raw = simple.lexed.raw.slice();
  const sets: { name: string; src: string[]; adds: boolean }[] = [];
  const set = (written: string) => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?(\+?)=/.exec(written);
    if (m) sets.push({ name: m[1], src: listed(written.slice(m[0].length)), adds: m[2] === '+' });
  };
  // A subshell or a group: (S=x; cat $S)
  const grouped = /^[({]/.test(raw[0] ?? '');
  if (grouped) {
    raw[0] = raw[0].replace(/^[({]+/, '');
    words[0] = words[0].replace(/^[({]+/, '');
  }
  const last = raw.length - 1;
  if (last >= 0 && ASSIGNMENT.test(words[last]) && /[^(]*\)$/.test(raw[last]) && !raw[last].includes('(')) raw[last] = raw[last].replace(/\)+$/, '');
  let i = 0;
  while (i < words.length && (LEADERS.has(words[i]) || !words[i])) i++;
  const led = i > 0;
  if (LOOPS.has(words[i])) {
    const over = words[i + 2] === 'in' ? raw.slice(i + 3) : raw.slice(i + 2).map((r) => r.replace(/^\(|\)$/g, ''));
    if (NAME.test(words[i + 1] ?? '')) sets.push({ name: words[i + 1], src: over.length ? over : [NOT_SHOWN], adds: false });
    return { sets, only: !led && !grouped };
  }
  while (i < words.length && ASSIGNMENT.test(words[i])) set(raw[i++]);
  let only = i === words.length;
  // (what env, time and the like are given before the program)
  while (i < words.length && (WRAPPERS.has(words[i]) || words[i].startsWith('-') || ASSIGNMENT.test(words[i]))) {
    if (ASSIGNMENT.test(words[i])) set(raw[i]);
    i++;
  }
  if (EXPORTERS.has(words[i])) {
    only = true;
    for (let j = i + 1; j < words.length; j++) set(raw[j]);
  } else if (FILLERS.has(words[i])) {
    const names = words[i] === 'printf' ? (words[i + 1] === '-v' ? [words[i + 2]] : []) : words.slice(i + 1);
    // read P <<< "a b": the whole text, or a word of it
    const texts = words[i] === 'printf' ? [printedText(['printf', ...words.slice(i + 3)])] : simple.lexed.strings.flatMap((t) => [t, ...t.split(/\s+/)]);
    const src = texts.length && !words.some((w) => w.startsWith('IFS=')) ? [...new Set(texts)].map((t) => `"${t.replace(/["\\`]/g, '\\$&')}"`) : [...texts, NOT_SHOWN];
    for (const name of names) if (NAME.test(name ?? '')) sets.push({ name, src, adds: false });
  }
  // ${S:=x} sets it too
  for (const m of simple.text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*):?=([^{}]*)\}/g)) sets.push({ name: m[1], src: [m[2]], adds: false });
  return { sets, only: only && !led && !grouped };
}

/** The most values one variable is followed with; one that is put together of more (S+=x) is known by its parts */
const MAX_VALUES = 1000;

/** Every variable the line sets, in the commands it runs inside others too (sh -c, substitutions) */
function lineValues(line: string): LineValues {
  const out: LineValues = new Map([
    ['PWD', { src: new Set(['.']), sure: true }],
    ['TMPDIR', { src: new Set([os.tmpdir()]), sure: true }],
  ]);
  const { all, parts } = readLine(line);
  const setIn = new Map(all.map((c) => [c, setBy(c)]));
  for (const { sets } of setIn.values()) {
    for (const { name, src, adds } of sets) {
      const was = out.get(name);
      const to = was ?? { src: new Set<string>(), sure: false };
      out.set(name, to);
      const now = !adds || !was ? src : was.src.size * src.length <= MAX_VALUES ? [...was.src].flatMap((a) => src.map((b) => a + b)) : [...src, NOT_SHOWN];
      for (const value of now) to.src.add(value);
    }
  }
  // For certain: a command of the line itself that does nothing else, before the first use, in no pipe, and after `&&`
  // only others like it
  let plain = true;
  const used = new Set<string>();
  parts.forEach((p, k) => {
    for (const m of p.text.matchAll(/\$\{?[^A-Za-z_\s]?([A-Za-z_][A-Za-z0-9_]*)/g)) used.add(m[1]);
    if (p.op !== '&&') plain = ['', ';', '\n'].includes(p.op);
    const { sets, only } = setIn.get(p) ?? setBy(p);
    const next = parts[k + 1]?.op;
    plain &&= only && next !== '|' && next !== '&' && next !== '||';
    if (plain) for (const { name } of sets) if (!used.has(name)) out.get(name)!.sure = true;
  });
  return out;
}

/** The most ways one command is written in, the one way that each has left out, and all commands of a line together */
const WAYS_OF_ONE = 64;
const WAYS_OF_ALL = 200;
/** Variables put in one after another, for one that is made of others */
const ROUNDS = 8;
/** The longest command that values are put into */
const LONGEST = 20_000;

/** The $NAME, ${NAME}, ${NAME[1]} or ${NAME:-word} at `i`, or null; `word`: what stands in for it when it is empty */
function variableAt(s: string, i: number): { name: string; end: number; word?: string } | null {
  const plain = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(s.slice(i, i + 80));
  if (plain) return { name: plain[1], end: i + plain[0].length };
  const open = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(\[[^\]]*\])?(:?[-=+])?/.exec(s.slice(i, i + 120));
  if (!open) return null;
  let depth = 1;
  let j = i + open[0].length;
  for (; j < s.length; j++) {
    if (s[j] === '}' && --depth === 0) break;
    if (s[j] === '{') depth++;
  }
  const inner = s.slice(i + open[0].length, j);
  // (${S%x}, ${S/a/b} and the like: what comes out is not worked out)
  if (!open[3] && inner) return null;
  return { name: open[1], end: j + 1, ...(open[3] ? { word: inner } : {}) };
}

/** Calls `at` for each variable the shell puts a value in for: not in single quotes, not after a backslash */
function eachVariable(text: string, at: (v: { name: string; start: number; end: number; quoted: boolean; word?: string }) => void): void {
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (c === "'" && !quoted) {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return;
      i = end;
    } else if (c === '$') {
      const v = variableAt(text, i);
      if (!v) continue;
      at({ ...v, start: i, quoted });
      i = v.end - 1;
    }
  }
}

/** What stands where the shell puts a value in: outside quotes bash makes several words of one with spaces in it, zsh one: both */
function formsOf(v: LineValue): { src: string; value: string }[] {
  return (v.forms ??= [...v.src].flatMap((src) => {
    const { words } = lex(src);
    const split = words.some((w) => /\s/.test(w)) ? [words.join(' ').replace(/[;|&<>()'"`\\$]/g, '\\$&')] : [];
    return [src, ...split].map((value) => ({ src, value }));
  }));
}

/** The ways to write a line's commands that are left for it, and the variables that did not get theirs */
interface Budget {
  left: number;
  without: Set<string>;
}

/** `text` with one more of its variables put in, once for each value; null when it has none the line sets. `room`: how many ways it may make */
function putIn(text: string, line: LineValues, room: number, budget: Budget): string[] | null {
  let name = '';
  let word: string | undefined;
  const at: { start: number; end: number; quoted: boolean }[] = [];
  eachVariable(text, (v) => {
    if (!name && (line.has(v.name) || v.word !== undefined)) {
      name = v.name;
      word = v.word;
    }
    if (v.name === name) at.push(v);
  });
  if (!name) return null;
  const set = line.get(name);
  const unknown = { src: NOT_SHOWN, value: NOT_SHOWN };
  let values = [...(set ? formsOf(set) : []), ...(word === undefined ? [] : formsOf({ src: new Set([word]), sure: true })), ...(set?.sure ? [] : [unknown])];
  if (values.length > room) {
    budget.without.add(name);
    values = [unknown];
  }
  return values.map(({ src, value }) => {
    let out = '';
    let from = 0;
    for (const v of at) {
      // (inside double quotes: they end before it and start again after it)
      out += text.slice(from, v.start) + (v.quoted ? `"${src}"` : value);
      from = v.end;
    }
    return out + text.slice(from);
  });
}

/**
 * A simple command with the line's own values put in, in every way there is; nothing when it uses none of them. One that
 * may hold something else too (set in a branch, or after its use) is also there as a variable nobody knows, and so is
 * one with more values than there is room for.
 */
function spelled(simple: string, line: LineValues, budget: Budget): string[] {
  if (!simple.includes('$') || simple.length > LONGEST) return [];
  const out = new Set<string>();
  let at = [simple];
  for (let round = 0; round < ROUNDS && at.length; round++) {
    const next: string[] = [];
    for (const [i, text] of at.entries()) {
      const others = out.size + next.length + at.length - i - 1;
      const made = text.length < LONGEST ? putIn(text, line, Math.max(1, Math.min(WAYS_OF_ONE, 1 + budget.left) - others), budget) : null;
      if (made) next.push(...made);
      else if (text !== simple) out.add(text);
    }
    at = next;
  }
  for (const text of at) out.add(text);
  budget.left -= Math.max(0, out.size - 1);
  return [...out];
}

/** A line as it runs */
export interface Spelled {
  /** Every command it runs (shell-line.ts), those inside others and after sudo too, with the line's own variables put in */
  commands: Simple[];
  /** … each once */
  distinct: Set<Simple>;
  /** One of its commands, by its text, in every way it may run; empty when it uses no variable of the line */
  ways: Map<string, Line[]>;
  /** The values that there was no room to put in, as words: a place that is named with one of them is one nobody can tell */
  loose: string[];
}

export const spelledLine = kept((line: string): Spelled => {
  const values = lineValues(line);
  const budget: Budget = { left: WAYS_OF_ALL, without: new Set() };
  const out: Spelled = { commands: [], distinct: new Set(), ways: new Map(), loose: [] };
  const { all } = readLine(line);
  // What becomes of what a command prints is the whole line's to say, not that of one command alone
  const shown = new Map<string, boolean>();
  for (const { text, kept } of all) shown.set(text, kept && shown.get(text) !== false);
  const own = new Set<string>();
  for (const simple of all) {
    if (out.ways.has(simple.text)) continue;
    const ways = spelled(simple.text, values, budget).map((w) => readNew(w));
    out.ways.set(simple.text, ways);
    for (const c of ways.flatMap((w) => w.parts)) {
      c.kept = shown.get(simple.text)!;
      own.add(c.text);
    }
  }
  for (const simple of all) {
    const ways = out.ways.get(simple.text)!;
    if (!ways.length) out.commands.push(simple);
    // (one inside another has its own ways, and is not there again with each of the other's)
    for (const w of ways) for (const c of w.all) if (w.parts.includes(c as Line['parts'][0]) || !own.has(c.text)) out.commands.push(w.parts.includes(c as Line['parts'][0]) ? c : { ...c, kept: false });
  }
  out.distinct = new Set(out.commands);
  out.loose = [...budget.without].flatMap((name) => [...(values.get(name)?.src ?? [])].flatMap((src) => lex(src).words));
  return out;
});
