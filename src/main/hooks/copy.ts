// The hooks of another tool's settings file, one by one, and the change that puts them into a settings.json here
// (config/claude-copy.ts). Each goes as it is written there: its matcher, its timeout and the rest.

import { isRecord } from '../platform';
import { handlerLabel, hookName, isHookEvent, validateHooks } from './config';
import { addTo, groupsOf, matcherOf, namesIn, type Change } from './edit';

/** One hook, alone in its group */
export interface FoundHook {
  event: string;
  group: { hooks: unknown[] } & Record<string, unknown>;
  name: string;
  /** "PreToolUse · Bash", and what it runs */
  when: string;
  run: string;
}

/** The hooks of a "hooks" block that can run here, and a line on each that cannot */
export function hooksIn(raw: unknown): { found: FoundHook[]; problems: string[] } {
  const found: FoundHook[] = [];
  const problems: string[] = [];
  if (!isRecord(raw)) return { found, problems };
  for (const [event, list] of Object.entries(raw)) {
    const hooks = (Array.isArray(list) ? list : []).filter(isRecord).flatMap((g) => (Array.isArray(g.hooks) ? g.hooks.map((h) => ({ ...g, hooks: [h] })) : []));
    if (!isHookEvent(event)) {
      if (hooks.length) problems.push(`${event}: Silo has no such moment`);
      continue;
    }
    for (const group of hooks) {
      const { groups, problems: bad } = validateHooks({ [event]: [group] });
      const h = groups[0]?.handlers[0];
      if (!h || bad.length) problems.push(`${event}: ${bad[0]?.message ?? 'not a hook'}`);
      else found.push({ event, group, name: hookName(event, groups[0].matcher, handlerLabel(h)), when: [event, groups[0].matcher === '*' ? '' : groups[0].matcher, h.if ?? ''].filter(Boolean).join(' · '), run: handlerLabel(h) });
    }
  }
  return { found, problems };
}

/** The names of the hooks a settings file has */
export const hookNames = (data: unknown): Set<string> =>
  new Set(isRecord(data) && isRecord(data.hooks) ? Object.entries(data.hooks).flatMap(([event, list]) => (Array.isArray(list) ? list.flatMap((g) => namesIn(event, g)) : [])) : []);

/** The change that adds them */
export const withHooks = (hooks: FoundHook[]): Change => (data) => {
  for (const { event, group } of hooks) addTo(groupsOf(data, event, null)(), event, matcherOf(event, group), structuredClone(group));
};
