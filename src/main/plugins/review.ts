// What a plugin brings, laid out for the user: each part by its name, and for what runs (hooks, MCP servers: runs.ts)
// exactly what. Read from the files; nothing of it is started.

import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { PluginFacts, PluginPart, PluginReview, PluginSetting } from '../../shared/plugins';
import { parseCase } from '../cases';
import { type SettingsLayer, settingsLayer } from '../config';
import { parseFlow } from '../flows';
import { optionValue, unsetOptions } from '../platform';
import { readManifest } from '../mods';
import { clip } from '../sessions';
import { type AgentFile, agentsOfPlugin, type InstalledPlugin, INSTRUCTIONS_BUDGET, pluginInstructions, skillsOfPlugin } from '../workspace';
import { plain } from './plain';
import { runsOf } from './runs';
import { setsOf } from './sets';
import { showSource } from './source';

type Shown = Pick<InstalledPlugin, 'name' | 'root' | 'data' | 'pkg'> & { local?: string; record: Pick<InstalledPlugin['record'], 'source' | 'ref' | 'path' | 'pick' | 'commit' | 'hash' | 'signed' | 'options' | 'agreed' | 'held'> };

/** What a review is held against: your settings, and the plugins that are on */
export interface Around {
  layer?: SettingsLayer;
  on?: readonly InstalledPlugin[];
  /** Those that are on now, where some of `on` only come along with it */
  here?: readonly InstalledPlugin[];
}

/** The settings as the window sees them: whether a secret is set, never what to */
function settingsOf(p: Shown): PluginSetting[] {
  return p.pkg.options.map(({ default: d, ...o }) => {
    const value = optionValue({ ...o, default: d }, p.record.options);
    return { ...o, title: plain(o.title), description: plain(o.description), ...(o.secret ? { set: value !== undefined } : { ...(d !== undefined ? { default: d } : {}), ...(value !== undefined ? { value } : {}) }) };
  });
}

/** A setting without a value, where a text of the plugin's names it */
export const notSet = (title: string): string => `[${title}: not set]`;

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

export function pluginFacts(p: Shown, { layer = settingsLayer, on = [], here = on }: Around = {}): PluginFacts {
  const problems = [...p.pkg.problems];
  const { sets, problems: wrong } = setsOf(p, layer, on, here);
  problems.push(...wrong);
  // (a setting that has no value yet stands there by its name: nobody agrees to a sentence with a hole in it)
  const unset = p.pkg.options.filter((o) => !o.secret && optionValue(o, p.record.options) === undefined);
  const instructions = pluginInstructions({ ...p, record: { ...p.record, options: { ...p.record.options, ...Object.fromEntries(unset.map((o) => [o.key, notSet(plain(o.title))])) } } });
  const tooLong = overBudget(instructions, p.name, on);
  if (tooLong) problems.push(tooLong);
  const parts: PluginPart[] = [];
  for (const s of skillsOfPlugin(p)) parts.push({ kind: s.kind, name: `/${s.name}`, detail: s.description });
  for (const a of agentsOfPlugin(p)) parts.push({ kind: 'agent', name: a.name, detail: a.description, ...(ownPrompt(a) ? { says: ownPrompt(a) } : {}) });
  for (const { file } of p.pkg.flows) {
    const flow = parseFlow(fs.readFileSync(file, 'utf8'), { file, source: 'plugin' });
    parts.push({ kind: 'flow', name: flow.name, detail: flow.description });
    for (const x of flow.problems) if (!x.warning) problems.push(`${path.relative(p.root, file)}, line ${x.line}: ${x.text}`);
  }
  for (const { file } of p.pkg.cases) {
    const c = parseCase(fs.readFileSync(file, 'utf8'), { file, source: 'plugin' });
    parts.push({ kind: 'case', name: c.name, detail: clip(c.text.trim().split('\n')[0] || (c.flow ? `The flow ${c.flow}` : ''), 200), ...(c.command ? { says: `When it runs, it starts its script ${c.command}, once you agreed to it.` } : {}) });
    for (const x of c.problems) problems.push(`${path.relative(p.root, file)}, line ${x.line}: ${x.text}`);
  }
  const runs = runsOf(p, { root: p.root, name: p.name, hash: p.record.hash, local: p.local, alone: true });
  parts.push(...runs.parts);
  problems.push(...runs.problems);
  if (p.pkg.mods) {
    for (const id of fs.readdirSync(p.pkg.mods).sort()) {
      const dir = path.join(p.pkg.mods, id);
      if (id.startsWith('.') || !fs.existsSync(path.join(dir, 'mod.json'))) continue;
      const m = readManifest(dir, id);
      if (m.manifest) parts.push({ kind: 'mod', name: m.manifest.name, detail: m.manifest.description ?? '' });
      else problems.push(`The mod ${id}: ${m.problems[0]?.message ?? 'its mod.json cannot be read'}`);
    }
  }
  const { source: url, ref, path: at, pick, commit = '', signed } = p.record;
  return {
    name: p.name,
    title: plain(p.pkg.title),
    version: plain(p.pkg.version),
    description: plain(p.pkg.description),
    author: plain(p.pkg.author),
    homepage: p.pkg.homepage,
    source: `${showSource({ url, ref, path: at })}${pick ? ` · ${pick}` : ''}`,
    commit: commit.slice(0, 7),
    ...(signed ? { signed: { key: signed.key, ...(signed.by ? { by: plain(signed.by) } : {}) } } : {}),
    parts: parts.map((x) => ({ ...x, name: plain(x.name), detail: plain(x.detail), ...(x.with ? { with: x.with.map(plain) } : {}) })),
    sets,
    ...(instructions ? { instructions: plain(instructions) } : {}),
    settings: settingsOf(p),
    needs: p.pkg.needs,
    notes: p.pkg.notes.map(plain),
    problems: problems.map(plain),
  };
}

