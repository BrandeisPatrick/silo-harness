// The rows of what a plugin runs, its hooks and its MCP servers: the command line or the address exactly as it is
// started, and what goes along with it (variables, headers, the folder it starts in). What stands here is what the user
// agrees to, and an update marks a row where any of it is another.

import type { HookEvent } from '../../shared/hooks';
import type { PluginPart } from '../../shared/plugins';
import type { McpServerConfig } from '../../shared/types';
import { hooksOfPlugin } from '../config';
import { handlerLabel, type HookHandler } from '../hooks';
import { configVars, pluginServerConfig, pluginVars, targetOf } from '../mcp';
import { isRecord, OPTION_REF, optionVar } from '../platform';
import { type InstalledPlugin, type MarkedPlugin, marksOf, marksOfWords } from '../workspace';

type Read = Pick<InstalledPlugin, 'name' | 'root' | 'data' | 'pkg'>;

/** The variables an HTTP hook sends, and where to */
function sentBy(h: HookHandler): string[] {
  if (h.type !== 'http') return [];
  const host = URL.canParse(h.url) ? new URL(h.url).host : h.url;
  const named = Object.values(h.headers ?? {}).flatMap((v) => [...v.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1]));
  return [...new Set(named)].filter((n) => h.allowedEnvVars?.includes(n)).map((n) => `${n} → ${host}`);
}

/** What a hook of these events decides in the user's place (docs/hooks.md) */
const DECIDES: Partial<Record<HookEvent, string>> = {
  PermissionRequest: 'It answers approval cards in your place.',
  SafetyCheck: 'It takes the place of Auto mode\'s safety check.',
  GoalCheck: 'It decides whether a goal is met.',
  Compact: 'It reads the conversation and writes its summary.',
};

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

/** Its hooks, then its servers; and what of them cannot be used */
export function runsOf(p: Read, marked: MarkedPlugin): { parts: PluginPart[]; problems: string[] } {
  const parts: PluginPart[] = [];
  const problems: string[] = [];
  for (const block of hooksOfPlugin(p)) {
    for (const x of block.problems) problems.push(`${x.key}: ${x.message}`);
    for (const g of block.groups) {
      // The open format's one event for a call that worked and one that failed is two here
      if (block.portable && g.event === 'PostToolUseFailure') continue;
      const on = g.matcher && g.matcher !== '*' && !block.portable ? `${g.event} · ${g.matcher}` : g.event;
      for (const h of g.handlers) {
        if (h.type === 'command' && !h.args && !block.portable && h.command.search(OPTION_REF) >= 0) problems.push(`${on}: a setting in a shell line is not filled in, so this hook cannot run`);
        const mark = h.type === 'http' ? '' : h.args ? marksOfWords([h.command, ...h.args], marked, block.portable ? p.root : undefined, false) : marksOf(h.command, marked);
        parts.push({ kind: 'hook', name: h.if ? `${on} · if ${h.if}` : on, detail: handlerLabel(h), ...extra({ with: h.type === 'http' ? headers(h.headers) : [], mark, reads: sentBy(h), says: DECIDES[g.event] }) });
      }
    }
  }
  const own = pluginVars(p, '');
  const setting = new Map(p.pkg.options.map((o) => [optionVar(o.key), o]));
  const readName = (name: string) => (setting.has(name) ? `its setting "${setting.get(name)!.title}"` : name);
  /** As the plugin wrote it: its folder and its settings by their names */
  const written = (text: string) => text.split(p.root).join('${CLAUDE_PLUGIN_ROOT}').replace(/\$\{(CLAUDE_PLUGIN_OPTION_\w+)\}/g, (all, name: string) => (setting.has(name) ? `\${user_config.${setting.get(name)!.key}}` : all));
  for (const s of p.pkg.servers) {
    try {
      const c = pluginServerConfig({ plugin: p.name, server: s.name, raw: s.raw, portable: s.portable, root: p.root, data: p.data, options: p.pkg.options, rev: '' });
      const cwd = isRecord(s.raw) && s.raw.cwd !== undefined;
      const reads = s.portable ? [] : configVars(c).filter((v) => !(v.name in own)).map((v) => (v.to ? `${readName(v.name)} → ${v.to}` : readName(v.name)));
      const mark = 'command' in c && c.command ? marksOfWords([c.command, ...(c.args ?? []), ...Object.values(c.env ?? {})], marked, c.cwd, cwd) : '';
      parts.push({ kind: 'server', name: s.name, detail: written(targetOf(c)), ...extra({ with: besides(c, cwd).map(written), mark, reads, says: 'disabled' in c && c.disabled ? 'It is off until you turn it on.' : '' }) });
    } catch (err) {
      problems.push(`The server ${s.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { parts, problems };
}
