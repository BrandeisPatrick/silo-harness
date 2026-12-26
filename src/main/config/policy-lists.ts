// What an entry of an organisation's lists covers (policy.use, docs/enterprise.md): a host, a model, an MCP server or a hook
// by its address or command, a plugin by its repository or by who signed it. Plain functions of text. Each kind has a test
// of an entry (the reason it is none, or null) and a match of a thing with one. A thing goes by what it is, never by the
// name a user gave it.

import path from 'node:path';
import { isRecord, isThisMac } from '../platform';
import { type PluginAsked, signedBy, type Signers } from '../workspace';

export type UseKind = 'provider' | 'model' | 'mcp' | 'plugin' | 'hook' | 'web';

/** A plugin by who signed it: the name of keys that the managed files have, never what a marketplace calls its own. `from`: only from there (one that is required) */
export interface SignedEntry {
  signedBy: string;
  keys: readonly string[];
  from?: string;
}
export type UseEntry = string | SignedEntry;

/** An entry as it is shown */
export const entryText = (e: UseEntry): string => (typeof e === 'string' ? e : `${e.from ? `${e.from} ` : ''}signed by ${e.signedBy}`);

/** An MCP server as it would be started or called, its variables filled in */
export interface McpWhat {
  url?: string;
  command?: string;
  args?: readonly string[];
  /** The file a program's name leads to, there where it starts: an entry may name it by either */
  fileOf?(name: string): string | undefined;
  /** The variables that decide which code runs, as far as somebody but the organisation gives them to it (starts.ts) */
  env?: Readonly<Record<string, string>>;
}

/** A hook as it would be started: its settings filled in */
export interface HookWhat extends McpWhat {
  /** `command` is a line for the shell, not a program */
  line?: true;
}

/** What a list is asked about: a text by itself is a host, a model, or a plugin's place */
export type UseThing = string | HookWhat | PluginAsked;

/** `*` stands for anything; the rest is what it is, in any case of letters */
const glob = (pattern: string, text: string): boolean =>
  new RegExp(`^${pattern.split(/\*+/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'is').test(text);

const CLIMBS = /(^|\/)\.\.(\/|$)/;

/** glob on a path or a package's name: a * takes in no "..", which would lead out of what the entry names */
function pathGlob(pattern: string, text: string, deny: boolean): boolean {
  if (deny) return glob(pattern, text) || glob(pattern, path.normalize(text));
  return glob(pattern, text) && !(pattern.includes('*') && CLIMBS.test(text));
}

// ---------- Hosts ----------

interface HostEntry {
  /** Every name under it (`*.example.com`), and not it itself */
  wide: boolean;
  /** '*': any */
  name: string;
  port: string;
}

const hostName = (raw: string): string | null => {
  try {
    // Written another way (capitals, another alphabet, an address in one number) it is still that host
    const h = new URL(`http://${raw}/`).hostname.replace(/\.$/, '');
    return h && !h.includes('*') ? h : null;
  } catch {
    return null;
  }
};

/** This Mac by any of its names: `localhost` in a list is all of them */
const here = (name: string): boolean => isThisMac(name) || /^\[::(ffff:)?7f[0-9a-f]{2}:/i.test(name);

function hostEntry(raw: string): HostEntry | null {
  const m = /^(?:https?:\/\/)?(\*\.)?(\*|\[[0-9a-f:.]+\]|[^\s/:*@?#[\]]+)(?::(\d{1,5}))?\/?$/i.exec(raw.trim());
  if (!m || (m[1] && (m[2] === '*' || !m[2].includes('.')))) return null;
  const name = m[2] === '*' ? '*' : hostName(m[2]);
  return name ? { wide: !!m[1], name, port: m[3] ? String(Number(m[3])) : '' } : null;
}

const PORTS: Record<string, string> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ssh:': '22' };

/** The host and port of an address, or of a bare host; null for what has none */
export function hostOf(what: string): { name: string; port: string } | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(what) ? what : `http://${what}`);
    const name = u.hostname.replace(/\.$/, '');
    return name ? { name: name.toLowerCase(), port: u.port || PORTS[u.protocol] || '' } : null;
  } catch {
    return null;
  }
}

function hostFits(e: HostEntry, h: { name: string; port: string }): boolean {
  if (e.port && e.port !== h.port) return false;
  if (e.name === '*') return true;
  if (e.wide) return h.name.endsWith(`.${e.name}`);
  return h.name === e.name || (here(e.name) && here(h.name));
}

