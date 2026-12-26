// Reads a case file (docs/cases.md): what is asked and what a good answer has, and every mistake by its line. A case
// that is not read as it was meant would pass for the wrong reason, so whatever is in doubt is a mistake: a key nobody
// knows, a value that means nothing, a file that is not there, and a case that asks for nothing.

import fs from 'node:fs';
import path from 'node:path';
import type { CaseInfo, CaseProblem, CaseValue } from '../../shared/cases';
import { parseRule } from '../permissions';
import { didYouMean, type FmValue, isRecord, parseFrontmatter } from '../platform';
import { answerTool } from '../tools';

/** The settings as people write them; the reader knows them with a dash for each space */
const KEYS = ['flow', 'agent', 'files', 'answers', 'sign', 'tries', 'critical', 'standins', 'schema', 'expect', 'contains', 'not contains', 'never', 'command', 'max cost', 'max time', 'judge', 'from'];
/** Those that say what a good answer has */
export const GRADERS = ['expect', 'contains', 'not contains', 'never', 'command', 'max cost', 'max time', 'judge'];
/** A name and a value on each line under them */
const MAPS = ['expect', 'answers', 'standins'];
/** Words that are looked for or handed on as they are written */
const TEXTS = ['flow', 'agent', 'files', 'answers', 'standins', 'schema', 'expect', 'contains', 'not contains', 'never', 'command', 'judge'];
const MAX_TRIES = 50;
/** The tools a stand-in can take the place of, beside those of MCP servers. Commands and files work in the copy */
const STAND_IN_FOR = ['web_fetch', 'web_search'];

const listed = (names: readonly string[]): string => names.join(', ');
const dashed = (key: string): string => key.trim().toLowerCase().replace(/[\s_]+/g, ' ').replace(/ /g, '-');
const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true;

/** A path below `dir`, whole; null when it, or a link in it, leads out */
export function below(dir: string, rel: string): string | null {
  const at = path.resolve(dir, rel);
  const within = (root: string, p: string): boolean => p.startsWith(root + path.sep);
  if (!rel || path.isAbsolute(rel) || !within(dir, at)) return null;
  try {
    return within(fs.realpathSync(dir), fs.realpathSync(at)) ? at : null;
  } catch {
    return at; // (it is not there, which its reader says)
  }
}

/** Where a case's file is: beside the case first, then in the project */
export function fileOf(c: Pick<CaseInfo, 'file'>, cwd: string | undefined, rel: string): { at: string; beside: boolean } | null {
  const own = below(path.dirname(c.file), rel);
  if (own && fs.existsSync(own)) return { at: own, beside: true };
  const theirs = cwd === undefined ? null : below(cwd, rel);
  return theirs && fs.existsSync(theirs) ? { at: theirs, beside: false } : null;
}

/** The program of `command` and the words after it */
export function scriptOf(command: string): { file: string; args: string } {
  const m = /^(?:"([^"]+)"|(\S+))\s*([\s\S]*)$/.exec(command.trim());
  return { file: m?.[1] ?? m?.[2] ?? '', args: m?.[3] ?? '' };
}

/** "$0.50" → 0.5 */
const money = (s: string): number => Number(/^\$?\s?(\d+(?:\.\d+)?)\s?\$?$/.exec(s.trim())?.[1] ?? 0);
/** "2 min" → 120 */
function seconds(s: string): number {
  const m = /^(\d+(?:\.\d+)?)\s?(s|sec|seconds?|m|min|mins|minutes?|h|hours?)$/i.exec(s.trim());
  return m ? Number(m[1]) * (/^h/i.test(m[2]) ? 3600 : /^m/i.test(m[2]) ? 60 : 1) : 0;
}

interface Top {
  data: Record<string, FmValue>;
  body: string;
  /** The line the text begins in */
  after: number;
  present: boolean;
  error?: CaseProblem;
  /** The line of a setting, or of a name under it */
  lineOf(key: string, name?: string): number;
  /** The setting as it is written, without its key */
  written: Map<string, { line: number; text: string }[]>;
}

/**
 * The part between the --- lines. The reader the skills have (platform/frontmatter.ts) takes a key of one word, no list
 * in braces, and says nothing of a key that is there twice, so the lines are put into its words first.
 */
