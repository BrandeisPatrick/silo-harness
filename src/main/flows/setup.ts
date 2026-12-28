// Feature: flows (docs/flows.md): several agents working together after a file the user can read and change. Wires the
// runs into the app: the window's calls and events, /flow, the service for others, and the files read again when they
// change. The work is done in runner.ts (one run), step.ts (one step) and files.ts (the files).

import fs from 'node:fs';
import path from 'node:path';
import type { FlowRun } from '../../shared/flows';
import type { App } from '../app';
import { policy } from '../config';
import { tally } from '../parts';
import { folderNamed, onMachine } from '../platform';
import { pickFile, readPicked } from '../workspace';
import { decidesIn, onlyWords } from './change';
import { flowCommand } from './commands';
import { standingText } from './describe';
import { flowText, lookAt, saveFlow } from './edit';
import { placeFor, stampOfFlows } from './files';
import { type RecordFormat, writeRecord } from './record-file';
import type { Runner } from './runner';
import { Runs, type RunsOptions } from './runs';
import { Flows } from './service';
import { newsOfMany, tellStarter } from './tell';
import { elsewhere, flowTools, PROMPT_SECTION } from './tools';

export interface FlowsOptions extends RunsOptions {
  /** How long after the start the runs of before go on (ms); the window and the MCP servers come first */
  wakeMs?: number;
  /** How often the folders are looked at (ms) */
  pollMs?: number;
  /** The least time between two events of one run (ms) */
  everyMs?: number;
  /** Tells the user while the window is in the background: a run needs them, or is done */
  notify?(sessionId: string | undefined, title: string, body: string): void;
  /** Shows a file in the Finder */
  reveal?(file: string): void;
  /** Where a run's record goes, or null: they changed their mind. Default: the window's save dialog */
  chooseRecord?(name: string, format: RecordFormat): Promise<string | null>;
}

/** The first flow a project gets with "New flow": it runs as it is */
const FIRST = `---
name: first-flow
description: One agent writes, another checks it, and you decide.
limits: $2, 20 min
asks:
  topic: What should it be about?
---
Write for a reader who has two minutes.

## Write
Write half a page about {topic}.

## Check
- if not approved: back to Write, at most 2 times
Is every sentence true and needed? Name each one that is not.

## Your turn
- person: you
- gets: Write
- if not approved: back to Write
Is this what you want?
`;

/** The save dialog, in the Downloads folder */
async function chooseIn(app: App, name: string, format: RecordFormat): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { app: electron, dialog } = require('electron') as typeof import('electron');
  const options = { title: 'The record of a run', defaultPath: path.join(electron.getPath('downloads'), name), filters: [format === 'json' ? { name: 'JSON', extensions: ['json'] } : { name: 'Markdown', extensions: ['md'] }] };
  const win = app.window();
  const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  return r.canceled || !r.filePath ? null : r.filePath;
}

