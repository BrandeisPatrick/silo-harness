// The servers there should be: the user's (settings), the project's (.mcp.json, each with the trust it has) and those
// of the plugins that are on. manager.ts connects what is new and drops what is gone.

import type { AppConfig, McpScope, McpServerConfig } from '../../shared/types';
import type { PluginServer } from '../workspace';
import { NAME_RE, normalizeServerConfig, readProjectServers } from './config';
import { pluginServerConfig, pluginServerName } from './plugin-servers';
import { errorText } from './results';

export interface Wanted {
  name: string;
  scope: McpScope;
  config: McpServerConfig;
  /** Why its entry cannot be used */
  invalid?: string;
  plugin?: PluginServer;
  /** A project's server runs only when trusted as it is now; the others are the user's own doing */
  trust: 'yes' | 'no' | 'changed';
}

export const keyOf = (scope: McpScope, name: string): string => `${scope}:${name}`;

/** By key. `adopted`: the folder's fingerprints, when a server trusted by an older build took its entry's. */
export function wantedServers(cfg: AppConfig, cwd: string, plugins: PluginServer[]): { servers: Map<string, Wanted>; adopted?: Record<string, string> } {
  const servers = new Map<string, Wanted>();
  const add = (w: Wanted) => servers.set(keyOf(w.scope, w.name), w);
  const read = (w: Omit<Wanted, 'config' | 'trust'>, config: () => McpServerConfig) => {
    try {
      add({ ...w, config: config(), trust: 'yes' });
    } catch (err) {
      add({ ...w, config: { command: '?' }, invalid: errorText(err), trust: 'yes' });
    }
  };
  for (const [name, raw] of Object.entries(cfg.mcpServers ?? {})) if (NAME_RE.test(name)) read({ name, scope: 'user' }, () => normalizeServerConfig(raw));

  // Trust is the name (what older builds read) plus the fingerprint of the entry it was given for. A name with no
  // fingerprint was trusted by an older build: it adopts the current entry's, so nobody is asked again on upgrade.
  const project = readProjectServers(cwd);
  if (project.fileError) console.warn('[mcp]', project.fileError);
  const names = new Set(cfg.mcpTrusted?.[cwd] ?? []);
  const prints = { ...(cfg.mcpTrustedEntries?.[cwd] ?? {}) };
  let adopted = false;
  const trustOf = (name: string): Wanted['trust'] => {
    if (!names.has(name)) return 'no';
    const now = project.fingerprints[name];
    if (!prints[name] && now) {
      prints[name] = now;
      adopted = true;
    }
    return prints[name] === now ? 'yes' : 'changed';
  };
  for (const [name, config] of Object.entries(project.servers)) add({ name, scope: 'project', config, trust: trustOf(name) });
  for (const [name, reason] of Object.entries(project.invalid)) add({ name, scope: 'project', config: { command: '?' }, invalid: reason, trust: trustOf(name) });

  // A plugin's: the user saw them and installed it, so they start with it; each has a switch of its own
  for (const plugin of plugins) {
    const name = pluginServerName(plugin.plugin, plugin.server);
    const off = cfg.mcpPluginsOff?.includes(name);
    read({ name, scope: 'plugin', plugin }, () => ({ ...pluginServerConfig(plugin), ...(off ? { disabled: true } : {}) }));
  }
  return { servers, ...(adopted ? { adopted: prints } : {}) };
}
