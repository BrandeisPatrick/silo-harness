import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpOAuthConfig, McpServerConfig } from '../../shared/types';
import { words } from '../permissions';
import { expandEnvRefs } from '../platform';
import { headerVarName, maskedConfig, VAR_REF } from '../platform';
import { scrub } from '../platform';

export const PROJECT_FILE = '.mcp.json';
export const NAME_RE = /^[\w.-]{1,64}$/;

/** `${VAR}` and `${VAR:-default}` in strings of a config, as Claude Code expands them in .mcp.json. */
export { expandEnvRefs, headerVarName, maskedConfig };

export function expandHome(p: string): string {
  return p.replace(/^~(?=$|\/)/, os.homedir());
}

/** The transport a config uses (stdio when it has a command). */
export function transportOf(c: McpServerConfig): 'stdio' | 'http' | 'sse' {
  if ('url' in c && c.url) return c.type === 'sse' ? 'sse' : 'http';
  return 'stdio';
}

/** The command line or URL, for display. */
export function targetOf(c: McpServerConfig): string {
  if ('url' in c && c.url) return c.url;
  const s = c as { command: string; args?: string[] };
  return [s.command, ...(s.args ?? [])].map((w) => (/\s/.test(w) ? JSON.stringify(w) : w)).join(' ');
}

