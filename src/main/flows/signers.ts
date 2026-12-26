// Who may sign a step, and why the account the app runs in may not (docs/flows.md, "Who may sign"). A name is the one the
// system gives (signature.ts localUser), never what a variable says. An organisation's list goes first, whichever file
// the flow is from: a flow can make it shorter and never longer. Then what your own settings say, then the flow.

import type { FlowMaySign, FlowRun, FlowSignoff, FlowStep } from '../../shared/flows';
import type { AnsweredFrom } from '../../shared/records';
import type { App, AuditService } from '../app';
import { accountsFor, managedValue, type Signers } from '../config';
import { titleIn } from './about';
import { pluginOf } from './release';
import { MAPPED } from './signature';
import { runOf, type RunState } from './state';

/** Names that differ in their case are one account: so macOS has it, and a second one would be no other person */
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const or = (names: string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`);
const SAID: Record<FlowMaySign['by'], string> = { organisation: ', as your organisation set it', settings: ', as your settings say (flows.signers)', flow: ', as the flow says' };

export const signerOf = (s: FlowStep): string => s.person || 'you';

/** The accounts that may sign a step; null: nobody said */
export function maySign(step: FlowStep, own: Signers | undefined): FlowMaySign | null {
  const org = managedValue('flows.signers') as Signers | undefined;
  const list = accountsFor(org ?? own, signerOf(step));
  const named = step.signers;
  if (!list) return named ? { who: named, by: 'flow' } : null;
  const both = named ? list.filter((a) => named.some((n) => same(a, n))) : list;
  // (names that the organisation does not have count for nothing, but its own list still holds)
  if (org) return { who: both.length ? both : list, by: 'organisation' };
  return { who: both, by: 'settings' };
}

/** The earlier signatures of this run that this account gave, by step */
export const signedBy = (state: RunState, step: string, who: string): string[] =>
  [...state.steps.values()].filter((s) => s.step.kind === 'person' && s.step.name !== step && s.signed !== undefined && s.signedBy !== undefined && same(s.signedBy, who)).map((s) => s.step.name);

/** Why `who` may not approve this step, for them to read; '' when they may */
export function whyNotSign(state: RunState, name: string, may: FlowMaySign | null, who: string): string {
  const { step } = state.steps.get(name)!;
  if (may && !may.who.some((a) => same(a, who))) return may.who.length ? `${or(may.who)} has to sign this${SAID[may.by]}. You are ${who}.` : `Nobody may sign as ${signerOf(step)} here${SAID[may.by]}.`;
  for (const other of step.otherThan ?? []) {
    const before = state.steps.get(other);
    // (left out by its "only if": nobody signed it)
    if (before?.signed === undefined) continue;
    if (before.signedBy === undefined) return `Somebody else than who signed "${other}" has to sign this, and nobody knows who that was.`;
    if (same(before.signedBy, who)) return `You signed "${other}" as ${who}, and somebody else has to sign this one.`;
    // (whoever may turn into root, or into a name of their choosing, is still the person they were)
    if (who === 'root' || who.endsWith(MAPPED)) return `Somebody else than ${before.signedBy} has to sign this, and ${who} is nobody's own account.`;
  }
  return '';
}

const quoted = (names: string[]): string => names.map((n) => `"${n}"`).join(', ').replace(/, ("[^"]*")$/, ' and $1');
/** "The same account signed "Finance signs"." */
export const sameAccount = (steps: string[]): string => `The same account signed ${quoted(steps)}.`;

type Asked = NonNullable<RunState['ask']>;

/** Who may sign a step of this run, by the settings of its folder too */
export const mayIn = (app: App, state: RunState, step: string): FlowMaySign | null => maySign(state.steps.get(step)!.step, app.configIn(state.cwd).flows?.signers);

/** For whoever sits here: why they may not sign what waits, or that they signed before, as somebody else */
function whoSigns(app: App, state: RunState, who: string): Pick<FlowSignoff, 'mayNot' | 'twice'> {
  if (state.ask?.why !== 'sign') return {};
  const { step } = state.ask;
  const mayNot = whyNotSign(state, step, mayIn(app, state, step), who);
  if (mayNot) return { mayNot };
  const as = (name: string): string => signerOf(state.steps.get(name)!.step);
  const before = signedBy(state, step, who).filter((name) => as(name) !== as(step));
  return before.length ? { twice: sameAccount(before) } : {};
}

/** A run as `who` sees it. The one way to show one, wherever it is kept: a page without these lines offers a signature that does not count */
export function seenBy(app: App, state: RunState, who: string): FlowRun {
  const run = runOf(state);
  if (run.signoff) Object.assign(run.signoff, whoSigns(app, state, who));
  return run;
}

/**
 * Why this answer to what waits does not count, or ''. Anybody may send it back, and a case signs for everybody in its
 * copy of the project. A try to approve it is in the audit log; one to leave files out (no `approve`) is none.
 */
export function refusal(app: App, state: RunState, who: string, answer: { approve?: boolean; via?: AnsweredFrom }): string {
  if (state.ask?.why !== 'sign' || answer.approve === false || answer.via === 'case') return '';
  const why = whyNotSign(state, state.ask.step, mayIn(app, state, state.ask.step), who);
  if (why && answer.approve) noteAnswer(app, state, state.ask, 'refused', answer.via);
  return why;
}

/** For the audit log. What gave nothing, or what a check refused, is not approved by going on without it */
export function noteAnswer(app: App, state: RunState, ask: Asked, change: 'approved' | 'sent back' | 'refused', via?: AnsweredFrom): void {
  const what = ask.why === 'sign' || change !== 'approved' ? change : 'let through';
  app.service<AuditService>('audit')?.note({ event: 'flow.sign', run: state.id, folder: state.cwd, session: state.sessionId, target: `${titleIn(state)}: ${ask.step}`, plugin: pluginOf(state.flow), change: what, value: ask.hash, from: via });
}
