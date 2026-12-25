// What a plugin brings, laid out for the user: each part by its name, and for what runs (hooks, MCP servers) exactly
// what: the command line or the address, and the variables it reads. Read from the files; nothing of it is started.

import fs from 'node:fs';
import path from 'node:path';
import type { HookEvent } from '../../shared/hooks';
import type { PluginFacts, PluginPart, PluginReview, PluginSetting } from '../../shared/plugins';
import { hooksOfPlugin, type SettingsLayer, settingsLayer } from '../config';
import { parseFlow } from '../flows';
import { handlerLabel, type HookHandler } from '../hooks';
import { configVars, pluginServerConfig, pluginVars, targetOf } from '../mcp';
import { isRecord, OPTION_REF, optionValue, optionVar, unsetOptions } from '../platform';
import { readManifest } from '../mods';
import { type AgentFile, agentsOfPlugin, type InstalledPlugin, INSTRUCTIONS_BUDGET, type MarkedPlugin, marksOf, marksOfWords, pluginInstructions, skillsOfPlugin } from '../workspace';
import { plain } from './plain';
import { setsOf } from './sets';
import { showSource } from './source';

type Shown = Pick<InstalledPlugin, 'name' | 'root' | 'data' | 'pkg'> & { local?: string; record: Pick<InstalledPlugin['record'], 'source' | 'ref' | 'path' | 'pick' | 'commit' | 'hash' | 'options' | 'agreed'> };

/** What a review is held against: your settings, and the plugins that are on */
export interface Around {
  layer?: SettingsLayer;
  on?: readonly InstalledPlugin[];
}

/** The settings as the window sees them: whether a secret is set, never what to */
function settingsOf(p: Shown): PluginSetting[] {
  return p.pkg.options.map(({ default: d, ...o }) => {
    const value = optionValue({ ...o, default: d }, p.record.options);
    return { ...o, title: plain(o.title), description: plain(o.description), ...(o.secret ? { set: value !== undefined } : { ...(d !== undefined ? { default: d } : {}), ...(value !== undefined ? { value } : {}) }) };
  });
}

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

/** What an agent's file changes of the system prompt, for its sessions */
function ownPrompt(a: AgentFile): string {
  const { replace, off } = a.promptChanges ?? {};
  const some = [...Object.keys(replace ?? {}), ...(off ?? [])];
  return a.promptReplaced ? 'Its instructions stand in place of Silo\'s own.' : some.length ? `In place of Silo's own words on: ${some.join(', ')}.` : '';
}

/** What it says of a plugin's INSTRUCTIONS.md that is too long, alone or with those of the others */
function overBudget(text: string, name: string, on: readonly InstalledPlugin[]): string | null {
  const kb = (n: number) => `${Math.ceil(n / 1024)} KB`;
  const others = on.filter((x) => x.name !== name).reduce((n, x) => n + pluginInstructions(x).length, 0);
  if (!text || text.length + others <= INSTRUCTIONS_BUDGET) return null;
  return `INSTRUCTIONS.md is ${kb(text.length)}${others && text.length <= INSTRUCTIONS_BUDGET ? `, and with those of your other plugins ${kb(text.length + others)}` : ''}: a session is told ${kb(INSTRUCTIONS_BUDGET)} of instructions in all, your own included, so the end of it is left out`;
}

