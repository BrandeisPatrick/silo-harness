// The MCP servers of installed plugins (docs/plugins.md): from an entry as the plugin wrote it, in Claude Code's format
// or the open one (agent-plugins.org), to this app's config, its name here, and the variables its ${…} read.

import fs from 'node:fs';
import path from 'node:path';
import type { McpOAuthConfig, McpServerConfig } from '../../shared/types';
import type { PluginServer } from '../workspace';
import { isRecord, OPTION_REF, optionTexts, optionVar, unsetOptions, VAR_REF } from '../platform';
import { NAME_RE, normalizeServerConfig } from './config';

/** Its name here: the model calls its tools mcp__plugin_<plugin>_<server>__<tool>, as in Claude Code */
export function pluginServerName(plugin: string, server: string): string {
  return `plugin_${plugin}_${server}`.replace(/[^\w.-]/g, '_').slice(0, 64);
}

/** The variables a plugin's process gets, and its entry may name */
export function pluginVars(s: Pick<PluginServer, 'root' | 'data'>, project: string): Record<string, string> {
  return { CLAUDE_PLUGIN_ROOT: s.root, CLAUDE_PLUGIN_DATA: s.data, PLUGIN_ROOT: s.root, PLUGIN_DATA: s.data, CLAUDE_PROJECT_DIR: project };
}

const strings = (v: unknown): v is Record<string, string> => isRecord(v) && Object.values(v).every((x) => typeof x === 'string');
const fill = (s: string, p: PluginServer) => s.replace(/\$\{PLUGIN_(ROOT|DATA)\}/g, (_all, which: string) => (which === 'ROOT' ? p.root : p.data));

/** `at` stays inside `home` (links followed) */
function within(home: string, at: string): boolean {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const [h, a] = [real(home), real(at)];
  return a === h || a.startsWith(h + path.sep);
}

/** The app's config for a plugin's server. Throws an Error that says why it cannot be used. */
export function pluginServerConfig(s: PluginServer): McpServerConfig {
  if (!NAME_RE.test(s.server)) throw new Error('invalid server name');
  if (s.portable) return portableConfig(s);
  const named = new Set<string>();
  const raw = JSON.stringify(s.raw)?.replace(OPTION_REF, (_all, key: string) => {
    named.add(key);
    return `\${${optionVar(key)}}`;
  });
  for (const key of named) if (!s.options.some((o) => o.key === key)) throw new Error(`it names the setting "${key}", which the plugin does not declare`);
  if (s.values) for (const o of unsetOptions(s.options, s.values)) if (named.has(o.key)) throw new Error(`it needs the plugin's setting "${o.title}": Settings → Plugins`);
  return normalizeServerConfig(raw === undefined ? undefined : JSON.parse(raw));
}

/** The plugin's settings as its servers' ${user_config.key} read them. Only for filling those in: a server is given what its entry names. */
export function pluginOptionVars(s: Pick<PluginServer, 'options' | 'values'>): Record<string, string> {
  return Object.fromEntries(Object.entries(optionTexts(s.options, s.values)).map(([key, text]) => [optionVar(key), text]));
}

/** What a server signs in with, its plugin's settings filled in: no other variable is, there */
export function pluginOAuth(oauth: McpOAuthConfig | undefined, s: PluginServer | undefined): McpOAuthConfig | undefined {
  if (!oauth || !s || s.portable) return oauth;
  const vars = pluginOptionVars(s);
  const fill = (text: string) => text.replace(VAR_REF, (all, name: string) => (Object.hasOwn(vars, name) ? vars[name] : all));
  return { ...oauth, ...(oauth.clientId ? { clientId: fill(oauth.clientId) } : {}), ...(oauth.scopes ? { scopes: oauth.scopes.map(fill) } : {}) };
}

/** An entry of the open format: closed, with its own two placeholders filled in and nothing else expanded */
function portableConfig(s: PluginServer): McpServerConfig {
  const r = s.raw;
  if (!isRecord(r)) throw new Error('expected an object');
  const only = (...fields: string[]) => {
    const extra = Object.keys(r).filter((k) => !['type', 'extensions', ...fields].includes(k));
    if (extra.length) throw new Error(`${extra.map((k) => `"${k}"`).join(', ')} is not in the format`);
  };
  if (r.type === 'stdio') {
    only('command', 'args', 'env', 'cwd');
    const command = typeof r.command === 'string' ? r.command : '';
    const own = command.startsWith('./');
    if (!command || /\\/.test(command) || (!own && (/[\s/]/.test(command) || command.startsWith('.'))) || (own && !within(s.root, path.resolve(s.root, command)))) throw new Error('"command" must be a program\'s name, or a file of the plugin as "./path"');
    if (r.args !== undefined && (!Array.isArray(r.args) || r.args.some((a) => typeof a !== 'string'))) throw new Error('"args" must be a list of strings');
    if (r.env !== undefined && (!strings(r.env) || 'PLUGIN_ROOT' in r.env || 'PLUGIN_DATA' in r.env)) throw new Error('"env" must be an object of strings, without PLUGIN_ROOT and PLUGIN_DATA');
    let cwd = s.root;
    if (r.cwd !== undefined) {
      const m = typeof r.cwd === 'string' ? /^(?:\.\/|\$\{PLUGIN_(ROOT|DATA)\}(?:\/|$))/.exec(r.cwd) : null;
      const home = m?.[1] === 'DATA' ? s.data : s.root;
      cwd = m ? path.resolve(s.root, fill(r.cwd as string, s)) : '';
      if (!cwd || !within(home, cwd)) throw new Error('"cwd" must be a folder of the plugin');
    }
    return {
      type: 'stdio',
      command: own ? path.resolve(s.root, command) : command,
      args: ((r.args as string[] | undefined) ?? []).map((a) => fill(a, s)),
      env: Object.fromEntries(Object.entries((r.env as Record<string, string> | undefined) ?? {}).map(([k, v]) => [k, fill(v, s)])),
      cwd,
    };
  }
  if (r.type !== 'streamable-http' && r.type !== 'sse') throw new Error('"type" must be "stdio", "streamable-http" or "sse"');
  only('url', 'headers');
  let url: URL;
  try {
    url = new URL(String(r.url));
  } catch {
    throw new Error('"url" must be a whole URL');
  }
  const local = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(\.\d+){3}$/.test(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || url.hash) throw new Error('"url" must be https, without a name, a password or a #part');
  if (r.headers !== undefined && (!strings(r.headers) || new Set(Object.keys(r.headers).map((h) => h.toLowerCase())).size !== Object.keys(r.headers).length)) throw new Error('"headers" must be an object of strings, each header once');
  return { type: r.type === 'sse' ? 'sse' : 'http', url: String(r.url), ...(r.headers ? { headers: r.headers as Record<string, string> } : {}) };
}
