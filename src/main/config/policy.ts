// What an organisation does not allow on this copy: the "policy" block of its managed settings (managed-file.ts,
// docs/enterprise.md), and the one way to ask about it. `policy.why(action, resource)` is null, or the sentence to show.
// It is asked where something is added and again where it is used, so a file that comes later holds for what is there.
//
// Outside this block one bad entry is skipped and the rest of the file holds. Inside it a bad entry closes: a lock that
// cannot be read counts as on, and a lock this version does not know, or a minimum version it cannot read, lets no run
// start at all. A list of what may be used closes everything else; what may not be used wins over it.

import fs from 'node:fs';
import path from 'node:path';
import { gte, valid } from 'semver';
import type { AppConfig } from '../../shared/config';
import type { PermissionMode } from '../../shared/permissions';
import type { ProviderType } from '../../shared/providers';
import type { ManagedFeature, ManagedInfo, ManagedLock, ManagedProblem } from '../../shared/settings-info';
import { expandEnvRefs, isRecord, scrub } from '../platform';
import { type PluginAsked, publicKey, signedBy, type Signers } from '../workspace';
import { managedFile, type ManagedRead, type ManagedSource, readManaged } from './managed-file';
import { covers, entryProblem, entryText, type HookWhat, hostOf, type McpWhat, mcpText, noSigner, repositoryOf, type SignedEntry, signedEntry, signerOf, type UseEntry, type UseKind, type UseThing } from './policy-lists';
import { PRESETS } from './provider-presets';

export type { HookWhat, McpWhat, UseKind } from './policy-lists';

/** What can be asked, and what about */
export interface PolicyQuestions {
  /** A run of the agent, of whatever kind */
  run: void;
  /** A request to a model, whatever it is for: a copy that must not start a run asks for no title and no commit message either */
  call: void;
  mode: PermissionMode;
  /** A model service, by its address */
  provider: string;
  model: string;
  mcp: McpWhat;
  /** A command that prints a service's key, and the address the key goes to */
  keyCommand: KeyCommand;
  /** A plugin, by the link or the folder it is from; once it was fetched, by who signed it too */
  plugin: string | PluginAsked;
  /** A website, by its address or host */
  web: string;
  feature: ManagedFeature;
  /** An allow rule, or a lasting yes, that is not the organisation's */
  rule: void;
  /** A hook that is not the organisation's, whatever it does */
  hook: void;
  /** What such a hook runs, or where it posts */
  hookTarget: HookWhat;
  /** A command of Auto mode outside the sandbox */
  sandbox: void;
}
export type PolicyAction = keyof PolicyQuestions;
export interface KeyCommand {
  command: string;
  baseURL: string;
}

/** From the one that lets the least run without a question to the one that lets everything run */
const MODES: readonly PermissionMode[] = ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'];
const MODE_NAMES: Record<PermissionMode, string> = { plan: 'Plan', ask: 'Ask', acceptEdits: 'Accept edits', auto: 'Auto', bypass: 'Bypass' };
export const FEATURES: Record<ManagedFeature, string> = {
  remoteControl: 'remote control',
  voice: 'voice input',
  mods: 'mods',
  browser: 'the browser',
  plugins: 'plugins',
  schedules: 'schedules',
  flows: 'flows',
  machines: 'work on other machines',
  keyCommand: 'keys from a command',
};
const KINDS: Record<UseKind, string> = { provider: 'model service', model: 'model', mcp: 'MCP server', plugin: 'plugin', hook: 'hook', web: 'website' };
const FLAGS = ['managedRulesOnly', 'managedHooksOnly', 'sandboxRequired'] as const;
type Flag = (typeof FLAGS)[number];

interface UseList {
  /** null: no list, so everything */
  allow: UseEntry[] | null;
  deny: UseEntry[];
  /** The entry that cannot be read: nothing of this kind is allowed until it is put right */
  shut?: string;
}

/** A plugin an organisation requires (docs/enterprise.md) */
export interface RequiredPlugin {
  /** A link or a folder, as `silo plugin install` takes it */
  source: string;
  /** The branch, tag or commit */
  ref?: string;
  /** Which one, where the link holds several */
  name?: string;
  /** Who must have signed it */
  signed?: SignedEntry;
  /** The settings of the plugin's own that need no yes here, by key */
  agreed: string[];
}

