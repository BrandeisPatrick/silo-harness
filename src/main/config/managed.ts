// An organisation's managed settings (managed-file.ts) as the layer puts them over yours and the project's (settings.ts):
// the same fields as settings.json has, checked the same way. One value wins; what restricts (tools, skills and agents
// turned off, sensitive sites) is added to what you have, so nothing of yours is lost and nothing of theirs can go; their
// rules join the others (permissions.managed). What they do not allow at all is policy.ts's.

import type { AppConfig, FileRules, ManagedRules } from '../../shared/types';
import type { ManagedProblem } from '../../shared/settings-info';
import type { ManagedSource } from './managed-file';
import { policy } from './policy';
import { analyse, getPath, setPath } from './settings-file';

/** Lists that only restrict: theirs are added to yours */
const ADDED = new Set(['skillsOff', 'agentsOff', 'tools.off', 'browser.sensitive']);
/** Where a session starts, which is a choice of yours after that (policy.allowedModes says which there are) */
const STARTS = 'permissionMode';

const FEATURE_TOOLS = [['browser', 'browser_*'], ['schedules', 'schedule_*']] as const;

export interface Managed {
  /** What it was read from: the same list while the files are the same */
  from: readonly ManagedSource[];
  /** Field path → its value */
  values: Map<string, unknown>;
  /** Field path → what is added to yours */
  lists: Map<string, string[]>;
  rules?: NonNullable<FileRules['managed']>;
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
    if (a.workingDirectory) out.workingDirectory = a.workingDirectory;
    if (a.managedRules) rules.push(a.managedRules);
    for (const { path: p, value } of a.values) {
      if (ADDED.has(p)) out.lists.set(p, [...new Set([...(out.lists.get(p) ?? []), ...(value as string[])])]);
      else out.values.set(p, value);
    }
  }
  const only = policy.current()?.flags.managedRulesOnly === true;
  if (rules.length || only) out.rules = { files: rules, ...(only ? { only } : {}) };
  // The model is not offered the tools of what is turned off
  for (const [feature, tools] of FEATURE_TOOLS) if (policy.current()?.features[feature] === false) out.lists.set('tools.off', [...new Set([...(out.lists.get('tools.off') ?? []), tools])]);
  // What else lets things run without a question, when only theirs count: sites, and the check's rules in words
  if (only) for (const p of ['browser.alwaysAllowed', 'browser.exempt', 'autoMode.allow']) if (!out.values.has(p)) out.values.set(p, []);
  // Their proxy is for every host they do not except themselves: a list of yours, or the shell's, would lead round it
  if (out.values.has('network.proxy') && !out.values.has('network.noProxy')) out.values.set('network.noProxy', []);
  // A command of Auto mode runs in the sandbox or not at all: so it is on, whatever anybody set
  if (policy.current()?.flags.sandboxRequired) out.values.set('sandbox.enabled', true);
  return out;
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
  return out.permissions?.managed ? { ...out, permissions: withRules(out.permissions, undefined) } : out;
}

function withRules(p: FileRules | undefined, managed: FileRules['managed']): FileRules | undefined {
  const { managed: _was, ...rest } = p ?? {};
  if (managed) return { ...rest, managed };
  return Object.keys(rest).length ? rest : undefined;
}
