// `silo run --flow <name> --each "contract=contracts/*.docx"`: a run of the flow for each file, or for each line of a
// list, a few at a time. Each is a run like any other (run.ts), with its own journal, limits, signature and record; what
// is said of them together is said here.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SiloEachEvent, SiloEachOptions, SiloEachResult, SiloFlowResult } from '../shared/types';
import { MOST_AT_ONCE } from './flows';
import { csvRows, csvText } from './office';
import { runFlow, SiloRunError } from './run';
import { globToRegExp } from './tools';

/** So many at once, when nobody says */
const USUAL_PARALLEL = 3;
export const MOST_EACH_PARALLEL = 16;

type Answers = Record<string, string>;

const wrong = (text: string): SiloRunError => new SiloRunError(`--each: ${text}`, true);
const isDir = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;

/** The files a pattern stands for, as paths from `cwd`, by name (10 after 9). Upper and lower case are the same: one CONTRACT.PDF must not be missed in silence. */
function filesLike(pattern: string, cwd: string): string[] {
  const parts = pattern.split('/');
  const first = parts.findIndex((p) => /[*?{]/.test(p));
  const from = parts.slice(0, first === -1 ? -1 : first).join('/');
  const deep = pattern.includes('**');
  const like = new RegExp(globToRegExp(pattern).source, 'i');
  const hidden = parts.some((p) => p.startsWith('.') && p !== '.' && p !== '..');
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.resolve(cwd, dir || '.'), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      // (Word keeps a file "~$name.docx" beside each one that is open)
      if ((e.name.startsWith('.') && !hidden) || e.name.startsWith('~$') || (deep && e.name === 'node_modules')) continue;
      const rel = dir === '' ? e.name : `${dir === '/' ? '' : dir}/${e.name}`;
      const folder = e.isDirectory() || (e.isSymbolicLink() && isDir(path.resolve(cwd, rel)));
      if (!folder && like.test(rel)) out.push(rel);
      else if (folder && (deep ? !e.isSymbolicLink() : depth < parts.length - 1)) walk(rel, depth + 1);
    }
  };
  walk(from || (pattern.startsWith('/') ? '/' : ''), from ? from.split('/').length : 0);
  return out.sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
}

function read(file: string, cwd: string): Buffer {
  try {
    return fs.readFileSync(path.resolve(cwd, file));
  } catch (err) {
    throw wrong(`${file} could not be read (${(err as NodeJS.ErrnoException).code ?? String(err)}).`);
  }
}

/** A table: its first line names what the flow asks for, and each other one is a run */
function rowsOf(file: string, cwd: string): Answers[] {
  const [head = [], ...rows] = csvRows(csvText(read(file, cwd)), path.extname(file).slice(1).toLowerCase());
  const names = head.map((n) => n.trim());
  if (!names.length || names.some((n) => !n) || new Set(names).size < names.length) throw wrong(`the first line of ${file} must name each column, by what the flow asks for: claim, amount.`);
  return rows.filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(names.map((n, i) => [n, (r[i] ?? '').trim()])));
}

/** What each run is started with, in order; `twice`: what is there more than once, and runs once */
export function startsOf(each: string, cwd: string): { starts: Answers[]; twice: string[] } {
  const table = /^@?(.+\.(?:csv|tsv))$/i.exec(each);
  const at = each.indexOf('=');
  const [name, value] = at > 0 ? [each.slice(0, at).trim(), each.slice(at + 1).trim()] : ['', ''];
  let found: Answers[];
  if (!name && table) found = rowsOf(table[1], cwd);
  else if (!name || !value) throw wrong(`write what the flow asks for and the files, in quotes: --each "contract=contracts/*.docx". For a list with a line for each run: --each "claim=@claims.txt"; for a table: --each claims.csv`);
  else if (value.startsWith('@')) found = csvText(read(value.slice(1), cwd)).split(/\r?\n|\r/).map((l) => l.trim()).filter(Boolean).map((l) => ({ [name]: l }));
  else {
    if (isDir(path.resolve(cwd, value))) throw wrong(`${value} is a folder. For each file in it: --each "${name}=${value.replace(/\/+$/, '')}/*"`);
    found = filesLike(value, cwd).map((f) => ({ [name]: f }));
    if (!found.length) throw wrong(`no file here is called ${value}.${/[*?{]/.test(value) ? '' : ` (For a list with a line for each run: --each "${name}=@${value}")`}`);
  }
  if (!found.length) throw wrong(`there is nothing in ${(table?.[1] ?? value).replace(/^@/, '')}.`);
  const seen = new Set<string>();
  const twice: string[] = [];
  const starts = found.filter((a) => {
    const key = JSON.stringify(Object.entries(a).sort());
    if (seen.has(key)) twice.push(labelOf(a));
    else return seen.add(key);
    return false;
  });
  if (starts.length > MOST_AT_ONCE) throw wrong(`that is ${starts.length.toLocaleString('en-US')} runs, and ${MOST_AT_ONCE} at once is the most.`);
  return { starts, twice };
}

