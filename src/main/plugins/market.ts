// A marketplace: a repository's list of plugins (.claude-plugin/marketplace.json, Claude Code's format, or where
// others keep the same). Read to pick one plugin from; the list itself is not kept.

import fs from 'node:fs';
import path from 'node:path';
import { isRecord, readJson } from '../platform';
import { isPluginName, PluginError, publicKey } from '../workspace';
import { gitSource, goodPath, type PluginSource } from './source';

export interface MarketPlugin {
  name: string;
  description: string;
  version: string;
  /** Its entry as written: part of the plugin's manifest */
  entry: Record<string, unknown>;
  /** Where it is: a folder of the marketplace, or a repository of its own */
  at: { folder: string } | { git: PluginSource } | null;
  /** Why it cannot be installed */
  problem?: string;
}

export interface Market {
  name: string;
  description: string;
  plugins: MarketPlugin[];
  /** Whose keys sign its plugins: { "Acme": "<public key>" } */
  keys: Record<string, string>;
  /** Those it calls back, with since when ("2026-12-01"; '' when it does not say): { "<public key>": "<day>" } */
  withdrawn: Record<string, string>;
}

const FILES = ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json', '.github/plugin/marketplace.json', '.cursor-plugin/marketplace.json'];
const MAX_PLUGINS = 1000;
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The marketplace of a folder, or null when it has none. Throws a PluginError when its file cannot be read. */
export function readMarket(root: string): Market | null {
  const file = FILES.find((f) => fs.existsSync(path.join(root, f)));
  if (!file) return null;
  let raw: unknown;
  try {
    raw = readJson(path.join(root, file));
  } catch (err) {
    throw new PluginError(`${file} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(raw) || !Array.isArray(raw.plugins)) throw new PluginError(`${file} has no list of "plugins".`);
  const meta = isRecord(raw.metadata) ? raw.metadata : {};
  const plugins: MarketPlugin[] = [];
  for (const entry of raw.plugins.slice(0, MAX_PLUGINS)) {
    if (!isRecord(entry)) continue;
    const name = text(entry.name, 64);
    if (!isPluginName(name) || plugins.some((p) => p.name === name)) continue;
    const base = { name, description: text(entry.description, 400), version: text(entry.version, 40), entry };
    try {
      plugins.push({ ...base, at: where(entry.source, meta.pluginRoot) });
    } catch (err) {
      plugins.push({ ...base, at: null, problem: err instanceof Error ? err.message : String(err) });
    }
  }
  const keys: Record<string, string> = {};
  for (const [name, given] of Object.entries(isRecord(raw.keys) ? raw.keys : {})) {
    const key = publicKey(given);
    if (key && text(name, 80)) keys[text(name, 80)] = key;
  }
  const withdrawn: Record<string, string> = {};
  for (const [given, since] of Object.entries(isRecord(raw.withdrawn) ? raw.withdrawn : {})) {
    const key = publicKey(given);
    const day = /^\d{4}-\d\d-\d\d$/.test(String(since)) ? String(since) : '';
    if (key && !(Date.parse(day) > Date.now())) withdrawn[key] = day;
  }
  return { name: text(raw.name, 80), description: text(raw.description, 400) || text(meta.description, 400), plugins, keys, withdrawn };
}

function where(source: unknown, pluginRoot: unknown): NonNullable<MarketPlugin['at']> {
  const folder = (rel: string) => {
    const p = rel.replace(/^\.\/?/, '') || '.';
    if (!goodPath(p)) throw new PluginError(`Its folder ${JSON.stringify(rel)} is not one of the marketplace's.`);
    return { folder: p };
  };
  if (typeof source === 'string') {
    if (source === '.' || source.startsWith('./')) return folder(source);
    if (typeof pluginRoot === 'string' && /^[^/\\]+$/.test(source)) return folder(`${pluginRoot.replace(/\/+$/, '')}/${source}`);
    throw new PluginError(`Its source ${JSON.stringify(source)} is not a folder of the marketplace ("./…").`);
  }
  if (!isRecord(source)) throw new PluginError('The marketplace does not say where it is.');
  const s = (k: string) => (typeof source[k] === 'string' && source[k] ? (source[k] as string) : undefined);
  const at = { ref: s('ref'), sha: s('sha') };
  switch (source.source) {
    case 'local':
    case 'directory':
      return folder(s('path') ?? '');
    case 'github':
      return { git: gitSource(s('repo') ?? '', { ...at, path: s('path') }) };
    case 'url':
    case 'git':
      return { git: gitSource(s('url') ?? '', { ...at, path: s('path') }) };
    case 'git-subdir':
      if (!s('path')) throw new PluginError('The marketplace does not say which folder it is in.');
      return { git: gitSource(s('url') ?? '', { ...at, path: s('path') }) };
    default:
      throw new PluginError(`It comes as ${JSON.stringify(source.source ?? null)}; only Git repositories are fetched.`);
  }
}
