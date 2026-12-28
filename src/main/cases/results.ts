// What came of the cases, kept in <dataDir>/runs/cases/<when>/: result.json with all of it, and the conversation of each
// try beside it, for as long as there is room. The results say how a setup did over time, so many of them are kept; the
// conversations are large, so only those of the newest are (or, with retention.runsDays, all of them for so many days).

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { CaseChange, CaseColumn, CaseOutcome, CasesResult, CaseState } from '../../shared/cases';
import { isRecord, writeJsonAtomic } from '../platform';

const NAME = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
const FILE = 'result.json';
const TRIES = 'tries';
/** So many results are kept, and the conversations of so many */
const KEEP_RESULTS = 300;
const KEEP_TRIES = 20;

export const casesRoot = (dataDir: string): string => path.join(dataDir, 'runs', 'cases');
export const triesOf = (dir: string): string => path.join(dir, TRIES);

export function stateOf(o: CaseOutcome): CaseState {
  const count = (state: string): number => o.tries.filter((t) => t.state === state).length;
  if (count('failed')) return count('passed') ? 'some' : 'failed';
  return o.tries.length && count('passed') === o.tries.length ? 'passed' : 'not run';
}

const idsIn = (root: string): string[] => {
  try {
    return fs.readdirSync(root).filter((n) => NAME.test(n)).sort().reverse();
  } catch {
    return [];
  }
};

/** A folder for a new result. `days`: how long the user keeps runs (then the older ones go by their age, records/retention.ts) */
export function newResult(root: string, now = new Date(), days?: number): { id: string; dir: string } {
  if (!days) {
    const old = idsIn(root);
    for (const id of old.slice(KEEP_RESULTS - 1)) fs.rmSync(path.join(root, id), { recursive: true, force: true });
    for (const id of old.slice(KEEP_TRIES - 1)) fs.rmSync(triesOf(path.join(root, id)), { recursive: true, force: true });
  }
  const id = `${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${randomBytes(2).toString('hex')}`;
  const dir = path.join(root, id);
  fs.mkdirSync(triesOf(dir), { recursive: true, mode: 0o700 });
  return { id, dir };
}

export const writeResult = (dir: string, r: CasesResult): void => writeJsonAtomic(path.join(dir, FILE), r, { mode: 0o600, space: 1 });

/** A result from a file, `silo cases --json > file` too. Throws an Error that says why it is none. */
export function readResultFile(file: string): CasesResult {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? `there is no file ${file}` : `${file} could not be read as a result of silo cases`);
  }
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.columns)) throw new Error(`${file} is not a result of silo cases`);
  return raw as unknown as CasesResult;
}

const readQuietly = (dir: string): CasesResult | null => {
  try {
    return readResultFile(path.join(dir, FILE));
  } catch {
    return null;
  }
};

/** The results of a project, newest first, read one by one as they are asked for */
export function* resultsOf(root: string, project: string): Generator<CasesResult> {
  for (const id of idsIn(root)) {
    const r = readQuietly(path.join(root, id));
    if (r?.project === project) yield r;
  }
}

/** Not when it was stopped (or is at work still) before the case had all of its tries: that says less than the time before */
const ran = (r: CasesResult, o: CaseOutcome): boolean => o.tries.length > 0 && !(r.stopped && o.tries.some((t) => t.state === 'not run'));

/** Results as they were read last, without the long texts: a list is drawn often, and a case that never ran is looked for in all of them */
const read = new Map<string, { at: number; r: CasesResult | null }>();
function* briefOf(root: string, project: string): Generator<CasesResult> {
  for (const id of idsIn(root)) {
    const dir = path.join(root, id);
    const at = fs.statSync(path.join(dir, FILE), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    let known = read.get(dir);
    if (known?.at !== at) {
      const r = readQuietly(dir);
      if (r) for (const c of r.columns) for (const o of c.outcomes) for (const t of o.tries) Object.assign(t, { answer: '', checks: [] });
      read.set(dir, (known = { at, r }));
    }
    if (known.r?.project === project) yield known.r;
  }
}

/** The last time each of these cases ran, by name, with the columns it ran in */
export function lastOf(root: string, project: string, names: readonly string[]): Map<string, { result: CasesResult; outcomes: { column: CaseColumn; outcome: CaseOutcome }[] }> {
  const out: ReturnType<typeof lastOf> = new Map();
  const left = new Set(names);
  for (const result of briefOf(root, project)) {
    if (!left.size) break;
    for (const name of [...left]) {
      const outcomes = result.columns.flatMap((column) => column.outcomes.filter((o) => o.case === name && ran(result, o)).map((outcome) => ({ column, outcome })));
      if (!outcomes.length) continue;
      out.set(name, { result, outcomes });
      left.delete(name);
    }
  }
  return out;
}

/** What `now` has otherwise than `before`: a case that stands better or worse, is new, or was changed itself */
export function changesSince(before: CasesResult, now: CasesResult): CaseChange[] {
  const same = (c: CaseColumn): CaseColumn | undefined => before.columns.find((b) => b.name === c.name) ?? before.columns.find((b) => b.model !== undefined && b.model === c.model) ?? (before.columns.length === 1 && now.columns.length === 1 ? before.columns[0] : undefined);
  return now.columns.flatMap((column) => {
    const old = same(column);
    if (!old) return [];
    return column.outcomes.flatMap((o): CaseChange[] => {
      const was = old.outcomes.find((x) => x.case === o.case);
      const change: CaseChange = { case: o.case, ...(now.columns.length > 1 ? { column: column.name } : {}), ...(was ? { was: stateOf(was) } : {}), now: stateOf(o), ...(was && was.hash !== o.hash ? { edited: true as const } : {}) };
      return change.was === change.now && !change.edited ? [] : [change];
    });
  });
}

/** 0: all passed; 1: a case failed; 3: none failed, and one could not run */
export function exitCode(r: CasesResult): 0 | 1 | 3 {
  const all = r.columns.flatMap((c) => c.outcomes.map(stateOf));
  if (all.some((s) => s === 'failed' || s === 'some')) return 1;
  return r.stopped || r.broken.length || !all.length || all.includes('not run') ? 3 : 0;
}