function readTop(raw: string, bad: (line: number, text: string) => void): Top {
  const lines = String(raw ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(l));
  const out: string[] = [];
  /** The line in the file each of `out` came from */
  const from: number[] = [];
  const put = (text: string, line: number): void => void (out.push(text), from.push(line));
  const at = new Map<string, number>();
  const names = new Map<string, { name: string; line: number }>();
  const written: Top['written'] = new Map();
  let key = '';
  /** A name under `key` may have spaces or letters of any language, so the reader gets a number for it */
  const name = (text: string, line: number, value: string): void => {
    const id = `n${names.size}`;
    const same = [...names].some(([, n]) => n.line >= (at.get(key) ?? 0) && n.name.toLowerCase() === text.toLowerCase());
    if (same) bad(line, `"${text}" is there twice under ${key}.`);
    names.set(id, { name: text, line });
    put(`  ${id}: ${value}`, line);
  };
  const stop = end < 0 ? lines.length : end;
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    const text = lines[i];
    if (i === 0 || i >= stop || !text.trim() || /^\s*#/.test(text)) {
      put(text, line);
      continue;
    }
    const top = /^([A-Za-z][A-Za-z _-]*?)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/.exec(text);
    if (top) {
      key = dashed(top[1]).replace(/-/g, ' ');
      const value = (top[2] ?? '').trim();
      if (at.has(key)) bad(line, `"${key}" is there twice (the other is in line ${at.get(key)}).`);
      else at.set(key, line);
      written.set(key, value ? [{ line, text: value }] : []);
      const inBraces = MAPS.includes(key) ? /^\{(.*)\}\s*(?:#.*)?$/.exec(value) : null;
      if (!inBraces) put(`${dashed(top[1])}: ${value}`, line);
      else {
        put(`${dashed(top[1])}:`, line);
        for (const part of pieces(inBraces[1])) {
          const m = /^(?:"([^"]+)"|'([^']+)'|([^:]+?))\s*:(?:\s+(.*))?$/.exec(part);
          if (m) name(m[1] ?? m[2] ?? m[3], line, m[4] ?? '');
          else bad(line, `${key}: "${part}" is not a name and a value. Write { name: value }.`);
        }
      }
      continue;
    }
    written.get(key)?.push({ line, text: text.trim() });
    const under = MAPS.includes(key) ? /^[ \t]+(?:"([^"]+)"|'([^']+)'|([^\s:#"'[\]{}-][^:#"'[\]{}]*?))[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/.exec(text) : null;
    if (under) name((under[1] ?? under[2] ?? under[3]).trim(), line, under[4] ?? '');
    else put(text, line);
  }
  const fm = parseFrontmatter(out.join('\n'));
  // The names as they are written, in place of their numbers
  for (const k of Object.keys(fm.data)) {
    const v = fm.data[k];
    if (isRecord(v)) fm.data[k] = Object.fromEntries(Object.entries(v).map(([n, x]) => [names.get(n)?.name ?? n, x as FmValue]));
  }
  return {
    data: Object.fromEntries(Object.entries(fm.data).map(([k, v]) => [k.replace(/-/g, ' '), v])),
    body: fm.body.trim(),
    after: end < 0 ? 1 : Math.min(end + 2, lines.length),
    present: fm.present,
    ...(fm.error ? { error: { line: from[fm.error.line - 1] ?? fm.error.line, text: fm.error.message } } : {}),
    lineOf: (k, n) => (n === undefined ? undefined : [...names.values()].find((x) => x.name === n && x.line >= (at.get(k) ?? 0))?.line) ?? at.get(k) ?? 1,
    written,
  };
}

