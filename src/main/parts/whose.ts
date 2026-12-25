// Whose a setting is, for the parts whose state is in the config: the file that sets it, else you when it is not as the
// app came, else the app.

import type { PartSource } from '../../shared/parts';
import type { AppConfig } from '../../shared/types';
import type { App } from '../app';
import { baseConfig, settingsLayer, trustKey } from '../config';

const at = (cfg: AppConfig, field: string): unknown => field.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), cfg);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** A field left empty says the same as one that is not there */
const empty = (v: unknown): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

function whoseOne(app: Pick<App, 'config' | 'configIn'>, cwd: string, field: string): PartSource {
  const owned = settingsLayer.info().owned;
  const names = field.split('.');
  const owner = names.map((_, i) => owned[names.slice(0, names.length - i).join('.')]).find(Boolean);
  const value = at(app.configIn(cwd), field);
  const here = trustKey(cwd) === settingsLayer.folder();
  if (owner && (here || owner !== 'project')) return owner;
  // In a folder that is not on screen only its project's file can make a difference
  if (!here && !owner && !same(value, at(app.config(), field))) return 'project';
  return empty(value) || same(value, at(baseConfig(), field)) ? 'builtin' : 'user';
}

/** Where the values of these settings come from in a folder: everyone but the app, which counts when nobody else set any */
export function whose(app: Pick<App, 'config' | 'configIn'>, cwd: string, ...fields: string[]): PartSource[] {
  const all = [...new Set(fields.map((f) => whoseOne(app, cwd, f)))].filter((s) => s !== 'builtin');
  return all.length ? all : ['builtin'];
}

/** The keys of the project's settings.json that is in effect in the folder on screen, of those named (or a field of them) */
export function projectSets(...names: string[]): string[] {
  const file = settingsLayer.info().files.find((f) => f.scope === 'project');
  return file?.applied ? file.keys.filter((k) => names.some((n) => k === n || k.startsWith(`${n}.`))) : [];
}
