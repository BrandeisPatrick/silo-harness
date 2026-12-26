// Whose a setting is, for the parts whose state is in the config: the file or the plugin that sets it, else you when it
// is not as the app came, else the app.

import type { PartSource } from '../../shared/parts';
import type { AppConfig } from '../../shared/types';
import type { App } from '../app';
import { baseConfig, settableFields, settingsLayer, trustKey } from '../config';

const at = (cfg: AppConfig, field: string): unknown => field.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), cfg);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** A field left empty says the same as one that is not there */
const empty = (v: unknown): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/** The settings of a section ("limits"): each can be somebody else's */
function fieldsOf(field: string): string[] {
  const inside = settableFields().filter((f) => f.startsWith(`${field}.`));
  return inside.length ? inside : [field];
}

function whoseOne(app: Pick<App, 'config' | 'configIn'>, cwd: string, field: string): PartSource {
  const { owned, plugins } = settingsLayer.info();
  const names = field.split('.');
  /** What is said of the field, or of what it is in */
  const said = <T>(of: Record<string, T> | undefined) => names.map((_, i) => of?.[names.slice(0, names.length - i).join('.')]).find(Boolean);
  const owner = said(owned);
  const value = at(app.configIn(cwd), field);
  const here = trustKey(cwd) === settingsLayer.folder();
  if (owner && (here || owner !== 'project')) return owner;
  // In a folder that is not on screen only its project's file can make a difference
  if (!here && !owner && !same(value, at(app.config(), field))) return 'project';
  const plugin = said(plugins);
  if (plugin && !plugin.yours) return 'plugin';
  return empty(value) || same(value, at(baseConfig(), field)) ? 'builtin' : 'user';
}

/** Where the values of these settings come from in a folder: everyone but the app, which counts when nobody else set any */
export function whose(app: Pick<App, 'config' | 'configIn'>, cwd: string, ...fields: string[]): PartSource[] {
  const all = [...new Set(fields.flatMap(fieldsOf).map((f) => whoseOne(app, cwd, f)))].filter((s) => s !== 'builtin');
  return all.length ? all : ['builtin'];
}

/** `text` when the settings.json of the project on screen sets one of these (or a field of them), else ''; with a word on it while the file waits for your yes */
export function projectSays(text: string, ...names: string[]): string {
  const file = settingsLayer.info().files.find((f) => f.scope === 'project');
  if (!file?.keys.some((k) => names.some((n) => k === n || k.startsWith(`${n}.`)))) return '';
  return file.applied ? text : `${text}, once you approve the file`;
}