/** "a: b, c: [d, e]" cut at the commas that are in no quotes and no brackets */
function pieces(s: string): string[] {
  const out = [''];
  let quote = '';
  let deep = 0;
  for (const c of s) {
    if (quote) quote = c === quote ? '' : quote;
    // (an apostrophe within a word is no quote)
    else if ((c === '"' || c === "'") && /(^|[:[,])\s*$/.test(out[out.length - 1])) quote = c;
    else if (c === '[') deep++;
    else if (c === ']') deep--;
    if (c === ',' && !quote && !deep) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((p) => p.trim()).filter(Boolean);
}

/** A value as it is written: a number is a word here too ("0042" is no 42). null: neither */
function asText(v: FmValue): string | null {
  return v === null || typeof v === 'object' ? null : String(v);
}

export interface CaseSource {
  /** The file's path */
  file: string;
  source: CaseInfo['source'];
  /** The project it is run in; none: it is read where it was made (a plugin's folder), and a file it does not have beside it may be the project's */
  cwd?: string;
}

/** Reads one case file. With problems it does not run. */
export function parseCase(raw: string, from: CaseSource): CaseInfo {
  const problems: CaseProblem[] = [];
  const bad = (line: number, text: string): void => void problems.push({ line: Math.max(1, line), text });
  const top = readTop(raw, bad);
  const { data } = top;
  const dir = path.dirname(from.file);
  const has = (key: string): boolean => Object.hasOwn(data, key);
  const c: CaseInfo = { name: path.basename(from.file).replace(/\.md$/i, ''), file: from.file, source: from.source, text: top.body, files: [], answers: {}, tries: 1, critical: false, standins: {}, contains: [], notContains: [], never: [], problems };

  if (top.error) bad(top.error.line, `The part between the --- lines cannot be read: ${top.error.text}.`);
  for (const key of Object.keys(data)) if (!KEYS.includes(key)) bad(top.lineOf(key), `"${key}" is not a setting of a case.${didYouMean(key, KEYS) || ` They are: ${listed(KEYS)}.`}`);
  // What is cut off or read as a number is not what its writer sees in the file
  for (const key of TEXTS) {
    const parts = top.written.get(key) ?? [];
    if (/^[|>]/.test(parts[0]?.text ?? '')) continue;
    for (const { line, text } of parts) {
      const value = text.replace(/^-\s+/, '').replace(MAPS.includes(key) ? /^[^:]+:\s+/ : '', '');
      if (/^["'#]/.test(value)) continue;
      if (/\s#/.test(value.replace(/"[^"]*"|'[^']*'/g, '""').replace(/\]\s+#.*$/, ']'))) bad(line, `${key}: what comes after " #" is a note, and is left out. Put the text in quotes, or the note in a line of its own.`);
      const odd = value.replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).find((x) => /^[-+]?(\d+|\d*\.\d+)$/.test(x) && String(Number(x)) !== x);
      // (what is expected is compared as a number, but 0042 is none)
      if (odd && (key !== 'expect' || /^0\d/.test(odd))) bad(line, `${key}: put "${odd}" in quotes, so that it stays as it is written.`);
    }
  }

  const word = (key: string): string | undefined => {
    if (!has(key)) return undefined;
    const said = asText(data[key])?.trim();
    if (!said) bad(top.lineOf(key), `"${key}" says nothing. Fill it in, or take the line out.`);
    return said || undefined;
  };
  const words = (key: string): string[] => {
    if (!has(key)) return [];
    const said = (Array.isArray(data[key]) ? data[key] : [data[key]]).map((v) => asText(v)?.trim() ?? '');
    if (!said.length || said.some((s) => !s)) bad(top.lineOf(key), `"${key}" says nothing. Write one text, or a list: ["one", "two"].`);
    return said.filter(Boolean);
  };
  const map = (key: string, example: string): [string, FmValue][] => {
    if (!has(key)) return [];
    const v = data[key];
    if (isRecord(v) && Object.keys(v).length) return Object.entries(v) as [string, FmValue][];
    bad(top.lineOf(key), `${key}: write a name and a value on a line under it, indented, such as "  ${example}".`);
    return [];
  };
  const yes = (key: string): boolean => {
    const said = String(data[key] ?? '').toLowerCase();
    if (has(key) && !['true', 'yes', 'false', 'no'].includes(said)) bad(top.lineOf(key), `${key}: write yes or no.`);
    return said === 'true' || said === 'yes';
  };
  /** A file beside the case, which must be there */
  const beside = (key: string, rel: string, line: number): string | undefined => {
    const at = below(dir, rel);
    if (!at) bad(line, `${key}: ${rel} must be in the folder of the case.`);
    else if (!isFile(at)) bad(line, `${key}: there is no file ${rel} beside the case.`);
    else return at;
    return undefined;
  };

  c.flow = word('flow');
  c.agent = word('agent');
  if (c.flow && c.agent) bad(top.lineOf('agent'), 'A case runs a flow or an agent, not both. A flow names its own agents.');
  if (!c.text && !c.flow) bad(top.after, 'Nothing is asked. Write it under the second --- line, as you would to the agent.');
  c.critical = yes('critical');
  c.from = word('from');

  if (has('tries')) {
    const n = data.tries;
    if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_TRIES) c.tries = n;
    else bad(top.lineOf('tries'), `tries: write a number from 1 to ${MAX_TRIES}.`);
  }
  for (const rel of (c.files = words('files').map((f) => path.normalize(f)))) {
    const at = fileOf(c, from.cwd, rel);
    if (from.cwd === undefined) continue;
    if (!at) bad(top.lineOf('files'), `files: there is no ${rel}, neither beside the case nor in the project.`);
    else if (at.beside && at.at !== path.resolve(from.cwd, rel) && fs.existsSync(path.resolve(from.cwd, rel))) bad(top.lineOf('files'), `files: the project has a ${rel} too. Give the one beside the case another name.`);
  }
  for (const [name, v] of map('answers', 'claim: files/claim-1042.pdf')) {
    const said = asText(v);
    if (said) c.answers[name] = said;
    else bad(top.lineOf('answers', name), `answers: "${name}" says nothing.`);
  }
  if (has('sign')) {
    if (!c.flow) bad(top.lineOf('sign'), 'sign: only a flow has a step that a person signs.');
    else if (String(data.sign).trim().toLowerCase() === 'approve') c.sign = 'approve';
    else bad(top.lineOf('sign'), 'sign: write approve, or take the line out: a case ends where a person signs.');
  }
  if (has('answers') && !c.flow) bad(top.lineOf('answers'), 'answers: only a flow asks. Say it in the text, or name the flow.');
  for (const [name, v] of map('standins', 'mcp__policy__pay: ok.json')) {
    const line = top.lineOf('standins', name);
    const rel = asText(v)?.trim() ?? '';
    if (!STAND_IN_FOR.includes(name) && !/^mcp__.+?__.+$/.test(name)) bad(line, `standins: "${name}" is not a tool of an MCP server (mcp__server__tool), nor ${STAND_IN_FOR.join(' or ')}. Commands and files need no stand-in: they work in a copy.`);
    else if (beside('standins', rel, line)) c.standins[name] = rel;
  }

  if (has('schema')) {
    const rel = word('schema');
    const at = rel && beside('schema', rel, top.lineOf('schema'));
    if (c.flow) bad(top.lineOf('schema'), 'schema: the steps of a flow say themselves what they give. "expect" can ask for it.');
    if (at) {
      try {
        answerTool(JSON.parse(fs.readFileSync(at, 'utf8')));
        c.schema = rel;
      } catch (err) {
        bad(top.lineOf('schema'), `schema: ${rel} is not a JSON schema (${err instanceof Error ? err.message : String(err)}).`);
      }
    }
  }
  if (has('expect')) {
    c.expect = Object.fromEntries(map('expect', 'decision: refer').map(([name, v]) => {
      if (v === null) bad(top.lineOf('expect', name), `expect: "${name}" says nothing.`);
      return [name, v as CaseValue];
    }));
  }
  c.contains = words('contains');
  c.notContains = words('not contains');
  for (const rule of (c.never = words('never'))) {
    const parsed = parseRule(rule, 'deny');
    if ('error' in parsed) bad(top.lineOf('never'), `never: "${rule}" is not a tool or a rule: ${parsed.error}.`);
  }
  c.command = word('command');
  if (c.command) beside('command', scriptOf(c.command).file, top.lineOf('command'));
  if (has('max cost') && !((c.maxUsd = money(String(data['max cost'] ?? ''))) > 0)) bad(top.lineOf('max cost'), 'max cost: write it in dollars, such as $0.50.');
  if (has('max time') && !((c.maxSeconds = seconds(String(data['max time'] ?? ''))) > 0)) bad(top.lineOf('max time'), 'max time: write it with its unit, such as 90 s or 5 min.');
  c.judge = word('judge');

  if (!top.error && !GRADERS.some(has)) bad(1, `Nothing here says what a good answer is${top.present ? '' : ' (there is no part between --- lines at the top)'}, so every answer would pass. Add at least one of: ${listed(GRADERS)}.`);
  for (const k of Object.keys(c) as (keyof CaseInfo)[]) if (c[k] === undefined) delete c[k];
  problems.sort((a, b) => a.line - b.line);
  return c;
}
