// The rows of what a plugin runs, its hooks and its MCP servers: the command line or the address exactly as it is
// started, and what goes along with it (variables, headers, the folder it starts in). What stands here is what the user
// agrees to, and an update marks a row where any of it is another.

import type { HookEvent } from '../../shared/hooks';
import type { PluginPart } from '../../shared/plugins';
import type { McpServerConfig } from '../../shared/types';
import { hooksOfPlugin } from '../config';
import { sentVars } from '../hooks';
import { configVars, pluginServerConfig, pluginVars, targetOf } from '../mcp';
import { commandLine, isRecord, OPTION_REF, optionValue, type OptionValues, optionVar, VAR_REF } from '../platform';
import { type InstalledPlugin, type MarkedPlugin, marksOf, marksOfWords } from '../workspace';
import { plain } from './plain';

export type Read = Pick<InstalledPlugin, 'name' | 'root' | 'data' | 'pkg'> & { record?: { options?: OptionValues } };

/** The host of an address, or what there is of it while a setting in it has no value */
const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);

/** What a hook of these events decides in the user's place (docs/hooks.md) */
const DECIDES: Partial<Record<HookEvent, string>> = {
  PermissionRequest: 'It answers approval cards in your place.',
  SafetyCheck: 'It takes the place of Auto mode\'s safety check.',
  GoalCheck: 'It decides whether a goal is met.',
  Compact: 'It reads the conversation and writes its summary.',
};

const valuesOf = (of: Record<string, string> | undefined, fill: (value: string) => string) => of && Object.fromEntries(Object.entries(of).map(([k, v]) => [k, fill(v)]));

/** A server's config, each value of it filled in for itself: a value with a space in it stays one word */
function filled(c: McpServerConfig, fill: (value: string) => string): McpServerConfig {
  if ('url' in c && c.url) {
    const { clientId, scopes } = c.oauth ?? {};
    return { ...c, url: fill(c.url), headers: valuesOf(c.headers, fill), ...(c.oauth ? { oauth: { ...c.oauth, ...(clientId ? { clientId: fill(clientId) } : {}), ...(scopes ? { scopes: scopes.map(fill) } : {}) } } : {}) };
  }
  const s = c as Extract<McpServerConfig, { command: string }>;
  return { ...s, command: fill(s.command), args: s.args?.map(fill), env: valuesOf(s.env, fill), ...(s.cwd ? { cwd: fill(s.cwd) } : {}) };
}

const headers = (of: Record<string, string> | undefined): string[] => Object.entries(of ?? {}).map(([k, v]) => `header ${k}: ${v}`);

/** What goes to a server beside its command line or its address */
function besides(c: McpServerConfig, cwd: boolean): string[] {
  if ('url' in c && c.url) {
    const { clientId, scopes } = c.oauth ?? {};
    return [...headers(c.headers), ...(clientId ? [`oauth client ${clientId}`] : []), ...(scopes?.length ? [`oauth scopes ${scopes.join(', ')}`] : [])];
  }
  const s = c as Extract<McpServerConfig, { command: string }>;
  return [...Object.entries(s.env ?? {}).map(([k, v]) => `env ${k}=${v}`), ...(cwd && s.cwd ? [`cwd ${s.cwd}`] : [])];
}

const extra = (x: Pick<PluginPart, 'with' | 'mark' | 'reads' | 'says'>): Partial<PluginPart> => Object.fromEntries(Object.entries(x).filter(([, v]) => v?.length));

/** A plugin's settings as they are in force, for what is shown: a secret one, or one without a value, by its name */
function settingsIn(p: Read) {
  const byVar = new Map(p.pkg.options.map((o) => [optionVar(o.key), o]));
  const shown = (key: string): string => {
    const o = p.pkg.options.find((x) => x.key === key);
    const v = o && !o.secret ? optionValue(o, p.record?.options) : undefined;
    return v === undefined ? `\${user_config.${key}}` : [v].flat().join(',');
  };
  return {
    fill: (text: string) => text.replace(OPTION_REF, (_all, key: string) => shown(key)),
    /** … in a server's entry, where each stands as its variable (pluginServerConfig) */
    fillVars: (text: string) => text.replace(VAR_REF, (all, name: string) => (byVar.has(name) ? shown(byVar.get(name)!.key) : all)),
    /** The ones a shell line reads, each by its variable */
    readIn: (line: string) => [...byVar].filter(([name]) => new RegExp(`\\b${name}\\b`).test(line)).map(([name, o]) => ({ name, o, value: shown(o.key) })),
    title: (name: string) => (byVar.has(name) ? `its setting "${byVar.get(name)!.title}"` : name),
    vars: Object.fromEntries([...byVar].filter(([, o]) => !o.secret && optionValue(o, p.record?.options) !== undefined).map(([name, o]) => [name, shown(o.key)])),
  };
}

