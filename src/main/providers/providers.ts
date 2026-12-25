// Model providers. Every service the app talks to is resolved to one shape (ResolvedProvider: name, type, label,
// base URL, key, headers, model, context window), so the rest of the app does not care which service it is:
//
//   - 'ollama'  the config's `ollama` block (native /api/chat with num_ctx, thinking and capability detection)
//   - 'portkey' the config's `portkey` block (any OpenAI-compatible gateway; the window calls it Gateway)
//   - <name>    an entry of `providers`, of a type from provider-presets.ts (openrouter, openai, anthropic, …)
//
// A ChatGPT plan (type chatgpt) has a sign-in instead of a key (chatgpt.ts) and a transport of its own (responses.ts).
//
// Keys: read from the entry (apiKey) or the environment (apiKeyEnv, else the preset's variable). A key never leaves
// this module except as a request header: the window gets providerView (set / not set), errors are scrubbed.

import type { SettingOwner } from '../../shared/settings-info';
import type Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { AppConfig, EffortInfo, EffortLevel, ModelCapabilities, NamedProviderConfig, OllamaConfig, ProviderType, ProvidersView, ProviderView } from '../../shared/types';
import { envOf, expandEnvRefs, keychainName, keychainOn, keychainProblem, secretValue } from '../platform';
import { maskedConfig } from '../platform';
import { netFetch, networkMessage, remember, scrub, shownProxy } from '../platform';
import { modelsRefused, mustAllow, notAllowed } from './allowed';
import { fetchFor, KEY_FROM_COMMAND, keyCommandWords } from './key-command';
import { anthropicClient, isNativeAnthropic } from './anthropic';
import { effortInfo } from './effort';
import { contextSize, ollamaRoot } from './ollama';
import { bundledProviders, type EnvOwner, PRESETS, providerNames, validateProviderEntry } from '../config';
import os from 'node:os';
import path from 'node:path';
import { configDir } from '../platform';
import type { ProviderCatalog } from '../../shared/providers';
import { keyPlace, type KeyPlace } from './provider-keys';
import { CHATGPT_API, chatGptAccounts, chatGptModel, chatGptModelNames, chatGptProblem } from './chatgpt';
import { chatGptWords, listChatGptModels, responsesFetch } from './responses';

export { providerNames };

/** The user's settings.json as messages show it (~/… when it is under the home folder). */
function shownSettingsPath(): string {
  const p = path.join(configDir(), 'settings.json');
  const home = os.homedir();
  return p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}

export interface ProviderClient {
  client: OpenAI;
  model: string;
  label: string;
  /** max_tokens for the agent's requests, when the entry sets one */
  maxOutput?: number;
  /** Anthropic's own API: the client of its native Messages API, which the agent's model calls use (they cache) */
  native?: Anthropic;
}

export interface ResolvedProvider {
  name: string;
  type: ProviderType;
  label: string;
  builtIn: boolean;
  /** No trailing slash */
  baseURL: string;
  /** '' when none; KEY_FROM_COMMAND when a command prints it */
  apiKey: string;
  /** The command that prints the key (key-command.ts); requests go through fetchFor */
  keyCommand?: string;
  /** A variable name or a field name ("apiKey", "portkey.apiKey"), for messages */
  keySource: string;
  keyRequired: boolean;
  /** Sent as Authorization: Bearer */
  bearer: string;
  headers: Record<string, string>;
  model: string;
  models: string[];
  contextWindow: number;
  maxOutput?: number;
  /** ollama type */
  numCtx: number;
  think: 'auto' | 'on' | 'off';
  /** Reasoning effort chosen for the entry (effort.ts); unset: send nothing */
  effort?: EffortLevel;
  /** Why it cannot be used as it is; makeClient throws it */
  error?: string;
  /** The same, when it is that an organisation does not allow the service, the model or where the key is from (allowed.ts) */
  refused?: string;
  /** Problems with the entry's fields (skipped ones), for doctor */
  problems: string[];
}

/** What the window gets in place of a key that is set. */
export const KEY_MASK = '••••••••';

const DEFAULT_CONTEXT = 128000;
const trimUrl = (u: string) => u.trim().replace(/\/+$/, '');
const isPortkeyHost = (u: string) => {
  try {
    return /(^|\.)portkey\.ai$/.test(new URL(u).hostname);
  } catch {
    return false;
  }
};

