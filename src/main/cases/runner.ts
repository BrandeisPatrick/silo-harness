// Runs cases: one copy of the project for all of them, a fresh copy of that and a process of its own for each try
// (case-try.ts), so many side by side. The result is written after every try, so what was paid for is not lost when the
// app or the command is closed.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseColumn, CaseInfo, CaseOutcome, CasesResult, CaseTry } from '../../shared/cases';
import type { AppConfig } from '../../shared/types';
import { worktreeSetupOf } from '../config';
import { envOf, projectFolder, tempDir } from '../platform';
import { runShell } from '../tools';
import { copyAgain, copyProject, INSTRUCTION_FILES, type ProjectCopy, projectFolders } from '../workspace';
import { caseFolders } from './files';
import type { ReadyCase } from './here';
import { OUTCOME, type TryJob, type TryOptions } from './job';
import { fileOf } from './parse';
import { newResult, triesOf, writeResult } from './results';

/** So many tries at once, when nobody says */
export const USUAL_PARALLEL = 2;
export const MOST_PARALLEL = 16;
const SETUP_MS = 15 * 60_000;
/** After a stop, how long a try may take to end by itself */
const GRACE_MS = 20_000;

export interface CasesPlan {
  /** The folder the cases are for (absolute, there) */
  cwd: string;
  /** The settings there */
  cfg: AppConfig;
  cases: ReadyCase[];
  /** Files with mistakes: they are in the result, and do not run */
  broken: CasesResult['broken'];
  /** One for each model */
  columns: Omit<CaseColumn, 'outcomes'>[];
  /** The models were asked for: they stand over the one an agent's file names */
  models?: boolean;
  /** Instead of what each case says */
  tries?: number;
  parallel?: number;
  options: Omit<TryOptions, 'model'>;
  /** Whoever starts them agreed to what the flows and scripts of the project run */
  agree?: boolean;
  root: string;
  tell(ev: CasesEvent): void;
  /** For tests: the program of a try */
  program?: string;
}

/** `text`: something is done before the first try. `on` and `off`: a try begins and ends */
export type CasesEvent = { type: 'text'; text: string } | { type: 'on' | 'off'; case: string; column: string; try: number; of: number; came?: CaseTry };

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** A folder for the copies of this process; what a process that is gone left behind goes */
function workFolder(): string {
  // (no word of cases in the path: the agent reads where it works, and should not work otherwise for being tried)
  const root = path.join(tempDir(), 'work');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(root)) if (/^\d+-/.test(name) && !isAlive(Number.parseInt(name, 10))) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  return fs.realpathSync(fs.mkdtempSync(path.join(root, `${process.pid}-`)));
}

/** What the agent works by there, also when git ignores it: a person may keep their setup out of the repository */
const setupOf = (cwd: string): string[] => projectFolders(cwd).dirs.flatMap((dir) => ['.silo-harness', '.claude', '.mcp.json', 'CLAUDE.local.md', ...INSTRUCTION_FILES].map((n) => path.join(dir, n)));

/** The copy the tries are copied from, made ready to work in as a new git worktree is (its setup command) */
async function baseCopy(plan: CasesPlan, to: string, signal: AbortSignal): Promise<ProjectCopy> {
  fs.mkdirSync(to, { recursive: true });
  const files = plan.cases.flatMap(({ file: { info } }) => info.files.flatMap((f) => ((at) => (at && !at.beside ? [at.at] : []))(fileOf(info, plan.cwd, f))));
  const copy = await copyProject(plan.cwd, to, { without: caseFolders(plan.cwd).map((f) => f.dir), also: [...setupOf(plan.cwd), ...files] });
  const command = worktreeSetupOf(plan.cfg, plan.cwd)?.command;
  if (!command || signal.aborted) return copy;
  plan.tell({ type: 'text', text: `Setting up a copy of the project: ${command}` });
  const home = projectFolder(copy.of.root);
  const r = await runShell(command, copy.dir, { timeout: SETUP_MS, signal, from: envOf(plan.cfg), env: { SILO_PROJECT_DIR: home, CLAUDE_PROJECT_DIR: home } });
  const last = [r.stderr, r.stdout].map((s) => s.trim().split('\n').pop()).find(Boolean);
  if (r.code !== 0 && !signal.aborted) throw new Error(`The command that sets up a copy of the project did not succeed ("${command}", ${typeof r.code === 'number' ? `exit code ${r.code}` : r.code})${last ? `: ${last}` : '.'}`);
  return copy;
}

/** The case's own files, at the same place in the copy as they are beside the case */
async function bringFiles(info: CaseInfo, cwd: string, copy: ProjectCopy): Promise<void> {
  for (const rel of info.files) {
    const f = fileOf(info, cwd, rel);
    if (!f?.beside) continue;
    const to = path.join(copy.dir, rel);
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    await fs.promises.cp(f.at, to, { recursive: true, dereference: true });
  }
}