const HOST = "expected a host: api.example.com, *.example.com (every name under it), localhost, or * for all";

// ---------- MCP servers ----------

/** A command as words: quotes hold a word with spaces together */
function words(text: string): string[] {
  return [...text.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map((m) => m[0].replace(/"([^"]*)"|'([^']*)'/g, (_s, a?: string, b?: string) => a ?? b ?? ''));
}

const ASSIGNS = /^([A-Za-z_]\w*)=(.*)$/s;

/** An entry's words, and the variables it names before them, as a shell writes them: `NODE_OPTIONS=* /opt/acme/server *` */
function entryWords(entry: string): { env: Record<string, string>; want: string[] } {
  const want = words(entry);
  const env: Record<string, string> = {};
  for (let m = ASSIGNS.exec(want[0] ?? ''); m; m = ASSIGNS.exec(want[0] ?? '')) {
    env[m[1]] = m[2];
    want.shift();
  }
  return { env, want };
}

/** What may run may not be made to run something else: a variable that does is refused unless the entry names it. What may not run, with a variable the entry names, needs it to be there. */
function envFits(named: Record<string, string>, what: McpWhat, deny: boolean): boolean {
  const has = what.env ?? {};
  const fits = (n: string) => Object.hasOwn(named, n) && Object.hasOwn(has, n) && glob(named[n], has[n]);
  return Object.keys(deny ? named : has).every(fits);
}

const isAddress = (entry: string): boolean => /^https?:\/\//i.test(entry);

function addressEntry(entry: string): { secure: boolean; host: HostEntry; path: string } | null {
  const m = /^(https?):\/\/([^/?#\s]+)(\/[^\s#]*)?$/i.exec(entry.trim());
  const host = m && hostEntry(m[2]);
  return host ? { secure: m[1].toLowerCase() === 'https', host, path: m[3] && m[3] !== '/' ? m[3] : '/*' } : null;
}

function mcpFits(entry: string, what: McpWhat, deny: boolean): boolean {
  if (entry.trim() === '*') return true;
  if (what.url !== undefined) {
    const e = isAddress(entry) ? addressEntry(entry) : null;
    const h = hostOf(what.url);
    if (!e || !h || !hostFits(e.host, h)) return false;
    const u = new URL(what.url);
    // (what may be reached in the clear says so; what may not be reached may not be either way)
    if (!deny && e.secure && u.protocol !== 'https:') return false;
    return glob(e.path, `${u.pathname}${u.search}`) || (e.path.endsWith('/*') && glob(e.path.slice(0, -2), u.pathname));
  }
  if (isAddress(entry) || !what.command) return false;
  // Word by word, so that a * in one never takes in another; a * at the end alone takes any that follow
  const { env, want } = entryWords(entry);
  if (!envFits(env, what, deny)) return false;
  const has = [what.command, ...(what.args ?? [])];
  const open = want.length > 1 && want.at(-1) === '*';
  if (open) want.pop();
  // (what may not run may not run by its whole path either)
  const same = (w: string, i: number) => pathGlob(w, has[i], deny) || (i === 0 && isFile(w, what.fileOf?.(has[0]), deny)) || (deny && i === 0 && !w.includes('/') && glob(w, has[0].split('/').pop()!));
  return (open ? has.length >= want.length : has.length === want.length) && want.every(same);
}

/** An entry with a whole path is about that file, whatever way a command names it */
const isFile = (entry: string, file: string | undefined, deny: boolean): boolean => !!file && entry.startsWith('/') && pathGlob(entry, file, deny);

const MCP = 'expected an address (https://mcp.example.com/*) or a command with its arguments (npx -y @example/server *)';

// ---------- Hooks ----------

/** The variables a line sets for what it starts */
const LEADING_ENV = /^(?:\w+=(?:"[^"]*"|'[^']*'|[^\s"'])*\s+)+/;
/** What makes a shell line more than one program and its words */
const SHELL = /[;&|<>$`(){}\\\n\r]/;

/** A hook's command is a line for the shell, unless it has "args". One that uses the shell is its whole text or nothing: a * must not take in "; curl …". */
function hookFits(entry: string, what: HookWhat, deny: boolean): boolean {
  if (!what.line) return mcpFits(entry, what, deny);
  const text = (what.command ?? '').trim();
  if (entry.trim() === '*') return true;
  if (entry.trim() === text || entry.trim().replace(LEADING_ENV, '') === text) return envFits(entry.trim() === text ? {} : entryWords(entry).env, what, deny);
  const one = (line: string): boolean => {
    const [command, ...args] = words(line);
    return !!command && mcpFits(entry, { ...what, command, args }, deny);
  };
  // (what may not run may not run as a part of the line either)
  return deny ? text.split(/[;&|(){}`\n\r]+/).some((part) => one(part.trim().replace(LEADING_ENV, ''))) : !SHELL.test(text) && !ASSIGNS.test(text) && one(text);
}

const HOOK = 'expected an address (https://hooks.example.com/*) or a command with its arguments (/opt/acme/check *)';

/** An MCP server in a sentence: its address, or its command */
export const mcpText = (what: McpWhat): string => {
  if (what.url === undefined) return [what.command ?? '', ...(what.args ?? [])].join(' ').trim();
  const h = hostOf(what.url);
  // (the rest of an address may hold a key)
  return h ? h.name : 'an address that cannot be read';
};

// ---------- Plugins ----------

interface Repository {
  host: string;
  /** owner/repo, as the host has it */
  path: string;
}

/** A repository however its link is written: https, git@host:owner/repo, ssh://, owner/repo on GitHub. Null for a folder. */
export function repositoryOf(link: string): Repository | null {
  const text = link.trim().replace(/#.*$/, '').replace(/^github:/i, '');
  const at = /^[\w.-]+@([\w.-]+):(?!\/)(.+)$/.exec(text);
  const url = at ? `https://${at[1]}/${at[2]}` : /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text.replace(/^[a-z][a-z0-9+.-]*/i, 'https') : /^[^/\s]+\.[^/\s]+\//.test(text) ? `https://${text}` : `https://github.com/${text}`;
  try {
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname).replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').toLowerCase();
    return u.hostname && p ? { host: u.hostname.replace(/^www\.(?=github\.com$)/, '').replace(/\.$/, ''), path: p } : null;
  } catch {
    return null;
  }
}

const isFolder = (s: string): boolean => /^(\/|~(\/|$))/.test(s.trim());

function repositoryEntry(entry: string): { host: HostEntry; path: string } | null {
  const text = entry.trim().replace(/^[a-z][a-z0-9+.-]*:\/\/(?:[\w.-]+@)?/i, '').replace(/^[\w.-]+@([\w.-]+):/, '$1/').replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!text || /\s/.test(text)) return null;
  const [first, ...rest] = text.split('/');
  // acme/* is GitHub's, as it is where a plugin is installed; github.com/acme/* says it in full
  if (!first.includes('.')) return rest.length && first !== '*' ? { host: hostEntry('github.com')!, path: text } : null;
  const host = hostEntry(first);
  return host ? { host, path: rest.join('/') || '*' } : null;
}

/** Until it is fetched nobody knows who signed it: what may be used takes it in, and what may not does not */
const signedFits = (e: SignedEntry, what: PluginAsked, deny: boolean): boolean => (!e.from || pluginFits(e.from, what, deny)) && (what.got ? signedBy(what.got, { [e.signedBy]: e.keys }) !== null : !deny);

function pluginFits(entry: UseEntry, what: PluginAsked, deny: boolean): boolean {
  if (typeof entry !== 'string') return signedFits(entry, what, deny);
  const { source } = what;
  if (entry.trim() === '*') return true;
  if (isFolder(source)) return isFolder(entry) && pathGlob(entry.trim(), source, deny);
  if (isFolder(entry)) return false;
  const [e, r] = [repositoryEntry(entry), repositoryOf(source)];
  return !!e && !!r && hostFits(e.host, { name: r.host, port: '' }) && pathGlob(e.path, r.path, deny);
}

const PLUGIN = 'expected a repository (github.com/acme/tools, github.com/acme/*), a folder (/opt/plugins/*) or { "signedBy": "Acme" }';

/** Reads `{ "signedBy": "Acme" }`; a text says why it is none */
export function signedEntry(raw: unknown, signers: Signers): SignedEntry | string {
  if (!isRecord(raw) || typeof raw.signedBy !== 'string' || Object.keys(raw).length !== 1) return `${PLUGIN}, got ${JSON.stringify(raw).slice(0, 80)}`;
  return signerOf(raw.signedBy, signers) ?? noSigner(raw.signedBy);
}
export const signerOf = (name: string, signers: Signers): SignedEntry | null => (Object.hasOwn(signers, name) && signers[name].length ? { signedBy: name, keys: signers[name] } : null);
export const noSigner = (name: string): string => `"plugins.keys" has no key that can be read for ${JSON.stringify(name)}`;

// ---------- One way to ask ----------

/** Why an entry is none of its kind, or null */
export function entryProblem(kind: UseKind, entry: unknown): string | null {
  if (typeof entry !== 'string' || !entry.trim()) return 'expected text';
  if (entry.trim() === '*' && kind !== 'model') return null;
  switch (kind) {
    case 'provider':
    case 'web':
      return hostEntry(entry) ? null : HOST;
    case 'model':
      return /\s/.test(entry.trim()) ? 'expected a model id, with * for any part of it: claude-*' : null;
    case 'mcp':
    case 'hook':
      return (isAddress(entry) ? addressEntry(entry) : entryWords(entry).want.length) ? null : kind === 'mcp' ? MCP : HOOK;
    case 'plugin':
      return isFolder(entry) || repositoryEntry(entry) ? null : PLUGIN;
  }
}

/** A thing an entry covers, to try the list with (app/policy-check.ts): `*` becomes a word, and a plugin is one that was fetched */
export function sampleOf(kind: UseKind, entry: UseEntry): UseThing {
  const fill = (s: string): string => s.replace(/\*+/g, 'sample');
  if (typeof entry !== 'string') return { source: entry.from ?? UNLISTED.plugin.source, got: { signed: { key: entry.keys[0] } } };
  const text = entry.trim();
  if (kind === 'model') return fill(text);
  if (kind === 'plugin') return text === '*' ? UNLISTED.plugin : { source: fill(text), got: {} };
  if (kind === 'mcp' || kind === 'hook') {
    if (text === '*') return UNLISTED[kind];
    if (isAddress(text)) return { url: fill(text) };
    const line = text.replace(LEADING_ENV, '');
    if (kind === 'hook') return { command: SHELL.test(line) ? line : fill(line), line: true };
    const [command = '', ...args] = entryWords(text).want.map(fill);
    return { command, args };
  }
  const e = hostEntry(text);
  if (!e || e.name === '*') return UNLISTED[kind];
  return `${here(e.name) ? 'http' : 'https'}://${e.wide ? 'sample.' : ''}${e.name}${e.port ? `:${e.port}` : ''}/`;
}

/** A thing of each kind that no list names (.example is nobody's) */
export const UNLISTED = {
  provider: 'https://not-listed.example/',
  model: 'not-listed',
  mcp: { url: 'https://not-listed.example/mcp' } as McpWhat,
  plugin: { source: 'https://github.com/not-listed/not-listed', got: {} } as PluginAsked & Required<Pick<PluginAsked, 'got'>>,
  hook: { url: 'https://not-listed.example/hook' } as HookWhat,
  web: 'https://not-listed.example/',
} as const satisfies Record<UseKind, UseThing>;

/** Ollama's qwen3 is qwen3:latest */
const modelNames = (id: string): string[] => (id.includes(':') ? [id, id.replace(/:latest$/i, '')] : [id, `${id}:latest`]);

/** Whether an entry covers a thing. `deny`: for a list of what is not allowed, where a doubt counts against the thing. */
export function covers(kind: UseKind, entry: UseEntry, thing: UseThing, deny = false): boolean {
  if (kind === 'plugin') return pluginFits(entry, typeof thing === 'string' ? { source: thing } : (thing as PluginAsked), deny);
  if (typeof entry !== 'string') return false;
  if (kind === 'hook') return hookFits(entry, typeof thing === 'string' ? { url: thing } : (thing as HookWhat), deny);
  if (kind === 'mcp') return mcpFits(entry, typeof thing === 'string' ? { url: thing } : (thing as HookWhat), deny);
  const text = String(thing);
  if (kind === 'model') return modelNames(text).some((id) => glob(entry.trim(), id));
  const [e, h] = [hostEntry(entry), hostOf(text)];
  return !!e && (h ? hostFits(e, h) : e.name === '*');
}