export function pluginFacts(p: Shown, { layer = settingsLayer, on = [] }: Around = {}): PluginFacts {
  const problems = [...p.pkg.problems];
  const { sets, problems: wrong } = setsOf(p, layer, on);
  problems.push(...wrong);
  const instructions = pluginInstructions(p);
  const tooLong = overBudget(instructions, p.name, on);
  if (tooLong) problems.push(tooLong);
  const parts: PluginPart[] = [];
  const marked: MarkedPlugin = { root: p.root, name: p.name, hash: p.record.hash, local: p.local, alone: true };
  for (const s of skillsOfPlugin(p)) parts.push({ kind: s.kind, name: `/${s.name}`, detail: s.description });
  for (const a of agentsOfPlugin(p)) parts.push({ kind: 'agent', name: a.name, detail: a.description, ...(ownPrompt(a) ? { says: ownPrompt(a) } : {}) });
  for (const { file } of p.pkg.flows) {
    const flow = parseFlow(fs.readFileSync(file, 'utf8'), { file, source: 'plugin' });
    parts.push({ kind: 'flow', name: flow.name, detail: flow.description });
    for (const x of flow.problems) if (!x.warning) problems.push(`${path.relative(p.root, file)}, line ${x.line}: ${x.text}`);
  }
  for (const block of hooksOfPlugin(p)) {
    for (const x of block.problems) problems.push(`${x.key}: ${x.message}`);
    for (const g of block.groups) {
      // The open format's one event for a call that worked and one that failed is two here
      if (block.portable && g.event === 'PostToolUseFailure') continue;
      const on = g.matcher && g.matcher !== '*' && !block.portable ? `${g.event} · ${g.matcher}` : g.event;
      for (const h of g.handlers) {
        const reads = sentBy(h);
        if (h.type === 'command' && !h.args && !block.portable && h.command.search(OPTION_REF) >= 0) problems.push(`${on}: a setting in a shell line is not filled in, so this hook cannot run`);
        const mark = h.type === 'http' ? '' : h.args ? marksOfWords([h.command, ...h.args], marked, block.portable ? p.root : undefined, false) : marksOf(h.command, marked);
        parts.push({ kind: 'hook', name: h.if ? `${on} · if ${h.if}` : on, detail: handlerLabel(h), ...(mark ? { mark } : {}), ...(reads.length ? { reads } : {}), ...(DECIDES[g.event] ? { says: DECIDES[g.event] } : {}) });
      }
    }
  }
  const own = pluginVars(p, '');
  const setting = new Map(p.pkg.options.map((o) => [optionVar(o.key), o]));
  const readName = (name: string) => (setting.has(name) ? `its setting "${setting.get(name)!.title}"` : name);
  for (const s of p.pkg.servers) {
    const server = { plugin: p.name, server: s.name, raw: s.raw, portable: s.portable, root: p.root, data: p.data, options: p.pkg.options, rev: '' };
    try {
      const config = pluginServerConfig(server);
      const reads = s.portable ? [] : configVars(config).filter((v) => !(v.name in own)).map((v) => (v.to ? `${readName(v.name)} → ${v.to}` : readName(v.name)));
      const mark = 'command' in config && config.command ? marksOfWords([config.command, ...(config.args ?? []), ...Object.values(config.env ?? {})], marked, config.cwd, isRecord(s.raw) && s.raw.cwd !== undefined) : '';
      parts.push({ kind: 'server', name: s.name, ...(mark ? { mark } : {}), detail: targetOf(config).split(p.root).join('${CLAUDE_PLUGIN_ROOT}').replace(/\$\{(CLAUDE_PLUGIN_OPTION_\w+)\}/g, (all, name: string) => (setting.has(name) ? `\${user_config.${setting.get(name)!.key}}` : all)), ...(reads.length ? { reads } : {}) });
    } catch (err) {
      problems.push(`The server ${s.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (p.pkg.mods) {
    for (const id of fs.readdirSync(p.pkg.mods).sort()) {
      const dir = path.join(p.pkg.mods, id);
      if (id.startsWith('.') || !fs.existsSync(path.join(dir, 'mod.json'))) continue;
      const m = readManifest(dir, id);
      if (m.manifest) parts.push({ kind: 'mod', name: m.manifest.name, detail: m.manifest.description ?? '' });
      else problems.push(`The mod ${id}: ${m.problems[0]?.message ?? 'its mod.json cannot be read'}`);
    }
  }
  const { source: url, ref, path: at, pick, commit = '' } = p.record;
  return {
    name: p.name,
    title: plain(p.pkg.title),
    version: plain(p.pkg.version),
    description: plain(p.pkg.description),
    author: plain(p.pkg.author),
    homepage: p.pkg.homepage,
    source: `${showSource({ url, ref, path: at })}${pick ? ` · ${pick}` : ''}`,
    commit: commit.slice(0, 7),
    parts: parts.map((x) => ({ ...x, name: plain(x.name), detail: plain(x.detail) })),
    sets,
    ...(instructions ? { instructions: plain(instructions) } : {}),
    settings: settingsOf(p),
    needs: p.pkg.needs,
    notes: p.pkg.notes.map(plain),
    problems: problems.map(plain),
  };
}

const key = (p: PluginPart): string => `${p.kind}\0${p.name}\0${p.kind === 'hook' || p.kind === 'server' ? `${p.detail}\0${(p.reads ?? []).join()}\0${p.mark ?? ''}` : (p.says ?? '')}`;

/** The settings that must have a value before all of it works */
export const unsetText = (p: Pick<InstalledPlugin, 'pkg' | 'record'>): string[] => unsetOptions(p.pkg.options, p.record.options).map((o) => `It needs its setting "${plain(o.title)}".`);

/** An update beside what is installed: its new parts marked (a hook or a server that runs something else is new), and the names of those gone */
export function against(next: PluginFacts, now: PluginFacts): Pick<PluginReview, 'parts' | 'sets' | 'settings' | 'gone'> {
  const had = new Set(now.parts.map(key));
  const has = new Set(next.parts.map(key));
  const set = new Set(now.sets.map((s) => `${s.key}\0${s.after}`));
  const setting = (s: PluginSetting): PluginSetting => {
    const was = now.settings.find((x) => x.key === s.key);
    return was?.secret && was.set && !s.secret ? { ...s, says: 'It is no longer a secret in this version, so it does not get what you typed. Type it again if it should have it.' } : s;
  };
  return {
    settings: next.settings.map(setting),
    sets: next.sets.map((s) => (set.has(`${s.key}\0${s.after}`) ? s : { ...s, isNew: true })),
    parts: next.parts.map((p) => (had.has(key(p)) ? p : { ...p, isNew: true })),
    gone: now.parts.filter((p) => !has.has(key(p)) && !next.parts.some((n) => n.kind === p.kind && n.name === p.name)).map((p) => p.name),
  };
}