/** Checks and trims a raw config object (from settings, .mcp.json or a pasted snippet). Throws on an unusable one. */
export function normalizeServerConfig(raw: unknown): McpServerConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('a server entry must be an object');
  const r = raw as Record<string, unknown>;
  const disabled = r.disabled === true ? true : undefined;
  const strMap = (v: unknown, what: string): Record<string, string> | undefined => {
    if (v === undefined || v === null) return undefined;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} must be an object of strings`);
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = String(val);
    return Object.keys(out).length ? out : undefined;
  };
  const type = typeof r.type === 'string' ? r.type.toLowerCase() : undefined;
  const nameList = (v: unknown, what: string): string[] | undefined => {
    if (v === undefined || v === null) return undefined;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`"${what}" must be a list of tool names`);
    return v.map((x: string) => x.trim()).filter(Boolean);
  };
  let timeout: number | undefined;
  if (r.timeout !== undefined && r.timeout !== null) {
    if (typeof r.timeout !== 'number' || !Number.isInteger(r.timeout) || r.timeout < 1000 || r.timeout > 86_400_000) throw new Error('"timeout" must be a whole number of milliseconds from 1000 to 86400000');
    timeout = r.timeout;
  }
  const options = { disabled, timeout, enabledTools: nameList(r.enabledTools, 'enabledTools'), disabledTools: nameList(r.disabledTools, 'disabledTools') };
  const clean = <T extends object>(o: T): T => {
    for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
    return o;
  };
  if (typeof r.url === 'string' && r.url.trim()) {
    const url = r.url.trim();
    if (!/^https?:\/\//i.test(url)) throw new Error(`"${url}" is not an http(s) URL`);
    const t: 'http' | 'sse' = type === 'sse' ? 'sse' : 'http';
    return clean({ type: t, url, headers: strMap(r.headers, 'headers'), oauth: normalizeOAuth(r.oauth), ...options });
  }
  if (typeof r.command === 'string' && r.command.trim()) {
    if (type && type !== 'stdio') throw new Error(`transport "${type}" needs a "url"`);
    if (r.oauth !== undefined) throw new Error('"oauth" is for servers with a "url"');
    const args = r.args === undefined ? undefined : Array.isArray(r.args) ? r.args.map((a) => String(a)) : (() => { throw new Error('"args" must be a list'); })();
    const cwd = typeof r.cwd === 'string' && r.cwd.trim() ? r.cwd.trim() : undefined;
    return clean({ type: 'stdio' as const, command: r.command.trim(), args, env: strMap(r.env, 'env'), cwd, ...options });
  }
  throw new Error('a server entry needs a "command" (stdio) or a "url" (http)');
}

function normalizeOAuth(v: unknown): McpOAuthConfig | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error('"oauth" must be an object');
  const o = v as Record<string, unknown>;
  const out: McpOAuthConfig = {};
  if (o.clientId !== undefined) {
    if (typeof o.clientId !== 'string' || !o.clientId.trim()) throw new Error('"oauth.clientId" must be a string');
    out.clientId = o.clientId.trim();
  }
  if (o.callbackPort !== undefined) {
    if (typeof o.callbackPort !== 'number' || !Number.isInteger(o.callbackPort) || o.callbackPort < 1024 || o.callbackPort > 65535) throw new Error('"oauth.callbackPort" must be a port from 1024 to 65535');
    out.callbackPort = o.callbackPort;
  }
  if (o.scopes !== undefined) {
    const list = typeof o.scopes === 'string' ? o.scopes.split(/\s+/) : Array.isArray(o.scopes) && o.scopes.every((x) => typeof x === 'string') ? (o.scopes as string[]) : null;
    if (!list) throw new Error('"oauth.scopes" must be a list of scopes');
    const scopes = list.map((x) => x.trim()).filter(Boolean);
    if (scopes.length) out.scopes = scopes;
  }
  return out;
}

/**
 * Turns what the user typed in the "Add server" form into configs by name: a JSON snippet ({"command": …},
 * {"type": "http", "url": …} or a whole {"mcpServers": {…}} block), a URL, or a command line.
 */
export function parseServerSpec(name: string, spec: string, env?: Record<string, string>, headers?: Record<string, string>): Record<string, McpServerConfig> {
  const text = spec.trim();
  if (!text) throw new Error('Enter a command line, a URL or a JSON snippet.');
  const cleanName = name.trim();
  const needName = () => {
    if (!cleanName) throw new Error('Give the server a name.');
    if (!NAME_RE.test(cleanName)) throw new Error('Server names use letters, digits, ".", "-" and "_" (at most 64 characters).');
    return cleanName;
  };
  const withEnv = (c: McpServerConfig): McpServerConfig => {
    if (transportOf(c) !== 'stdio') {
      if (!headers || !Object.keys(headers).length) return c;
      const r = c as Extract<McpServerConfig, { url: string }>;
      return { ...r, headers: { ...(r.headers ?? {}), ...headers } };
    }
    if (!env || !Object.keys(env).length) return c;
    const s = c as Extract<McpServerConfig, { command: string }>;
    return { ...s, env: { ...(s.env ?? {}), ...env } };
  };
  if (text.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`The JSON could not be parsed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
      const out: Record<string, McpServerConfig> = {};
      for (const [n, raw] of Object.entries(obj.mcpServers as Record<string, unknown>)) {
        if (!NAME_RE.test(n)) throw new Error(`"${n}" is not a valid server name.`);
        try {
          out[n] = withEnv(normalizeServerConfig(raw));
        } catch (err) {
          throw new Error(`Server "${n}": ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (!Object.keys(out).length) throw new Error('The "mcpServers" block is empty.');
      return out;
    }
    const keys = Object.keys(obj);
    // A single named entry such as {"github": {"command": …}}
    if (keys.length === 1 && obj[keys[0]] && typeof obj[keys[0]] === 'object' && !('command' in obj) && !('url' in obj)) {
      if (!NAME_RE.test(keys[0])) throw new Error(`"${keys[0]}" is not a valid server name.`);
      return { [cleanName || keys[0]]: withEnv(normalizeServerConfig(obj[keys[0]])) };
    }
    return { [needName()]: withEnv(normalizeServerConfig(obj)) };
  }
  if (/^https?:\/\/\S+$/i.test(text)) return { [needName()]: withEnv({ type: 'http', url: text }) };
  const w = words(text);
  if (!w.length) throw new Error('Enter a command line, a URL or a JSON snippet.');
  return { [needName()]: withEnv({ type: 'stdio', command: w[0], args: w.length > 1 ? w.slice(1) : undefined }) };
}

/**
 * A server added to the project from the form: what was typed under Environment (a command) or Headers (a URL) is
 * kept as values for this Mac, and the configs get ${KEY} references instead (a header: headerVarName).
 */
export function projectValues(name: string, spec: string, env?: Record<string, string>, headers?: Record<string, string>): { configs: Record<string, McpServerConfig>; values: Record<string, Record<string, string>> } {
  const configs = parseServerSpec(name, spec);
  const values: Record<string, Record<string, string>> = {};
  for (const [n, c] of Object.entries(configs)) {
    const own: Record<string, string> = {};
    if (transportOf(c) === 'stdio' && env && Object.keys(env).length) {
      const s = c as Extract<McpServerConfig, { command: string }>;
      const refs: Record<string, string> = { ...(s.env ?? {}) };
      for (const [k, v] of Object.entries(env)) {
        refs[k] = `\${${k}}`;
        own[k] = v;
      }
      configs[n] = { ...s, env: refs };
    } else if (transportOf(c) !== 'stdio' && headers && Object.keys(headers).length) {
      const r = c as Extract<McpServerConfig, { url: string }>;
      const refs: Record<string, string> = { ...(r.headers ?? {}) };
      for (const [k, v] of Object.entries(headers)) {
        const key = headerVarName(n, k);
        refs[k] = `\${${key}}`;
        own[key] = v;
      }
      configs[n] = { ...r, headers: refs };
    }
    if (Object.keys(own).length) values[n] = own;
  }
  return { configs, values };
}

/** A URL's user:${VAR}@ part: the secret in it is a reference */
const REF_USERINFO = /(:\/\/)[^\s/?#@:]*:\$\{[A-Za-z_][A-Za-z0-9_]*\}@/g;

/**
 * Refuses a pasted entry for .mcp.json that holds a value the app would mask as a secret. A ${VAR} reference is not
 * one (its default, a literal, is checked), so api_key=${KEY} and user:${PASS}@host are accepted.
 */
export function refuseSecrets(configs: Record<string, McpServerConfig>): void {
  const secret = (s: string): boolean => scrub(s) !== s;
  const literal = (s: string): string => s.replace(REF_USERINFO, '$1').replace(VAR_REF, (_ref, _name, fallback?: string) => fallback ?? '');
  const walk = (v: unknown): boolean => (typeof v === 'string' ? secret(literal(v)) : Array.isArray(v) ? v.some(walk) : !!v && typeof v === 'object' && Object.values(v).some(walk));
  if (Object.values(configs).some(walk)) throw new Error('That would put a secret in .mcp.json. Put the value under Environment instead.');
}

/** Reads a project's .mcp.json. Entries that cannot be used are returned under `invalid` with the reason. */
export function readProjectServers(cwd: string): { servers: Record<string, McpServerConfig>; invalid: Record<string, string>; fingerprints: Record<string, string>; fileError?: string } {
  const file = path.join(cwd, PROJECT_FILE);
  const servers: Record<string, McpServerConfig> = {};
  const invalid: Record<string, string> = {};
  const fingerprints: Record<string, string> = {};
  if (!fs.existsSync(file)) return { servers, invalid, fingerprints };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return { servers, invalid, fingerprints, fileError: `${PROJECT_FILE} could not be read: ${err instanceof Error ? err.message : String(err)}` };
  }
  const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { mcpServers?: unknown }).mcpServers : undefined;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return { servers, invalid, fingerprints, fileError: `${PROJECT_FILE} has no "mcpServers" object` };
  for (const [name, entry] of Object.entries(map as Record<string, unknown>)) {
    fingerprints[name] = entryFingerprint(entry);
    if (!NAME_RE.test(name)) {
      invalid[name.slice(0, 64)] = 'invalid server name';
      continue;
    }
    try {
      servers[name] = normalizeServerConfig(entry);
    } catch (err) {
      invalid[name] = err instanceof Error ? err.message : String(err);
    }
  }
  return { servers, invalid, fingerprints };
}

/**
 * The ${VAR} references in a config, as written: where each goes (the URL's host for a remote server's URL or
 * headers; none for a local command, which only reads it) and whether it is set (a default counts as set).
 */
export function configVars(c: McpServerConfig, env: NodeJS.ProcessEnv = process.env): { name: string; to?: string; set: boolean }[] {
  const out: { name: string; to?: string; set: boolean }[] = [];
  const seen = new Set<string>();
  const scan = (text: unknown, to?: string) => {
    if (typeof text !== 'string') return;
    for (const m of text.matchAll(VAR_REF)) {
      const key = `${m[1]}|${to ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name: m[1], ...(to ? { to } : {}), set: env[m[1]] !== undefined || m[2] !== undefined });
    }
  };
  if ('url' in c && c.url) {
    let host = '';
    try {
      host = new URL(expandEnvRefs(c.url, env)).host;
    } catch {
      host = '';
    }
    host ||= 'the server';
    scan(c.url, host);
    for (const v of Object.values(c.headers ?? {})) scan(v, host);
  } else {
    const s = c as Extract<McpServerConfig, { command: string }>;
    scan(s.command);
    for (const a of s.args ?? []) scan(a);
    for (const v of Object.values(s.env ?? {})) scan(v);
    scan(s.cwd);
  }
  return out;
}

