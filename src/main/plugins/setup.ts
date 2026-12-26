// Plugins in the app: what Settings → Plugins calls, and what follows a change, by the user here or by the silo command:
// the MCP servers, the mods and the settings are read again. Skills, agents, instructions and hooks are read when they
// are used.

import fs from 'node:fs';
import path from 'node:path';
import type { PluginAnswers } from '../../shared/plugins';
import type { AppHost, AuditService, ModsService } from '../app';
import { policy, settingsLayer } from '../config';
import { reloadSettingsNow } from '../config/setup';
import { count } from '../parts';
import { isRecord, primeKeychain, trashItem } from '../platform';
import { readRecords, recordsFile, recordsProblem } from '../workspace';
import { pluginChanges } from './changes';
import { Plugins } from './required';
import { REMOVED_DIR } from './service';

/** How often the record is looked at for a change the silo command made */
const WATCH_MS = 2000;
/** … and one that an organisation requires and could not be had is tried again */
const RETRY_MS = 5 * 60_000;

export function setupPlugins(app: AppHost): Plugins {
  const svc = new Plugins({ trash: trashItem, keychain: () => app.config().keychain !== false, cwd: () => app.config().workingDirectory });
  svc.close(); // sweeps what a crash left
  primeKeychain(Object.values(readRecords(svc.dir)).flatMap((r) => Object.values(r.options ?? {})));
  void svc.seed().catch((err: unknown) => console.warn('[plugins] what is installed could not be kept as it was installed:', err));
  const file = recordsFile(svc.dir);
  let known = JSON.stringify(readRecords(svc.dir));
  /** The file as it was last looked at, with what of it cannot be read */
  const look = () => JSON.stringify([readRecords(svc.dir), recordsProblem(svc.dir)]);
  let seen = look();

  /** To the Trash with what the silo command removed: it has none of its own to put things in */
  const sweep = async () => {
    const at = path.join(svc.dir, REMOVED_DIR);
    for (const name of fs.existsSync(at) ? fs.readdirSync(at) : []) await trashItem(path.join(at, name)).catch((err: unknown) => console.warn('[plugins] not moved to the Trash:', err));
  };

  const changed = () => {
    const was = JSON.parse(known) as ReturnType<typeof readRecords>;
    // (what cannot be read there was not removed: somebody may put it right)
    const now = { ...(recordsProblem(svc.dir) ? was : {}), ...readRecords(svc.dir) };
    known = JSON.stringify(now);
    seen = look();
    for (const line of pluginChanges(was, now)) app.service<AuditService>('audit')?.note(line);
    // (first: the list says what of theirs holds)
    reloadSettingsNow();
    app.push('plugins:changed', svc.list());
    app.parts.changed();
    app.service<ModsService>('mods')?.pluginsChanged();
    void (async () => {
      for (const name of Object.keys(was)) if (now[name]?.installedAt !== was[name].installedAt) await app.mcp?.forgetPlugin(name);
      await app.mcp?.reload();
      await sweep();
    })().catch((err: unknown) => console.warn('[plugins]', err));
  };
  const onFile = () => {
    if (look() !== seen) changed();
  };
  fs.watchFile(file, { interval: WATCH_MS, persistent: false }, onFile);
  // Those an organisation requires: now, when its file changes, and again while one could not be had
  const bring = async () => {
    if (!svc.due()) return;
    const say = (message: string) => app.runtime.emit(app.runtime.foregroundId(), { type: 'error', kind: 'notice', message });
    if (await svc.getRequired(say, { note: say })) changed();
    // What is missing, or no longer is: the window says it in Settings, and in the banner where no run starts
    app.push('settings:changed', settingsLayer.info(app.config()));
    app.push('config:changed', app.windowConfig());
  };
  const brought = () => void bring().catch((err: unknown) => console.warn('[plugins] what your organisation requires:', err));
  const off = policy.onChange(() => {
    // (what is allowed is another now: each row says so)
    app.push('plugins:changed', svc.list());
    brought();
  });
  const again = setInterval(brought, RETRY_MS);
  again.unref();
  brought();
  app.onQuit(() => {
    off();
    clearInterval(again);
    fs.unwatchFile(file, onFile);
    svc.close();
  });
  void sweep();

  const after = async (work: Promise<unknown>) => {
    await work;
    changed();
    return svc.list();
  };
  app.parts.register({
    id: 'plugins',
    name: 'Plugins',
    what: 'Skills, hooks, servers, settings in one package.',
    group: 'What you can add',
    order: 6,
    opens: { settings: 'plugins' },
    held: { feature: 'plugins', keys: ['policy.use.plugin'] },
    now() {
      const all = svc.list();
      const on = all.filter((p) => p.enabled).length;
      return all.length ? { text: `${count(on, 'plugin')} on${all.length > on ? `, ${all.length - on} off` : ''}`, from: ['plugin'] } : { text: 'None yet', from: [] };
    },
  });
  app.rpc.handle('plugins.list', () => svc.list());
  app.rpc.handle('plugins.note', () => svc.note());
  app.rpc.handle('plugins.fetch', (source) => svc.fetch(String(source ?? '')));
  app.rpc.handle('plugins.pick', (token, name) => svc.pick(String(token), String(name)));
  app.rpc.handle('plugins.install', (token, values, answers) => after(svc.install(String(token), isRecord(values) ? values : {}, { agree: namesIn(answers?.agree), take: namesIn(answers?.take), over: Array.isArray(answers?.over) ? answers.over.map(String) : [] })));
  app.rpc.handle('plugins.agree', (name, key, yes, shown) => after(svc.agree(String(name), String(key), yes === true, shown === undefined ? undefined : String(shown))));
  app.rpc.handle('plugins.rollback', (name) => after(svc.rollback(String(name))));
  app.rpc.handle('plugins.difference', async (name, file) => {
    const both = await svc.difference(String(name), String(file));
    app.push('plugins:changed', svc.list());
    return both;
  });
  app.rpc.handle('plugins.useOwn', (name, file) => after(svc.useOwn(String(name), String(file))));
  app.rpc.handle('plugins.cancel', (token) => svc.cancel(String(token)));
  app.rpc.handle('plugins.check', (name) => svc.check(String(name)));
  app.rpc.handle('plugins.setEnabled', (name, on) => after(svc.setEnabled(String(name), on === true)));
  app.rpc.handle('plugins.setOptions', (name, values) => after(svc.setOptions(String(name), isRecord(values) ? values : {})));
  app.rpc.handle('plugins.remove', (name) => after(svc.remove(String(name))));
  return svc;
}

/** The lists of an answer, by plugin */
function namesIn(raw: unknown): NonNullable<PluginAnswers['agree']> {
  return isRecord(raw) ? Object.fromEntries(Object.entries(raw).flatMap(([name, list]) => (Array.isArray(list) ? [[name, list.map(String)]] : []))) : {};
}
