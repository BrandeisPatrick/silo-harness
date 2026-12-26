// What of a project's settings.json a plugin made of it can bring (from-project.ts): what a plugin may set at all
// (config/plugin-scope.ts), and of that nothing that holds a key or names a folder of this Mac.

import { pluginEnvProblem, pluginRule } from '../config';
import { isRecord, plain } from '../platform';

const ASK = 'a key stays with you. The plugin can ask each user for theirs ("userConfig")';

/** `mine`: why a value may not leave this Mac, or null. `leave`: says so, with the setting's name. */
export function settingsFor(raw: Record<string, unknown>, mine: (v: unknown) => string | null, leave: (key: string, why: string) => void): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const fine = (key: string, v: unknown): boolean => {
    const why = mine(v);
    if (why) leave(key, why);
    return !why;
  };
  const field = (key: string, v: unknown): unknown => {
    const rule = pluginRule(key);
    if (!rule) return leave(key, 'a plugin has no such setting');
    if (rule === 'key') return leave(key, ASK);
    if (typeof rule === 'object' && 'never' in rule) return leave(key, `a plugin may not set it: ${rule.never}`);
    if (!Array.isArray(v)) return fine(key, v) ? v : undefined;
    const kept = v.filter((x: unknown) => fine(`${key} ${plain(typeof x === 'string' ? x : (JSON.stringify(x) ?? ''))}`, x));
    return kept.length ? kept : undefined;
  };
  for (const [k, v] of Object.entries(raw)) {
    // (the hooks go into a file of their own)
    if (k === '$schema' || k === 'hooks') continue;
    const entries = ['env', 'providers', 'agentModels'].includes(k);
    if (!isRecord(v) || (pluginRule(k) && !entries)) {
      const kept = field(k, v);
      if (kept !== undefined) out[k] = kept;
      continue;
    }
    const section: Record<string, unknown> = {};
    for (const [name, x] of Object.entries(v)) {
      const key = `${k}.${name}`;
      const wrong = k === 'env' ? pluginEnvProblem(name) : null;
      const kept = wrong ? leave(key, wrong) : field(key, k === 'providers' ? withoutKeys(key, x, leave) : x);
      if (kept !== undefined) section[name] = kept;
    }
    if (Object.keys(section).length) out[k] = section;
  }
  return out;
}

/** A provider without the key in it */
function withoutKeys(key: string, v: unknown, leave: (key: string, why: string) => void): unknown {
  if (!isRecord(v)) return v;
  const { apiKey, headers, ...rest } = v;
  if (apiKey !== undefined) leave(`${key}.apiKey`, ASK);
  if (headers !== undefined) leave(`${key}.headers`, 'a header may hold a key');
  return rest;
}

/** A copy of a JSON value with each text in it changed */
export function mapTexts(v: unknown, to: (text: string) => string): unknown {
  if (typeof v === 'string') return to(v);
  if (Array.isArray(v)) return v.map((x) => mapTexts(x, to));
  return isRecord(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapTexts(x, to)])) : v;
}