// ---------- Resolving ----------

function resolveOllamaBlock(cfg: AppConfig): ResolvedProvider {
  const o = cfg.ollama;
  return {
    name: 'ollama',
    type: 'ollama',
    label: 'Ollama',
    builtIn: true,
    baseURL: trimUrl(o.baseURL || PRESETS.ollama.baseURL),
    apiKey: '',
    keySource: '',
    keyRequired: false,
    bearer: 'ollama',
    headers: {},
    model: o.model || '',
    models: [],
    contextWindow: contextSize(o.numCtx),
    numCtx: contextSize(o.numCtx),
    think: o.think ?? 'auto',
    error: o.model ? undefined : 'No Ollama model selected. Open Settings and pick one (e.g. `ollama pull qwen3:8b`).',
    problems: [],
  };
}

/** Where a key's field says the key is, for messages: the field, or the Keychain it names ('' for an empty one) */
const keyField = (v: string | undefined, field: string): string => (!v ? '' : keychainName(v) ? 'your Keychain' : field);

const notGiven = (label: string, v: string): string => `The key for ${label} could not be read: ${keychainProblem(v) ?? 'it is empty'}. Paste it again in Settings → Models.`;

function resolvePortkeyBlock(cfg: AppConfig, env: NodeJS.ProcessEnv): ResolvedProvider {
  const p = cfg.portkey;
  const apiKey = p.apiKey ? secretValue(p.apiKey) : env.PORTKEY_API_KEY || '';
  const providerApiKey = secretValue(p.providerApiKey);
  const headers: Record<string, string> = {};
  if (apiKey) headers['x-portkey-api-key'] = apiKey;
  if (p.virtualKey) headers['x-portkey-virtual-key'] = p.virtualKey;
  if (p.provider) headers['x-portkey-provider'] = p.provider;
  if (p.configId) headers['x-portkey-config'] = p.configId;
  const baseURL = trimUrl(p.baseURL || PRESETS.portkey.baseURL);
  remember(apiKey);
  remember(providerApiKey);
  return {
    name: 'portkey',
    type: 'portkey',
    // The block is used for any OpenAI-compatible gateway; only Portkey's own is called Portkey.
    label: isPortkeyHost(baseURL) ? 'Portkey' : 'Gateway',
    builtIn: true,
    baseURL,
    apiKey,
    keySource: keyField(p.apiKey, 'portkey.apiKey') || 'PORTKEY_API_KEY',
    keyRequired: true,
    // With x-portkey-provider, Portkey forwards this bearer token to the upstream provider.
    // With a virtual key or model-catalog id, the Portkey key itself is enough.
    bearer: providerApiKey || apiKey,
    headers,
    model: p.model || '',
    models: [],
    contextWindow: Math.max(4096, Number(p.contextWindow) || DEFAULT_CONTEXT),
    numCtx: 0,
    think: 'auto',
    error: !apiKey && p.apiKey ? notGiven(isPortkeyHost(baseURL) ? 'Portkey' : 'the gateway', p.apiKey) : !apiKey ? 'Portkey API key is not set. Open Settings and add it, or export PORTKEY_API_KEY.' : !p.model ? 'No Portkey model set. Open Settings and enter one, e.g. @openai/gpt-4o-mini.' : undefined,
    problems: [],
  };
}

function unknownProvider(cfg: AppConfig, name: string): ResolvedProvider {
  return {
    name,
    type: 'openai-compatible',
    label: name,
    builtIn: false,
    baseURL: '',
    apiKey: '',
    keySource: '',
    keyRequired: false,
    bearer: 'none',
    headers: {},
    model: '',
    models: [],
    contextWindow: DEFAULT_CONTEXT,
    numCtx: 0,
    think: 'auto',
    error: `There is no provider named "${name}". Known: ${providerNames(cfg).join(', ')}.`,
    problems: [],
  };
}

