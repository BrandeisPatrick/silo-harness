// Feature: cases (docs/cases.md) in the window: the list with how each did last, a run of one or all of them, the
// conversation of a try among the sessions, and "Save as a case". The work is that of `silo cases`: service.ts,
// runner.ts, and a process for each try (../case-try.ts).

import fs from 'node:fs';
import path from 'node:path';
import type { CaseConsent, CasesView } from '../../shared/cases';
import type { App } from '../app';
import { contentHash, policy } from '../config';
import { tally } from '../parts';
import { projectFolder } from '../platform';
import { SessionStore } from '../sessions';
import { draftOf, saveCase } from './draft';
import { stampOfCases } from './files';
import type { ReadyCase } from './here';
import type { CasesPlan } from './runner';
import { Cases, columnsFor, elsewhere } from './service';
import { count } from './terminal';

export interface CasesOptions {
  /** Silo's, for the result */
  version: string;
  /** Opens a file with the program the user has for it; '' or why not */
  openPath?(file: string): Promise<string>;
  /** Tells the user while the window is in the background: a run is over */
  notify?(title: string, body: string): void;
  /** How often the folders are looked at (ms) */
  pollMs?: number;
  /** For tests: the program of a try */
  program?: string;
}

/** A run that goes on */
interface Going {
  project: string;
  stop: AbortController;
  /** By case: tries that are done, of so many */
  at: Map<string, { done: number; of: number }>;
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function setupCases(app: App, opts: CasesOptions): Cases {
  const cases = new Cases(app);
  const here = (): string => app.config().workingDirectory;
  let going: Going | null = null;
  /** Why the last run of a project came to nothing, until the next one */
  const problems = new Map<string, string>();
  const changed = (): void => {
    app.push('cases:changed', null);
    app.parts.changed();
  };

  function view(): CasesView {
    const cwd = here();
    const project = projectFolder(cwd);
    const why = elsewhere(cwd);
    const mine = going?.project === project ? going : null;
    const problem = problems.get(project);
    return {
      cwd,
      cases: cases.list(cwd).map((c) => ((now) => (now ? { ...c, now } : c))(mine?.at.get(c.name))),
      running: !!mine,
      ...(why ? { why } : {}),
      ...(problem ? { problem } : {}),
    };
  }

  /** What these run that somebody else wrote and nobody agreed to */
  function consentFor(ready: readonly ReadyCase[]): CaseConsent | null {
    const shows = ready.flatMap(({ file: { info }, asks }) => [
      ...(asks?.script ? [{ case: info.name, what: `runs the script ${asks.script.command}`, text: asks.script.text }] : []),
      ...(asks?.flow ? [{ case: info.name, what: `runs the flow "${asks.flow.name}"`, text: asks.flow.runs.join('\n') }] : []),
    ]);
    return shows.length ? { hash: contentHash(JSON.stringify(shows)), shows } : null;
  }

  app.rpc.handle('cases.list', view);
  app.rpc.handle('cases.run', (names, agreedTo) => {
    const cwd = here();
    const project = projectFolder(cwd);
    const why = policy.why('run') || elsewhere(cwd);
    if (why) return { ok: false, error: why };
    if (going) return { ok: false, error: going.project === project ? 'Cases run already. Stop them first, or wait until they are done.' : `The cases of ${path.basename(going.project)} run still. Wait until they are done.` };
    const found = cases.named(cwd, Array.isArray(names) ? names.map(String) : []);
    if ('error' in found) return { ok: false, error: found.error };
    const cfg = app.configIn(cwd);
    const { ready, broken } = cases.look(cwd, found.files, cfg);
    if (!ready.length) return { ok: false, error: broken.length ? `${broken[0].case}, line ${broken[0].problems[0].line}: ${broken[0].problems[0].text}` : 'There are no cases here yet.' };
    const consent = consentFor(ready);
    if (consent && consent.hash !== agreedTo) return { ok: false, consent };
    let columns: CasesPlan['columns'];
    try {
      columns = columnsFor(cfg, []);
    } catch (err) {
      return { ok: false, error: said(err) };
    }
    // The yes to a script is kept, as the one to a hook is. A flow's holds for this run: /flow asks for one of its own
    if (consent) cases.agree(cwd, ready.filter((r) => r.asks?.script).map((r) => r.file));
    const run: Going = { project, stop: new AbortController(), at: new Map(ready.map((r) => [r.file.info.name, { done: 0, of: r.file.info.tries }])) };
    going = run;
    problems.delete(project);
    const tell: CasesPlan['tell'] = (ev) => {
      if (ev.type !== 'off') return;
      const at = run.at.get(ev.case);
      if (at) at.done++;
      changed();
    };
    const options = { dataDir: app.userData, appRoot: app.appRoot, version: opts.version, mode: policy.mode('acceptEdits') };
    void cases
      .run({ cwd, cfg, cases: ready, broken, columns, options, ...(consent ? { agree: true } : {}), tell, ...(opts.program ? { program: opts.program } : {}) }, run.stop.signal)
      .then(({ result }) => {
        if (run.stop.signal.aborted) return;
        const all = result.columns[0].outcomes;
        const good = all.filter((o) => o.tries.every((t) => t.state === 'passed')).length;
        const tries = all.flatMap((o) => o.tries);
        // (every try says the same when the copy of the project could not be made)
        if (tries.length > 1 && tries.every((t) => t.state === 'not run' && t.why === tries[0].why)) problems.set(project, tries[0].why ?? '');
        opts.notify?.('The cases ran', `${good} of ${count(all.length, 'case')} passed every try.`);
      })
      .catch((err: unknown) => void problems.set(project, `The cases could not run: ${said(err)}`))
      .finally(() => {
        going = null;
        changed();
      });
    changed();
    return { ok: true };
  });
  app.rpc.handle('cases.stop', () => going?.stop.abort());

  const fileNamed = (name: unknown) => cases.files(here()).find((f) => f.info.name === name);
  /** The file of a try's conversation, for as long as it is kept */
  const talkOf = (id: string, t: { kept?: string; session?: string }): string | null => {
    if (!t.kept || !t.session) return null;
    const file = path.join(cases.root, id, t.kept, `${t.session}.json`);
    return fs.existsSync(file) ? file : null;
  };
  app.rpc.handle('cases.look', (name) => {
    const file = fileNamed(name);
    if (!file) return null;
    const last = cases.last(here(), file.info.name);
    const several = new Set(last?.tries.map((x) => x.column.name)).size > 1;
    return {
      text: fs.readFileSync(file.info.file, 'utf8'),
      tries: (last?.tries ?? []).map(({ column, t }) => ({
        ...(several ? { column: column.name } : {}),
        state: t.state,
        ...(t.why ? { why: t.why } : {}),
        ...(t.ended ? { ended: t.ended } : {}),
        seconds: t.seconds,
        ...(t.usd === undefined ? {} : { usd: t.usd + (t.judgeUsd ?? 0) }),
        off: (t.off ?? []).map((x) => `${x.tool} ${x.what}`.trim()),
        leftOut: t.leftOut ?? [],
        opens: talkOf(last!.result.id, t) !== null,
      })),
    };
  });
  app.rpc.handle('cases.openTry', (name, nth) => {
    const cwd = here();
    const last = cases.last(cwd, String(name));
    const one = last?.tries[Number(nth)];
    const file = one && talkOf(last.result.id, one.t);
    if (!file) return { ok: false, error: 'The conversation of this try is no longer kept. Run the case again.' };
    const id = one.t.session!;
    if (!app.store.get(id)) {
      const s = new SessionStore(path.dirname(file)).get(id);
      if (!s) return { ok: false, error: 'The conversation of this try cannot be read. Run the case again.' };
      // It goes on in the project, not in the copy, which is gone: what it changed there cannot be shown or taken back,
      // and it has the user's mode, not the one of a try
      const { changes: _changes, turns: _turns, mode: _mode, flow: _flow, parentId: _parent, origin: _origin, held: _held, ...rest } = structuredClone(s);
      app.store.adopt({ ...rest, cwd, title: `${one.outcome.case}${one.outcome.tries.length > 1 ? `, try ${one.outcome.tries.indexOf(one.t) + 1}` : ''}`, titleLocked: true, updatedAt: Date.now() });
      app.push('sessions:changed', app.runtime.list());
    }
    return { ok: true, sessionId: id };
  });
  app.rpc.handle('cases.openFile', async (name) => {
    const file = fileNamed(name)?.info.file;
    if (!file) return { ok: false, error: 'This case is gone.' };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const problem = await (opts.openPath ?? ((f: string) => (require('electron') as typeof import('electron')).shell.openPath(f)))(file);
    return problem ? { ok: false, error: `${path.basename(file)} could not be opened: ${problem}` } : { ok: true };
  });
  app.rpc.handle('cases.draft', (sessionId) => draftOf(app, String(sessionId)));
  app.rpc.handle('cases.save', (sessionId, c) => {
    try {
      const { name, file } = saveCase(app, String(sessionId), {
        name: String(c?.name ?? ''),
        asked: String(c?.asked ?? ''),
        files: Array.isArray(c?.files) ? c.files.map(String) : [],
        should: String(c?.should ?? ''),
        flow: c?.flow === true,
        where: c?.where === 'user' ? 'user' : 'project',
      });
      changed();
      const there = fs.realpathSync(file);
      return { ok: true, name, ...(cases.files(here()).some((f) => fs.realpathSync(f.info.file) === there) ? {} : { elsewhere: true as const }) };
    } catch (err) {
      return { ok: false, error: said(err) };
    }
  });

  app.parts.register({
    id: 'cases',
    name: 'Cases',
    what: 'Your own examples, and whether the agent gets them right.',
    group: 'What you can add',
    order: 2.5,
    opens: { page: 'cases' },
    now: (cwd) => {
      const list = cases.list(cwd);
      const bad = list.filter((c) => c.problems.length || (c.last && c.last.state !== 'passed')).length;
      const { text, ...from } = tally(list, 'case');
      return { ...from, text: bad ? `${text}, ${bad} did not pass` : text };
    },
    project: (cwd) => ({ text: tally(cases.files(cwd).filter((c) => c.info.source === 'project').map((c) => c.info), 'case', '').text }),
  });

  // The files, read again when they change
  let stamp = stampOfCases(here());
  const look = setInterval(() => {
    const now = stampOfCases(here());
    if (now === stamp) return;
    stamp = now;
    changed();
  }, opts.pollMs ?? 2000);
  look.unref?.();
  app.onQuit(() => {
    clearInterval(look);
    going?.stop.abort();
  });
  return cases;
}
