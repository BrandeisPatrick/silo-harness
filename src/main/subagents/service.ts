// Sub-sessions: starting one (the limits, in the parent's folder or in a worktree) and merging one back. Everything goes
// through the App: sub-sessions are ordinary sessions of the runtime (origin 'spawn', parentId set), so the sidebar, the
// transcript and the queue treat them like any other. Who is who is the directory's (directory.ts), what sessions say
// to each other and what a sub-session reports is the messages' (messages.ts); this class holds both.

import type { AgentEvent, AppConfig, SessionMeta, SubagentLimits } from '../../shared/types';
import { SUB_SESSION, subagentHooks } from '../agent';
import { dropUntouched, makeWorktree, type App } from '../app';
import { subagentLimits } from '../config';
import { clip, ownMessages, toMeta, type Msg, type Session } from '../sessions';
import { writeMergeReport } from './summary';
import { callSource, chargeSession, type Usage } from '../providers';
import { type NewWorktree, whyNoWorktree } from '../workspace';
import type { SpawnInput } from './agents';
import { workerMode } from './mode';
import { SessionDirectory, SubagentError } from './directory';
import { reportText, SessionMessages, type MessageOutcome } from './messages';

export { SubagentError } from './directory';
export { messageHead, NOTE_CAP, NOTE_REPLY_CHARS, pauseNotice, PEER_CAP } from './messages';

const many = (n: number): string => `${n} sub-session${n === 1 ? '' : 's'}`;

/** What session_spawn's description says of the limits */
export function limitsText({ maxDepth, maxRunning, maxChildren }: SubagentLimits): string {
  const depth = maxDepth === 1 ? 'a sub-session cannot start more' : maxDepth === 2 ? 'a sub-session of a sub-session cannot start more' : `one that is ${maxDepth} levels deep cannot start more`;
  return `Limits: at most ${maxRunning} running and ${maxChildren} in all per session; ${depth}.`;
}

/** What a merge adds to the target session: where it came from, then the summary */
export function mergedText(title: string, report: string): string {
  return `[Merged from "${title}"]\n\n${report}`;
}

export interface MergeOutcome {
  ok: boolean;
  error?: string;
  /** The text added to the target (or, through the tool, returned to the model) */
  text?: string;
  title?: string;
}

export interface SubagentsOptions {
  /** The merge report; default: the model set for reports, else that of the session it goes `into` (summary.ts). Tests and the live rig use the real one. */
  summarize?: (title: string, kind: 'sub-session' | 'fork', messages: Msg[], onUsage: ((u: Usage, on?: AppConfig) => void) | undefined, into: string, signal?: AbortSignal) => Promise<string>;
}

export class Subagents {
  readonly directory: SessionDirectory;
  readonly messages: SessionMessages;
  /** Sources being merged right now (the summary takes a while; a second merge of the same one is refused) */
  private readonly merging = new Set<string>();
  private readonly summarize: NonNullable<SubagentsOptions['summarize']>;

  constructor(
    private readonly app: App,
    opts: SubagentsOptions = {},
  ) {
    this.summarize = opts.summarize ?? ((title, kind, messages, onUsage, into, signal) => writeMergeReport(app.configFor(into), title, kind, messages, onUsage, signal));
    this.directory = new SessionDirectory(app);
    this.messages = new SessionMessages(app, this.directory);
  }

  /** The limits in the user's settings now */
  limits(): SubagentLimits {
    return subagentLimits(this.app.config());
  }

  /** The session is nested as deep as sub-sessions may be: it starts none. Depth counts the parent links above it. */
  atDepth(id: string): boolean {
    return this.directory.depth(id) >= this.limits().maxDepth;
  }

  // ---------- The directory and the messages, for a caller that has only the service ----------

  children(id: string): Session[] {
    return this.directory.children(id);
  }

  find(...args: Parameters<SessionDirectory['find']>): ReturnType<SessionDirectory['find']> {
    return this.directory.find(...args);
  }

  namesakes(id: string): Session[] {
    return this.directory.namesakes(id);
  }

  unattended(id: string): boolean {
    return this.directory.unattended(id);
  }

  message(...args: Parameters<SessionMessages['message']>): MessageOutcome {
    return this.messages.message(...args);
  }

  heldFor(id: string): number {
    return this.messages.heldFor(id);
  }

  exchangeCount(a: string, b: string): number {
    return this.messages.exchangeCount(a, b);
  }

  onEvent(sessionId: string, ev: AgentEvent): void {
    this.messages.onEvent(sessionId, ev);
  }

  noteText(...args: Parameters<typeof reportText>): string {
    return reportText(...args);
  }

  // ---------- Spawn ----------