const labelOf = (a: Answers): string => Object.values(a).filter(Boolean).join(', ');

/** A file for each record, called by what the run was started with */
function recordsIn(folder: string, starts: Answers[]): string[] {
  if (/\.(?:md|json)$/i.test(folder) || (fs.existsSync(folder) && !isDir(folder))) throw new SiloRunError('--record: with --each it names a folder, which gets a file for each run.', true);
  fs.mkdirSync(folder, { recursive: true });
  const taken = new Set<string>();
  return starts.map((a) => {
    const plain = labelOf(a).replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(-80) || 'run';
    let name = plain;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${plain}-${n}`;
    taken.add(name.toLowerCase());
    return path.join(folder, `${name}.md`);
  });
}

/**
 * Runs them. What keeps the first one from starting (an answer that is missing, a flow nobody agreed to) keeps all of
 * them, and is thrown; what goes wrong in a later one is that one's.
 */
export async function runEach(o: SiloEachOptions, tell: (ev: SiloEachEvent) => void = () => {}, signal?: AbortSignal): Promise<SiloEachResult> {
  const { each, parallel = USUAL_PARALLEL, answers = {}, ...how } = o;
  if (!isDir(o.cwd)) throw new SiloRunError(`There is no folder ${o.cwd}.`, true);
  const { starts, twice } = startsOf(each, o.cwd);
  const both = Object.keys(starts[0]).find((k) => k in answers);
  if (both) throw wrong(`"${both}" is in --answer too. Give it once.`);
  const records = o.record === undefined ? [] : recordsIn(o.record, starts);
  tell({ type: 'each', starts: starts.map((a) => ({ ...a })), parallel: Math.min(parallel, starts.length) });
  if (twice.length) tell({ type: 'notice', text: `More than once in the list, and run once: ${twice.slice(0, 20).join(', ')}${twice.length > 20 ? ` and ${twice.length - 20} more` : ''}` });

  const runs: (SiloFlowResult | undefined)[] = starts.map(() => undefined);
  const failed = new Map<number, string>();
  /** Said of every run alike ("the price is not known"): said once */
  const said = new Set<string>();
  const one = async (i: number, began: () => void): Promise<void> => {
    let run: string | undefined;
    const of = { nr: i, about: labelOf(starts[i]) };
    runs[i] = await runFlow(
      { ...how, answers: { ...answers, ...starts[i] }, ...(starts.length > 1 ? { batch: { id: batch, nr: i + 1, of: starts.length } } : {}), ...(records[i] ? { record: records[i] } : {}) },
      (ev) => {
        if (ev.type === 'start') {
          ({ run } = ev);
          if (ev.about) of.about = ev.about;
        }
        if (ev.type === 'notice') {
          if (said.has(ev.text)) return;
          said.add(ev.text);
        }
        tell({ ...ev, of: { ...of, ...(run ? { run } : {}) } });
        if (ev.type === 'start') began();
      },
      signal,
    );
  };
  const batch = randomBytes(6).toString('hex');
  let next = 0;
  const work = async (first?: () => void): Promise<void> => {
    while (next < starts.length && !signal?.aborted) {
      const i = next++;
      try {
        await one(i, first ?? (() => {}));
      } catch (err) {
        if (i === 0 && first) throw err;
        if (signal?.aborted) return;
        failed.set(i, err instanceof Error ? err.message : String(err));
        tell({ type: 'notice', text: `${labelOf(starts[i])} did not start: ${failed.get(i)}`, warn: true });
      }
    }
  };
  // The first one alone, until it has begun
  let begun = (): void => {};
  const began = new Promise<void>((resolve) => (begun = resolve));
  const lead = work(begun);
  await Promise.race([lead, began]);
  await Promise.all([lead, ...Array.from({ length: Math.min(parallel, starts.length) - 1 }, () => work())]);

  const done = runs.filter((r): r is SiloFlowResult => r !== undefined);
  const spent = done.map((r) => r.spent);
  const result: SiloEachResult = {
    ok: done.length === starts.length && done.every((r) => r.ok),
    flow: done[0]?.flow ?? o.flow ?? '',
    folder: done[0]?.folder ?? o.cwd,
    runs: runs.flatMap((r, i) => (r ? [{ ...r, answers: starts[i] }] : [])),
    notStarted: starts.flatMap((a, i) => (runs[i] ? [] : [{ answers: a, ...(failed.has(i) ? { error: failed.get(i)! } : {}) }])),
    spent: { ...(spent.every((s) => s.usd !== undefined) ? { usd: spent.reduce((n, s) => n + s.usd!, 0) } : {}), tokens: spent.reduce((n, s) => n + s.tokens, 0), minutes: spent.reduce((n, s) => n + s.minutes, 0) },
  };
  tell({ type: 'end', ...result });
  return result;
}