/** Its hooks, then its servers; and what of them cannot be used */
export function runsOf(p: Read, marked: MarkedPlugin): { parts: PluginPart[]; problems: string[] } {
  const parts: PluginPart[] = [];
  const problems: string[] = [];
  const settings = settingsIn(p);
  for (const block of hooksOfPlugin(p)) {
    for (const x of block.problems) problems.push(`${x.key}: ${x.message}`);
    for (const g of block.groups) {
      // The open format's one event for a call that worked and one that failed is two here
      if (block.portable && g.event === 'PostToolUseFailure') continue;
      const on = g.matcher && g.matcher !== '*' && !block.portable ? `${g.event} · ${g.matcher}` : g.event;
      for (const h of g.handlers) {
        if (h.type === 'command' && !h.args && !block.portable && h.command.search(OPTION_REF) >= 0) problems.push(`${on}: a setting in a shell line is not filled in, so this hook cannot run`);
        const mark = h.type === 'http' ? '' : h.args ? marksOfWords([h.command, ...h.args], marked, block.portable ? p.root : undefined, false) : marksOf(h.command, marked);
        const fill = block.portable ? (word: string) => word : settings.fill;
        const own = h.type === 'http' ? fill(h.url) : h.args ? commandLine([h.command, ...h.args].map(fill)) : h.command;
        const read = h.type === 'command' && !block.portable ? settings.readIn([h.command, ...(h.args ?? [])].join(' ')) : [];
        const sends = h.type === 'http' ? sentVars(h).map((name) => `${settings.title(name)} → ${hostOf(own)}`) : [];
        // (every setting is in the environment of a hook's process, as in Claude Code: a script reads it there, and the line need not name it)
        const secrets = h.type === 'command' ? p.pkg.options.filter((o) => o.secret) : [];
        parts.push({
          kind: 'hook',
          name: h.if ? `${on} · if ${h.if}` : on,
          detail: own,
          ...extra({ with: h.type === 'http' ? headers(h.headers).map(fill) : read.filter((x) => !x.o.secret).map((x) => `env ${x.name}=${x.value}`), mark, reads: [...sends, ...secrets.map((o) => settings.title(optionVar(o.key)))], says: DECIDES[g.event] }),
        });
      }
    }
  }
  const own = pluginVars(p, '');

  for (const s of p.pkg.servers) {
    try {
      const c = pluginServerConfig({ plugin: p.name, server: s.name, raw: s.raw, portable: s.portable, root: p.root, data: p.data, options: p.pkg.options, rev: '' });
      const cwd = isRecord(s.raw) && s.raw.cwd !== undefined;
      const reads = s.portable ? [] : configVars(c, { ...process.env, ...settings.vars }).filter((v) => !(v.name in own)).map((v) => (v.to ? `${settings.title(v.name)} → ${v.to}` : settings.title(v.name)));
      const written = (text: string) => text.split(p.root).join('${CLAUDE_PLUGIN_ROOT}');
      const shown = s.portable ? c : filled(c, settings.fillVars);
      const mark = 'command' in c && c.command ? marksOfWords([c.command, ...(c.args ?? []), ...Object.values(c.env ?? {})], marked, c.cwd, cwd) : '';
      parts.push({ kind: 'server', name: s.name, detail: written(targetOf(shown)), ...extra({ with: besides(shown, cwd).map(written), mark, reads, says: 'disabled' in c && c.disabled ? 'It is off until you turn it on.' : '' }) });
    } catch (err) {
      problems.push(`The server ${s.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { parts, problems };
}
