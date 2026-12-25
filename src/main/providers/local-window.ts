// The context window a model on this machine or network really has. Ollama never gives a model more than it was trained
// for, whatever num_ctx asks; LM Studio, llama.cpp and vLLM serve the length the model was loaded with. Past it they cut
// the start of the conversation or refuse, so a session goes by the real number (context-window.ts) when they tell it:
//   Ollama      POST /api/show                "<architecture>.context_length" in model_info (what it was trained for)
//   LM Studio   GET /api/v1/models            loaded_instances[].config.context_length; before 0.4, /api/v0/models
//   vLLM        GET /v1/models                max_model_len
//   llama.cpp   GET /props                    default_generation_settings.n_ctx (one slot's share)
// Asked before a model call, never of a service on the internet, and never waited for long.

import type { AppConfig } from '../../shared/types';
import { isRecord } from '../platform';
import { mustAllow } from './allowed';
import { fetchFor } from './key-command';
import { ollamaRoot } from './ollama';
import { resolveProvider } from './providers';

export interface LocalWindow {
  /** What the model has now */
  tokens?: number;
  /** What it could be loaded with */
  max?: number;
}

type Resolved = ReturnType<typeof resolveProvider>;

const ASK_MS = 1500;
/** How long an answer holds: a model can be loaded again with another length at any time */
const KEEP_MS = 60_000;
/** … and none (an older server, one that is busy) */
const NONE_MS = 5 * 60_000;

const known = new Map<string, { at: number; keep: number; window: LocalWindow | null }>();
const keyOf = (r: Resolved): string => `${r.type}|${r.baseURL}|${r.model}`;
const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);

/** This machine or a private network's address */
export function isNearby(baseURL: string): boolean {
  let host: string;
  try {
    host = new URL(baseURL).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return false;
  }
  return host === 'localhost' || host === '::1' || host.endsWith('.local') || host.endsWith('.localhost') || /^(127|10)\.\d+\.\d+\.\d+$/.test(host) || /^192\.168\.\d+\.\d+$/.test(host) || /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host);
}

/** Whether the provider's server may be asked. */
export function servesLocally(cfg: AppConfig): boolean {
  try {
    const r = resolveProvider(cfg);
    return r.type === 'ollama' || ((r.type === 'lmstudio' || r.type === 'openai-compatible') && isNearby(r.baseURL));
  } catch {
    return false;
  }
}

/** What was last learned of the model in use, without asking. */
export function knownWindow(r: Resolved): LocalWindow | null {
  return known.get(keyOf(r))?.window ?? null;
}

async function json(url: string, r: Resolved, signal: AbortSignal, body?: unknown): Promise<Record<string, unknown> | null> {
  mustAllow(url);
  const headers: Record<string, string> = { ...(r.apiKey ? { authorization: `Bearer ${r.apiKey}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
  const res = await fetchFor(r)(url, { signal, headers, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  if (!res.ok) return null;
  const data: unknown = await res.json().catch(() => null);
  return isRecord(data) ? data : null;
}

const records = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);

async function ollama(r: Resolved, signal: AbortSignal): Promise<LocalWindow | null> {
  const info = (await json(`${ollamaRoot(r.baseURL)}/api/show`, r, signal, { model: r.model }))?.model_info;
  if (!isRecord(info)) return null;
  const max = count(info[`${String(info['general.architecture'])}.context_length`]);
  return max ? { tokens: max, max } : null;
}

/** A path of the server the base URL names, whose own query (some carry a key there) goes along */
function at(r: Resolved, path: string): string {
  const u = new URL(r.baseURL);
  u.pathname = u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + path;
  return u.href;
}

async function lmStudio(r: Resolved, signal: AbortSignal): Promise<LocalWindow | null> {
  const list = await json(at(r, '/api/v1/models'), r, signal);
  if (list) {
    for (const m of records(list.models)) {
      const loaded = records(m.loaded_instances);
      const own = loaded.find((i) => i.id === r.model) ?? (m.key === r.model ? loaded[0] : undefined);
      if (own || m.key === r.model) return { tokens: isRecord(own?.config) ? count(own.config.context_length) : undefined, max: count(m.max_context_length) };
    }
    return null;
  }
  const old = records((await json(at(r, '/api/v0/models'), r, signal))?.data).find((m) => m.id === r.model);
  return old ? { tokens: count(old.loaded_context_length), max: count(old.max_context_length) } : null;
}

async function compatible(r: Resolved, signal: AbortSignal): Promise<LocalWindow | null> {
  const listed = records((await json(at(r, '/v1/models'), r, signal))?.data).find((m) => m.id === r.model);
  const len = count(listed?.max_model_len);
  if (len) return { tokens: len };
  const props = (await json(at(r, '/props'), r, signal))?.default_generation_settings;
  const ctx = isRecord(props) ? count(props.n_ctx) : undefined;
  return ctx ? { tokens: ctx, max: count(isRecord(listed?.meta) ? listed.meta.n_ctx_train : undefined) } : null;
}

/** Asks the local server what window the model in use has; nothing for a service elsewhere. Never throws. */
export async function learnWindow(cfg: AppConfig, signal?: AbortSignal): Promise<LocalWindow | null> {
  if (!servesLocally(cfg)) return null;
  const r = resolveProvider(cfg);
  const key = keyOf(r);
  const had = known.get(key);
  if (had && Date.now() - had.at < had.keep) return had.window;
  const timeout = AbortSignal.timeout(ASK_MS);
  const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const window = r.type === 'ollama' ? await ollama(r, both) : r.type === 'lmstudio' ? await lmStudio(r, both) : await compatible(r, both);
    // A model that is not loaded yet has no length: asked again before the next call
    known.set(key, { at: Date.now(), keep: !window ? NONE_MS : window.tokens ? KEEP_MS : 0, window });
    return window;
  } catch {
    // What was known holds on while the server is busy; a stop says nothing about it
    if (!signal?.aborted) known.set(key, { at: Date.now(), keep: NONE_MS, window: had?.window ?? null });
    return had?.window ?? null;
  }
}