function resolveNamed(cfg: AppConfig, name: string, env: NodeJS.ProcessEnv): ResolvedProvider {
  const raw = cfg.providers?.[name];
  if (raw === undefined) return unknownProvider(cfg, name);
  const { entry, problems } = validateProviderEntry(name, raw, { scope: 'config', expand: (v) => expandEnvRefs(v, env) });
  const problemLines = problems.map((p) => `${p.key}: ${p.message}`);
  if (!entry) return { ...unknownProvider(cfg, name), error: `The provider "${name}" cannot be used: ${problemLines[0] ?? 'its entry is not valid'}.`, problems: problemLines };
  const e: NamedProviderConfig = entry;
  const preset = PRESETS[e.type];
  // Two entries of one type without labels would look the same in the window.
  const twin = Object.entries(cfg.providers ?? {}).some(([n, x]) => n !== name && x && typeof x === 'object' && (x as NamedProviderConfig).type === e.type && !(x as NamedProviderConfig).label);
  const label = e.label || (twin ? `${preset.label} (${name})` : preset.label);
  const keyVar = e.apiKeyEnv || preset.keyEnv || '';
  const apiKey = e.keyCommand ? KEY_FROM_COMMAND : e.apiKey ? secretValue(e.apiKey) : keyVar ? env[keyVar] || '' : '';
  if (!e.keyCommand) remember(apiKey);
  const keyRequired = preset.keyRequired || Boolean(e.apiKeyEnv);
  const headers: Record<string, string> = { ...(preset.headers ?? {}) };
  if (e.type === 'portkey') {
    if (apiKey) headers['x-portkey-api-key'] = apiKey;
    if (e.virtualKey) headers['x-portkey-virtual-key'] = e.virtualKey;
    if (e.config) headers['x-portkey-config'] = e.config;
    if (e.provider) headers['x-portkey-provider'] = e.provider;
  }
  for (const [k, v] of Object.entries(e.headers ?? {})) headers[k] = v;
  for (const v of Object.values(e.headers ?? {})) remember(v.replace(/^Bearer\s+/i, ''));
  const numCtx = contextSize(e.numCtx);
  if (e.type === 'chatgpt') return { ...resolveChatGpt(e, name, label), problems: problemLines };
  const where = e.keyCommand ? `providers.${name}.keyCommand` : keyField(e.apiKey, `providers.${name}.apiKey`) || keyVar;
  let error: string | undefined;
  if (e.apiKey && !apiKey) {
    error = notGiven(label, e.apiKey);
  } else if (keyRequired && !apiKey) {
    error = `${label} needs a key: set ${keyVar} in your environment or in the "env" block of ${shownSettingsPath()}${e.apiKeyEnv ? '' : `, or name another variable with providers.${name}.apiKeyEnv`}.`;
  } else if (!e.model) {
    error = `No model set for ${label}. Choose one in Settings → Models, or run: silo provider use ${name} --model <id>`;
  }
  return {
    name,
    type: e.type,
    label,
    builtIn: false,
    baseURL: trimUrl(e.baseURL || preset.baseURL),
    apiKey,
    ...(e.keyCommand ? { keyCommand: e.keyCommand } : {}),
    keySource: where,
    keyRequired,
    bearer: apiKey || (e.type === 'ollama' ? 'ollama' : 'none'),
    headers,
    model: e.model || '',
    models: e.models ?? [],
    contextWindow: e.type === 'ollama' ? numCtx : Math.max(1024, e.contextWindow || DEFAULT_CONTEXT),
    maxOutput: e.maxOutput,
    numCtx,
    think: e.think ?? 'auto',
    ...(e.effort ? { effort: e.effort } : {}),
    error,
    problems: problemLines,
  };
}

/** A ChatGPT plan: what stands in the way is its sign-in, not a key. */
function resolveChatGpt(e: NamedProviderConfig, name: string, label: string): ResolvedProvider {
  return {
    name,
    type: 'chatgpt',
    label,
    builtIn: false,
    baseURL: CHATGPT_API,
    apiKey: '',
    keySource: '',
    keyRequired: false,
    bearer: 'none',
    headers: {},
    model: e.model || '',
    models: e.models ?? [],
    contextWindow: Math.max(1024, e.contextWindow || chatGptModel(e.model ?? '')?.contextWindow || DEFAULT_CONTEXT),
    numCtx: 0,
    think: 'auto',
    ...(e.effort ? { effort: e.effort } : {}),
    error: chatGptProblem() ?? (e.model ? undefined : `No model set for ${label}. Choose one in Settings → Models.`),
    problems: [],
  };
}

