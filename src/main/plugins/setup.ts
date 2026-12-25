// Plugins in the app: what Settings → Plugins calls, and what follows a change, by the user here or by the silo command:
// the MCP servers and the mods are read again. Skills, agents and hooks are read when they are used.

import fs from 'node:fs';
import path from 'node:path';
import type { AppHost, AuditService, ModsService } from '../app';
import { count } from '../parts';
import { isRecord, trashItem } from '../platform';
import { readRecords, recordsFile } from '../workspace';
import { pluginChanges } from './changes';
import { Plugins, REMOVED_DIR } from './service';

/** How often the record is looked at for a change the silo command made */
const WATCH_MS = 2000;

export function setupPlugins(app: AppHost): Plugins {
  const svc = new Plugins({ trash: trashItem });
  svc.close(); // sweeps what a crash left
  const file = recordsFile(svc.dir);
  let known = JSON.stringify(readRecords(svc.dir));

  /** To the Trash with what the silo command removed: it has none of its own to put things in */
  const sweep = async () => {
    const at = path.join(svc.dir, REMOVED_DIR);
    for (const name of fs.existsSync(at) ? fs.readdirSync(at) : []) await trashItem(path.join(at, name)).catch((err: unknown) => console.warn('[plugins] not moved to the Trash:', err));
  };

  const changed = () => {
    const now = readRecords(svc.dir);
    const was = JSON.parse(known) as typeof now;
    known = JSON.stringify(now);
    for (const line of pluginChanges(was, now)) app.service<AuditService>('audit')?.note(line);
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
    if (JSON.stringify(readRecords(svc.dir)) !== known) changed();
  };
  fs.watchFile(file, { interval: WATCH_MS, persistent: false }, onFile);
  app.onQuit(() => {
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
    what: 'Skills, agents, hooks and servers that come as one package.',
    group: 'What you can add',
    order: 6,
    opens: { settings: 'plugins' },
    now() {
      const all = svc.list();
      const on = all.filter((p) => p.enabled).length;
      return all.length ? { text: `${count(on, 'plugin')} on${all.length > on ? `, ${all.length - on} off` : ''}`, from: ['plugin'] } : { text: 'None yet' };
    },
  });
  app.rpc.handle('plugins.list', () => svc.list());
  app.rpc.handle('plugins.fetch', (source) => svc.fetch(String(source ?? '')));
  app.rpc.handle('plugins.pick', (token, name) => svc.pick(String(token), String(name)));
  app.rpc.handle('plugins.install', (token, values) => after(svc.install(String(token), isRecord(values) ? values : {})));
  app.rpc.handle('plugins.cancel', (token) => svc.cancel(String(token)));
  app.rpc.handle('plugins.check', (name) => svc.check(String(name)));
  app.rpc.handle('plugins.setEnabled', (name, on) => after(svc.setEnabled(String(name), on === true)));
  app.rpc.handle('plugins.setOptions', (name, values) => after(svc.setOptions(String(name), isRecord(values) ? values : {})));
  app.rpc.handle('plugins.remove', (name) => after(svc.remove(String(name))));
  return svc;
}
