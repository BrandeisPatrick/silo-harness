// The app without its window, for the two entries that have none: one run for a script (run.ts, `silo run`) and the
// sessions of an editor's panel (acp.ts, `silo acp`). The same App the window has (its providers, tools, skills, MCP
// servers, hooks and permission rules), without the parts that need a window. Nothing here may load Electron, and
// nothing of the app's is written: config.json, its sessions and what Auto mode learned stay as they are.

import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../shared/types';
import { LearnedStore } from './agent';
import { setupGoal } from './agent/setup';
import { type AppHost, createApp } from './app';
import { type CopyOf, inCopy, LOOK_MS, policy, serverRefused, type SettingsLayer } from './config';
import { setupHooks } from './hooks/setup';
import { FileTokenStore, McpManager, myServers, type TokenStore } from './mcp';
import { setAppDataDir } from './permissions';
import { envOf, projectFolder, tilde } from './platform';
import './plugins'; // says which of those an organisation requires are there: without them a run may not start (policy.why)
import { type AuditOptions, setupRecords } from './records/setup';
import { setupSubagents } from './subagents/setup';
import { pluginServers } from './workspace';

export interface HeadlessOptions {
  /** The app's data folder (config.json, mcp-auth.json, …) */
  dataDir: string;
  appRoot: string;
  version: string;
  sessionsDir: string;
  config: AppConfig;
  /** false: no plugin's MCP servers (the config says the others) */
  mcp?: boolean;
  settings?: SettingsLayer;
  /** The config once an organisation's file changed: the settings read again, with what this start asked for over them */
  again: (current: AppConfig) => AppConfig;
  unattended?: Parameters<typeof createApp>[0]['unattended'];
  editor?: Parameters<typeof createApp>[0]['editor'];
  /** It works in a copy of a project: the project's sign-ins hold there */
  of?: CopyOf;
  /** Which entry this is, for the audit log, which it writes as the app does */
  audit: AuditOptions;
}

export function headlessApp(o: HeadlessOptions): AppHost {
  // config.json there holds every project's permission rules: a write to it always asks
  setAppDataDir(o.dataDir);
  // It is in use again: what is kept goes by when it last was (records/retention.ts)
  if (fs.existsSync(o.sessionsDir)) fs.utimesSync(o.sessionsDir, new Date(), new Date());
  const app = createApp({
    userData: o.dataDir,
    appRoot: o.appRoot,
    loadConfig: () => o.config,
    // Its mode, rules and folder are its own: nothing of them reaches config.json
    saveConfig: () => {},
    sessionsDir: o.sessionsDir,
    settings: o.settings,
    unattended: o.unattended,
    editor: o.editor,
    mcp: (self) =>
      new McpManager({
        getConfig: () => self.config(),
        saveConfig: (patch) => void self.updateConfig(patch),
        cwd: () => projectFolder(self.config().workingDirectory),
        env: (folder) => envOf(self.configIn(folder)),
        plugins: () => (o.mcp === false ? [] : pluginServers()),
        mine: () => (o.mcp === false ? {} : myServers()),
        refuses: serverRefused,
        version: o.version,
        auth: { store: signIns(o), openExternal: () => Promise.reject(new Error('Sign in from the app: nobody is here to do it.')) },
      }),
  });
  // What an organisation changes reaches what is open here too (the window does this in config/setup.ts)
  policy.refresh();
  const off = policy.onChange(() => {
    app.updateConfig(o.again);
    void app.mcp?.reload().catch((err: unknown) => console.warn('[mcp] reload failed:', err));
  }, true);
  const looks = setInterval(() => policy.refresh(), LOOK_MS);
  looks.unref();
  app.onQuit(() => {
    clearInterval(looks);
    off();
  });
  setupRecords(app, o.audit);
  setupHooks(app);
  setupGoal(app);
  setupSubagents(app);
  // The app's file, read only: what is answered here is remembered as long as this process
  app.provide('auto-learned', new LearnedStore(path.join(o.dataDir, 'auto-learned.json'), false));
  return app;
}

/** The sign-ins of the user's servers. That of a project's server is kept by the project's folder, for its copy too */
function signIns({ dataDir, of }: HeadlessOptions): TokenStore {
  const store = new FileTokenStore(path.join(dataDir, 'mcp-auth.json'));
  if (!of) return store;
  const project = projectFolder(of.dir);
  const there = inCopy(of, project) ?? of.copy;
  const key = (k: string): string => (k.endsWith(`\n${there}`) ? `${k.slice(0, -there.length)}${project}` : k);
  return { get: (k) => store.get(key(k)), set: (k, record) => store.set(key(k), record), delete: (k) => store.delete(key(k)) };
}

/** Why a server the user set up is not there */
export function serverNotices(app: AppHost): string[] {
  return (app.mcp?.list() ?? [])
    .filter((s) => s.status !== 'connected' && s.status !== 'disabled')
    .map((s) => `MCP server ${s.name} is not available: ${s.status === 'blocked' ? 'this project adds it and you have not trusted it yet (Settings → MCP servers in the app)' : s.error || s.status}`);
}

/** What the settings files here forbid and Silo could not read: it does not hold, and nobody would know */
export function ruleNotices(layer: SettingsLayer): string[] {
  const { files, claude = [] } = layer.info();
  return [
    ...claude.filter((f) => f.error).map((f) => `${tilde(f.path)} ${f.error}. Its rules do not hold in this run.`),
    ...[...files, ...claude].flatMap((f) => f.invalid.filter((i) => /^permissions(\.(ask|deny)|$)/.test(i.key)).map((i) => `${tilde(f.path)}: ${i.key} does not hold in this run: ${i.message}`)),
  ];
}