/** One provider (default: the one in use), resolved over its preset, the config's blocks and the environment. */
export function resolveProvider(cfg: AppConfig, name: string = cfg.provider || 'ollama', env: NodeJS.ProcessEnv = envOf(cfg)): ResolvedProvider {
  const r = name === 'ollama' ? resolveOllamaBlock(cfg) : name === 'portkey' ? resolvePortkeyBlock(cfg, env) : resolveNamed(cfg, name, env);
  const no = notAllowed(r.baseURL, r.model, r.keyCommand);
  return no ? { ...r, error: no, refused: no } : r;
}

/** Every provider, resolved. */
export function listProviders(cfg: AppConfig, env: NodeJS.ProcessEnv = envOf(cfg)): ResolvedProvider[] {
  return providerNames(cfg).map((n) => resolveProvider(cfg, n, env));
}

/**
 * The OpenAI client for a resolved provider. maxRetries 0: the agent's model calls retry in their own loop
 * (retry.ts), and the other calls (summary, titles, Auto mode's check, …) pass their own.
 */
export function clientFor(r: ResolvedProvider): OpenAI {
  mustAllow(r.baseURL);
  return new OpenAI({ baseURL: r.baseURL, apiKey: r.bearer || 'none', defaultHeaders: r.headers, maxRetries: 0, fetch: r.type === 'chatgpt' ? responsesFetch : fetchFor(r) });
}

/**
 * The client for the provider in use. Every provider speaks OpenAI-compatible chat completions; only the base URL,
 * the key and the headers differ. Throws, in plain words, when it cannot be used (no key, no model, unknown name).
 */
export function makeClient(cfg: AppConfig): ProviderClient {
  const r = resolveProvider(cfg);
  if (r.error) throw new Error(r.error);
  const out: ProviderClient = { client: clientFor(r), model: r.model, label: `${r.label} · ${r.model}`, maxOutput: r.maxOutput };
  if (isNativeAnthropic(r)) out.native = anthropicClient(r);
  return out;
}

/** `cfg` with `model` as the model of `provider`, which it puts in use (an unknown name stays unknown). */
export function withModel(cfg: AppConfig, provider: string, model: string): AppConfig {
  if (provider === 'ollama') return { ...cfg, provider, ollama: { ...cfg.ollama, model } };
  if (provider === 'portkey') return { ...cfg, provider, portkey: { ...cfg.portkey, model } };
  const entry = cfg.providers?.[provider];
  if (!entry) return { ...cfg, provider };
  return { ...cfg, provider, providers: { ...cfg.providers, [provider]: { ...entry, model } as NamedProviderConfig } };
}

/** True when the provider in use is an Ollama (the block or a named entry of type ollama): the native path. */
export function isOllama(cfg: AppConfig): boolean {
  return resolveProvider(cfg).type === 'ollama';
}

/** The Ollama settings the native path uses: the provider in use when it is an Ollama, else the `ollama` block. */
export function ollamaOf(cfg: AppConfig): OllamaConfig {
  const r = resolveProvider(cfg);
  if (r.type !== 'ollama' || r.builtIn || r.error?.startsWith('There is no provider')) return cfg.ollama;
  return { baseURL: r.baseURL, model: r.model, numCtx: r.numCtx, think: r.think };
}

/** The model in use (whatever the provider), '' when none is set. */
export function activeModel(cfg: AppConfig): string {
  return resolveProvider(cfg).model;
}

// ---------- What the window may see ----------

/** The last four characters of a key, for "••••3f2a": only of a key long enough (12 or more) that they give nothing away. */
export function keyTail(key: string): string {
  return key && key.length >= 12 ? key.slice(-4) : '';
}

/**
 * A resolved provider with the key reduced to set / not set (and the last four characters of a long one), where it
 * comes from and whether the window may save or remove one (`place`, provider-keys.ts).
 */