  /** Throws a SubagentError when `parentId` may not start another sub-session now; else how many it may */
  checkSpawn(parentId: string): number {
    const parent = this.directory.session(parentId);
    const { maxDepth, maxRunning, maxChildren, maxTotal } = this.limits();
    if (this.atDepth(parent.id)) throw new SubagentError(`This session is itself a sub-session, nested as deep as allowed (${maxDepth}); it cannot start sub-sessions of its own. Do the work here, or report back and let the parent start one.`);
    const kids = this.directory.children(parent.id);
    if (kids.length >= maxChildren) throw new SubagentError(`This session has already started ${many(maxChildren)}, the limit. Reuse one with session_send, or do the work here.`);
    const running = kids.filter((k) => this.app.runtime.isRunning(k.id)).length;
    if (running >= maxRunning) throw new SubagentError(`${many(maxRunning)} of this session ${maxRunning === 1 ? 'is' : 'are'} running, the limit. Wait for one to report, then start the next.`);
    const all = this.app.runtime.running().length;
    if (all >= maxTotal) throw new SubagentError(`${maxTotal === 1 ? 'A session is' : `${maxTotal} sessions are`} running in the app, the limit. Wait for one to finish, then start the sub-session.`);
    return Math.min(maxChildren - kids.length, maxRunning - running, maxTotal - all);
  }

  /** A start's title and brief as they are used, or a refusal */
  private brief(input: SpawnInput): { title: string; prompt: string } {
    const title = clip(String(input?.title ?? '').replace(/\s+/g, ' ').trim(), 80).trim();
    const prompt = String(input?.prompt ?? '').trim();
    if (!title) throw new SubagentError('A sub-session needs a title.');
    if (!prompt) throw new SubagentError('A sub-session needs a prompt: its whole brief.');
    return { title, prompt };
  }

  /**
   * Starts a sub-session, when the limits and the SubagentStart hooks let it: in the parent's folder, or in a git worktree
   * of its own (`made`). Every start by the model, a command, the window or a mod comes through here. `signal`: a Stop.
   */
  async start(parentId: string, input: SpawnInput, opts: { worktree?: boolean; signal?: AbortSignal } = {}): Promise<{ meta: SessionMeta; made: NewWorktree | null }> {
    const { title, prompt } = this.brief(input);
    this.checkSpawn(parentId);
    const parent = this.directory.session(parentId);
    const mode = input.mode ?? workerMode(this.app, parent.id).mode;
    const { block, context } = await subagentHooks(this.app.runtime.agentFor(parent.id), { type: input.as?.agent.name ?? SUB_SESSION, title, prompt, mode, worktree: opts.worktree === true }, opts.signal);
    if (opts.signal?.aborted) throw new SubagentError('Stopped before the sub-session started.');
    if (block) throw new SubagentError(`A SubagentStart hook refused the sub-session: ${block}.`);
    // (the limits count again in there: others may have started while the hooks ran)
    const as: SpawnInput = { ...input, title, prompt, mode, context };
    return opts.worktree ? this.spawnInWorktree(parent.id, as) : { meta: this.spawn(parent.id, as), made: null };
  }

  /** Starts it, in the parent's folder or in `cwd`, without asking the hooks: start() is for everyone else. */
  spawn(parentId: string, input: SpawnInput, cwd?: string): SessionMeta {
    const { title, prompt } = this.brief(input);
    this.checkSpawn(parentId);
    const parent = this.directory.session(parentId);
    const meta = this.app.runtime.create({
      cwd: cwd ?? this.directory.cwdOf(parent),
      folders: cwd ? undefined : parent.folders,
      parentId: parent.id,
      origin: 'spawn',
      title,
      foreground: false,
      model: input.as?.model ?? parent.model,
      // Its own from the start: what this session is in later changes nothing there
      mode: input.mode ?? workerMode(this.app, parent.id).mode,
      agent: input.as?.agent,
    });
    if (input.context?.length) this.app.runtime.agentFor(meta.id).startContext = input.context;
    const r = this.app.runtime.send(meta.id, prompt, [], { origin: 'session', from: parent.id });
    if (!r.ok) {
      this.app.runtime.forget(meta.id);
      this.app.store.delete(meta.id);
      throw new SubagentError(`The sub-session could not start: ${r.error ?? 'unknown error'}`);
    }
    return this.app.runtime.meta(meta.id);
  }

  /** Throws a SubagentError when a sub-session of `parentId` cannot have a git worktree. */
  async checkWorktree(parentId: string): Promise<void> {
    const why = await whyNoWorktree(this.directory.cwdOf(this.directory.session(parentId)));
    if (why) throw new SubagentError(`${why} Start it without worktree to work in this folder.`);
  }

