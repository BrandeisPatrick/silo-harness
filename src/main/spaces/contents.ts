// What a space holds, for `silo space show` and for the list you read before one is removed. It names things (keys by
// their name, sign-ins by their server); it never reads out a secret.

import fs from 'node:fs';
import path from 'node:path';
import type { SpaceInfo } from '../../shared/spaces';
import { isRecord, keychainName, readJson, readSpace, spaceDataDir, spaceFolder, workedIn } from '../platform';
import { readRecords } from '../workspace';

export interface SpaceContents {
  space: SpaceInfo;
  folder: string;
  bytes: number;
  sessions: number;
  /** Runs of `silo run`, and conversations in an editor's panel */
  runs: number;
  /** Runs of flows, how many of them wait for a signature, and how many have one (flows/listed.ts counts them) */
  flowRuns: { runs: number; waiting: number; signed: number };
  /** Days of its audit log, and of its usage totals (docs/records.md) */
  auditDays: number;
  usageDays: number;
  /** The names of the keys the Keychain keeps for it */
  keys: string[];
  /** Keys that are in its files themselves */
  keysInFiles: number;
  signIns: string[];
  /** settings.json, skills, agents, prompts, mods, plugins, flows: those there are, each with how many */
  settings: string[];
  /** Files in its own working folder (<space>/Silo) */
  files: number;
  /** The folders elsewhere it has worked in: no other space goes there without asking */
  worksIn: string[];
  /** What a removal that was not finished had deleted (remove.ts) */
  gone?: { at: string; keys: string[]; signIns: string[] };
}

const list = (dir: string): fs.Dirent[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};
const json = (file: string): unknown => {
  try {
    return readJson(file);
  } catch {
    return undefined;
  }
};

/** Every file below: how many, and their size. Links are counted, not followed. */
function measure(dir: string): { files: number; bytes: number } {
  const sum = { files: 0, bytes: 0 };
  for (const e of list(dir)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const below = measure(p);
      sum.files += below.files;
      sum.bytes += below.bytes;
      continue;
    }
    sum.files++;
    sum.bytes += fs.lstatSync(p, { throwIfNoEntry: false })?.size ?? 0;
  }
  return sum;
}

/** Fields whose value is a key, wherever they are in a settings file */
const KEY_FIELD = /^(apiKey|providerApiKey|virtualKey)$|(_KEY|_TOKEN|_SECRET|_PASSWORD)$/i;