/** JSON with every object's keys sorted, so the same entry always reads the same. */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/**
 * What trusting a project server covers: the SHA-256 of its whole .mcp.json entry as written (before any ${VAR}
 * expansion), so a change to its command, arguments, URL, headers or environment withdraws the trust.
 */
export function entryFingerprint(entry: unknown): string {
  return crypto.createHash('sha256').update(canonicalJson(entry)).digest('hex');
}

/** The note on a project server nobody trusted yet. */
export const NOT_TRUSTED_YET = `From ${PROJECT_FILE}. Not started until you trust it.`;

/** The note on a trusted project server whose entry changed since. */
export const CHANGED_SINCE_TRUSTED = 'Changed since you trusted it.';

/** Every key under "mcpServers" in a project's .mcp.json, usable or not. */
export function projectKeys(cwd: string): string[] {
  const r = readProjectServers(cwd);
  return [...Object.keys(r.servers), ...Object.keys(r.invalid)];
}

export function writeProjectServers(cwd: string, update: (map: Record<string, unknown>) => void): void {
  const file = path.join(cwd, PROJECT_FILE);
  let root: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown; // throws on a malformed file: do not clobber it
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${PROJECT_FILE} is not a JSON object`);
    root = parsed as Record<string, unknown>;
  }
  const map = root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers) ? (root.mcpServers as Record<string, unknown>) : {};
  update(map);
  root.mcpServers = map;
  fs.writeFileSync(file, JSON.stringify(root, null, 2) + '\n');
}

const COMMON_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '~/.local/bin', '~/.cargo/bin', '~/.bun/bin', '~/.deno/bin', '~/go/bin'];

let loginPathPromise: Promise<string> | null = null;

/**
 * PATH as the user's login shell sets it. An app launched from the Dock inherits only the system PATH, so
 * "npx"/"uvx" installed through Homebrew, nvm or uv would not be found without this. Elsewhere than on a Mac Silo is
 * started from a shell, a job or an editor, and has their PATH.
 */
export function loginPath(): Promise<string> {
  loginPathPromise ??= new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh';
    const done = (raw: string) => {
      const line = raw.split('\n').reverse().find((l) => l.startsWith('__OC_PATH__'));
      const found = line ? line.slice('__OC_PATH__'.length).trim() : '';
      const parts = (found || process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(Boolean);
      for (const dir of COMMON_BIN_DIRS.map(expandHome)) if (!parts.includes(dir) && fs.existsSync(dir)) parts.push(dir);
      resolve(parts.join(':'));
    };
    if (process.platform !== 'darwin') return done('');
    try {
      execFile(shell, ['-ilc', 'echo "__OC_PATH__$PATH"'], { timeout: 6000, env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' } }, (_err, stdout) => done(String(stdout ?? '')));
    } catch {
      done('');
    }
  });
  return loginPathPromise;
}