export function setupFlows(app: App, opts: FlowsOptions = {}): Flows {
  const runs = new Runs(app, opts);
  const flows = new Flows(app, runs);
  app.provide('flows', flows);

  // ---------- The window ----------

  const id = (v: unknown): string => String(v ?? '');
  app.rpc.handle('flows.list', (sessionId) => {
    const cwd = flows.cwdOf(id(sessionId));
    // (it waits for no service: what one says of its models comes after)
    void flows.askModels(cwd).then((news) => news && app.push('flows:changed', null));
    return flows.list(cwd);
  });
  app.rpc.handle('flows.limits', async (sessionId, name) => {
    const cwd = flows.cwdOf(id(sessionId));
    const f = flows.find(cwd, id(name));
    return f ? flows.limits(cwd, f.info, id(sessionId)) : null;
  });
  app.rpc.handle('flows.all', (sessionId) => flows.all(flows.cwdOf(id(sessionId))).map((f) => f.info));
  // (a form is for the project it was opened in, whichever is on screen by the time it is saved)
  const folderOf = (folder: unknown): string => folderNamed(folder) ?? app.config().workingDirectory;
  app.rpc.handle('flows.text', (name, folder) => flowText(flows, folderOf(folder), id(name)));
  app.rpc.handle('flows.look', (raw, folder, file) => lookAt(app, folderOf(folder), id(raw), typeof file === 'string' && file ? file : undefined));
  app.rpc.handle('flows.import', async () => {
    const file = await pickFile(app, 'A flow’s file');
    return file ? readPicked(file) : null;
  });
  app.rpc.handle('flows.save', async (raw, to, folder) => {
    const name = await saveFlow(app, flows, folderOf(folder), id(raw), to);
    app.parts.changed();
    app.push('flows:changed', null);
    return name;
  });
  app.rpc.handle('flows.difference', (was, now) => decidesIn(id(was), id(now), 'flow.md').filter((l) => !onlyWords(l)));
  app.rpc.handle('flows.runs', (sessionId) => runs.list(sessionId === undefined ? undefined : id(sessionId)));
  app.rpc.handle('flows.waiting', (sessionId) => flows.waitingBeside(id(sessionId)));
  app.rpc.handle('flows.run', (runId) => {
    // (what is new by then comes as an event of the run)
    void runs.look(id(runId));
    return runs.run(id(runId));
  });
  app.rpc.handle('flows.start', async (sessionId, name, answers, agreed, keep) => {
    const session = id(sessionId);
    const r = await flows.start({ sessionId: session, cwd: flows.cwdOf(session), name: id(name), answers, ...(agreed ? { agreed: id(agreed) } : {}), ...(keep ? { keep: { run: id(keep.run), hash: id(keep.hash) } } : {}) });
    return r.ok ? { ok: true, runId: r.runId } : { ok: false, error: r.error, ...(r.consent ? { consent: r.consent } : {}) };
  });
  app.rpc.handle('flows.startEach', async (sessionId, name, each, agreed) => {
    const session = id(sessionId);
    const cwd = flows.cwdOf(session);
    const f = flows.find(cwd, id(name));
    if (!f) return { ok: false, error: flows.unknown(cwd, id(name)) };
    const r = await flows.startEach(f, { sessionId: session, cwd, ...(agreed ? { agreed: id(agreed) } : {}) }, Array.isArray(each) ? each : []);
    return r.ok ? { ok: true, runs: r.runs, ...(r.batch ? { batch: r.batch } : {}), ...(r.missed ? { missed: r.missed } : {}) } : { ok: false, error: r.error, ...(r.consent ? { consent: r.consent } : {}) };
  });
  app.rpc.handle('flows.pause', (runId) => runs.pause(id(runId)));
  app.rpc.handle('flows.goOn', async (sessionId, runId, answers) => {
    const on = await flows.goOn(id(runId), answers && typeof answers === 'object' ? answers : undefined, { sessionId: id(sessionId) });
    if (!on) return null;
    const { file: _, lines: __, ...plan } = on;
    return plan;
  });
  app.rpc.handle('flows.answers', (runId) => runs.begunWith(id(runId))?.answers ?? null);
  app.rpc.handle('flows.stop', (runId) => runs.stop(id(runId)));
  app.rpc.handle('flows.resume', (runId, limits) => runs.resume(id(runId), limits));
  app.rpc.handle('flows.sign', (runId, a) => runs.sign(id(runId), { step: id(a?.step), hash: id(a?.hash), approve: a?.approve === true, note: typeof a?.note === 'string' ? a.note : '', ...(Array.isArray(a?.entries) ? { entries: a.entries.filter((n) => Number.isInteger(n) && n >= 0) } : {}) }));
  app.rpc.handle('flows.leaveOut', (runId, a) => runs.leaveOut(id(runId), { step: id(a?.step), hash: id(a?.hash), files: Array.isArray(a?.files) ? a.files.filter((f) => typeof f === 'string' && f) : [] }));
  app.rpc.handle('flows.changed', (runId) => runs.changed(id(runId)));
  app.rpc.handle('flows.open', (sessionId, name) => {
    const cwd = flows.cwdOf(id(sessionId));
    if (name !== undefined) {
      const file = flows.find(cwd, id(name))?.info.file;
      if (!file) return { ok: false, error: flows.unknown(cwd, id(name)) };
      opts.reveal?.(file);
      return { ok: true };
    }
    const off = policy.why('feature', 'flows');
    if (off) return { ok: false, error: off };
    if (onMachine(cwd)) return { ok: false, error: elsewhere() };
    try {
      let made = 'first-flow';
      for (let n = 2; flows.find(cwd, made) || fs.existsSync(placeFor(cwd, made, []).file); n++) made = `first-flow-${n}`;
      const { file } = placeFor(cwd, made, []);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, FIRST.replace('first-flow', made), { flag: 'wx' });
      app.parts.changed();
      return { ok: true, made: { name: made, file: path.relative(cwd, file) } };
    } catch (err) {
      return { ok: false, error: `The flow could not be made: ${err instanceof Error ? err.message : String(err)}` };
    }
  });

  app.rpc.handle('flows.record', async (runId, as) => {
    const run = runs.run(id(runId));
    if (!run) return { ok: false, error: 'There is no such run.' };
    const format: RecordFormat = as === 'json' ? 'json' : 'markdown';
    const plain = (text: string): string => text.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^[.…-]+|-+$/g, '');
    const name = `${[run.flow.name, run.about ?? '', run.id].map(plain).filter(Boolean).join(' ')}.${format === 'json' ? 'json' : 'md'}`;
    try {
      const file = await (opts.chooseRecord ?? ((n, f) => chooseIn(app, n, f)))(name, format);
      if (!file) return { ok: true };
      writeRecord(runs.whereIs(run.id), file, format, { now: runs.now(), by: runs.who() });
      return { ok: true, file };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // A run's events: the first at once, then the newest at most every `everyMs`
  const every = opts.everyMs ?? 250;
  const pushed = new Map<string, { at: number; timer: NodeJS.Timeout | null }>();
  const push = (run: Runner): void => {
    const p = pushed.get(run.id) ?? { at: 0, timer: null };
    pushed.set(run.id, p);
    if (p.timer) return;
    p.timer = setTimeout(() => {
      p.timer = null;
      p.at = Date.now();
      app.push('flows:run', run.run());
    }, Math.max(0, p.at + every - Date.now()));
    p.timer.unref?.();
  };
  const known = new Set<string>();
  runs.onChange((run) => {
    push(run);
    if (known.has(run.id) && !run.over) return;
    if (run.over) known.delete(run.id);
    else known.add(run.id);
    app.push('flows:changed', null);
  });

  // ---------- When a run needs somebody ----------

  const untold = new Set<Runner>();
  const said = new Map<string, Set<string>>();
  const tell = (run: Runner): void => {
    if (tellStarter(app, run, runs)) untold.delete(run);
    else untold.add(run);
  };
  runs.onRest((run) => {
    tell(run);
    const now: FlowRun = run.run();
    if (now.state === 'stopped' || run.now.paused?.hand) return;
    const all = now.batch ? runs.together(now.batch.id) : [];
    if (all.length > 1) {
      const news = newsOfMany(all, said);
      return void (news && opts.notify?.(now.sessionId, news.title, news.text));
    }
    opts.notify?.(now.sessionId, now.state === 'done' ? 'A flow is done' : 'A flow needs you', standingText(now));
  });
  app.events.on((_id, ev) => {
    if (untold.size && ev.type === 'run_end' && !ev.continued) setImmediate(() => [...untold].forEach(tell));
  });

  app.commands.register(flowCommand(flows));
  for (const tool of flowTools(app, flows)) app.tools.register({ ...tool, optional: true, group: 'flows', asksItself: true });
  app.prompt.add('flows', () => PROMPT_SECTION, { optional: true, group: 'flows' });
  app.parts.register({
    id: 'flows',
    name: 'Flows',
    what: 'Several agents, one after another, from a file.',
    group: 'What you can add',
    order: 2,
    opens: { settings: 'flows' },
    held: { feature: 'flows' },
    now: (cwd) => tally(flows.list(cwd), 'flow'),
    project: (cwd) => ({ text: tally(flows.list(cwd).filter((f) => f.source === 'project'), 'flow', '').text }),
  });

  // ---------- The files, read again when they change ----------

  const here = (): string => app.config().workingDirectory;
  let stamp = stampOfFlows(here());
  let commands = runs.commandStamp();
  const look = setInterval(() => {
    // (a run of the command line began to wait, or somebody answered it there)
    const waiting = runs.commandStamp();
    if (waiting !== commands) {
      commands = waiting;
      app.push('flows:changed', null);
      flows.commandRunsChanged();
    }
    const now = stampOfFlows(here());
    if (now === stamp) return;
    stamp = now;
    app.parts.changed();
    app.push('flows:changed', null);
  }, opts.pollMs ?? 2000);
  look.unref?.();

  const wake = setTimeout(() => runs.wakeUp(), opts.wakeMs ?? 1500);
  wake.unref?.();
  app.onQuit(() => {
    clearInterval(look);
    clearTimeout(wake);
    for (const p of pushed.values()) if (p.timer) clearTimeout(p.timer);
  });
  return flows;
}
