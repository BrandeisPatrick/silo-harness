import type { AgentEvent, AppConfig, MessageOrigin } from '../../shared/types';
import type { HookEvent } from '../../shared/hooks';
import type { WorktreeSetupService } from '../app';
import type { FireContext, HookEngine, HookOutcome } from '../hooks';
import { errorMessage } from '../providers';
import { agentEnv, envOf, projectFolder } from '../platform';
import { HOOK_NOTE_PREFIX, type Session, type SessionStore } from '../sessions';
import { plainReason } from './approval-keys';
import type { AgentOptions } from './agent';
import { SUB_SESSION } from './decision-hooks';

/** How many times Stop hooks may send one run back to work (a hook that keeps blocking is stopped here) */
const MAX_STOP_CONTINUES = 8;
/** What the hooks of a call a Stop cut get in all: they still hear of it, and the run waits no longer than this */
const AFTER_STOP_MS = 2000;

/** For a hook about something that has happened: a Stop ends one that runs, and one that starts after it gets a moment. */
export const untilStop = (signal: AbortSignal | undefined): Pick<FireContext, 'signal' | 'budgetMs'> => (signal?.aborted ? { budgetMs: AFTER_STOP_MS } : { signal });

export interface HooksHost {
  session: Session;
  sessionStarted: boolean;
  hookStop: string | null;
  readonly abortController: AbortController | null;
  readonly getConfig: () => AppConfig;
  readonly store: SessionStore;
  readonly emit: (ev: AgentEvent) => void;
  readonly opts: AgentOptions;
  cwd(): string;
  hookEngine(): HookEngine | null;
  fireHook(event: HookEvent, fields: Record<string, unknown>, opts?: Pick<FireContext, 'match' | 'tool' | 'signal' | 'budgetMs'> & { sessionId?: string; transcriptPath?: string }): Promise<HookOutcome | null>;
  addHookNote(event: HookEvent, lines: string[], what?: string): void;
}

// ---------- Hooks ----------

export function hookEngine(host: HooksHost): HookEngine | null {
  if (host.opts.hooks !== undefined) return host.opts.hooks;
  const app = host.opts.app;
  return app && typeof app.service === 'function' ? (app.service<HookEngine>('hooks') ?? null) : null;
}

const worktreeSetup = (host: HooksHost): WorktreeSetupService | undefined => (typeof host.opts.app?.service === 'function' ? host.opts.app.service<WorktreeSetupService>('worktree-setup') : undefined);

/** Whether any hook could fire for the event in this session's folder; a new worktree's setup command counts as one of its start. */
export function hasHooks(host: HooksHost, event: HookEvent): boolean {
  if (event === 'SessionStart' && worktreeSetup(host)?.waits(host.cwd())) return true;
  try {
    return !!host.hookEngine()?.has(event, host.cwd());
  } catch {
    return false;
  }
}

/** A session that does a step of a flow says so in every hook's input: a check can be for one step alone */
const ofFlow = ({ flow, agent }: Session): Record<string, unknown> => (flow ? { ...(flow.name ? { flow: flow.name } : {}), step: flow.step, ...(flow.round ? { round: flow.round } : {}), ...(agent ? { agent_type: agent.name } : {}) } : {});

/**
 * Runs the hooks of one event for this session, when there are any. Their messages and non-blocking errors become
 * quiet notices; a handler's statusMessage shows in the status line while it runs.
 */
export async function fireHook(host: HooksHost, event: HookEvent, fields: Record<string, unknown>, opts: Pick<FireContext, 'match' | 'tool' | 'signal' | 'budgetMs'> & { sessionId?: string; transcriptPath?: string } = {}): Promise<HookOutcome | null> {
  const engine = host.hookEngine();
  const cwd = host.cwd();
  if (!engine) return null;
  try {
    if (!engine.has(event, cwd)) return null;
    const { sessionId, transcriptPath, ...rest } = opts;
    const out = await engine.fire(event, {
      sessionId: sessionId ?? host.session.id,
      cwd,
      projectDir: projectFolder(cwd),
      env: { ...envOf(host.getConfig()), ...agentEnv(host.session.id) },
      transcriptPath: transcriptPath ?? host.store.file(host.session.id),
      permissionMode: host.getConfig().permissionMode,
      sub: !!host.session.parentId,
      fields: { ...ofFlow(host.session), ...fields },
      ...rest,
      status: (text) => host.emit({ type: 'hook_status', text }),
    });
    for (const n of out.notices) host.emit({ type: 'error', kind: 'notice', message: n });
    if (out.stop) host.hookStop = out.stop.reason || `A ${event} hook stopped the run.`;
    return out;
  } catch (err) {
    console.warn(`[hooks] ${event} failed:`, errorMessage(err));
    return null;
  }
}

export function windowFocused(host: HooksHost): boolean {
  try {
    const w = host.opts.app?.window();
    return !!w && w.isFocused();
  } catch {
    return false;
  }
}

/**
 * Stop at the end of a run (SubagentStop for a sub-session, with the parent's session as the hook's own). Returns
 * the reason to keep working when a hook blocked the stop, else null. Exit code 2 sends the run back once; after
 * that (stop_hook_active true) only a JSON decision "block" does, and never more than MAX_STOP_CONTINUES times.
 */
