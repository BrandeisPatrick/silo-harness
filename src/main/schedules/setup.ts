// Scheduled tasks: prompts sent and flows started later, once or on a rhythm, by the user (from the window) or by the agent (through
// its tools, each one approved). Wires the scheduler into the app: service, RPC, tools, prompt section, /schedules.

import type { App, FlowsService } from '../app';
import type { PowerStatus } from '../../shared/schedules';
import { projectFolder } from '../platform';
import { createScheduler, type Scheduler, type SchedulerOptions } from './service';
import { scheduleLine, scheduleTools } from './tools';

export type { Scheduler, SchedulerOptions } from './service';

const PROMPT_SECTION = [
  '## Schedules',
  'schedule_create runs a prompt, or starts a flow, later or regularly while the app is open; the user approves every schedule. Runs work in the folder the schedule was made in, under the usual permission mode and rules.',
].join('\n');

/** `opts` is for tests: an injected clock, timer and store. Returns the scheduler (also provided as 'schedules'). */
export function setupSchedules(app: App, opts: SchedulerOptions = {}): Scheduler {
  const now = opts.now ?? Date.now;
  const svc = createScheduler(app, opts);
  app.provide('schedules', svc);

  // From the window: the user is the one asking, so no approval card
  app.rpc.handle('schedules.list', () => svc.list());
  app.rpc.handle('schedules.create', (input) => svc.create(input, 'user'));
  app.rpc.handle('schedules.update', (id, patch) => svc.update(id, patch));
  app.rpc.handle('schedules.remove', (id) => {
    svc.remove(id);
    return svc.list();
  });
  app.rpc.handle('schedules.runNow', (id) => svc.runNow(id));
  app.rpc.handle('schedules.preview', (when) => svc.preview(when));
  app.rpc.handle('schedules.flows', (cwd) => {
    const dir = projectFolder(typeof cwd === 'string' && cwd ? cwd : app.config().workingDirectory);
    return (app.service<FlowsService>('flows')?.list(dir) ?? []).map((f) => {
      const { agree } = svc.lookAt({ name: f.name }, dir);
      const wrong = f.problems.find((p) => !p.warning);
      return { name: f.name, description: f.description, asks: f.asks, ...(wrong ? { problem: `Line ${wrong.line}: ${wrong.text}` } : {}), ...(agree ? { agree } : {}) };
    });
  });
  app.rpc.handle('schedules.chooseFolder', async (defaultPath) => {
    const win = app.window();
    if (!win) return null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dialog } = require('electron') as typeof import('electron');
    const start = typeof defaultPath === 'string' && defaultPath ? defaultPath : app.config().workingDirectory;
    const res = await dialog.showOpenDialog(win, { title: 'The folder the task works in', properties: ['openDirectory', 'createDirectory'], defaultPath: start });
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
  });

  for (const tool of scheduleTools(svc, now)) app.tools.register({ ...tool, optional: true, group: 'schedules', asksItself: true });
  app.prompt.add('schedules', () => PROMPT_SECTION, { optional: true, group: 'schedules' });
  app.commands.register({
    name: 'schedules',
    description: 'List scheduled tasks and when they run next',
    source: 'app',
    run: () => {
      const all = svc.list();
      if (!all.length) return { notice: 'No schedules yet.' };
      const t = now();
      return { notice: `${all.length} schedule${all.length === 1 ? '' : 's'}:\n${all.map((s) => scheduleLine(s, t)).join('\n')}` };
    },
  });
  app.onQuit(() => svc.dispose());
  return svc;
}

// Keep the Mac awake: hold off system sleep while sessions run ('running') or whenever the app is open ('always').
// 'prevent-app-suspension' lets the display sleep; a long unattended run (a schedule, a big refactor) keeps going.

/** The part of Electron's powerSaveBlocker this needs; injected in tests */
export interface SleepBlocker {
  start(): number;
  stop(id: number): void;
}

/** Electron's blocker, loaded on first use so this module stays loadable under plain Node */
function electronBlocker(): SleepBlocker {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { powerSaveBlocker } = require('electron') as typeof import('electron');
  return { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: (id) => powerSaveBlocker.stop(id) };
}

export function setupPower(app: App, opts: { blocker?: SleepBlocker } = {}): void {
  let blocker = opts.blocker;
  let held: number | null = null;
  let quitting = false;
  let mode: PowerStatus['mode'] = app.config().keepAwake ?? 'running';
  const running = new Set(app.runtime.running());
  /** Runs of flows whose provider does not answer: they try again by themselves, which a Mac asleep does not */
  const later = new Set<string>();
  let last: PowerStatus | null = null;

  const status = (): PowerStatus => ({ mode, active: held !== null });

  function apply(): void {
    const want = !quitting && (mode === 'always' || (mode === 'running' && (running.size > 0 || later.size > 0)));
    if (want && held === null) {
      try {
        blocker ??= electronBlocker();
        held = blocker.start();
      } catch (err) {
        console.warn('[power] could not keep the system awake:', err);
      }
    } else if (!want && held !== null) {
      const id = held;
      held = null;
      try {
        blocker!.stop(id);
      } catch (err) {
        console.warn('[power] could not release the sleep blocker:', err);
      }
    }
    const now = status();
    if (!last || last.mode !== now.mode || last.active !== now.active) {
      last = now;
      app.push('power:changed', now);
    }
  }

  app.events.on((sessionId, ev) => {
    if (ev.type === 'run_start') running.add(sessionId);
    else if (ev.type === 'run_end') {
      // Cut by "Send now": the session runs on with the next message, so the Mac stays awake
      if (ev.continued) return;
      running.delete(sessionId);
      // Drop sessions whose end we missed, so a lost event cannot keep the Mac awake for good
      for (const id of running) if (!app.runtime.isRunning(id)) running.delete(id);
    } else return;
    apply();
  });
  app.service<FlowsService>('flows')?.onState((run) => {
    if (run.later) later.add(run.id);
    else if (!later.delete(run.id)) return;
    apply();
  });
  app.onConfig((next) => {
    if (next.keepAwake === mode) return;
    mode = next.keepAwake ?? 'running';
    apply();
  });
  app.rpc.handle('power.status', () => status());
  app.onQuit(() => {
    quitting = true;
    apply();
  });
  apply();
}
