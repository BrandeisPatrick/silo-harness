// An organisation's managed settings (managed-file.ts) as the layer puts them over yours and the project's (settings.ts):
// the same fields as settings.json has, checked the same way. One value wins; what restricts (tools, skills and agents
// turned off, sensitive sites) is added to what you have, so nothing of yours is lost and nothing of theirs can go; their
// rules join the others (permissions.managed), and what they change of the system prompt goes over what you did
// (prompt.managed). What they do not allow at all is policy.ts's.

import path from 'node:path';
import type { AppConfig, FileRules, ManagedRules, PromptChanges } from '../../shared/types';
import type { ManagedProblem } from '../../shared/settings-info';
import type { ManagedSource } from './managed-file';
import { policy } from './policy';
import { pricesNoLower } from './prices';
import { namesFile } from '../workspace';
import { ANYTHING_ELSE, overSigners, type Signers } from './signers';
import { analyse, getPath, setPath } from './settings-file';

/** Lists that only restrict: theirs are added to yours */
const ADDED = new Set(['skillsOff', 'agentsOff', 'flowsOff', 'hooksOff', 'tools.off', 'browser.sensitive']);
/** Where a session starts, which is a choice of yours after that (policy.allowedModes says which there are) */
const STARTS = 'permissionMode';

/** How long sessions and runs are kept: their number is the most, and a shorter one in your own file holds */
const AT_MOST: readonly string[] = ['retention.sessionsDays', 'retention.runsDays', 'retention.trashDays', 'historyTrashDays'];

/**
 * What lets things run without a question beside a rule, with what it is where nobody but the organisation may say it:
 * sites, and of Auto mode's check its rules in words, what it is told of the place, and the model that answers
 */
const LOOSENS: [string, string | string[]][] = [
  ['browser.alwaysAllowed', []],
  ['browser.exempt', []],
  ['autoMode.allow', []],
  ['autoMode.environment', ''],
  ['autoMode.model', ''],
];

/** What makes the sandbox wider, with what it is where nobody but the organisation may open it */
const OPENS: [string, boolean | string[]][] = [
  ['sandbox.loopback', false],
  ['sandbox.allowWrite', []],
  ['sandbox.allowSites', []],
];

/** Who may sign as what in a flow: what several of their files say adds up */
const SIGNERS = 'flows.signers';

const FEATURE_TOOLS = [['browser', 'browser_*'], ['schedules', 'schedule_*'], ['flows', 'flow_*']] as const;

export interface Managed {
  /** What it was read from: the same list while the files are the same */
  from: readonly ManagedSource[];
  /** Field path → its value */
  values: Map<string, unknown>;
  /** Field path → what is added to yours */
  lists: Map<string, string[]>;
  rules?: NonNullable<FileRules['managed']>;
  /** Parts of the system prompt; a file is named by its whole path */
  prompt?: PromptChanges;
  /** The variables they set, as written */
  env: [string, string][];
  workingDirectory?: string;
  keys: string[];
  problems: ManagedProblem[];
}

/** Reads what the files set now. `applyEnv` gets each file's variables before the rest of it is read. */
export function readManagedSettings(applyEnv: (entries: [string, string][]) => void = () => {}): Managed {
  const from = policy.files();
  const out: Managed = { from, values: new Map(), lists: new Map(), env: [], keys: [], problems: [] };
  const rules: ManagedRules[] = [];
  for (const { path: file, data } of from) {
    const a = analyse(file, { managed: data, applyEnv, willApply: () => true });
    out.env.push(...a.env);
    out.problems.push(...a.info.invalid.map((i) => ({ file, ...i })));
    out.keys.push(...a.info.keys);
    // (a list that cannot be read would let everybody sign: nobody does until it is put right)
    if (a.info.invalid.some((i) => i.key === SIGNERS)) out.values.set(SIGNERS, overSigners(out.values.get(SIGNERS) as Signers | undefined, { [ANYTHING_ELSE]: [] }));
    if (a.workingDirectory) out.workingDirectory = a.workingDirectory;
    if (a.managedRules) rules.push(a.managedRules);
    const said = new Map(a.values.map((v) => [v.path, v.value]));
    out.prompt = withParts(out.prompt, file, { replace: said.get('prompt.replace'), off: said.get('prompt.off'), append: said.get('prompt.append') } as PromptChanges);
    for (const { path: p, value } of a.values) {
      if (p.startsWith('prompt.')) continue;
      if (p === SIGNERS) out.values.set(p, overSigners(out.values.get(p) as Signers | undefined, value as Signers));
      else if (ADDED.has(p)) out.lists.set(p, [...new Set([...(out.lists.get(p) ?? []), ...(value as string[])])]);
      else out.values.set(p, value);
    }
  }
  const only = policy.current()?.flags.managedRulesOnly === true;
  if (rules.length || only) out.rules = { files: rules, ...(only ? { only } : {}) };
  // The model is not offered the tools of what is turned off
  for (const [feature, tools] of FEATURE_TOOLS) if (policy.current()?.features[feature] === false) out.lists.set('tools.off', [...new Set([...(out.lists.get('tools.off') ?? []), tools])]);
  // What else lets things run without a question, when only theirs count
  if (only) for (const [p, none] of LOOSENS) if (!out.values.has(p)) out.values.set(p, none);
  // Their proxy is for every host they do not except themselves: a list of yours, or the shell's, would lead round it
  if (out.values.has('network.proxy') && !out.values.has('network.noProxy')) out.values.set('network.noProxy', []);
  // Their telemetry goes to their address with their headers, and with no others
  if (out.values.has('telemetry.endpoint') && !out.values.has('telemetry.headers')) out.values.set('telemetry.headers', undefined);
  // A log that is kept is not made short either: unless they say for how long, all of it stays
  if (out.values.get('audit.off') === false && !out.values.has('retention.auditDays')) out.values.set('retention.auditDays', undefined);
  // A command of Auto mode runs in the sandbox or not at all: so it is on, whatever anybody set, and open where they say
  if (policy.current()?.flags.sandboxRequired) {
    out.values.set('sandbox.enabled', true);
    for (const [p, none] of OPENS) if (!out.values.has(p)) out.values.set(p, none);
  }
  return out;
}

