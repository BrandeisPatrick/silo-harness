// What the user changes about the servers in Settings → MCP servers: adds one, removes it, turns it or one of its tools on or
// off, trusts a project's. Written to the settings and, for a project's servers, to its .mcp.json. The manager (manager.ts)
// calls these, then reads both again and starts and stops what that changed.

import type { McpScope, McpServerConfig } from '../../shared/types';
import { parseServerSpec, projectKeys, projectValues, readProjectServers, refuseSecrets, writeProjectServers } from './config';
import type { McpManagerOptions } from './manager';

/** The settings, and the project folder on screen */
type Place = Pick<McpManagerOptions, 'getConfig' | 'saveConfig' | 'cwd' | 'mine'>;

/** Not something this server's row can do: it is the plugin's */
const ofPlugin = (what: string) => new Error(`${what} belongs to a plugin: turn that off or remove it in Settings → Plugins.`);

const plain = <T extends object>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

/** Adds the servers of what the user typed. `mustAllow` throws for one that may not be used (config/policy.ts): nothing is written then. */
export function addServers(at: Place, o: { name: string; spec: string; scope: McpScope; env?: Record<string, string>; headers?: Record<string, string> }, mustAllow: (name: string, config: McpServerConfig, folder: string) => void): void {
  const cfg = at.getConfig();
  const cwd = at.cwd();
  // For the project, what was typed under Environment or Headers stays on this Mac: the file gets ${KEY} references
  const project = o.scope === 'project' ? projectValues(o.name, o.spec, o.env, o.headers) : null;
  const configs = project ? project.configs : parseServerSpec(o.name, o.spec, o.env, o.headers);
  if (o.scope === 'project' && /^\s*\{/.test(o.spec)) refuseSecrets(configs);
  for (const [n, c] of Object.entries(configs)) mustAllow(n, c, o.scope === 'project' ? cwd : '');
  const existing = o.scope === 'user' ? Object.keys(cfg.mcpServers ?? {}) : projectKeys(cwd);
  for (const n of Object.keys(configs)) if (existing.includes(n)) throw new Error(`There is already a ${o.scope === 'user' ? 'server' : 'project server'} named ${n}.`);
  if (o.scope === 'user') {
    at.saveConfig({ mcpServers: { ...(cfg.mcpServers ?? {}), ...configs } });
    return;
  }
  writeProjectServers(cwd, (map) => {
    for (const [n, c] of Object.entries(configs)) map[n] = plain(c);
  });
  if (project && Object.keys(project.values).length) {
    const now = at.getConfig();
    const byServer = { ...(now.mcpProjectValues?.[cwd] ?? {}), ...project.values };
    at.saveConfig({ mcpProjectValues: { ...(now.mcpProjectValues ?? {}), [cwd]: byServer } });
  }
  // The user added it themselves: no separate "enable" step.
  saveTrust(at, Object.keys(configs), true);
}

export function removeServer(at: Place, name: string, scope: McpScope): void {
  if (scope === 'plugin') throw ofPlugin(`"${name}"`);
  const cfg = at.getConfig();
  if (scope === 'user') {
    if (!cfg.mcpServers?.[name] && at.mine?.()[name]) throw new Error(`"${name}" is one of your own servers, which this space shares: turn it off here, or remove it outside the space.`);
    if (!cfg.mcpServers?.[name]) throw new Error(`No server named "${name}".`);
    const next = { ...cfg.mcpServers };
    delete next[name];
    at.saveConfig({ mcpServers: next });
    return;
  }
  const cwd = at.cwd();
  writeProjectServers(cwd, (map) => {
    if (!(name in map)) throw new Error(`No project server named "${name}".`);
    delete map[name];
  });
  saveTrust(at, [name], false);
  const values = { ...(at.getConfig().mcpProjectValues ?? {}) };
  if (values[cwd]?.[name]) {
    const rest = { ...values[cwd] };
    delete rest[name];
    values[cwd] = rest;
    at.saveConfig({ mcpProjectValues: values });
  }
}

/** User servers: the disabled flag. Project servers: trusted for this folder, or not. A plugin's: a list of those turned off. */
export function enableServer(at: Place, name: string, scope: McpScope, enabled: boolean): void {
  const cfg = at.getConfig();
  if (scope === 'plugin') {
    const rest = (cfg.mcpPluginsOff ?? []).filter((n) => n !== name);
    at.saveConfig({ mcpPluginsOff: enabled ? rest : [...rest, name] });
  } else if (scope === 'user') {
    const c = cfg.mcpServers?.[name] ?? at.mine?.()[name];
    if (!c) throw new Error(`No server named "${name}".`);
    const next = { ...c } as McpServerConfig & { disabled?: boolean };
    if (enabled) delete next.disabled;
    else next.disabled = true;
    at.saveConfig({ mcpServers: { ...cfg.mcpServers, [name]: next } });
  } else saveTrust(at, [name], enabled);
}

/** Trusts project servers of the folder (their names, and the fingerprints of their entries as the file has them now), or withdraws the trust. */
function saveTrust(at: Place, list: string[], trusted: boolean): void {
  const cfg = at.getConfig();
  const cwd = at.cwd();
  const names = new Set(cfg.mcpTrusted?.[cwd] ?? []);
  const prints = { ...(cfg.mcpTrustedEntries?.[cwd] ?? {}) };
  const now = trusted ? readProjectServers(cwd).fingerprints : {};
  for (const n of list) {
    if (trusted && now[n]) {
      names.add(n);
      prints[n] = now[n];
    } else {
      names.delete(n);
      delete prints[n];
    }
  }
  at.saveConfig({ mcpTrusted: { ...(cfg.mcpTrusted ?? {}), [cwd]: [...names] }, mcpTrustedEntries: { ...(cfg.mcpTrustedEntries ?? {}), [cwd]: prints } });
}

/** Turns one tool of a user server off (adds it to disabledTools) or back on. Project servers' tools are not changed here: their file is shared. */
export function enableTool(at: Place, name: string, scope: McpScope, tool: string, enabled: boolean): void {
  if (scope === 'plugin') throw ofPlugin('The tool');
  if (scope !== 'user') throw new Error("A project server's tools are set in its .mcp.json.");
  const cfg = at.getConfig();
  const c = cfg.mcpServers?.[name] ?? at.mine?.()[name];
  if (!c) throw new Error(`No server named "${name}".`);
  const toolName = String(tool).trim();
  if (!toolName) throw new Error('No tool named.');
  const next = { ...c } as McpServerConfig;
  const off = new Set(next.disabledTools ?? []);
  if (enabled) {
    off.delete(toolName);
    if (next.enabledTools && !next.enabledTools.includes(toolName)) next.enabledTools = [...next.enabledTools, toolName];
  } else off.add(toolName);
  if (off.size) next.disabledTools = [...off];
  else delete next.disabledTools;
  at.saveConfig({ mcpServers: { ...cfg.mcpServers, [name]: next } });
}
