// Writing a hook into a settings.json and taking one out, for Settings → Hooks. The change is made to the file as it
// is: what this app does not know in it (another tool's handler types, a comment of a newer version) stays.

import type { NewHook } from '../../shared/hooks';
import { isRecord } from '../platform';
import { handlerLabel, type HookHandler, hookName, isHookEvent, MATCHER_EVENTS, validateHooks } from './config';

type Change = (data: Record<string, unknown>) => void;

/** The change that adds a hook; throws, in words for the form, when it cannot be one, or `refuses` says why it would not run */
export function withHook(hook: NewHook, refuses?: (h: HookHandler) => string | null): Change {
  const { event } = hook;
  if (!isHookEvent(event)) throw new Error('Choose when it runs.');
  const run = String(hook.run ?? '').trim();
  if (!run) throw new Error('Write the command it runs, or a web address.');
  const matcher = MATCHER_EVENTS.has(event) ? String(hook.matcher ?? '').trim() : '';
  const handler = /^https?:\/\//i.test(run) ? { type: 'http', url: run } : { type: 'command', command: run };
  const group = { ...(matcher ? { matcher } : {}), hooks: [handler] };
  const { groups: made, problems } = validateHooks({ [event]: [group] });
  const problem = problems[0];
  if (problem) throw new Error(problem.key.endsWith('.matcher') ? `Which ones: ${problem.message}.` : `${problem.message}.`);
  const no = made[0] && refuses?.(made[0].handlers[0]);
  if (no) throw new Error(no);
  const name = hookName(event, matcher, run);
  return (data) => {
    if (data.hooks !== undefined && !isRecord(data.hooks)) throw new Error('"hooks" in this settings.json is not an object. Fix it first; nothing was changed.');
    const hooks = (data.hooks ??= {}) as Record<string, unknown>;
    if (hooks[event] !== undefined && !Array.isArray(hooks[event])) throw new Error(`"hooks.${event}" in this settings.json is not a list. Fix it first; nothing was changed.`);
    const groups = (hooks[event] ??= []) as unknown[];
    if (groups.some((g) => namesIn(event, g).includes(name))) throw new Error('This hook is there already.');
    const same = groups.find((g): g is { hooks: unknown[] } => isRecord(g) && Array.isArray(g.hooks) && (g.matcher ?? '') === matcher);
    if (same) same.hooks.push(handler);
    else groups.push(group);
  };
}

/** The names of a group's handlers, '' for one this app does not run */
function namesIn(event: string, group: unknown): string[] {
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
