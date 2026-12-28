// Writing a hook into a settings.json, changing one and taking one out, for Settings → Hooks. The change is made to the file as it
// is: what this app does not know in it (another tool's handler types, a comment of a newer version) stays.

import type { HookRef, NewHook } from '../../shared/hooks';
import { isRecord } from '../platform';
import { handlerLabel, type HookHandler, hookName, isHookEvent, MATCHER_EVENTS, TOOL_EVENTS, validateHooks } from './config';

export type Change = (data: Record<string, unknown>) => void;
type Refuses = (h: HookHandler) => string | null;

/** What the form holds, as the file has it */
function read(hook: NewHook) {
  const { event } = hook;
  if (!isHookEvent(event)) throw new Error('Choose when it runs.');
  const run = String(hook.run ?? '').trim();
  if (!run) throw new Error('Write the command it runs, or a web address.');
  const matcher = MATCHER_EVENTS.has(event) ? String(hook.matcher ?? '').trim() : '';
  const handler = /^https?:\/\//i.test(run) ? { type: 'http', url: run } : { type: 'command', command: run };
  return { event, run, matcher, handler, name: hookName(event, matcher, run) };
}

/** Throws, in words for the form, when this cannot be a hook, or `refuses` says why it would not run */
function check(event: string, group: Record<string, unknown>, refuses?: Refuses): void {
  const { groups, problems } = validateHooks({ [event]: [group] });
  const problem = problems[0];
  if (problem) throw new Error(problem.key.endsWith('.matcher') ? `Which ones: ${problem.message}.` : `${problem.message}.`);
  const no = groups[0] && refuses?.(groups[0].handlers[0]);
  if (no) throw new Error(no);
}

/** The groups of an event, to add to; throws when the file has something else there */
export function groupsOf(data: Record<string, unknown>, event: string, name: string | null): () => unknown[] {
  if (data.hooks !== undefined && !isRecord(data.hooks)) throw new Error('"hooks" in this settings.json is not an object. Fix it first; nothing was changed.');
  const list = data.hooks?.[event];
  if (list !== undefined && !Array.isArray(list)) throw new Error(`"hooks.${event}" in this settings.json is not a list. Fix it first; nothing was changed.`);
  if (name !== null && list?.some((g) => namesIn(event, g).includes(name))) throw new Error('This hook is there already.');
  return () => ((data.hooks ??= {}) as Record<string, unknown[]>)[event] ??= [];
}

export const matcherOf = (event: string, g: Record<string, unknown>): string => (isHookEvent(event) && MATCHER_EVENTS.has(event) && typeof g.matcher === 'string' ? g.matcher.trim() : '');

export function addTo(groups: unknown[], event: string, matcher: string, group: { hooks: unknown[] }): void {
  const same = groups.find((g): g is { hooks: unknown[] } => isRecord(g) && Array.isArray(g.hooks) && matcherOf(event, g) === matcher);
  if (same) same.hooks.push(...group.hooks);
  else groups.push(group);
}

/** The change that adds a hook; throws, in words for the form, when it cannot be one, or `refuses` says why it would not run */
export function withHook(hook: NewHook, refuses?: Refuses): Change {
  const { event, matcher, handler, name } = read(hook);
  const group = { ...(matcher ? { matcher } : {}), hooks: [handler] };
  check(event, group, refuses);
  return (data) => addTo(groupsOf(data, event, name)(), event, matcher, group);
}

/** What belongs to a command alone, and to an address alone */
const OWN: Record<string, string[]> = { command: ['type', 'command', 'args', 'async', 'asyncRewake', 'shell'], http: ['type', 'url', 'headers', 'allowedEnvVars'] };

/** `old` with what it runs changed. Everything else about it stays (timeout, if, what this app does not know) */
function rerun(old: Record<string, unknown>, handler: { type: string }): Record<string, unknown> {
  const gone = old.type === handler.type ? ['args'] : OWN[String(old.type)] ?? [];
  const rest = Object.fromEntries(Object.entries(old).filter(([k]) => !gone.includes(k)));
  return old.type === handler.type ? { ...rest, ...handler } : { ...handler, ...rest };
}

