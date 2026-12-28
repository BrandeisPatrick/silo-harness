// What let a tool call run, or kept it from running: noted where it is settled (approvals.ts, tool-run.ts) and told with the
// call's end, for the audit log. A call may be asked about more than once (a page and then its site): the first no stands,
// else the yes that weighs most, so a person's answer is not hidden by the rule that let the rest run.

import type { HookSourceKind } from '../../shared/hooks';
import type { DecidedBy, ToolDecision } from '../../shared/records';
import type { FileRules, StoredRules } from '../../shared/types';
import { storedLists } from '../permissions';

const WEIGHT: DecidedBy[] = ['mode', 'sandbox', 'rule', 'organisation', 'earlier answer', 'hook', 'check', 'person'];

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

/** A hook settled it: which, and that it is the organisation's when it is */
export const byHook = (ok: boolean, h: { by?: string; from?: HookSourceKind }): ToolDecision => ({ ok, by: h.from === 'managed' ? 'organisation' : 'hook', hook: h.by });

/** More rules than anybody saves: past them the line says only that saved rules did it */
const MOST = 200;

/** A rule as a line of the log has it: one that a plugin brought with the plugin's name (`file`: "the plugin claims-kit", permissions/rules.ts) */
export const ruleNamed = (rule: string, file = ''): string => (file.startsWith('the plugin ') ? `${rule} of ${file}` : rule);

/** An allow rule, and whose list it is in: an organisation's, the project's, its programs from before there were rules, its reasons, the user's file's, or a plugin's by its name */
interface AllowRule {
  text: string;
  in: 'managed' | 'allow' | 'programs' | 'reasons' | 'global' | { plugin: string };
}

/**
 * The allow rules a call ran by, an organisation's first and a plugin's last: the fewest without which it would have asked;
 * null when it runs without any (the mode lets it). `runs` decides the call again with only the rules given.
 */
export function rulesBehind(saved: StoredRules | undefined, files: FileRules | undefined, runs: (project: StoredRules, files: FileRules) => boolean): { by: DecidedBy; rule: string } | null {
  const own = storedLists(saved);
  const theirs = files?.managed;
  const all: AllowRule[] = [
    ...(theirs?.files ?? []).flatMap((f) => f.allow).map((text) => ({ text, in: 'managed' as const })),
    ...own.allow.map((text) => ({ text, in: 'allow' as const })),
    ...(own.programs ?? []).map((text) => ({ text, in: 'programs' as const })),
    ...own.reasons.map((text) => ({ text, in: 'reasons' as const })),
    ...(files?.allow ?? []).map((text) => ({ text, in: 'global' as const })),
    ...(files?.plugins ?? []).flatMap((p) => p.allow.map((text) => ({ text, in: { plugin: p.name } }))),
  ];
  const pluginOf = (i: AllowRule): string | undefined => (typeof i.in === 'object' ? i.in.plugin : undefined);
  const of = (items: AllowRule[], where: AllowRule['in']) => items.filter((i) => i.in === where).map((i) => i.text);
  const enough = (items: AllowRule[]) => runs(
    { allow: of(items, 'allow'), programs: of(items, 'programs'), reasons: of(items, 'reasons') },
    {
      ...files,
      allow: of(items, 'global'),
      ...(files?.plugins ? { plugins: files.plugins.map((p) => ({ ...p, allow: items.filter((i) => pluginOf(i) === p.name).map((i) => i.text) })) } : {}),
      ...(theirs ? { managed: { ...theirs, files: theirs.files.map((f) => ({ ...f, allow: f.allow.filter((text) => of(items, 'managed').includes(text)) })) } } : {}),
    },
  );
  const say = (items: AllowRule[]) => ({
    by: items.every((i) => i.in === 'managed') ? ('organisation' as const) : ('rule' as const),
    rule: items.map((i) => (i.in === 'programs' ? `Bash(${i.text}:*)` : i.in === 'reasons' ? `always allowed: ${i.text}` : i.in === 'managed' ? `permissions.allow: ${i.text}` : ruleNamed(i.text, pluginOf(i) && `the plugin ${pluginOf(i)}`))).join(', '),
  });
  const many = { by: 'rule', rule: 'saved rules' } as const;
  if (enough([])) return null;
  if (all.length > MOST) return many;
  const one = all.find((i) => enough([i]));
  if (one) return say([one]);
  // A line of several commands may need a rule for each
  let need = all;
  if (!enough(need)) return many;
  for (const i of all) {
    const less = need.filter((x) => x !== i);
    if (enough(less)) need = less;
  }
  return say(need);
}