/** Takes out of `m` what stays yours: a shorter time than theirs in your own file (`yours`: what that sets, by path) */
export function letShorter(m: Managed, yours: ReadonlyMap<string, unknown>): Managed {
  for (const p of AT_MOST) {
    const [most, own] = [m.values.get(p), yours.get(p)];
    if (typeof most === 'number' && typeof own === 'number' && own < most) m.values.delete(p);
  }
  return m;
}

let last: Managed | null = null;
/** What they set one setting to, or undefined */
export function managedValue(key: string): unknown {
  if (last?.from !== policy.files()) last = readManagedSettings();
  return last.values.get(key);
}

/** The most days they allow for one of these settings, or undefined (`silo config set`) */
export function mostDays(key: string): number | undefined {
  const most = AT_MOST.includes(key) ? managedValue(key) : undefined;
  return typeof most === 'number' ? most : undefined;
}

/** The tools they take from the agent, each with where their file says so (the audit log) */
export function toolsTaken(): { key: string; tool: string }[] {
  const features = policy.current()?.features;
  const off = FEATURE_TOOLS.filter(([f]) => features?.[f] === false).map(([f, tool]) => ({ key: `policy.features.${f}`, tool: tool as string }));
  const listed = (readManagedSettings().lists.get('tools.off') ?? []).filter((t) => !off.some((o) => o.tool === t));
  return [...off, ...listed.map((tool) => ({ key: `tools.off: ${tool}`, tool }))];
}

/** What one file changes of the prompt over what an earlier one did, part by part; texts for the end add up */
function withParts(was: PromptChanges | undefined, file: string, { replace, off, append }: PromptChanges): PromptChanges | undefined {
  if (!replace && !off && !append) return was;
  const here = (v: string): string => (namesFile(v) && v.trim().startsWith('.') ? path.resolve(path.dirname(file), v.trim()) : v);
  const parts = Object.fromEntries(Object.entries({ ...was?.replace, ...Object.fromEntries(Object.entries(replace ?? {}).map(([id, v]) => [id, here(v)])) }).filter(([id]) => !off?.includes(id)));
  const gone = [...new Set([...(was?.off ?? []).filter((id) => !Object.hasOwn(replace ?? {}, id)), ...(off ?? [])])];
  const end = [was?.append, append].filter(Boolean).join('\n\n');
  return { ...(Object.keys(parts).length ? { replace: parts } : {}), ...(gone.length ? { off: gone } : {}), ...(end ? { append: end } : {}) };
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * `cfg` with what the organisation sets in it, and a mode it allows; `cfg` itself when all of it is there. `start`: also
 * the mode a session starts in, which later is yours to change.
 */
export function withManaged(cfg: AppConfig, m: Managed, start = false): AppConfig {
  let out = cfg;
  for (const [p, value] of m.values) if ((start || p !== STARTS) && !same(getPath(out, p), value)) out = setPath(out, p, value);
  for (const [p, items] of m.lists) {
    const has = strings(getPath(out, p));
    const missing = items.filter((i) => !has.includes(i));
    if (missing.length) out = setPath(out, p, [...has, ...missing]);
  }
  // (their limit in dollars is as good as the prices it is counted with)
  if (m.values.has('limits.usd') && !m.values.has('prices')) {
    const prices = pricesNoLower(out.prices);
    if (!same(prices, out.prices)) out = { ...out, prices };
  }
  if (!same(out.prompt?.managed, m.prompt)) out = { ...out, prompt: withPrompt(out.prompt, m.prompt) };
  if (out.permissions?.managed !== m.rules) out = { ...out, permissions: withRules(out.permissions, m.rules) };
  const mode = policy.mode(out.permissionMode);
  return mode === out.permissionMode ? out : { ...out, permissionMode: mode };
}

/** `cfg` without what was added to its lists and rules, as config.json may hold it. `own`: what it held of a list before. */
export function withoutManaged(cfg: AppConfig, m: Managed | null, own: (path: string) => unknown): AppConfig {
  let out = cfg;
  for (const [p, items] of m?.lists ?? []) {
    const mine = strings(own(p));
    const has = getPath(out, p);
    if (Array.isArray(has) && has.some((i) => items.includes(i) && !mine.includes(i))) out = setPath(out, p, has.filter((i) => !items.includes(i) || mine.includes(i)));
  }
  if (out.prompt?.managed) out = { ...out, prompt: withPrompt(out.prompt, undefined) };
  return out.permissions?.managed ? { ...out, permissions: withRules(out.permissions, undefined) } : out;
}

function withPrompt(p: AppConfig['prompt'], managed: PromptChanges | undefined): AppConfig['prompt'] {
  const { managed: _was, ...rest } = p ?? {};
  if (managed) return { ...rest, managed };
  return Object.keys(rest).length ? rest : undefined;
}

function withRules(p: FileRules | undefined, managed: FileRules['managed']): FileRules | undefined {
  const { managed: _was, ...rest } = p ?? {};
  if (managed) return { ...rest, managed };
  return Object.keys(rest).length ? rest : undefined;
}