export async function stopHooks(host: HooksHost, last: string, continues: number): Promise<string | null> {
  const active = continues > 0;
  const signal = host.abortController?.signal;
  const parent = host.session.parentId;
  // (a matcher written before agents had names here goes on matching all of them)
  const agent = host.session.agent?.name ?? SUB_SESSION;
  const fields: Record<string, unknown> = { stop_hook_active: active, last_assistant_message: last };
  const out = parent
    ? await host.fireHook('SubagentStop', { ...fields, agent_id: host.session.id, agent_type: agent, agent_transcript_path: host.store.file(host.session.id) }, { match: [...new Set([agent, SUB_SESSION])], sessionId: parent, transcriptPath: host.store.file(parent), signal })
    : await host.fireHook('Stop', fields, { signal });
  if (!out?.block) return null;
  const event = parent ? 'SubagentStop' : 'Stop';
  if (continues >= MAX_STOP_CONTINUES) {
    host.emit({ type: 'error', kind: 'notice', message: `A ${event} hook kept blocking, so the run ended after ${MAX_STOP_CONTINUES} more rounds.` });
    return null;
  }
  if (active && !out.jsonBlock) return null;
  host.emit({ type: 'error', kind: 'notice', message: `A ${event} hook sent the model back to work: ${plainReason(out.block)}` });
  return out.block;
}

/**
 * TaskCompleted: the session hands over what it was given to do (a step of a flow), before that counts. `block`: what a
 * hook found wrong with it, for the model to put right; `broke`: a hook with failClosed did not work, which the model
 * cannot put right; `stop`: a hook ended the work.
 */
export async function completedHooks(host: HooksHost, fields: Record<string, unknown>, signal?: AbortSignal): Promise<{ block?: string; broke?: boolean; stop?: string }> {
  const out = await host.fireHook('TaskCompleted', fields, { signal });
  if (out?.stop) return { stop: host.hookStop ?? '' };
  if (!out?.block) return {};
  host.emit({ type: 'error', kind: 'notice', message: `A TaskCompleted hook did not let it pass: ${plainReason(out.block)}` });
  return { block: plainReason(out.block), ...(out.broke ? { broke: true } : {}) };
}

/** A Notification hook, not waited for: permission_prompt when an approval card waits, idle_prompt when a run ends unseen (never in a run nobody watches). */
export function notifyHook(host: HooksHost, type: 'permission_prompt' | 'idle_prompt', message: string): void {
  if (host.opts.unattended) return;
  void host.fireHook('Notification', { message, notification_type: type, title: 'Silo Harness' }, { match: [type] });
}

/** A hook's context for the model: a user-role note the transcript does not show. */
export function addHookNote(host: HooksHost, event: HookEvent, lines: string[], what = 'context'): void {
  const text = lines.map((l) => l.trim()).filter(Boolean).join('\n\n');
  if (text) host.store.append(host.session, { role: 'user', content: `${HOOK_NOTE_PREFIX}${what}: ${event}]\n${text}` });
}

/**
 * SessionStart, once per session in this app session: startup for a new session, resume for one that has messages. Cut by a
 * Stop, it starts over with the next message.
 */
export async function startSessionHooks(host: HooksHost): Promise<void> {
  if (host.sessionStarted) return;
  host.sessionStarted = true;
  const signal = host.abortController?.signal;
  const source = host.session.messages.length ? 'resume' : 'startup';
  // First, so that the hooks find what it installs
  const setup = worktreeSetup(host);
  if (setup?.waits(host.cwd())) {
    const done = await setup.run(host.cwd(), { signal, session: host.session.id, status: (text) => host.emit({ type: 'hook_status', text }) });
    host.addHookNote('SessionStart', [done.note]);
    if (done.problem) host.emit({ type: 'error', kind: 'notice', message: done.problem });
    host.emit({ type: 'hook_status', text: '' });
  }
  const out = signal?.aborted ? null : await host.fireHook('SessionStart', { source }, { match: [source], signal });
  if (signal?.aborted) return void (host.sessionStarted = false);
  if (out?.context.length) host.addHookNote('SessionStart', out.context);
  if (out?.block) host.emit({ type: 'error', kind: 'notice', message: out.block });
}

/** SessionEnd: the session was closed or the app quits. Only for a session whose SessionStart fired. */
export async function endSession(host: HooksHost, reason: 'deleted' | 'quit'): Promise<void> {
  if (!host.sessionStarted) return;
  host.sessionStarted = false;
  await host.fireHook('SessionEnd', { reason: 'other', silo_reason: reason }, { match: ['other', reason] });
}

/**
 * UserPromptSubmit for a message about to enter the conversation. Returns false when a hook blocked it (the message is
 * dropped and the reason shown) or the run was stopped meanwhile; its context follows the message as a note. The hook sees where the message came from
 * (silo_origin) and, for one from another session, which session sent it (silo_from_session).
 */
export async function promptHooks(host: HooksHost, text: string, origin: MessageOrigin, from?: string): Promise<{ ok: boolean; context: string[] }> {
  const fields: Record<string, unknown> = { prompt: text, silo_origin: origin };
  if (origin === 'session') fields.silo_from_session = { id: from ?? null, title: (from && host.store.get(from)?.title) || null };
  const signal = host.abortController?.signal;
  const out = await host.fireHook('UserPromptSubmit', fields, { signal });
  if (signal?.aborted) return { ok: false, context: [] };
  if (!out) return { ok: true, context: [] };
  if (out.block) {
    host.emit({ type: 'error', kind: 'notice', message: `A UserPromptSubmit hook blocked this message: ${plainReason(out.block)}` });
    return { ok: false, context: [] };
  }
  return { ok: true, context: out.context };
}