/** What makes a part the same as before: of one that runs, all of its row */
const key = (p: PluginPart): string => [p.kind, p.name, ...(p.kind === 'hook' || p.kind === 'server' ? [p.detail, ...(p.with ?? []), '', ...(p.reads ?? []), p.mark] : []), p.says].join('\0');

/** The settings that must have a value before all of it works */
export const unsetText = (p: Pick<InstalledPlugin, 'pkg' | 'record'>): string[] => unsetOptions(p.pkg.options, p.record.options).map((o) => `It needs its setting "${plain(o.title)}".`);

/** An update beside what is installed: its new parts marked (a hook or a server that runs something else is new), and the names of those gone */
export function against(next: PluginFacts, now: PluginFacts): Pick<PluginReview, 'parts' | 'sets' | 'settings' | 'gone'> {
  const had = new Set(now.parts.map(key));
  const has = new Set(next.parts.map(key));
  const set = new Set(now.sets.map((s) => `${s.key}\0${s.after}`));
  // One of that name that is no longer there as it was has become this one
  const left = now.parts.filter((p) => !has.has(key(p)));
  const setting = (s: PluginSetting): PluginSetting => {
    const was = now.settings.find((x) => x.key === s.key);
    if (!was) return { ...s, isNew: true };
    if (was.secret && was.set && !s.secret) return { ...s, says: 'It is no longer a secret in this version, so it does not get what you typed. Type it again if it should have it.' };
    if (isDeepStrictEqual(s.value, was.value)) return s;
    const it = [was.value ?? 'not set'].flat().join(', ');
    return { ...s, isNew: true, changed: true, says: isDeepStrictEqual(was.value, was.default) ? `This version changes its default: it was ${it}.` : `What you set does not fit this version: it was ${it}.` };
  };
  return {
    settings: next.settings.map(setting),
    sets: next.sets.map((s) => (set.has(`${s.key}\0${s.after}`) ? s : { ...s, isNew: true, ...(now.sets.some((x) => x.key === s.key) ? { changed: true } : {}) })),
    parts: next.parts.map((p) => (had.has(key(p)) ? p : { ...p, isNew: true, ...(left.some((x) => x.kind === p.kind && x.name === p.name) ? { changed: true } : {}) })),
    gone: [...left.filter((p) => !next.parts.some((n) => n.kind === p.kind && n.name === p.name)).map((p) => p.name), ...now.sets.filter((s) => !next.sets.some((n) => n.key === s.key)).map((s) => clip(`${s.key} ${s.after.replace(/\s+/g, ' ')}`, 120))],
  };
}