export function providerView(r: ResolvedProvider, owner?: SettingOwner, place?: KeyPlace): ProviderView {
  const tail = r.keyCommand ? '' : keyTail(r.apiKey);
  const chatgpt = r.type === 'chatgpt' ? chatGptAccounts() : undefined;
  const [refused, refusedModels] = [notAllowed(r.baseURL, undefined, r.keyCommand), modelsRefused([r.model, ...r.models])];
  return {
    name: r.name,
    type: r.type,
    label: r.label,
    builtIn: r.builtIn,
    baseURL: r.baseURL,
    model: r.model,
    models: [...r.models],
    contextWindow: r.contextWindow,
    ...(r.maxOutput ? { maxOutput: r.maxOutput } : {}),
    key: chatgpt ? (chatgpt.state === 'ready' ? 'none' : 'missing') : r.apiKey ? 'set' : r.keyRequired ? 'missing' : 'none',
    ...(chatgpt ? { chatgpt, modelNames: chatGptModelNames() } : {}),
    keySource: r.keySource,
    headers: Object.keys(r.headers).filter((h) => !/^x-portkey-api-key$/i.test(h)),
    ...(owner ? { owner } : {}),
    ...(tail ? { keyTail: tail } : {}),
    ...(place?.from ? { keyFrom: place.from } : {}),
    ...(place ? { keyEditable: Boolean(place.save), keyRemovable: Boolean(place.remove) } : {}),
    // An entry of your own (config.json or your settings.json); never a built-in block, a project's entry or one the app ships with
    ...(!r.builtIn && owner !== 'project' && owner !== 'managed' && !(owner !== 'user' && r.name in bundledProviders()) && !r.error?.startsWith('There is no provider') ? { removable: true } : {}),
    ...(r.error ? { error: scrub(r.error) } : {}),
    ...(refused ? { refused } : {}),
    ...(refusedModels ? { refusedModels } : {}),
    ...withEffort(r),
    ...(isNativeAnthropic(r) ? { native: true } : {}),
  };
}

/** The effort pill of a provider, when its model takes the setting. */
function withEffort(r: ResolvedProvider): { effort?: EffortInfo } {
  const info = r.builtIn ? null : effortInfo({ type: r.type, model: r.model, effort: r.effort, native: isNativeAnthropic(r) });
  return info ? { effort: info } : {};
}

/** The effort chosen for a provider (live: read at each model request), or undefined. */
export function effortOf(cfg: AppConfig, name: string): EffortLevel | undefined {
  if (name === 'ollama' || name === 'portkey') return undefined;
  return resolveProvider(cfg, name).effort;
}

/** Every provider as the window sees it. `envBy`: which settings file set each variable (SettingsLayer.envOwners). */
export function providersView(cfg: AppConfig, owned: Record<string, SettingOwner> = {}, env: NodeJS.ProcessEnv = process.env, envBy: Record<string, EnvOwner> = {}): ProvidersView {
  const all = providerNames(cfg).map((n) => providerView(resolveProvider(cfg, n, env), owned[`providers.${n}`], keyPlace(cfg, n, owned, envBy, env)));
  const name = cfg.provider || 'ollama';
  const active = all.find((p) => p.name === name) ?? providerView(resolveProvider(cfg, name, env));
  return { active, all, ...(cfg.keychain !== false && keychainOn() ? { keychain: true } : {}), ...(notAllowed(CHATGPT_API) ? { noChatGpt: true } : {}) };
}

/**
 * The config as the window gets it: keys masked (KEY_MASK when set, '' when not), header values masked, and the
 * providers resolved in providerView. acceptFromWindow undoes the masks on the way back. `session`: the config of the
 * session on screen, when it has a model of its own.
 */
