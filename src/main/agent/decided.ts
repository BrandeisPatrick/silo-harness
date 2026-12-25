// What let a tool call run, or kept it from running: noted where it is settled (approvals.ts, tool-run.ts) and told with the
// call's end, for the audit log. A call may be asked about more than once (a page and then its site): the first no stands,
// else the yes that weighs most, so a person's answer is not hidden by the rule that let the rest run.

import type { DecidedBy, ToolDecision } from '../../shared/records';
import type { StoredRules } from '../../shared/types';
import { storedLists } from '../permissions';

const WEIGHT: DecidedBy[] = ['mode', 'sandbox', 'rule', 'earlier answer', 'hook', 'check', 'person'];

export class Decisions {
  private readonly calls = new Map<string, ToolDecision>();

  note(callId: string | undefined, d: ToolDecision): void {
    if (!callId) return;
    const was = this.calls.get(callId);
    if (was && (!was.ok || (d.ok && WEIGHT.indexOf(d.by) <= WEIGHT.indexOf(was.by)))) return;
    this.calls.set(callId, d);
  }

  /** The call ends: what was noted; the mode's when nothing was, since then nothing had to be asked */
  take(callId: string): ToolDecision {
    const d = this.calls.get(callId);
    this.calls.delete(callId);
    return d ?? { ok: true, by: 'mode' };
  }
}

/** More rules than anybody saves: past them the line says only that saved rules did it */
const MOST = 200;

/**
 * The saved allow rules a call ran by: the fewest without which it would have asked; null when it runs without any (the
 * mode lets it). `runs` decides the call again with only the rules given.
 */
export function rulesBehind(saved: StoredRules | undefined, global: string[] | undefined, runs: (project: StoredRules, global: string[]) => boolean): string | null {
  const own = storedLists(saved);
  const all = [...own.allow.map((text) => ({ text, in: 'allow' as const })), ...own.reasons.map((text) => ({ text, in: 'reasons' as const })), ...(global ?? []).map((text) => ({ text, in: 'global' as const }))];
  type Item = (typeof all)[number];
  const of = (items: Item[], where: Item['in']) => items.filter((i) => i.in === where).map((i) => i.text);
  const enough = (items: Item[]) => runs({ allow: of(items, 'allow'), reasons: of(items, 'reasons') }, of(items, 'global'));
  const say = (items: Item[]) => items.map((i) => (i.in === 'reasons' ? `always allowed: ${i.text}` : i.text)).join(', ');
  if (enough([])) return null;
  if (all.length > MOST) return 'saved rules';
  const one = all.find((i) => enough([i]));
  if (one) return say([one]);
  // A line of several commands may need a rule for each
  let need = all;
  if (!enough(need)) return 'saved rules';
  for (const i of all) {
    const less = need.filter((x) => x !== i);
    if (enough(less)) need = less;
  }
  return say(need);
}