  /** Starts a sub-session in a new git worktree of the parent's repository (app/worktrees.ts). */
  async spawnInWorktree(parentId: string, input: SpawnInput): Promise<{ meta: SessionMeta; made: NewWorktree }> {
    this.checkSpawn(parentId);
    const parent = this.directory.session(parentId);
    const made = await makeWorktree(this.app, this.directory.cwdOf(parent), input.title).catch((err: Error) => {
      throw new SubagentError(`The worktree could not be made: ${err.message}`);
    });
    try {
      return { meta: this.spawn(parentId, input, made.dir), made };
    } catch (err) {
      await dropUntouched(this.app, made.root);
      throw err;
    }
  }

  // ---------- Merge ----------

  /** What a merge of `from` into `into` would summarise, or a refusal. */
  private mergeSource(intoId: string, fromId: string, viaTool: boolean): { into: Session; from: Session; kind: 'sub-session' | 'fork'; messages: Msg[] } {
    const into = this.directory.session(intoId);
    const from = this.directory.session(fromId);
    if (into.id === from.id) throw new SubagentError('A session cannot be merged into itself.');
    const kind = from.parentId === into.id && from.origin === 'spawn' ? 'sub-session' : from.forkedFrom === into.id ? 'fork' : null;
    if (!kind) throw new SubagentError(`"${from.title}" is not a sub-session or fork of "${into.title}"; only those can be merged into it.`);
    if (from.mergedInto) {
      const target = this.app.store.get(from.mergedInto);
      throw new SubagentError(`"${from.title}" was already merged${target ? ` into "${target.title}"` : ''}. It stays readable with session_read.`);
    }
    if (this.merging.has(from.id)) throw new SubagentError(`"${from.title}" is being merged right now.`);
    if (this.app.runtime.isRunning(from.id)) throw new SubagentError(`"${from.title}" is still running. Wait for it to report, then merge it.`);
    if (!viaTool && this.app.runtime.isRunning(into.id)) throw new SubagentError(`"${into.title}" is running. Wait for the run to end, then merge.`);
    const messages = ownMessages(from);
    if (!messages.some((m) => m.role === 'assistant')) throw new SubagentError(`Nothing to merge: "${from.title}" has done nothing ${kind === 'fork' ? 'since it split off' : 'yet'}.`);
    return { into, from, kind, messages };
  }

  /**
   * Merges a sub-session or fork into the session it came from. With `viaTool` the report is only returned (the
   * tool result puts it in the caller's context); otherwise it is added to the target's conversation. `signal`: a Stop.
   */
  async mergeFull(intoId: string, fromId: string, opts: { viaTool?: boolean; signal?: AbortSignal } = {}): Promise<MergeOutcome> {
    let src: ReturnType<Subagents['mergeSource']>;
    try {
      src = this.mergeSource(intoId, fromId, opts.viaTool === true);
    } catch (err) {
      if (err instanceof SubagentError) return { ok: false, error: err.message };
      throw err;
    }
    const { into, from, kind, messages } = src;
    this.merging.add(from.id);
    let report: string;
    try {
      // The summary's tokens count toward the session it is merged into (which asked for it)
      const sent = Date.now();
      report = await this.summarize(from.title, kind, messages, (usage, on) => {
        const s = this.app.store.get(into.id);
        const cfg = this.app.configFor(into.id);
        if (s) this.app.runtime.emit(s.id, chargeSession(s, callSource(on ?? cfg), usage, cfg, { for: 'merge', ms: Date.now() - sent }));
      }, into.id, opts.signal);
      opts.signal?.throwIfAborted();
    } catch (err) {
      return { ok: false, error: opts.signal?.aborted ? 'The merge was stopped; nothing was merged.' : `The merge summary could not be written: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      this.merging.delete(from.id);
    }
    if (from.mergedInto) return { ok: false, error: `"${from.title}" was merged meanwhile.` };
    if (!this.app.store.get(into.id)) return { ok: false, error: 'The target session was deleted.' };
    const text = mergedText(from.title, report);
    if (!opts.viaTool) this.messages.notice(into.id, text, from.id);
    from.mergedInto = into.id;
    from.mergedAt = Date.now();
    this.app.store.save(from, false);
    this.app.runtime.emit(from.id, { type: 'session_changed', session: toMeta(from) });
    this.directory.listChanged();
    return { ok: true, text, title: from.title };
  }

  async merge(intoId: string, fromId: string): Promise<{ ok: boolean; error?: string }> {
    const r = await this.mergeFull(intoId, fromId);
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  /** Sub-sessions and forks of `id` that /merge could take now: not merged, not running. */
  mergeable(id: string): Session[] {
    return [...this.directory.children(id), ...this.directory.forks(id)].filter((s) => !s.mergedInto && !this.app.runtime.isRunning(s.id));
  }
}