function keysOf(file: string, found: Set<string>): number {
  let inFile = 0;
  const walk = (v: unknown, depth: number): void => {
    if (!isRecord(v) || depth > 6) return;
    for (const [k, x] of Object.entries(v)) {
      const name = keychainName(x);
      if (name) found.add(name);
      else if (typeof x === 'string') inFile += KEY_FIELD.test(k) && x.trim() && !/^\$\{/.test(x) ? 1 : 0;
      else walk(x, depth + 1);
    }
  };
  walk(json(file), 0);
  return inFile;
}

/**
 * The files and folders that hold sign-ins and secrets: removing a space deletes them, as it deletes its keys. The Browser
 * pane's profile is in Partitions, whole: its cookies, and what sites keep to know you by.
 */
export const secretsIn = (folder: string): string[] =>
  ['mcp-auth.json', 'chatgpt.json', 'remote.json', 'Partitions', 'Cookies', 'Cookies-journal', 'Network'].map((n) => path.join(folder, 'data', n)).concat(path.join(folder, 'plugins', '.installed.json'));

export function signInsOf(name: string): string[] {
  const data = spaceDataDir(name);
  const out: string[] = [];
  const mcp = json(path.join(data, 'mcp-auth.json'));
  // A project's server is kept as "<scope>:<name>" and its folder: the name is what the user knows it by
  if (isRecord(mcp) && isRecord(mcp.servers)) for (const key of Object.keys(mcp.servers)) out.push(`MCP server ${key.split('\n')[0].replace(/^(user|project|plugin):/, '')}`);
  const chatgpt = json(path.join(data, 'chatgpt.json'));
  if (isRecord(chatgpt) && Array.isArray(chatgpt.accounts) && chatgpt.accounts.length) out.push(chatgpt.accounts.length === 1 ? 'ChatGPT' : `ChatGPT, ${chatgpt.accounts.length} accounts`);
  for (const [plugin, r] of Object.entries(readRecords(path.join(spaceFolder(name), 'plugins')))) if (Object.keys(r.options ?? {}).length) out.push(`the settings of the plugin ${plugin}`);
  if (fs.existsSync(path.join(data, 'Partitions', 'browser'))) out.push('the sites the Browser pane is signed in to');
  return [...new Set(out)];
}

/** What a removal writes down before it deletes anything, until the space is gone */
export interface Removing {
  at: string;
  keys: string[];
  signIns: string[];
  /** Where its audit log was put (records/kept-logs.ts) */
  log?: string;
}
export const removingFile = (name: string): string => path.join(spaceDataDir(name), 'removing.json');
export function readRemoving(name: string): Removing | null {
  const r = json(removingFile(name));
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  return isRecord(r) && typeof r.at === 'string' ? { at: r.at, keys: names(r.keys), signIns: names(r.signIns), ...(typeof r.log === 'string' ? { log: r.log } : {}) } : null;
}

/** Those of a removal that was cut off that are there no more */
function goneOf(name: string, keys: ReadonlySet<string>, signIns: readonly string[]): Pick<SpaceContents, 'gone'> {
  const was = readRemoving(name);
  if (!was) return {};
  const gone = { at: was.at, keys: was.keys.filter((k) => !keys.has(k)), signIns: was.signIns.filter((s) => !signIns.includes(s)) };
  return gone.keys.length || gone.signIns.length ? { gone } : {};
}

const counted = (n: number, one: string, many = `${one}s`): string[] => (n ? [`${n} ${n === 1 ? one : many}`] : []);

/** `countRuns`: the one of flows/, which is not below this module */
export function spaceContents(name: string, countRuns: (dataDir: string) => SpaceContents['flowRuns']): SpaceContents {
  const folder = spaceFolder(name);
  const data = spaceDataDir(name);
  const keys = new Set<string>();
  const keysInFiles = ['settings.json', path.join('data', 'config.json')].reduce((n, f) => n + keysOf(path.join(folder, f), keys), 0);
  const sessionsIn = (dir: string) => list(dir).filter((e) => e.isFile() && e.name.endsWith('.json')).length;
  const days = (what: string, name: RegExp) => list(path.join(data, what)).filter((e) => name.test(e.name)).length;
  const folders = (what: string) => list(path.join(folder, what)).filter((e) => e.isDirectory() && !e.name.startsWith('.')).length;
  const signIns = signInsOf(name);
  return {
    space: readSpace(name),
    folder,
    bytes: measure(folder).bytes,
    sessions: sessionsIn(path.join(data, 'sessions')),
    runs: list(path.join(data, 'runs')).filter((e) => e.isDirectory() && e.name !== 'flows').length + list(path.join(data, 'editor')).filter((e) => e.isDirectory()).length,
    flowRuns: countRuns(data),
    auditDays: days('audit', /^\d{4}-\d{2}-\d{2}\.jsonl$/),
    usageDays: days('usage', /^\d{4}-\d{2}-\d{2}\.json$/),
    keys: [...keys].sort(),
    keysInFiles,
    signIns,
    settings: [
      ...(fs.existsSync(path.join(folder, 'settings.json')) ? ['settings.json'] : []),
      ...counted(folders('skills'), 'skill'),
      ...counted(list(path.join(folder, 'agents')).filter((e) => e.name.endsWith('.md')).length, 'agent'),
      ...counted(list(path.join(folder, 'prompts')).filter((e) => e.name.endsWith('.md')).length, 'changed part of the prompt', 'changed parts of the prompt'),
      ...counted(folders('mods'), 'mod'),
      ...counted(Object.keys(readRecords(path.join(folder, 'plugins'))).length, 'plugin'),
      ...counted(list(path.join(folder, 'flows')).length, 'flow'),
      ...(fs.existsSync(path.join(folder, 'SILOHARNESS.md')) ? ['SILOHARNESS.md'] : []),
    ],
    files: measure(path.join(folder, 'Silo')).files,
    worksIn: workedIn(name).filter((d) => !d.startsWith(folder + path.sep)),
    ...goneOf(name, keys, signIns),
  };
}