export function windowConfig(cfg: AppConfig, owned: Record<string, SettingOwner> = {}, envBy: Record<string, EnvOwner> = {}, session?: AppConfig): AppConfig {
  const mask = (v: string | undefined) => (v ? KEY_MASK : '');
  const providers: AppConfig['providers'] = {};
  for (const [name, e] of Object.entries(cfg.providers ?? {})) {
    if (!e || typeof e !== 'object') continue;
    const copy: NamedProviderConfig = { ...e };
    if (copy.apiKey !== undefined) copy.apiKey = mask(copy.apiKey);
    if (copy.keyCommand !== undefined) copy.keyCommand = mask(copy.keyCommand);
    if (copy.headers && typeof copy.headers === 'object') copy.headers = Object.fromEntries(Object.keys(copy.headers).map((k) => [k, KEY_MASK]));
    providers[name] = copy;
  }
  return {
    ...cfg,
    portkey: { ...cfg.portkey, apiKey: mask(cfg.portkey?.apiKey), providerApiKey: mask(cfg.portkey?.providerApiKey) },
    ...(cfg.webSearch ? { webSearch: { ...cfg.webSearch, apiKey: mask(cfg.webSearch.apiKey) } } : {}),
    ...(cfg.network ? { network: { ...cfg.network, proxy: shownProxy(cfg.network.proxy) } } : {}),
    providers,
    providerView: { ...providersView(cfg, owned, process.env, envBy), ...(session ? { session: providerView(resolveProvider(session), owned[`providers.${session.provider}`]) } : {}) },
    // MCP env and header values stay in the main process (config:set keeps the current ones)
    mcpServers: Object.fromEntries(Object.entries(cfg.mcpServers ?? {}).map(([n, c]) => [n, maskedConfig(n, c)])),
    mcpProjectValues: {},
    // (nor the files you approved: the question before one applies says what is in it)
    settingsApproved: undefined,
  };
}

/**
 * A config sent back by the window, over the current one: masks keep the current keys, providers stay as they are, and
 * what windowConfig adds of the session on screen stays that session's.
 */
export function acceptFromWindow<T extends Partial<AppConfig>>(current: AppConfig, next: T): T {
  const out = { ...next } as T & { providerView?: unknown };
  delete out.providerView;
  delete (out as Partial<AppConfig>).folders;
  delete (out as Partial<AppConfig>).sessionMode;
  delete (out as Partial<AppConfig>).managed;
  delete (out as Partial<AppConfig>).providers;
  if (next.portkey) {
    const pk = { ...next.portkey };
    if (pk.apiKey === KEY_MASK) pk.apiKey = current.portkey.apiKey;
    if (pk.providerApiKey === KEY_MASK) pk.providerApiKey = current.portkey.providerApiKey;
    (out as Partial<AppConfig>).portkey = pk;
  }
  if (next.webSearch?.apiKey === KEY_MASK) (out as Partial<AppConfig>).webSearch = { ...next.webSearch, apiKey: current.webSearch?.apiKey ?? '' };
  return out;
}

// ---------- Asking the service ----------

