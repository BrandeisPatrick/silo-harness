// The entry of `silo cases` (bin/silo.js, docs/cases.md): the cases of a folder, run or listed, without the window. The
// app that is built here only looks: whether a case's flow, agent and answers are right. The tries are processes of their
// own (case-try.ts).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaseListed, CasesResult } from '../shared/cases';
import type { AppConfig } from '../shared/types';
import { Cases, type CasesEvent, changesSince, columnsFor, elsewhere, exitCode, NotAllowed, readResultFile, resultsOf, type TryOptions, writeResult } from './cases';
import { readStoredConfig, settingsLayer } from './config';
import { setupFlows } from './flows/setup';
import { headlessApp } from './headless';
import { onMachine, projectFolder } from './platform';
import { useChatGptFile } from './providers';
import { tidyRecords } from './records/setup';
import { runConfig, SiloRunError } from './run';

export interface SiloCasesOptions extends Omit<TryOptions, 'model'> {
  cwd: string;
  /** Only these; none: all there are */
  names: string[];
  /** A column each */
  models?: string[];
  tries?: number;
  parallel?: number;
  /** An earlier result: its file, or `last` */
  against?: string;
  /** Whoever asks agrees to the flows and scripts that came with the project */
  agree?: boolean;
}

/** An app that has the flows, for as long as `use` looks at the cases */
async function withCases<T>(o: Pick<SiloCasesOptions, 'dataDir' | 'appRoot' | 'version'>, config: AppConfig, use: (cases: Cases, tidy: () => void) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-cases-'));
  const app = headlessApp({ dataDir: o.dataDir, appRoot: o.appRoot, version: o.version, sessionsDir: dir, config, again: (now) => settingsLayer.recompute(now), mcp: false, unattended: () => {}, audit: { source: 'silo cases' } });
  try {
    setupFlows(app, { root: path.join(dir, 'flows') });
    return await use(new Cases(app), () => tidyRecords(app));
  } finally {
    await app.runQuit();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function folder(cwd: string): string {
  if (onMachine(cwd)) throw new SiloRunError(elsewhere(cwd), true);
  if (fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory() !== true) throw new SiloRunError(`There is no folder ${cwd}.`, true);
  return fs.realpathSync(cwd);
}

/** The result `--against` names */
function earlier(cases: Cases, against: string, cwd: string): CasesResult {
  if (against !== 'last') {
    try {
      return readResultFile(path.resolve(against));
    } catch (err) {
      throw new SiloRunError(`--against: ${(err as Error).message}.`, true);
    }
  }
  for (const r of resultsOf(cases.root, projectFolder(cwd))) if (!r.stopped) return r;
  throw new SiloRunError('--against last: no cases have run here before.', true);
}

/** Runs them. Throws a SiloRunError when nothing can run at all, or something is asked for in a way that does not do. */
export async function siloCases(o: SiloCasesOptions, tell: (ev: CasesEvent) => void = () => {}, signal: AbortSignal = new AbortController().signal): Promise<{ result: CasesResult; dir: string; code: 0 | 1 | 3 }> {
  const cwd = folder(o.cwd);
  useChatGptFile(path.join(o.dataDir, 'chatgpt.json'));
  const { names, models = [], tries, parallel, against, agree } = o;
  const { dataDir, appRoot, version, mode, provider, allow, deny, sandbox, mcp, secrets } = o;
  const options = { dataDir, appRoot, version, mode, provider, allow, deny, sandbox, mcp, secrets };
  const cfg = runConfig({ ...options, cwd });
  let columns: ReturnType<typeof columnsFor>;
  try {
    columns = columnsFor(cfg, models);
  } catch (err) {
    const not = err instanceof NotAllowed;
    throw new SiloRunError(`${models.length ? '--model: ' : ''}${(err as Error).message}`, !not, not);
  }
  // Known now, and not from each try
  for (const { name, provider: from, model } of models.length ? columns : []) {
    try {
      runConfig({ ...options, cwd, provider: from, model });
    } catch (err) {
      throw err instanceof SiloRunError && err.policy ? new SiloRunError(`--model ${name}: your organisation sets which model is used. Leave it out.`, false, true) : err;
    }
  }
  return withCases(o, cfg, async (cases, tidy) => {
    tidy();
    const found = cases.named(cwd, names);
    if ('error' in found) throw new SiloRunError(found.error, true);
    if (!found.files.length) throw new SiloRunError(`There are no cases for ${cwd}. A case is a Markdown file in .silo-harness/cases (docs/cases.md).`, true);
    // Known before anything is spent
    const before = against === undefined ? undefined : earlier(cases, against, cwd);
    const { ready, broken } = cases.look(cwd, found.files, cfg);
    const asks = agree ? [] : ready.filter((r) => r.asks);
    if (asks.length) throw new SiloRunError(toAgree(asks), true);
    const { result, dir } = await cases.run({ cwd, cfg, cases: ready, broken, columns, models: models.length > 0, tries, parallel, options, agree, tell }, signal);
    if (before) {
      result.against = { id: before.id, at: before.at, changes: changesSince(before, result) };
      writeResult(dir, result);
    }
    return { result, dir, code: exitCode(result) };
  });
}

/** What the scripts and flows of others run, for whoever starts them to agree to */
function toAgree(asks: ReturnType<Cases['look']>['ready']): string {
  const parts = asks.map(({ file: { info }, asks: a }) => {
    const lines = [`"${info.name}" runs what came with ${info.source === 'plugin' ? 'a plugin' : 'this project'}:`];
    if (a!.script) lines.push(`  the script ${a!.script.command}:`, ...a!.script.text.trimEnd().split('\n').map((l) => `    ${l}`));
    if (a!.flow) lines.push(`  the flow "${a!.flow.name}":`, ...a!.flow.runs.map((l) => `    ${l}`));
    return lines.join('\n');
  });
  return `${parts.join('\n\n')}\n\nAdd --yes to agree and run them.`;
}

/** The cases of a folder, each with how it did when it ran last. Nothing runs, and no model has to be set up. */
export async function listCases(o: Pick<SiloCasesOptions, 'dataDir' | 'appRoot' | 'version' | 'cwd'>): Promise<CaseListed[]> {
  const cwd = folder(o.cwd);
  const cfg = settingsLayer.load({ ...readStoredConfig(path.join(o.dataDir, 'config.json')), workingDirectory: cwd });
  return withCases(o, cfg, (cases) => cases.list(cwd, cfg));
}