/** The policy blocks of every file, one over the other */
export interface Policy {
  modes: PermissionMode[] | null;
  flags: Partial<Record<Flag, boolean>>;
  features: Partial<Record<ManagedFeature, boolean>>;
  minimum?: string;
  use: Partial<Record<UseKind, UseList>>;
  /** The commands that print the keys of its own services: each runs whatever is turned off, for the address of that service alone */
  keyCommands: KeyCommand[];
  /** The keys it knows plugins by, under the names it gives them (`plugins.keys`) */
  signers: Signers;
  /** The plugins it requires; `orNoRun`: without them no run starts */
  required: { plugins: RequiredPlugin[]; orNoRun: boolean };
  /** Why this version cannot keep it at all */
  unkept?: string;
  problems: ManagedProblem[];
}

const list = (items: string[]): string => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const got = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'an object' : JSON.stringify(v) ?? String(v));
const COMPUTER = process.platform === 'darwin' ? 'this Mac' : 'this computer';
/** Whom to ask */
export const WHO = `whoever looks after ${COMPUTER}`;
const ASK = `Ask ${WHO}.`;

/** Reads the policy blocks, a later file over an earlier one; lists of what may and may not be used add up */
export function readPolicy(files: readonly ManagedSource[]): Policy {
  const out: Policy = { modes: null, flags: {}, features: {}, use: {}, keyCommands: [], signers: {}, required: { plugins: [], orNoRun: false }, problems: [] };
  // (first: a name may stand in one file and its keys in a later one)
  for (const { path: file, data } of files) if (isRecord(data.plugins) && data.plugins.keys !== undefined) out.signers = { ...out.signers, ...signersOf(data.plugins.keys, file, out) };
  for (const { path: file, data } of files) {
    for (const p of isRecord(data.providers) ? Object.values(data.providers) : []) {
      if (isRecord(p) && typeof p.keyCommand === 'string') out.keyCommands.push({ command: p.keyCommand, baseURL: String(p.baseURL ?? PRESETS[p.type as ProviderType]?.baseURL ?? '') });
    }
    if (data.plugins !== undefined) requiredOf(data.plugins, file, out);
    if (data.policy === undefined) continue;
    const bad = (key: string, message: string) => void out.problems.push({ file, key, message });
    const unkept = (key: string, message: string) => {
      bad(key, message);
      out.unkept ??= `"${key}" in ${file}: ${message}`;
    };
    if (!isRecord(data.policy)) {
      unkept('policy', `expected an object, got ${got(data.policy)}`);
      continue;
    }
    for (const [key, v] of Object.entries(data.policy)) {
      const at = `policy.${key}`;
      if (key === 'allowedModes') out.modes = modesOf(v, (m) => bad(at, m));
      else if (FLAGS.includes(key as Flag)) {
        if (typeof v !== 'boolean') bad(at, `expected true or false, got ${got(v)}; it counts as true`);
        out.flags[key as Flag] = v !== false;
      } else if (key === 'minimumVersion') {
        const min = typeof v === 'string' ? valid(v) : null;
        if (min) out.minimum = min;
        else unkept(at, `expected a version such as 1.4.0, got ${got(v)}`);
      } else if (key === 'features') {
        if (!isRecord(v)) {
          bad(at, `expected an object such as { "voice": false }, got ${got(v)}; all of them are off`);
          for (const f of Object.keys(FEATURES)) out.features[f as ManagedFeature] = false;
          continue;
        }
        for (const [f, on] of Object.entries(v)) {
          if (!Object.hasOwn(FEATURES, f)) {
            unkept(`${at}.${f}`, `this version knows no such feature (it knows ${Object.keys(FEATURES).join(', ')})`);
            continue;
          }
          if (typeof on !== 'boolean') bad(`${at}.${f}`, `expected true or false, got ${got(on)}; it counts as false`);
          out.features[f as ManagedFeature] = on === true;
        }
      } else if (key === 'use') {
        if (!isRecord(v)) {
          bad(at, `expected an object such as { "provider": { "allow": [] } }, got ${got(v)}; nothing is allowed`);
          for (const k of Object.keys(KINDS)) (out.use[k as UseKind] ??= { allow: null, deny: [] }).shut ??= at;
          continue;
        }
        for (const [k, lists] of Object.entries(v)) {
          if (!Object.hasOwn(KINDS, k)) unkept(`${at}.${k}`, `this version knows no such list (it knows ${Object.keys(KINDS).join(', ')})`);
          else useOf(k as UseKind, lists, `${at}.${k}`, (out.use[k as UseKind] ??= { allow: null, deny: [] }), out.signers, bad);
        }
      } else unkept(at, `this version knows no such lock (it knows allowedModes, ${FLAGS.join(', ')}, features, minimumVersion and use)`);
    }
  }
  return out;
}