/** One process, from its job to what it left */
function runTry(job: TryJob, program: string, signal: AbortSignal): Promise<CaseTry> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [program], { cwd: path.dirname(job.keep), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'ignore', 'pipe'] });
    let said = '';
    let kill: NodeJS.Timeout | undefined;
    const stop = (): void => {
      child.kill('SIGTERM');
      kill = setTimeout(() => child.kill('SIGKILL'), GRACE_MS);
    };
    const over = (why: string): void => {
      signal.removeEventListener('abort', stop);
      clearTimeout(kill);
      let came: CaseTry | null = null;
      try {
        came = JSON.parse(fs.readFileSync(path.join(path.dirname(job.keep), OUTCOME), 'utf8')) as CaseTry;
      } catch {
        /* it left nothing */
      }
      resolve(came ?? { state: 'not run', why: signal.aborted ? 'It was stopped before it was done.' : why, checks: [], answer: '', seconds: 0 });
    };
    child.stderr!.setEncoding('utf8').on('data', (s: string) => (said = (said + s).slice(-4000)));
    child.on('error', (err) => over(`It could not be started: ${err.message}`));
    child.on('close', (code, by) => over(`It broke off (${by ?? `exit code ${code}`})${said.trim() ? `: ${said.trim().split('\n').pop()}` : '.'}`));
    child.stdin!.on('error', () => undefined); // (it ended before it read all of it: 'close' says so)
    child.stdin!.write(`${JSON.stringify(job)}\n`);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/** A name for a folder, from a case's name */
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'case';

/** Runs all of them. Resolves with the result, also when it was stopped on the way. */
export async function runCases(plan: CasesPlan, signal: AbortSignal): Promise<{ result: CasesResult; dir: string }> {
  const started = Date.now();
  const { id, dir } = newResult(plan.root, new Date(started), plan.cfg.retention?.runsDays);
  const outcome = ({ file: { info, hash } }: ReadyCase): CaseOutcome => ({ case: info.name, file: info.file, critical: info.critical, ...((r) => (r ? { runs: r } : {}))(info.flow ?? info.agent), hash, tries: [] });
  const result: CasesResult = {
    version: 1,
    id,
    at: started,
    project: projectFolder(plan.cwd),
    silo: plan.options.version,
    mode: plan.options.mode,
    seconds: 0,
    columns: plan.columns.map((c) => ({ ...c, outcomes: plan.cases.map(outcome) })),
    broken: plan.broken,
    // (as long as it is not done: the app may be closed at any time)
    stopped: true,
  };
  const write = (): void => {
    result.seconds = Math.round((Date.now() - started) / 100) / 10;
    writeResult(dir, result);
  };
  write();
  const units = plan.cases.flatMap((ready, n) => plan.columns.flatMap((column, k) => ((of) => Array.from({ length: of }, (_, i) => ({ ready, column, n, k, try: i, of })))(plan.tries ?? ready.file.info.tries)));
  for (const c of result.columns) c.outcomes.forEach((o, n) => (o.tries = Array.from({ length: plan.tries ?? plan.cases[n].file.info.tries }, () => ({ state: 'not run', why: 'It was stopped before this try.', checks: [], answer: '', seconds: 0 }))));
  if (!units.length) return { result: finish(), dir };
  const work = workFolder();
  try {
    let base: ProjectCopy | null = null;
    let problem = '';
    try {
      base = await baseCopy(plan, path.join(work, 'base'), signal);
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    if (!base) {
      for (const c of result.columns) for (const o of c.outcomes) for (const t of o.tries) t.why = problem;
      return { result: finish(), dir };
    }
    const from = base;
    const one = async (u: (typeof units)[number], at: number): Promise<void> => {
      const { info } = u.ready.file;
      const about = { case: info.name, column: u.column.name, try: u.try + 1, of: u.of };
      plan.tell({ type: 'on', ...about });
      const place = path.join(work, String(at));
      let came: CaseTry;
      try {
        const copy = await copyAgain(from, place);
        await bringFiles(info, plan.cwd, copy);
        const name = `${slug(info.name)}-${u.n + 1}${plan.columns.length > 1 ? `-m${u.k + 1}` : ''}-${u.try + 1}`;
        const kept = path.join(triesOf(dir), name);
        fs.mkdirSync(path.join(kept, name), { recursive: true, mode: 0o700 });
        const of = { ...copy.of, copy: copy.root };
        const job: TryJob = {
          case: info,
          work: u.ready.work,
          options: { ...plan.options, ...(plan.models ? { provider: u.column.provider, model: u.column.model } : {}) },
          of,
          cwd: copy.dir,
          keep: path.join(kept, name),
          ...(u.ready.file.script ? { script: u.ready.file.script } : {}),
          ...(plan.agree ? { agree: true } : {}),
        };
        came = await runTry(job, plan.program ?? path.join(__dirname, '..', 'case-try.js'), signal);
        if (came.kept !== undefined) came.kept = path.join(path.relative(dir, kept), came.kept);
      } catch (err) {
        came = { state: 'not run', why: `The copy of the project could not be made: ${err instanceof Error ? err.message : String(err)}`, checks: [], answer: '', seconds: 0 };
      } finally {
        await fs.promises.rm(place, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      }
      result.columns[u.k].outcomes[u.n].tries[u.try] = came;
      write();
      plan.tell({ type: 'off', ...about, came });
    };
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < units.length && !signal.aborted) {
        const at = next++;
        await one(units[at], at);
      }
    };
    await Promise.all(Array.from({ length: Math.min(plan.parallel ?? USUAL_PARALLEL, units.length) }, worker));
    return { result: finish(), dir };
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }

  function finish(): CasesResult {
    if (!signal.aborted) delete result.stopped;
    write();
    return result;
  }
}
