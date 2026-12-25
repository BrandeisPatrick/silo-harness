// Sub-sessions: starting one (the limits, in the parent's folder or in a worktree) and merging one back. Everything goes
// through the App: sub-sessions are ordinary sessions of the runtime (origin 'spawn', parentId set), so the sidebar, the
// transcript and the queue treat them like any other. Who is who is the directory's (directory.ts), what sessions say
// to each other and what a sub-session reports is the messages' (messages.ts); this class holds both.

import type { AgentEvent, SessionMeta } from '../../shared/types';
import { dropUntouched, makeWorktree, type App } from '../app';
import { MAX_RUNNING } from '../agent';
import { clip, toMeta, type Msg, type Session } from '../sessions';
import { writeMergeReport } from './summary';
import { callSource, chargeSession, type Usage } from '../providers';
import { type NewWorktree, whyNoWorktree } from '../workspace';
import type { SpawnInput } from './agents';
import { SessionDirectory, SubagentError } from './directory';
import { reportText, SessionMessages, type MessageOutcome } from './messages';

export { SubagentError } from './directory';
export { messageHead, NOTE_CAP, NOTE_REPLY_CHARS, pauseNotice, PEER_CAP } from './messages';

/** A sub-session of a sub-session may not spawn: depth counts the parent links above a session. */
export const MAX_DEPTH = 2;
export const MAX_RUNNING_CHILDREN = 4;
export const MAX_CHILDREN = 12;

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
  /** The merge report; default: the model of the session it goes `into` (summary.ts). Tests and the live rig use the real one. */
  summarize?: (title: string, kind: 'sub-session' | 'fork', messages: Msg[], onUsage: ((u: Usage) => void) | undefined, into: string) => Promise<string>;
  /** Delay before a report that could not be delivered (all run slots busy) is tried again */
  retryMs?: number;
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
    this.summarize = opts.summarize ?? ((title, kind, messages, onUsage, into) => writeMergeReport(app.configFor(into), title, kind, messages, onUsage));
    this.directory = new SessionDirectory(app);
    this.messages = new SessionMessages(app, this.directory, opts.retryMs ?? 3000);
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

  /** Throws a SubagentError when `parentId` may not start another sub-session now. */
  checkSpawn(parentId: string): Session {
    const parent = this.directory.session(parentId);
    if (this.directory.depth(parent.id) >= MAX_DEPTH) throw new SubagentError(`This session is already a sub-session of a sub-session (depth ${MAX_DEPTH}); it cannot start sub-sessions of its own. Do the work here, or report back and let the parent start one.`);
    const kids = this.directory.children(parent.id);
    if (kids.length >= MAX_CHILDREN) throw new SubagentError(`This session has already started ${MAX_CHILDREN} sub-sessions, the limit. Reuse one with session_send, or do the work here.`);
    const running = kids.filter((k) => this.app.runtime.isRunning(k.id)).length;
    if (running >= MAX_RUNNING_CHILDREN) throw new SubagentError(`${MAX_RUNNING_CHILDREN} sub-sessions of this session are running, the limit. Wait for one to report, then start the next.`);
    if (this.app.runtime.running().length >= MAX_RUNNING) throw new SubagentError(`${MAX_RUNNING} sessions are running in the app, the limit. Wait for one to finish, then start the sub-session.`);
    return parent;
  }

  /** Starts a sub-session in the parent's folder, or in `cwd`. */
  spawn(parentId: string, input: SpawnInput, cwd?: string): SessionMeta {
    const title = clip(String(input?.title ?? '').replace(/\s+/g, ' ').trim(), 80).trim();
    const prompt = String(input?.prompt ?? '').trim();
    if (!title) throw new SubagentError('A sub-session needs a title.');
    if (!prompt) throw new SubagentError('A sub-session needs a prompt: its whole brief.');
    const parent = this.checkSpawn(parentId);
    const meta = this.app.runtime.create({ cwd: cwd ?? this.directory.cwdOf(parent), folders: cwd ? undefined : parent.folders, parentId: parent.id, origin: 'spawn', title, foreground: false, model: input.as?.model ?? parent.model, agent: input.as?.agent });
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
    const parent = this.checkSpawn(parentId);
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
    let messages: Msg[];
    if (kind === 'sub-session') messages = [...(from.compactions ?? []).flatMap((c) => c.folded), ...from.messages];
    else {
      // A fork that compacted after the split no longer has its seed in front; its live messages are then all its own.
      const seed = from.seedLength ?? 0;
      messages = seed <= from.messages.length ? from.messages.slice(seed) : from.messages;
    }
    if (!messages.some((m) => m.role === 'assistant')) throw new SubagentError(`Nothing to merge: "${from.title}" has done nothing ${kind === 'fork' ? 'since it split off' : 'yet'}.`);
    return { into, from, kind, messages };
  }

  /**
   * Merges a sub-session or fork into the session it came from. With `viaTool` the report is only returned (the
   * tool result puts it in the caller's context); otherwise it is added to the target's conversation.
   */
  async mergeFull(intoId: string, fromId: string, opts: { viaTool?: boolean } = {}): Promise<MergeOutcome> {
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
      report = await this.summarize(from.title, kind, messages, (usage) => {
        const s = this.app.store.get(into.id);
        const cfg = this.app.configFor(into.id);
        if (s) this.app.runtime.emit(s.id, chargeSession(s, callSource(cfg), usage, cfg, { for: 'merge', ms: Date.now() - sent }));
      }, into.id);
    } catch (err) {
      return { ok: false, error: `The merge summary could not be written: ${err instanceof Error ? err.message : String(err)}` };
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
