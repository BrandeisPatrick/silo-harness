// What an "Always allow" answer saves (withRule), and what Undo under its call takes back (savedBetween): exactly that. A
// rule that was there before, or that came after, stays.
import type { AppConfig, StoredRules } from '../../shared/types';
import { cardRules, normalizeStoredRules } from '../permissions';
import type { ApprovalOutcome } from './approvals';

const LISTS = ['allow', 'programs', 'mcp', 'reasons'] as const;

const added = (was: readonly string[] | undefined, now: readonly string[] | undefined): string[] => (now ?? []).filter((x) => !was?.includes(x));
const without = (list: readonly string[] | undefined, gone: readonly string[]): string[] => (list ?? []).filter((x) => !gone.includes(x));

/** The config with the rule an answer saves */
export function withRule(c: AppConfig, rule: NonNullable<ApprovalOutcome['rule']>, project: string): AppConfig {
  const add = (list: string[] | undefined, values: string[]) => [...new Set([...(list ?? []), ...values])];
  // "Always allow example.com": saved on this Mac for every project (Settings → Browser lists it), not in allowRules
  if (rule.kind === 'site') return { ...c, browser: { ...c.browser, alwaysAllowed: add(c.browser?.alwaysAllowed, rule.values) } };
  if (rule.kind === 'skill') return { ...c, skillTools: { ...c.skillTools, [rule.skill!]: add(c.skillTools?.[rule.skill!], rule.values) } };
  // Saved as rule strings: "Always allow mkdir" is Bash(mkdir:*), edits Edit, a server mcp__server; what was offered of a
  // program (npm test) with the programs (permissions/rules.ts cardRules)
  const r: StoredRules = normalizeStoredRules(c.allowRules?.[project]) ?? {};
  if (rule.kind === 'reason') r.reasons = add(r.reasons, rule.values);
  else {
    const saved = cardRules(rule.kind, rule.values);
    if (saved.allow.length) r.allow = add(r.allow, saved.allow);
    if (saved.programs.length) r.programs = add(r.programs, saved.programs);
    if (saved.mcp.length) r.mcp = add(r.mcp, saved.mcp);
  }
  return { ...c, allowRules: { ...(c.allowRules ?? {}), [project]: r } };
}

/** The change that takes back what `now` allows more than `was` (project rules, websites, a skill's tools), or null */
export function savedBetween(was: AppConfig, now: AppConfig, project: string): ((c: AppConfig) => AppConfig) | null {
  const before = normalizeStoredRules(was.allowRules?.[project]);
  const after = normalizeStoredRules(now.allowRules?.[project]);
  const rules = LISTS.map((k) => [k, added(before?.[k], after?.[k])] as const).filter(([, l]) => l.length);
  const sites = added(was.browser?.alwaysAllowed, now.browser?.alwaysAllowed);
  const skills = Object.entries(now.skillTools ?? {}).map(([k, l]) => [k, added(was.skillTools?.[k], l)] as const).filter(([, l]) => l.length);
  if (!rules.length && !sites.length && !skills.length) return null;
  return (c) => {
    const out = { ...c };
    if (rules.length) {
      const left: StoredRules = { ...normalizeStoredRules(c.allowRules?.[project]) };
      for (const [k, gone] of rules) left[k] = without(left[k], gone);
      const kept = normalizeStoredRules(left);
      out.allowRules = { ...c.allowRules };
      if (kept) out.allowRules[project] = kept;
      else delete out.allowRules[project];
    }
    if (sites.length) out.browser = { ...c.browser, alwaysAllowed: without(c.browser?.alwaysAllowed, sites) };
    if (skills.length) {
      out.skillTools = { ...c.skillTools };
      for (const [k, gone] of skills) out.skillTools[k] = without(out.skillTools[k], gone);
    }
    return out;
  };
}
