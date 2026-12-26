// What a plugin's settings.json comes to on this Mac, laid out for the user: each value beside the one that holds now,
// which of them need a yes, and which of them they have set themselves (config/plugin-settings.ts reads the file).

import type { PluginSet } from '../../shared/plugins';
import type { AppConfig } from '../../shared/types';
import { belowPlugin, hasSettings, type PluginValue, readPluginSettings, SECRET_FIELDS, type SettingsLayer, textOf } from '../config';
import fs from 'node:fs';
import path from 'node:path';
import { configDir, isRecord } from '../platform';
import type { InstalledPlugin } from '../workspace';
import { plain } from './plain';

type Read = Pick<InstalledPlugin, 'name' | 'root' | 'data' | 'pkg'> & { local?: string; record?: Partial<Pick<InstalledPlugin['record'], 'options' | 'agreed' | 'held' | 'hash' | 'before'>> };

const at = (cfg: object | null, path: string): unknown => {
  const i = path.indexOf('.');
  const v = (cfg as Record<string, unknown> | null)?.[i < 0 ? path : path.slice(0, i)];
  return i < 0 ? v : isRecord(v) ? v[path.slice(i + 1)] : undefined;
};

/** Values of yours that are nobody's to read, not even on a review */
const PRIVATE = new Set(['portkey.virtualKey', ...SECRET_FIELDS]);

function before(v: PluginValue, layer: SettingsLayer, coming: AppConfig | null): string {
  if (v.path.startsWith('env.')) {
    const now = process.env[v.path.slice(4)];
    return now === undefined ? '' : now === v.value ? v.text : 'yours';
  }
  const now = at((!layer.isYours(v.path) && coming) || layer.ownConfig(), v.path);
  if (PRIVATE.has(v.path)) return now ? 'yours' : '';
  return textOf(isRecord(now) && now.apiKey ? { ...now, apiKey: 'yours' } : now);
}

/** Whether you say yourself what the prompt has at that part, in your settings.json or a file of your prompts folder */
function promptIsYours(v: PluginValue, layer: SettingsLayer): boolean {
  const { replace, off } = layer.ownConfig()?.prompt ?? {};
  const ids = v.path === 'prompt.off' ? (v.value as string[]) : [v.path.slice('prompt.replace.'.length)];
  return ids.every((id) => replace?.[id] !== undefined || off?.includes(id) === true || fs.existsSync(path.join(configDir(), 'prompts', `${id}.md`)));
}

/** What holds while a value waits that had a yes in the version before, to another value: an update takes that away without a word (PluginSet.until) */
function until(v: PluginValue, p: Read, below: AppConfig): PluginSet['until'] {
  // (in a review the yes is the installed version's, on its row that of the version kept beside it)
  const had = [p.record?.agreed, p.record?.before?.agreed].flatMap((yes) => yes?.[v.path] ?? []).find((text) => text !== v.text);
  const holds = textOf(v.held !== undefined ? v.held : at(below, v.path));
  return had === undefined || had === holds ? undefined : { holds: plain(holds), had: plain(had) };
}

/**
 * What a plugin sets, those that need a yes first; and what of its settings.json cannot be used. `here`: the plugins that
 * are on now, where some of `on` only come along with it; what one of those sets is what holds before it then.
 */
export function setsOf(p: Read, layer: SettingsLayer, on: readonly InstalledPlugin[], here = on): { sets: PluginSet[]; problems: string[] } {
  if (!hasSettings(p)) return { sets: [], problems: [] };
  const below = belowPlugin(p, on);
  const { values, problems } = readPluginSettings(p, below);
  const nowBelow = here === on ? below : belowPlugin(p, here);
  const comes = (key: string) => textOf(at(below, key)) !== textOf(at(nowBelow, key));
  const sets = values.map((v): PluginSet => {
    const was = v.adds || v.path === 'permissions.allow' || v.path.startsWith('prompt.') ? undefined : before(v, layer, comes(v.path) ? below : null);
    const yours = v.path.startsWith('prompt.') ? promptIsYours(v, layer) : !v.adds && !v.path.startsWith('permissions.') && !v.path.startsWith('env.') && layer.isYours(v.path);
    // (a list of rules keeps those that had a yes)
    const then = v.asks && !v.agreed && !yours && !v.adds && v.path !== 'permissions.allow' ? until(v, p, below) : undefined;
    return { key: v.path, after: plain(v.text), ...(was !== undefined && was !== v.text ? { before: plain(was) } : {}), ...(v.asks ? { asks: plain(v.asks), ...(v.agreed ? { agreed: true } : {}) } : {}), ...(then ? { until: then } : {}), ...(v.waits ? { waits: true } : {}), ...(yours ? { yours: true } : {}) };
  });
  return { sets: [...sets.filter((s) => s.asks), ...sets.filter((s) => !s.asks)], problems };
}