/** The change that makes the hook `was` into `hook`, where it stands when it runs at the same time for the same things */
export function changedHook(was: HookRef, hook: NewHook, refuses?: Refuses): Change {
  const { event, run, matcher, handler, name } = read(hook);
  return (data) => {
    const all = isRecord(data.hooks) ? data.hooks : {};
    let at: { event: string; group: Record<string, unknown> & { hooks: unknown[] }; i: number } | null = null;
    for (const [e, list] of Object.entries(all)) {
      for (const group of Array.isArray(list) ? list : []) {
        const i = namesIn(e, group).findIndex((n, k) => n === was.name && String(group.hooks[k].if ?? '').trim() === (was.if ?? ''));
        if (i >= 0) at ??= { event: e, group, i };
      }
    }
    if (!at) throw new Error('This hook is no longer in the file.');
    const { group, i } = at;
    const old = group.hooks[i] as Record<string, unknown>;
    const same = at.event === event && matcherOf(event, group) === matcher;
    // (a command with a list of arguments shows as one line; untouched, it keeps the list)
    const ran = was.name.slice(hookName(at.event as NewHook['event'], String(group.matcher ?? ''), '').length);
    const next = ran === run ? old : rerun(old, handler);
    if (next.if !== undefined && !TOOL_EVENTS.has(event)) throw new Error('This hook has an "if" in settings.json, which only works around a tool. Take that out there first.');
    const { matcher: _old, hooks: _hooks, ...extra } = group;
    const moved = { ...(matcher ? { matcher } : {}), ...(group.hooks.length === 1 ? extra : {}), hooks: [next] };
    check(event, moved, refuses);
    const into = groupsOf(data, event, name === was.name ? null : name);
    if (same) return void (group.hooks[i] = next);
    if (group.hooks.length === 1 && at.event === event) {
      group.hooks[0] = next;
      if (matcher) group.matcher = matcher;
      else delete group.matcher;
      return;
    }
    group.hooks.splice(i, 1);
    const left = (all[at.event] as unknown[]).filter((g) => g !== group || group.hooks.length);
    if (left.length) all[at.event] = left;
    else delete all[at.event];
    addTo(into(), event, matcher, moved);
  };
}

/** What hooksOff calls the hook a form holds */
export const newName = (hook: NewHook): string => read(hook).name;

/** The names of a group's handlers, '' for one this app does not run */
export function namesIn(event: string, group: unknown): string[] {
  if (!isHookEvent(event) || !isRecord(group) || !Array.isArray(group.hooks)) return [];
  return group.hooks.map((h) => {
    const g = validateHooks({ [event]: [{ ...group, hooks: [h] }] }).groups[0];
    return g ? hookName(event, g.matcher, handlerLabel(g.handlers[0])) : '';
  });
}

/** The change that takes the hook of this name out, with a group or an event that has nothing left */
export function withoutHook(name: string): Change {
  return (data) => {
    const hooks = data.hooks;
    let found = false;
    for (const [event, list] of Object.entries(isRecord(hooks) ? hooks : {})) {
      if (!Array.isArray(list)) continue;
      const left = list.filter((g) => {
        const names = namesIn(event, g);
        if (!names.includes(name)) return true;
        found = true;
        g.hooks = g.hooks.filter((_: unknown, i: number) => names[i] !== name);
        return g.hooks.length > 0;
      });
      if (left.length) (hooks as Record<string, unknown>)[event] = left;
      else if (list.length) delete (hooks as Record<string, unknown>)[event];
    }
    if (!found) throw new Error('This hook is no longer in the file.');
    if (isRecord(hooks) && !Object.keys(hooks).length) delete data.hooks;
  };
}