/** What the configured model can do. Ollama reports capabilities from /api/show (0.6+); other services' models are unknown. */
export async function modelCapabilities(cfg: AppConfig): Promise<ModelCapabilities> {
  const r = resolveProvider(cfg);
  if (r.type !== 'ollama') return { provider: r.name, model: r.model, vision: null, tools: null };
  const model = r.model;
  try {
    mustAllow(r.baseURL);
    const res = await netFetch(`${ollamaRoot(r.baseURL)}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
    });
    if (!res.ok) return { provider: r.name, model, vision: null, tools: null };
    const data = (await res.json()) as { capabilities?: string[] };
    if (!Array.isArray(data.capabilities)) return { provider: r.name, model, vision: null, tools: null };
    return { provider: r.name, model, vision: data.capabilities.includes('vision'), tools: data.capabilities.includes('tools') };
  } catch {
    return { provider: r.name, model, vision: null, tools: null };
  }
}

/** Lists locally available Ollama models via the native /api/tags endpoint. */
export async function listOllamaModels(baseURL: string, signal?: AbortSignal): Promise<string[]> {
  mustAllow(baseURL);
  const res = await netFetch(`${ollamaRoot(baseURL)}/api/tags`, signal ? { signal } : undefined);
  if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
  const data = (await res.json()) as { models?: { name: string }[] };
  return (data.models ?? []).map((m) => m.name).sort();
}

/** Pages of Anthropic's list of models followed at most: at its default of 20 a page, far more than it lists. */
const ANTHROPIC_LIST_PAGES = 10;

/**
 * Anthropic's own list of models (GET /v1/models), asked through its SDK with the client the native path uses
 * (anthropicClient): the SDK sends the anthropic-version header that endpoint requires, and the key as it does on the
 * Messages API. The list comes in pages (has_more, after_id); this follows them, ANTHROPIC_LIST_PAGES at most.
 */
async function listAnthropicModels(r: ResolvedProvider, signal: AbortSignal): Promise<string[]> {
  mustAllow(r.baseURL);
  let page = await anthropicClient(r).models.list({}, { signal, maxRetries: 0 });
  const ids = page.data.map((m) => m.id);
  for (let n = 1; n < ANTHROPIC_LIST_PAGES && page.hasNextPage(); n++) {
    page = await page.getNextPage();
    ids.push(...page.data.map((m) => m.id));
  }
  return ids;
}

/** What a service lists, sorted: Anthropic's own API through its SDK, any other its OpenAI-compatible GET /models. A ChatGPT plan's stay in OpenAI's order. */
async function askModels(r: ResolvedProvider, signal: AbortSignal): Promise<string[]> {
  if (r.type === 'chatgpt') return (await listChatGptModels(signal)).map((m) => m.id);
  const ids = isNativeAnthropic(r) ? await listAnthropicModels(r, signal) : (await clientFor(r).models.list({ signal, maxRetries: 0 })).data.map((m) => m.id);
  return ids.filter((id) => typeof id === 'string' && id).sort();
}

/** The provider cannot be asked: its key, or a ChatGPT sign-in, is missing. */
const keyMissing = (r: ResolvedProvider): boolean => (r.type === 'chatgpt' ? Boolean(chatGptProblem()) : r.keyRequired && !r.apiKey);

/**
 * The models a provider offers: Ollama's local ones, or the service's GET /models (most OpenAI-compatible services
 * have it, and Anthropic's own API), with the entry's own list first. Rejects when the service cannot be asked and the
 * entry lists none.
 */
export async function listModels(r: ResolvedProvider, timeoutMs = 8000): Promise<string[]> {
  const own = [...r.models];
  let asked: string[] = [];
  mustAllow(r.baseURL);
  try {
    if (r.type === 'ollama') asked = await listOllamaModels(r.baseURL);
    else {
      if (keyMissing(r)) throw new Error(r.error ?? 'no key');
      asked = await askModels(r, AbortSignal.timeout(timeoutMs));
    }
  } catch (err) {
    if (!own.length) throw new Error(plainError(err, r));
  }
  return [...new Set([...own, ...asked])];
}

/**
 * What a provider offers, for Settings → Models: its own models (the one set, then the entry's list) and what the
 * service lists, with why it could not list when it could not. Never rejects; nothing is asked of a provider without
 * its key.
 */
export async function providerCatalog(r: ResolvedProvider, timeoutMs = 8000): Promise<ProviderCatalog> {
  const own = [...new Set([r.model, ...r.models].map((m) => String(m ?? '').trim()).filter(Boolean))];
  const base = { name: r.name, own };
  const no = notAllowed(r.baseURL, undefined, r.keyCommand);
  if (no) return { ...base, models: own, listed: false, error: no };
  if (keyMissing(r)) return { ...base, models: own, listed: false, noKey: true, error: scrub(r.error ?? `${r.label} needs a key.`) };
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    const asked = r.type === 'ollama' ? await listOllamaModels(r.baseURL, signal) : await askModels(r, signal);
    const models = [...new Set([...own, ...asked])];
    const refused = modelsRefused(models);
    return { ...base, models, listed: true, ...(refused ? { refused } : {}) };
  } catch (err) {
    if (!isUnreachable(err)) {
      // A 404 here is the list itself missing, not a model: plainError would point at the model id
      const status = (err as { status?: number })?.status;
      return { ...base, models: own, listed: false, error: status === 404 ? scrub(`${r.label} has no list of models at ${r.baseURL}/models (HTTP 404).`) : plainError(err, r) };
    }
    if (networkMessage(err)) return { ...base, models: own, listed: false, unreachable: true, error: plainError(err, r) };
    const words = /did not answer in time/.test(plainError(err, r)) ? `${r.label} did not answer in time at ${r.baseURL}.` : `Could not reach ${r.label} at ${r.baseURL}.`;
    return { ...base, models: own, listed: false, unreachable: true, error: scrub(r.type === 'ollama' ? `${words} Is Ollama running? Start it with ollama serve.` : words) };
  }
}

/**
 * The SDK's connection errors keep the class name on the constructor only (their `name` is "Error") and put the
 * reason one or two causes deep ("Connection error." ← "fetch failed" ← ECONNREFUSED): what kind it is, and the code.
 */
function connectionFacts(err: unknown): { kind: string; code: string } {
  const e = err as { name?: string; constructor?: { name?: string }; cause?: { code?: string; message?: string; cause?: { code?: string } } };
  const kind = [e?.name, e?.constructor?.name].map((x) => String(x ?? '')).find((x) => /APIConnection|AbortError|TimeoutError/.test(x)) ?? '';
  return { kind, code: String(e?.cause?.code ?? e?.cause?.cause?.code ?? '') };
}

/** The service could not be reached at all, or did not answer in time (as opposed to an error it answered with). */
function isUnreachable(err: unknown): boolean {
  const e = err as { name?: string; message?: string; status?: number; cause?: { code?: string; message?: string } };
  if (e?.status) return false;
  const f = connectionFacts(err);
  return Boolean(f.kind) || Boolean(f.code) || /fetch failed|ECONNREFUSED|ENOTFOUND|timed? ?out|^Connection error/i.test(String(e?.message)) || /fetch failed/i.test(String(e?.cause?.message));
}

/** A service's error in plain words, without the key. */
export function plainError(err: unknown, r: ResolvedProvider): string {
  const e = err as { status?: number; message?: string; name?: string; error?: { message?: string }; cause?: { code?: string; message?: string } };
  const words = r.type === 'chatgpt' ? chatGptWords(err) : keyCommandWords(err);
  if (words) return words;
  const detail = String(e?.error?.message || e?.message || err || 'unknown error').replace(/^\d{3}\s+/, '').trim();
  let msg: string;
  const f = connectionFacts(err);
  const onTheWay = networkMessage(err);
  if (onTheWay) return scrub(`${r.label}: ${onTheWay}`);
  if (/APIConnectionTimeoutError|AbortError|TimeoutError/.test(f.kind) || /timed? ?out|aborted/i.test(String(e?.message))) msg = `${r.label} did not answer in time (${r.baseURL}).`;
  else if (f.kind === 'APIConnectionError' || f.code || (!e?.status && /^Connection error/i.test(String(e?.message)))) msg = `Could not reach ${r.label} at ${r.baseURL}${f.code ? ` (${f.code})` : ''}. Check ${r.type === 'chatgpt' ? '' : 'the base URL and '}your connection.`;
  else if (r.type === 'chatgpt' && (e?.status === 401 || e?.status === 403)) msg = `OpenAI turned this request down (HTTP ${e.status}): ${detail} Check the account in Settings → Models.`;
  else if (e?.status === 401 || e?.status === 403) msg = `${r.label} refused the key (HTTP ${e.status}): ${detail}${r.keySource ? ` Check ${r.keySource}.` : ''}`;
  else if (e?.status === 404) msg = `${r.label} answered 404: ${detail} Check the model id ("${r.model}") and the base URL (${r.baseURL}).`;
  else if (e?.status === 429) msg = `${r.label} is rate limiting or out of credit (HTTP 429): ${detail}`;
  else if (e?.status === 529) msg = `${r.label} is overloaded (HTTP 529). Try again shortly.`;
  else if (e?.status) msg = `${r.label} returned HTTP ${e.status}: ${detail}`;
  else msg = `${r.label}: ${detail}`;
  return scrub(msg);
}

export interface ProviderTestResult {
  ok: boolean;
  name: string;
  label: string;
  model: string;
  ms: number;
  /** ok: the first words of the reply */
  reply?: string;
  error?: string;
}

/** One tiny chat completion through the provider: whether it answers, with which model and how fast. */
export async function testProvider(r: ResolvedProvider, timeoutMs = 60_000): Promise<ProviderTestResult> {
  const base = { name: r.name, label: r.label, model: r.model };
  if (r.error) return { ...base, ok: false, ms: 0, error: scrub(r.error) };
  const started = Date.now();
  try {
    const res = await clientFor(r).chat.completions.create(
      { model: r.model, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], max_tokens: 16, stream: false },
      { signal: AbortSignal.timeout(timeoutMs), maxRetries: 0 },
    );
    const reply = String(res.choices?.[0]?.message?.content ?? '').trim().slice(0, 80);
    return { ...base, model: res.model || r.model, ok: true, ms: Date.now() - started, reply: scrub(reply) };
  } catch (err) {
    return { ...base, ok: false, ms: Date.now() - started, error: plainError(err, r) };
  }
}
