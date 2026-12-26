// Feature: hooks. Commands and HTTP endpoints from the settings files (Claude Code's `hooks` setting) and mods'
// hook handlers, run around the agent's actions (agent.ts fires them; hooks/engine.ts runs and merges them). This
// file makes the engine, offers it as the 'hooks' service, answers Settings → Hooks and fires SessionEnd at quit.

import type { App, SettingsFilesService } from '../app';
import type { HooksInfo } from '../../shared/hooks';
import { hookRefused, settingsLayer, SettingsHooks } from '../config';
import { tally } from '../parts';
import { envOf, folderNamed } from '../platform';
import { changedHook, newName, withHook, withoutHook } from './edit';
import { HookEngine } from './engine';
import { hookStart } from './run';

export type { HookEngine } from './engine';

export interface HooksFeature {
  engine: HookEngine;
  info(): HooksInfo;
  dispose(): void;
}

export function setupHooks(app: App, opts: { userFile?: () => string } = {}): HooksFeature {
  const settings = new SettingsHooks({ config: () => app.config(), userFile: opts.userFile ?? (() => settingsLayer.userFile()) });
  let timer: NodeJS.Timeout | null = null;
  const changed = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      app.push('hooks:changed', info());
      app.parts.changed();
    }, 150);
  };
  const engine = new HookEngine({
    settings: (cwd) => settings.forCwd(cwd),
    off: () => app.config().hooksOff,
    refuses: hookRefused,
    onRuns: changed,
    log: (line) => console.warn(line),
  });
  const cwd = () => app.config().workingDirectory;
  const files = () => {
    const f = app.service<SettingsFilesService>('settings-files');
    if (!f) throw new Error('The settings files cannot be changed here.');
    return f;
  };
  function info(): HooksInfo {
    const here = cwd();
    return { hooks: engine.entries(here), runs: engine.recentRuns(), disabled: engine.disabled(here), problems: settings.problems(here) };
  }
  /** One that is off is off by its name: it stays off by the new one */
  function stillOff(was: string, now: string): void {
    const renamed = (names: string[]) => names.map((n) => (n === was ? now : n));
    if (was === now || !app.config().hooksOff?.includes(was)) return;
    app.updateConfig((c) => ({ ...c, hooksOff: renamed(c.hooksOff ?? []) }));
    // (the list may be your settings.json's)
    if (app.config().hooksOff?.includes(was)) files().edit('user', (data) => Array.isArray(data.hooksOff) && (data.hooksOff = renamed(data.hooksOff)));
  }
  type Scope = 'user' | 'project';
  /** Why an organisation refuses it: asked about what it starts, in the project it is written for */
  const refuses = (scope: Scope, folder = cwd()) => (h: Parameters<typeof hookStart>[0]) => hookRefused(hookStart(h, { cwd: folder, projectDir: folder, env: envOf(app.configIn(folder)) }), scope);
  const disposers = [
    app.provide('hooks', engine),
    app.rpc.handle('hooks.info', () => info()),
    app.rpc.handle('hooks.clearRuns', () => {
      engine.clearRuns();
      return info();
    }),
    app.rpc.handle('hooks.add', (hook) => {
      const scope: Scope = hook.scope === 'project' ? 'project' : 'user';
      const folder = folderNamed(hook.folder);
      const { applied } = files().edit(scope, withHook(hook, refuses(scope, folder)), folder);
      return { info: info(), applied };
    }),
    app.rpc.handle('hooks.change', (was, hook) => {
      const scope: Scope = hook.scope === 'project' ? 'project' : 'user';
      const folder = folderNamed(hook.folder);
      const { applied } = files().edit(scope, changedHook({ name: String(was?.name), ...(was?.if ? { if: String(was.if) } : {}) }, hook, refuses(scope, folder)), folder);
      stillOff(String(was.name), newName(hook));
      return { info: info(), applied };
    }),
    app.rpc.handle('hooks.remove', (scope, name, folder) => {
      files().edit(scope === 'project' ? 'project' : 'user', withoutHook(String(name)), folderNamed(folder));
      return info();
    }),
    // The folder or a trust decision changed: the hooks in effect may have too.
    app.onConfig((next, prev) => {
      if (next.workingDirectory !== prev.workingDirectory || JSON.stringify(next.settingsTrusted) !== JSON.stringify(prev.settingsTrusted) || JSON.stringify(next.hooksOff) !== JSON.stringify(prev.hooksOff)) changed();
    }),
  ];
  disposers.push(
    app.parts.register({
      id: 'hooks',
      name: 'Hooks',
      what: 'Your commands, run before and after it acts.',
      group: 'What you can add',
      order: 4,
      opens: { settings: 'hooks' },
      held: { keys: ['policy.managedHooksOnly', 'policy.use.hook', 'hooksOff'] },
      now(cwd) {
        const off = engine.disabled(cwd);
        const there = engine.entries(cwd);
        const all = tally(there.filter((h) => !h.off && !h.refused), 'hook', off || there.length ? 'All turned off' : 'None yet');
        return off && there.length ? { ...all, text: `${all.text}, the others turned off` } : all;
      },
      project: (cwd) => ({ text: tally(engine.entries(cwd).filter((h) => h.source === 'project'), 'hook', '').text }),
    }),
  );
  // SessionEnd for the sessions that started, within its budget (the quit handlers get 3 s each).
  app.onQuit(() => app.runtime.endSessions('quit'));
  const dispose = () => {
    if (timer) clearTimeout(timer);
    for (const d of disposers.splice(0)) d();
  };
  return { engine, info, dispose };
}
