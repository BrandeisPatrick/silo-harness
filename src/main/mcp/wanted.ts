// The servers there should be: the user's (settings), the project's (.mcp.json, each with the trust it has) and those
// of the plugins that are on. manager.ts connects what is new and drops what is gone.

import path from 'node:path';
import type { AppConfig, McpScope, McpServerConfig } from '../../shared/types';
import type { PluginServer } from '../workspace';
import { expandHome, NAME_RE, normalizeServerConfig, readProjectServers } from './config';
import { pluginServerConfig, pluginServerName } from './plugin-servers';
import { errorText } from './results';

export interface Wanted {
  name: string;
  scope: McpScope;
  /** A project's: the project's folder ('' for the others) */
  folder: string;
  config: McpServerConfig;
  /** Why its entry cannot be used */
  invalid?: string;
  plugin?: PluginServer;
  /** A project's server runs only when trusted as it is now; the others are the user's own doing */
  trust: 'yes' | 'no' | 'changed';
}

/** A server as it is started or called: what may be used is asked about this, and this is what is used */
export type AsRun =
  | { url: string; command?: undefined }
  /** `sets`: the variables its entry gives it, on top of `env` */
  | { command: string; args: string[]; cwd: string; sets: Record<string, string>; env: NodeJS.ProcessEnv; url?: undefined };

/** `fill` puts in what the references in the entry stand for; `home`: ~ in an argument is the home folder; `folder`: where it starts, unless its entry says otherwise */
export function asRun(c: McpServerConfig, fill: (value: string) => string, home: boolean, folder: string, env: NodeJS.ProcessEnv): AsRun {
  if ('url' in c) return { url: fill(c.url) };
  return {
    command: expandHome(fill(c.command)),
    args: (c.args ?? []).map((a) => (home ? expandHome(fill(a)) : fill(a))),
    cwd: c.cwd ? path.resolve(folder, expandHome(fill(c.cwd))) : folder,
    sets: Object.fromEntries(Object.entries(c.env ?? {}).map(([k, v]) => [k, fill(v)])),
    env,
  };
}

export const keyOf = (scope: McpScope, name: string): string => `${scope}:${name}`;
/** Two projects may each have a server of one name */
export const entryKey = (scope: McpScope, name: string, folder: string): string => (folder ? `${keyOf(scope, name)}\n${folder}` : keyOf(scope, name));

/** By key. `folders`: the projects whose servers run. `adopted`: a folder's fingerprints, when a server trusted by an older build took its entry's. `mine`: in a space, your own that it shares. */
export function wantedServers(cfg: AppConfig, folders: string[], plugins: PluginServer[], mine: Record<string, McpServerConfig> = {}): { servers: Map<string, Wanted>; adopted?: Record<string, Record<string, string>> } {
  const servers = new Map<string, Wanted>();
  const add = (w: Wanted) => servers.set(entryKey(w.scope, w.name, w.folder), w);
  const read = (w: Omit<Wanted, 'config' | 'trust' | 'folder'>, config: () => McpServerConfig) => {
    try {
      add({ ...w, folder: '', config: config(), trust: 'yes' });
    } catch (err) {
      add({ ...w, folder: '', config: { command: '?' }, invalid: errorText(err), trust: 'yes' });
    }
  };
  for (const [name, raw] of Object.entries({ ...mine, ...cfg.mcpServers })) if (NAME_RE.test(name)) read({ name, scope: 'user' }, () => normalizeServerConfig(raw));

  // Trust is the name (what older builds read) plus the fingerprint of the entry it was given for. A name with no
  // fingerprint was trusted by an older build: it adopts the current entry's, so nobody is asked again on upgrade.
  let adopted: Record<string, Record<string, string>> | undefined;
  for (const folder of folders) {
    const project = readProjectServers(folder);
    if (project.fileError) console.warn('[mcp]', project.fileError);
    const names = new Set(cfg.mcpTrusted?.[folder] ?? []);
    const prints = { ...(cfg.mcpTrustedEntries?.[folder] ?? {}) };
    const trustOf = (name: string): Wanted['trust'] => {
      if (!names.has(name)) return 'no';
      const now = project.fingerprints[name];
      if (!prints[name] && now) {
        prints[name] = now;
        adopted = { ...adopted, [folder]: prints };
      }
      return prints[name] === now ? 'yes' : 'changed';
    };
    for (const [name, config] of Object.entries(project.servers)) add({ name, scope: 'project', folder, config, trust: trustOf(name) });
    for (const [name, reason] of Object.entries(project.invalid)) add({ name, scope: 'project', folder, config: { command: '?' }, invalid: reason, trust: trustOf(name) });
  }

  // A plugin's: the user saw them and installed it, so they start with it; each has a switch of its own
  for (const plugin of plugins) {
    const name = pluginServerName(plugin.plugin, plugin.server);
    const off = cfg.mcpPluginsOff?.includes(name);
    read({ name, scope: 'plugin', plugin }, () => ({ ...pluginServerConfig(plugin), ...(off ? { disabled: true } : {}) }));
  }
  return { servers, ...(adopted ? { adopted } : {}) };
}
