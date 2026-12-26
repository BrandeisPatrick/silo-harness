// Whether a provider has the model that a file names ("gateway:acme-small"). Its list is asked for once in a while and
// remembered, so that a file can be looked at without waiting for a service.

import type { ProviderCatalog } from '../../shared/providers';
import type { AppConfig } from '../../shared/types';
import { namedModel, providerNames } from '../config';
import { didYouMean } from '../platform';
import { providerCatalog, resolveProvider, withModel } from './providers';

/** How long a list is used again, and how long to wait for one: a sub-session or a flow waits for it too */
const FRESH_MS = 10 * 60_000;
const WAIT_MS = 5000;
const lists = new Map<string, { at: number; asked: Promise<ProviderCatalog>; got?: ProviderCatalog }>();

const keyOf = (cfg: AppConfig, provider: string): string => {
  const r = resolveProvider(cfg, provider);
  return JSON.stringify([provider, r.type, r.baseURL, r.models, !!r.apiKey]);
};

/** What the provider offers: as it said a moment ago, or asked now. Never rejects. */
export function offered(cfg: AppConfig, provider: string): Promise<ProviderCatalog> {
  const key = keyOf(cfg, provider);
  const known = lists.get(key);
  if (known && Date.now() - known.at < FRESH_MS) return known.asked;
  const one: { at: number; asked: Promise<ProviderCatalog>; got?: ProviderCatalog } = { at: Date.now(), asked: providerCatalog(resolveProvider(cfg, provider), WAIT_MS) };
  lists.set(key, one);
  void one.asked.then((c) => {
    one.got = c;
    // (one that did not answer is asked again the next time)
    if (c.unreachable || c.noKey) lists.delete(key);
  });
  return one.asked;
}

/** Whether nothing is known yet of what this provider offers */
export const notAsked = (cfg: AppConfig, provider: string): boolean => !lists.get(keyOf(cfg, provider))?.got;

/**
 * A model as services write it: some take more than they list ("claude-haiku-4-5" for one with a date, "…-latest",
 * "vendor/…", "…:free"). An Ollama tag is part of the name, but for the one that goes without saying.
 */
function plain(id: string, ollama: boolean): string {
  const name = id.toLowerCase();
  return ollama ? name.replace(/:latest$/, '') : name.replace(/^.*\//, '').replace(/[:@].*$/, '').replace(/\./g, '-').replace(/-(?:latest|\d{8}|\d{4}-\d\d-\d\d)$/, '');
}

/** Whether two names mean one model */
export const sameModel = (a: string, b: string, ollama: boolean): boolean => a === b || plain(a, ollama) === plain(b, ollama);

/**
 * What is wrong with "<provider>:<model>" as far as it is known now, as a sentence; null: nothing. `warning`: only the
 * settings speak against it, since the service does not say which models it has.
 */
export function wrongModel(cfg: AppConfig, spec: string): { text: string; warning?: true } | null {
  const m = namedModel(cfg, spec);
  if (!m) {
    const names = providerNames(cfg);
    const provider = spec.slice(0, Math.max(0, spec.indexOf(':'))) || spec;
    return { text: `there is no provider "${provider}" here.${didYouMean(provider, names)} They are: ${names.join(', ')}.` };
  }
  const list = lists.get(keyOf(cfg, m.provider))?.got;
  const { label, type, models, refused } = resolveProvider(withModel(cfg, m.provider, m.model), m.provider);
  // (one an organisation does not allow: whoever starts something with it says that)
  if (refused || !list || list.unreachable || list.noKey || !(list.listed ? list.models : models).length) return null;
  const ollama = type === 'ollama';
  const has = [...new Set([...list.models, ...models])];
  if (has.some((id) => sameModel(id, m.model, ollama))) return null;
  const meant = didYouMean(m.model, has);
  if (!list.listed) return { text: `"${m.model}" is not among the "models" of ${label} in settings.json, and the service does not say which it has.${meant}`, warning: true };
  return { text: `${label} has no model "${m.model}".${meant || (ollama ? ` Get it with: ollama pull ${m.model}` : ' If it has, add it to the "models" of that provider in settings.json.')}` };
}