/** Reads `plugins.keys`: under each name one key or several. A name with one that cannot be read counts for nothing, so what goes by it closes. */
function signersOf(v: unknown, file: string, out: Policy): Signers {
  const bad = (key: string, message: string) => void out.problems.push({ file, key, message });
  if (!isRecord(v)) {
    bad('plugins.keys', `expected an object such as { "Acme": "<public key>" }, got ${got(v)}`);
    return {};
  }
  return Object.fromEntries(Object.entries(v).map(([name, given]) => {
    const keys = [given].flat().map(publicKey);
    const fine = keys.filter((k) => k !== null);
    if (fine.length && fine.length === keys.length) return [name, fine];
    bad(`plugins.keys.${name}`, 'expected the public key that silo plugin sign prints (Ed25519), or a list of such keys');
    return [name, []];
  }));
}

/** The branch and the folder a link names */
const TREE = /\/(?:-\/)?tree\/(.*)$/;

/** A link's repository, or a folder, as a list of plugins names it; null when it is neither */
function placeOf(source: string): string | null {
  if (/^(\/|~\/)/.test(source)) return source;
  const r = repositoryOf(source.replace(TREE, ''));
  return r && r.path.includes('/') ? `${r.host}/${r.path}` : null;
}

/** Reads the `plugins` block of one file; the plugins of several files add up */
function requiredOf(v: unknown, file: string, out: Policy): void {
  const wrong: string[] = [];
  const bad = (key: string, message: string) => {
    out.problems.push({ file, key, message });
    wrong.push(`"${key}" in ${file}: ${message}`);
  };
  if (!isRecord(v)) return bad('plugins', `expected an object such as { "required": [{ "source": "acme/tools" }] }, got ${got(v)}`);
  for (const key of Object.keys(v)) if (!['required', 'failClosed', 'keys'].includes(key)) bad(`plugins.${key}`, 'expected "required", "failClosed" or "keys"');
  if (v.failClosed !== undefined && typeof v.failClosed !== 'boolean') bad('plugins.failClosed', `expected true or false, got ${got(v.failClosed)}; it counts as true`);
  if (v.failClosed !== undefined) out.required.orNoRun = v.failClosed !== false;
  if (v.required !== undefined && !Array.isArray(v.required)) bad('plugins.required', `expected a list, got ${got(v.required)}`);
  for (const [i, e] of (Array.isArray(v.required) ? (v.required as unknown[]) : []).entries()) {
    const at = `plugins.required[${i}]`;
    if (!isRecord(e)) {
      bad(at, `expected an object such as { "source": "acme/tools" }, got ${got(e)}`);
      continue;
    }
    const other = Object.keys(e).find((k) => !['source', 'ref', 'name', 'signedBy', 'agreed'].includes(k));
    const text = (['ref', 'name', 'signedBy'] as const).find((k) => e[k] !== undefined && (typeof e[k] !== 'string' || !e[k]));
    const signed = e.signedBy === undefined || text ? null : signerOf(String(e.signedBy), out.signers);
    const source = typeof e.source === 'string' ? e.source.trim() : '';
    if (!source || !placeOf(source)) bad(`${at}.source`, `expected a repository (acme/tools, https://git.acme.com/tools/silo) or a folder, got ${got(e.source)}`);
    else if (other) bad(`${at}.${other}`, 'expected "source", "ref", "name", "signedBy" or "agreed"');
    else if (text) bad(`${at}.${text}`, `expected text, got ${got(e[text])}`);
    else if (e.signedBy && !signed) bad(`${at}.signedBy`, noSigner(String(e.signedBy)));
    else if (e.ref && /#|\/tree\//.test(source)) bad(`${at}.ref`, 'the link names a branch already');
    else if (e.agreed !== undefined && !(Array.isArray(e.agreed) && e.agreed.every((k) => typeof k === 'string'))) bad(`${at}.agreed`, `expected a list of settings such as "permissions.allow", got ${got(e.agreed)}`);
    else {
      const one: RequiredPlugin = { source, ...(e.ref ? { ref: String(e.ref) } : {}), ...(e.name ? { name: String(e.name) } : {}), ...(signed ? { signed } : {}), agreed: (e.agreed as string[] | undefined) ?? [] };
      out.required.plugins = [...out.required.plugins.filter((p) => p.source !== one.source || p.name !== one.name), one];
    }
  }
  // Without it no run may start, and which one it is cannot be read
  if (wrong.length && out.required.orNoRun) out.unkept ??= wrong[0];
}

function modesOf(v: unknown, bad: (message: string) => void): PermissionMode[] {
  if (!Array.isArray(v)) {
    bad(`expected a list of modes, got ${got(v)}; only Plan is allowed`);
    return ['plan'];
  }
  for (const m of v) if (!MODES.includes(m as PermissionMode)) bad(`no such mode: ${got(m)} (there are ${MODES.join(', ')})`);
  const modes = MODES.filter((m) => v.includes(m));
  if (modes.length) return modes;
  bad('it names no mode; only Plan is allowed');
  return ['plan'];
}

function useOf(kind: UseKind, v: unknown, at: string, into: UseList, signers: Signers, bad: (key: string, message: string) => void): void {
  const shut = (key: string, message: string) => {
    bad(key, `${message}; no ${KINDS[kind]} is allowed`);
    into.shut ??= key;
  };
  if (!isRecord(v)) return shut(at, `expected { "allow": [], "deny": [] }, got ${got(v)}`);
  for (const [name, entries] of Object.entries(v)) {
    const key = `${at}.${name}`;
    if (name !== 'allow' && name !== 'deny') {
      shut(key, 'expected "allow" or "deny"');
      continue;
    }
    if (!Array.isArray(entries)) {
      shut(key, `expected a list, got ${got(entries)}`);
      continue;
    }
    if (name === 'allow') into.allow ??= [];
    entries.forEach((e: unknown, i) => {
      const signed = kind === 'plugin' && isRecord(e) ? signedEntry(e, signers) : null;
      const none = signed ? null : entryProblem(kind, e);
      const problem = typeof signed === 'string' ? signed : none && `${none}, got ${got(e)}`;
      if (!problem) (name === 'allow' ? into.allow! : into.deny).push((signed as SignedEntry | null) ?? String(e).trim());
      // (one that would allow something is only skipped: the list still closes the rest)
      else if (name === 'allow') bad(`${key}[${i}]`, problem);
      else shut(`${key}[${i}]`, problem);
    });
  }
}

// ---------- What holds now ----------

/** This copy's version */
let version = '';
function ownVersion(): string {
  if (!version) {
    try {
      version = String((JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf8')) as { version?: unknown }).version ?? '');
    } catch {
      /* told apart below: a version that cannot be read is not new enough */
    }
  }
  return version;
}

interface Now {
  read: ManagedRead;
  /** The last one that could be read: a file that breaks while the app is open takes no lock away */
  policy: Policy | null;
  /** The files it came from */
  files: ManagedSource[];
  /** Why no run starts */
  stop: string | null;
  /** Nothing could ever be read here, so nothing is known to be allowed */
  blind: boolean;
}

/** Why a copy of version `v` cannot work under these files, or null; the end of a sentence */
function unfit(p: Policy, v = ownVersion()): string | null {
  if (p.unkept) return `this copy of Silo Harness cannot keep a rule of your organisation (${p.unkept}). Update the app; if it is the newest, ask ${WHO}.`;
  return tooOld(p, v);
}

function tooOld(p: Policy, v: string): string | null {
  if (!p.minimum || (valid(v) && gte(v, p.minimum))) return null;
  return `your organisation asks for Silo Harness ${p.minimum} or newer, and this is ${v || 'of an unknown version'}. Update the app.`;
}

let last: Now | null = null;

function now(): Now {
  const read = readManaged();
  if (last?.read === read) return last;
  if (read.state === 'none') last = { read, policy: null, files: [], stop: null, blind: false };
  else if (read.state === 'broken') {
    const stop = `No run can start: ${read.file}, which holds the settings of your organisation, ${read.reason}. ${ASK}`;
    last = { read, policy: last?.policy ?? null, files: last?.files ?? [], stop, blind: !last || last.blind };
  } else {
    const p = readPolicy(read.files);
    const no = unfit(p);
    last = { read, policy: p, files: read.files, stop: no && `No run can start: ${no}`, blind: false };
  }
  return last;
}

/** Tests only: forgets the last file that could be read, as a new start of the app does */
export const forgetPolicy = (): void => void (last = null);

// ---------- The answers ----------

const onList = (l: UseList, kind: UseKind, thing: UseThing): boolean =>
  !l.deny.some((e) => covers(kind, e, thing, true)) && (l.allow === null || l.allow.some((e) => covers(kind, e, thing)));

function useWhy(p: Policy, kind: UseKind, thing: UseThing): string | null {
  const l = p.use[kind];
  if (!l) return null;
  if (l.shut) return `Your organisation's list "${l.shut}" cannot be read, so no ${KINDS[kind]} is allowed. ${ASK}`;
  if (onList(l, kind, thing)) return null;
  if (isPlugin(thing)) return letIn(p, l, thing) ? null : (signerWhy(l, thing) ?? onlyWhy(p, l, thing) ?? `Your organisation does not allow ${named(kind, thing)}.`);
  return codeWhy(l, kind, thing) ?? `Your organisation does not allow ${named(kind, thing)}.`;
}

const isPlugin = (thing: UseThing): thing is PluginAsked => typeof thing === 'object' && 'source' in thing;

/** Whether what is asked about is this one that they require: from its place, under its name there. Of what is not fetched only the place is known. */
function isRequired(r: RequiredPlugin, what: PluginAsked): boolean {
  const { source, ref, path: at, pick } = what.of ?? what;
  if (placeOf(r.source) !== placeOf(source)) return false;
  if (!what.got && !what.of && !pick) return true;
  const folder = TREE.exec(r.source)?.[1];
  return (!r.name || !pick || r.name === pick) && (folder ? folder === [ref, at].filter(Boolean).join('/') : !at);
}

/** A required one needs no place on the list, signed as it is to be; what is never allowed is not let in by it */
const letIn = (p: Policy, l: UseList, what: PluginAsked): boolean =>
  !l.deny.some((e) => covers('plugin', e, what, true)) && p.required.plugins.some((r) => isRequired(r, what) && (!r.signed || !what.got || signedBy(what.got, { [r.signed.signedBy]: r.signed.keys }) !== null));

/** The sentence for another one from the place of one that is required */
function onlyWhy(p: Policy, l: UseList, what: PluginAsked): string | null {
  const its = p.required.plugins.filter((r) => r.name && placeOf(r.source) === placeOf(what.source));
  if (!its.length || l.deny.some((e) => covers('plugin', e, what, true)) || its.some((r) => isRequired(r, what))) return null;
  return `Your organisation allows only ${list(its.map((r) => r.name!))} from ${placeOf(what.source)}.`;
}

/** The sentence for a plugin that was fetched, where who signed it is what is wrong with it and not its place */
function signerWhy(l: UseList, what: PluginAsked): string | null {
  const no = l.deny.find((e) => covers('plugin', e, what, true));
  if (no !== undefined) return typeof no === 'string' ? null : `Your organisation does not allow plugins signed by ${no.signedBy}.`;
  const by = (l.allow ?? []).flatMap((e) => (typeof e !== 'string' && covers('plugin', e, { source: what.source }) ? [e.signedBy] : []));
  return by.length ? `Your organisation does not allow ${named('plugin', what)} that are not signed by ${[...new Set(by)].join(' or ')}.` : null;
}

/** … and for one that is required, where the list says nothing of it: this very one, by its place and its name there */
function requiredWhy(p: Policy, what: string | PluginAsked): string | null {
  if (typeof what === 'string' || !what.got) return null;
  const r = p.required.plugins.find((x) => x.signed && isRequired(x, what));
  if (!r?.signed || signedBy(what.got, { [r.signed.signedBy]: r.signed.keys })) return null;
  return `Your organisation requires the plugin from ${placeOf(r.source)} to be signed by ${r.signed.signedBy}, and it is not.`;
}

/** The sentence for a program that is on the list, but is given variables that decide what it runs; null when it is not on it anyway */
function codeWhy(l: UseList, kind: UseKind, thing: string | HookWhat): string | null {
  if (typeof thing === 'string' || !thing.env || !Object.keys(thing.env).length) return null;
  const { env, ...bare } = thing;
  if (!onList(l, kind, bare)) return null;
  const names = Object.keys(env).filter((n) => !onList(l, kind, { ...bare, env: { [n]: env[n] } }));
  return `Your organisation does not allow ${named(kind, bare)} with ${list(names)} set, which can make it run something else. Take ${names.length === 1 ? 'it' : 'them'} out of the "env" ${names.length === 1 ? 'it comes' : 'they come'} from.`;
}

function named(kind: UseKind, thing: UseThing): string {
  if (isPlugin(thing)) return named(kind, thing.source);
  // (its settings are filled in, and one may be a secret)
  if (typeof thing !== 'string') return `this ${KINDS[kind]} (${scrub(mcpText(thing))})`;
  if (kind === 'model') return `the model ${thing}`;
  if (kind === 'plugin') {
    const r = repositoryOf(thing);
    return `plugins from ${/^[/~]/.test(thing) || !r ? thing : `${r.host}/${r.path}`}`;
  }
  const host = hostOf(thing)?.name ?? thing;
  return kind === 'provider' ? `a model service at ${host}` : host;
}

/** Where in the managed file the answer to a question is from: the key, and the entry of a list that refuses */
function keyOf<A extends PolicyAction>(p: Policy, action: A, about: PolicyQuestions[A]): string {
  if (action === 'mode') return 'policy.allowedModes';
  if (action === 'call') return 'policy.minimumVersion';
  if (action === 'rule') return 'policy.managedRulesOnly';
  if (action === 'sandbox') return 'policy.sandboxRequired';
  if (action === 'hook' || (action === 'hookTarget' && p.flags.managedHooksOnly)) return 'policy.managedHooksOnly';
  if (action === 'keyCommand' || (action === 'plugin' && p.features.plugins === false)) return `policy.features.${action === 'plugin' ? 'plugins' : 'keyCommand'}`;
  if (action === 'feature') return `policy.features.${about as ManagedFeature}`;
  const kind = action === 'hookTarget' ? 'hook' : (action as UseKind);
  if (action === 'plugin' && !useWhy(p, kind, about as UseThing)) return 'plugins.required';
  const l = p.use[kind];
  const entry = l?.deny.find((e) => covers(kind, e, about as UseThing, true));
  return l?.shut ?? (entry === undefined ? `policy.use.${kind}.allow` : `policy.use.${kind}.deny: ${entryText(entry)}`);
}

/** The sentences given of late, each with the key behind it (policy.key) */
const given = new Map<string, string>();
const GIVEN = 500;

const sameAddress = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((u) => u.trim().replace(/\/+$/, ''));
  return URL.canParse(x) && URL.canParse(y) && new URL(x).href === new URL(y).href;
};

/** Why a plugin an organisation requires is not in use here, or null when it is; what installs them says it (plugins/required.ts) */
let missing: (p: RequiredPlugin) => string | null = () => 'whether it is installed cannot be told here';
export const gateRequired = (says: typeof missing): void => void (missing = says);

/** What is missing of what an organisation requires, a sentence each */
const lacks = (p: Policy | null): string[] => (p?.required.plugins ?? []).flatMap((r) => {
  const why = p!.features.plugins === false ? off('plugins') : missing(r);
  return why ? [`The plugin ${placeOf(r.source)}${r.name ? ` (${r.name})` : ''}, which your organisation requires, is not in use: ${why.replace(/\.?$/, '.')}`] : [];
});

type Answers = { [A in PolicyAction]: (p: Policy, about: PolicyQuestions[A]) => string | null };

const ANSWERS: Answers = {
  run: () => null,
  call: (p) => unfit(p)?.replace(/^./, (c) => c.toUpperCase()) ?? null,
  mode: (p, mode) => (!p.modes || p.modes.includes(mode) ? null : `Your organisation does not allow ${MODE_NAMES[mode] ?? mode} mode. It allows ${list(p.modes.map((m) => MODE_NAMES[m]))}.`),
  provider: (p, url) => useWhy(p, 'provider', url),
  model: (p, id) => useWhy(p, 'model', id),
  mcp: (p, server) => useWhy(p, 'mcp', server),
  keyCommand: (p, { command, baseURL }) => (p.keyCommands.some((k) => k.command === command && sameAddress(expandEnvRefs(k.baseURL), baseURL)) ? null : ANSWERS.feature(p, 'keyCommand')),
  plugin: (p, what) => (p.features.plugins === false ? off('plugins') : (useWhy(p, 'plugin', what) ?? requiredWhy(p, what))),
  web: (p, site) => useWhy(p, 'web', site),
  feature: (p, name) => (p.features[name] === false ? off(name) : null),
  rule: (p) => (p.flags.managedRulesOnly ? "Only your organisation's allow rules count here." : null),
  hook: (p) => (p.flags.managedHooksOnly ? 'Your organisation allows only its own hooks.' : null),
  hookTarget: (p, what) => ANSWERS.hook(p) ?? useWhy(p, 'hook', what),
  sandbox: (p) => (p.flags.sandboxRequired ? "Your organisation allows Auto mode's commands only in the sandbox." : null),
};

const off = (name: ManagedFeature): string => `Your organisation has turned off ${FEATURES[name]}.`;

/** Where the locks are, each with what it comes to */
function locksOf(p: Policy): ManagedLock[] {
  const locks: ManagedLock[] = [];
  if (p.modes) locks.push({ key: 'policy.allowedModes', text: `Permission modes: ${list(p.modes.map((m) => MODE_NAMES[m]))}` });
  if (p.flags.managedRulesOnly) locks.push({ key: 'policy.managedRulesOnly', text: "Only the organisation's allow rules count" });
  if (p.flags.managedHooksOnly) locks.push({ key: 'policy.managedHooksOnly', text: "Only the organisation's hooks run" });
  if (p.flags.sandboxRequired) locks.push({ key: 'policy.sandboxRequired', text: "Auto mode's commands run in the sandbox or not at all" });
  if (p.minimum) locks.push({ key: 'policy.minimumVersion', text: `Silo Harness ${p.minimum} or newer` });
  const { plugins, orNoRun } = p.required;
  if (plugins.length) locks.push({ key: 'plugins.required', text: `Plugins there have to be: ${plugins.map((r) => `${placeOf(r.source)}${r.name ? ` (${r.name})` : ''}${r.ref ? ` @ ${r.ref}` : ''}${r.signed ? ` ${entryText(r.signed)}` : ''}`).join(', ')}${orNoRun ? '. No run starts without them' : ''}` });
  for (const [f, on] of Object.entries(p.features)) if (!on) locks.push({ key: `policy.features.${f}`, text: `Off: ${FEATURES[f as ManagedFeature]}` });
  for (const [k, l] of Object.entries(p.use)) {
    const what = `${KINDS[k as UseKind]}s`;
    const too = k === 'plugin' && plugins.length ? (l.allow?.length ? ', and those it requires' : ' but those it requires') : '';
    const text = l.shut ? `No ${what}: "${l.shut}" cannot be read` : [l.allow ? `${l.allow.length ? `Only these ${what}: ${l.allow.map(entryText).join(', ')}` : `No ${what}`}${too}` : '', l.deny.length ? `Never these ${what}: ${l.deny.map(entryText).join(', ')}` : ''].filter(Boolean).join('. ');
    if (text) locks.push({ key: `policy.use.${k}`, text });
  }
  return locks;
}

/** How often an open app looks at the files by itself */
export const LOOK_MS = 2000;

/** The configs policy.held made, so that a session's stays the same object from step to step */
const held = new WeakMap<AppConfig, AppConfig>();
const listeners = new Set<() => void>();
/** Those that read the settings again: the others look at the config that comes of it */
const first = new Set<() => void>();
/** The reading the listeners know of */
let told: ManagedRead | null = null;

export const policy = {
  /** Null when it is allowed, or the sentence that says why not */
  why<A extends PolicyAction>(action: A, ...about: PolicyQuestions[A] extends void ? [] : [PolicyQuestions[A]]): string | null {
    const n = now();
    if (action === 'run') return n.stop ?? (n.policy?.required.orNoRun && lacks(n.policy).length ? `No run can start. ${lacks(n.policy)[0]}` : null);
    if (n.blind) return n.stop;
    const no = n.policy ? (ANSWERS[action] as (p: Policy, about: unknown) => string | null)(n.policy, about[0]) : null;
    if (no && !given.has(no)) {
      if (given.size >= GIVEN) given.delete(given.keys().next().value!);
      given.set(no, keyOf(n.policy!, action, about[0] as PolicyQuestions[A]));
    }
    return no;
  },

  /** What in the managed file is behind a sentence `why` gave, for the audit log; the sentence itself when it is of long ago */
  key: (said: string): string => given.get(said) ?? said,

  /** Whether `file` is one of the organisation's */
  owns: (file: string | undefined): boolean => file !== undefined && now().files.some((f) => f.path === file),

  /** The mode a session has instead of `mode`: itself when it is allowed, else the nearest stricter one, else the strictest there is */
  mode(mode: PermissionMode): PermissionMode {
    const modes = now().policy?.modes;
    if (!modes || modes.includes(mode)) return mode;
    return [...modes].reverse().find((m) => MODES.indexOf(m) < MODES.indexOf(mode)) ?? modes[0];
  },

  /** `cfg` in a mode that is allowed: the same object when its own is. For a session's own mode; the app's is held in managed.ts */
  held(cfg: AppConfig): AppConfig {
    const mode = policy.mode(cfg.permissionMode);
    if (mode === cfg.permissionMode) return cfg;
    const known = held.get(cfg);
    if (known?.permissionMode === mode) return known;
    const next = { ...cfg, permissionMode: mode };
    held.set(cfg, next);
    return next;
  },

  /** What a session, or a run, is told that was in `mode`, which is not allowed: why, and the mode it has now */
  dropped(mode: PermissionMode, what: 'session' | 'run' = 'session'): string | null {
    const no = policy.why('mode', mode);
    return no && `${no} This ${what} goes on in ${MODE_NAMES[policy.mode(mode)]}.`;
  },

  /** Why a copy of version `v` (this one's by itself) would start no run, or null */
  tooOld: (v = ownVersion()): string | null => {
    const p = now().policy;
    const no = p && tooOld(p, v);
    return no && `No run can start: ${no}`;
  },

  /** Why a plugin it requires is not in use here, or null */
  lacks: (r: RequiredPlugin): string | null => lacks({ ...now().policy!, required: { plugins: [r], orNoRun: false } })[0] ?? null,

  /** Where the managed settings are looked for; '' on a system that has no place for them */
  place: (): string => managedFile(),

  /** The files that hold now (none: nothing is managed); the same list while they are the same */
  files: (): readonly ManagedSource[] => now().files,

  /** The policy as it was read, for `silo doctor --policy` */
  current: (): Policy | null => now().policy,

  /** Calls `cb` when the files say something else than before: what is running may no longer be allowed. `settings`: it is what reads the settings again */
  onChange(cb: () => void, settings = false): () => void {
    const set = settings ? first : listeners;
    set.add(cb);
    return () => set.delete(cb);
  },

  /**
   * Looks at the files and tells when they say something else than the last time. An app that is open does it every two
   * seconds (LOOK_MS), and an agent before each step and each call: nobody waits for a restart.
   */
  refresh(): void {
    const { read } = now();
    const changed = told !== null && told !== read;
    told = read;
    if (changed) for (const cb of [...first, ...listeners]) cb();
  },

  /** What there is to show about it; null on a copy nobody manages */
  info(): ManagedInfo | null {
    const n = now();
    if (n.read.state === 'none') return null;
    const p = n.policy;
    const why = <K extends string>(names: readonly K[], one: (name: K) => string | null) => Object.fromEntries(names.flatMap((k) => (one(k) ? [[k, one(k)!]] : []))) as Partial<Record<K, string>>;
    return {
      path: managedFile(),
      files: n.read.state === 'ok' ? n.read.files.map((f) => f.path) : [n.read.file],
      ...(n.read.state === 'ok' ? { hash: n.read.hash } : {}),
      ...(policy.why('run') ? { stop: policy.why('run')! } : {}),
      ...(lacks(p).length ? { lacks: lacks(p) } : {}),
      locks: p ? locksOf(p) : [],
      problems: p?.problems ?? [],
      modes: why(MODES, (m) => policy.why('mode', m)),
      features: why(Object.keys(FEATURES) as ManagedFeature[], (f) => policy.why('feature', f)),
      ...(policy.why('rule') ? { rules: policy.why('rule')! } : {}),
      ...(policy.why('hook') ? { hooks: policy.why('hook')! } : {}),
      ...(policy.why('sandbox') ? { sandbox: policy.why('sandbox')! } : {}),
    };
  },
};
