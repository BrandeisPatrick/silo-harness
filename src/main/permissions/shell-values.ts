// The variables a command line sets for itself (S=~/notes; cat $S/a.md, for f in a b, export D=x) and its commands with
// the values put in, so that the guard reads the paths the shell will. Only what the line itself shows: a value from the
// environment, from `read` or from a substitution stays a $NAME, which the guard cannot place.

import os from 'node:os';
import { lineCommands, readLine } from './shell-line';
import { ASSIGNMENT, LEADERS, lex, WRAPPERS } from './shell-words';

/** What a line may put into one variable */
export interface LineValue {
  /** Each value as it is written, quotes and all: every one of them, since the guard does not follow which holds when */
  src: string[];
  /** The line sets it for certain before it is used; else what it held before may still count */
  sure: boolean;
}
export type LineValues = Map<string, LineValue>;

const EXPORTERS = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'integer', 'float']);
/** Programs that put what they read or make into the variables they are given */
const FILLERS = new Set(['read', 'mapfile', 'readarray', 'getopts', 'vared', 'printf']);
const LOOPS = new Set(['for', 'select', 'foreach']);
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** What stands for a value the line does not show: a variable nothing sets, so that it stays one */
const NOT_SHOWN = '${_}';

/** The values an assignment's right side may have: its text, or the elements of a list */
const listed = (src: string): string[] => (/^\(.*\)$/s.test(src) ? lex(src.slice(1, -1)).raw : [src]);

/** The variables a simple command sets, and whether setting them is all it does (`S=x`, `export S=x`) */
function setBy(simple: string): { sets: { name: string; src: string[]; adds: boolean }[]; only: boolean } {
  const { words, raw } = lex(simple);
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
    for (const name of names) if (NAME.test(name ?? '')) sets.push({ name, src: [NOT_SHOWN], adds: false });
  }
  // ${S:=x} sets it too
  for (const m of simple.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*):?=([^{}]*)\}/g)) sets.push({ name: m[1], src: [m[2]], adds: false });
  return { sets, only: only && !led && !grouped };
}

/** Every variable the line sets, in the commands it runs inside others too (sh -c, substitutions) */
export function lineValues(line: string): LineValues {
  const out: LineValues = new Map([
    ['PWD', { src: ['.'], sure: true }],
    ['TMPDIR', { src: [os.tmpdir()], sure: true }],
  ]);
  for (const simple of lineCommands(line)) {
    for (const { name, src, adds } of setBy(simple).sets) {
      const was = out.get(name);
      const now = adds && was ? was.src.flatMap((a) => src.map((b) => a + b)) : src;
      out.set(name, { src: [...new Set([...(was?.src ?? []), ...now])].slice(0, MAX_VALUES), sure: was?.sure ?? false });
    }
  }
  // For certain: a command of the line itself that does nothing else, before the first use, in no pipe, and after `&&`
  // only others like it
  let plain = true;
  const used = new Set<string>();
  const { parts } = readLine(line);
  parts.forEach((p, k) => {
    for (const m of p.cmd.matchAll(/\$\{?[^A-Za-z_\s]?([A-Za-z_][A-Za-z0-9_]*)/g)) used.add(m[1]);
    if (p.op !== '&&') plain = ['', ';', '\n'].includes(p.op);
    const { sets, only } = setBy(p.cmd);
    const next = parts[k + 1]?.op;
    plain &&= only && next !== '|' && next !== '&' && next !== '||';
    if (plain) for (const { name } of sets) if (!used.has(name)) out.get(name)!.sure = true;
  });
  return out;
}

const MAX_VALUES = 64;
const MAX_SPELLED = 64;
/** The most commands of a line with values put in, all its variables and loops together */
const MAX_WAYS = 1000;
/** Variables put in one after another, for one that is made of others */
const ROUNDS = 8;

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

/** `text` with one more of its variables put in, once for each value; null when it has none the line sets */
function putIn(text: string, line: LineValues): string[] | null {
  let name = '';
  let values: string[] = [];
  eachVariable(text, (v) => {
    if (name) return;
    const set = line.get(v.name);
    if (!set && v.word === undefined) return;
    name = v.name;
    values = [...(set?.src ?? []), ...(v.word === undefined ? [] : [v.word]), ...(set?.sure ? [] : [NOT_SHOWN])];
  });
  if (!name) return null;
  return values.flatMap((src) => {
    const { words } = lex(src);
    // Outside quotes bash makes several words of a value with spaces in it, zsh one: both
    const split = words.some((w) => /\s/.test(w)) ? [words.join(' ').replace(/[;|&<>()'"`\\$]/g, '\\$&')] : [];
    return [src, ...split].map((value) => {
      let out = '';
      let from = 0;
      eachVariable(text, (v) => {
        if (v.name !== name) return;
        // (inside double quotes: they end before it and start again after it)
        out += text.slice(from, v.start) + (v.quoted ? `"${src}"` : value);
        from = v.end;
      });
      return out + text.slice(from);
    });
  });
}

/**
 * A simple command with the line's own values put in, in every way there is; nothing when it uses none of them. One that
 * may hold something else too (set in a branch, or after its use) is also there as a variable nobody knows.
 */
export function spelled(simple: string, line: LineValues): string[] {
  const out = new Set<string>();
  let at = [simple];
  for (let round = 0; round < ROUNDS && at.length; round++) {
    const next: string[] = [];
    for (const text of at) {
      const made = text.length < 20_000 ? putIn(text, line) : null;
      if (made) next.push(...made);
      else if (text !== simple) out.add(text);
    }
    at = next.slice(0, MAX_SPELLED);
  }
  for (const text of at) out.add(text);
  return [...out].slice(0, MAX_SPELLED);
}

/** Every command a line runs (shell-words.ts lineCommands), as it runs: with the line's own variables put in where it uses them */
export function spelledCommands(line: string): string[] {
  const values = lineValues(line);
  const out: string[] = [];
  for (const simple of lineCommands(line)) {
    // (past the most ways to write one, each is still there as it is written: its variable is one nobody knows)
    const ways = out.length < MAX_WAYS ? spelled(simple, values) : [];
    if (ways.length) for (const w of ways) out.push(...lineCommands(w));
    else out.push(simple);
  }
  return out;
}
