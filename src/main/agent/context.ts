// How full a session's context window is, and what is done about it: the figures the context meter and its breakdown
// show, old tool output set aside before a model call (pruning), and the conversation folded into a brief (compaction,
// /compact). The run loop (agent.ts) says when a request goes out and what its reply reported. What the model is sent of
// the session is in sessions/model-view.ts; the texts and the token estimates are in sessions/compact.ts.

import { randomUUID } from 'node:crypto';
import type { ContextBreakdown, ContextSlice } from '../../shared/context';
import type { AgentEvent, AppConfig, CompactionInfo, ContextInfo } from '../../shared/types';
import { askFor, askText, type CallInfo, callSource, type CallSource, type CompactPoint, compactPoint, contextLimit, errorMessage, isOllama, makeClient, MAX_ATTEMPTS, ollamaOf, resolveProvider, type Usage, windowPoint, withoutNative } from '../providers';
import {
  batchMarks,
  CACHE_EXPECT_MIN_TOKENS,
  CACHE_MISSES_TO_FALLBACK,
  CACHE_TTL_MS,
  carriedRequest,
  cleanSummary,
  COLD_BATCH_FROM,
  compactedPreamble,
  droppedPreamble,
  estimateMessageTokens,
  estimateSpecTokens,
  estimateTokens,
  filesTouched,
  findCut,
  foldedSkillsText,
  foldSeed,
  formatTokens,
  isCompactPreamble,
  isContextLengthError,
  isContextNote,
  isSyntheticUser,
  lastUserIndex,
  latestPlan,
  modelMessages,
  type Msg,
  PRUNE_BUDGET,
  PRUNE_HARD,
  PRUNE_NORMAL,
  PRUNE_THRESHOLD,
  pruneMessages,
  type PruneOptions,
  pruneSaving,
  renderForSummary,
  reserveLabel,
  resultsToPrune,
  scaleTo,
  type Session,
  type SessionStore,
  summaryBudgetChars,
  summaryMaxTokens,
  summaryRequest,
  TAIL_FRACTION,
  tokensOf,
  toMeta,
  type Turn,
} from '../sessions';
import { type Tool, toSpec } from '../tools';
import { plainReason } from './approval-keys';
import { compactHooks, type DecisionHost } from './decision-hooks';
import { joinPrompt, type PromptParts } from './prompt';
import { smallWindow } from './window';

const SUMMARY_TIMEOUT_MS = 240_000;
const MIN_COMPACT_MESSAGES = 2;

export interface ContextHost extends Pick<DecisionHost, 'hasHooks' | 'fireHook'> {
  session: Session;
  /** The checkpoint of the run's latest user message: gone once a compaction folds that message away */
  currentTurn: Turn | null;
  readonly running: boolean;
  /** /compact runs outside a run, and stop() ends it through this controller */
  compacting: boolean;
  abortController: AbortController | null;
  readonly store: SessionStore;
  readonly emit: (ev: AgentEvent) => void;
  now(): number;
  sessionConfig(): AppConfig;
  /** The system prompt a request sends now */
  promptParts(cfg: AppConfig): PromptParts;
  /** What the session's context note says now */
  contextState(cfg: AppConfig): string;
  /** The tools whose definitions take room in a request now */
  sentTools(cfg: AppConfig): Tool[];
  /** What a brief repeats of the tool groups loaded before `kept` */
  foldedGroupsText(cfg: AppConfig, kept: Msg[]): string;
  /** Where the native path stopped sending kept thinking: starts over with a folded history */
  sessionThinking(): { stripBefore: number };
  charge(src: CallSource | null, usage: Usage, info: CallInfo): void;
}

/**
 * What a session has seen of the provider's prompt cache, in memory only (a reloaded session starts from the provider
 * type's assumption). `lastAt` is when the last main model call answered; `storedAt` the stored session's last activity
 * when this process first ran it.
 */
interface CacheSeen {
  caching: boolean;
  misses: number;
  lastAt?: number;
  storedAt?: number;
}

/** One per agent: the context window of its session across runs. */
export class ContextKeeper {
  /** Tokens the tool specs take on every request (measured at the start of each run). */
  private specTokens = 2500;
  /** Usage of the most recent model call, for the context estimate. */
  private lastUsage: Usage | null = null;
  /** Per session: whether its provider was seen caching (cachesPrefix, noteCache) */
  private cacheSeen = new Map<string, CacheSeen>();
  /** When the current main model call was sent */
  private requestAt = 0;
  /**
   * Reported over estimated size of the last request: models count tool schemas and the like differently than four
   * characters per token, so an estimate (after a prune or a fold, before the next reply) is scaled by it.
   */
  private estimateScale = 1;
  /** Set when an automatic compaction failed during this run, so it is not retried every turn. */
  private autoCompactFailed = false;
  /** Message count right after the last compaction of this run: no second one until the conversation grew again */
  private compactedAt = -1;
  /** Message count when this run was told that nothing could be dropped: not repeated until the conversation grew */
  private stuckAt = -1;
  /** Sessions told that the window is too small for the prompt and tools (once each) */
  private smallWindowNoticed = new Set<string>();

  constructor(private readonly host: ContextHost) {}

  // ---------- What the run loop tells ----------

  /** Before a run touches the session, so a reloaded one keeps its last activity time. */
  beforeRun(): void {
    this.cacheState();
  }

  /** The run's message is in the conversation: what failed in an earlier run may be tried again. */
  runStarted(): void {
    this.autoCompactFailed = false;
    this.compactedAt = -1;
    this.stuckAt = -1;
  }

  /** The tool definitions the run's requests carry from here on. */
  toolsSet(specs: unknown[]): void {
    this.specTokens = estimateSpecTokens(specs);
  }

  /** A main model call goes out now; its usage is still to come. */
  requestSent(): void {
    this.lastUsage = null;
    this.requestAt = this.host.now();
  }

  /** What the provider reported for a main model call. */
  usageReported(usage: Usage): void {
    this.lastUsage = usage;
    this.noteCache(usage);
  }

  /** A main model call answered. Also where the provider reports no usage (noteCache never runs): a pause is measured from this reply. */
  replied(): void {
    this.cacheState().lastAt = this.host.now();
  }

  // ---------- The figures ----------

  /** Where the next request stands against the context window. */
  info(): ContextInfo {
    const cfg = this.host.sessionConfig();
    const { limit, at, step } = compactPoint(cfg);
    const s = this.host.session;
    const mark = s.lastPrompt;
    let tokens: number;
    // What the model is sent (sessions/model-view.ts), which can be less than the session keeps
    const sent = this.modelView();
    if (mark && mark.at <= s.messages.length) tokens = mark.tokens + estimateTokens(sent.slice(mark.at));
    else tokens = Math.round((estimateTokens([{ role: 'system', content: joinPrompt(this.host.promptParts(cfg)) }, ...sent]) + this.specTokens) * this.estimateScale);
    return { tokens, limit, threshold: at / limit, autoCompact: cfg.autoCompact !== false, ...(step ? { priceStep: step } : {}) };
  }

  emitInfo(): void {
    this.host.emit({ type: 'context', context: this.info() });
  }

  /**
   * What fills the context window, slice by slice (the slices add up to the window). With a reported token count
   * from the last request the estimates are scaled so their total matches it.
   */
  breakdown(): ContextBreakdown {
    const cfg = this.host.sessionConfig();
    const s = this.host.session;
    const { limit, at, room, step } = compactPoint(cfg);
    const parts = this.host.promptParts(cfg);
    const tools = this.host.sentTools(cfg);
    const byServer = new Map<string, Tool[]>();
    for (const t of tools) if (t.mcp) byServer.set(t.mcp.server, [...(byServer.get(t.mcp.server) ?? []), t]);
    let summary = 0;
    let said = 0;
    let toolTokens = 0;
    // The context notes carry what used to be the end of the system prompt, and are counted with it
    let notes = 0;
    for (const m of s.messages) {
      if (isContextNote(m)) notes += estimateMessageTokens(m);
      else if (isCompactPreamble(m)) summary += estimateMessageTokens(m);
      else if (m.role === 'tool' || isSyntheticUser(m)) toolTokens += estimateMessageTokens(m);
      else if (m.role === 'assistant' && m.tool_calls?.length) {
        const total = estimateMessageTokens(m);
        const own = estimateMessageTokens({ role: 'assistant', content: m.content ?? '' } as Msg);
        said += own;
        toolTokens += total - own;
      } else said += estimateMessageTokens(m);
    }
    const instr = parts.instructions.map((i) => ({ label: i.label, tokens: tokensOf(i.text) }));
    const mcpItems = [...byServer].map(([server, list]) => ({ label: server, tokens: estimateSpecTokens(list.map(toSpec)) }));
    const skillItems = parts.skills ? [{ label: 'Skills list', tokens: tokensOf(parts.skills) }] : [];
    const used: ContextSlice[] = [
      { key: 'system', label: 'System prompt', tokens: tokensOf(parts.base + parts.sections + parts.mcp + parts.userExtra) + 2 + (notes || tokensOf(this.host.contextState(cfg))) },
      { key: 'instructions', label: 'Instructions files', tokens: instr.reduce((a, b) => a + b.tokens, 0), items: instr },
      { key: 'skills', label: 'Skills', tokens: tokensOf(parts.skills), items: skillItems },
      { key: 'tools', label: 'Tool definitions', tokens: estimateSpecTokens(tools.filter((t) => !t.mcp).map(toSpec)) },
      { key: 'mcpTools', label: 'MCP tools', tokens: mcpItems.reduce((a, b) => a + b.tokens, 0), items: mcpItems },
      { key: 'summary', label: 'Compaction brief', tokens: summary },
      { key: 'messages', label: 'Messages', tokens: said },
      { key: 'toolResults', label: 'Tool calls and results', tokens: toolTokens },
    ];
    const estimated = used.reduce((a, b) => a + b.tokens, 0);
    const mark = s.lastPrompt;
    const reported = !!mark && mark.at <= s.messages.length && mark.tokens > 0;
    const total = reported ? this.info().tokens : estimated;
    // The slices fill the window exactly: in use (capped at the window), the reserve above the threshold, and free.
    const fit = Math.min(total, limit);
    const scaled = scaleTo(used.map((x) => x.tokens), fit);
    used.forEach((x, i) => {
      x.tokens = scaled[i];
      if (x.items?.length) {
        const inner = scaleTo(x.items.map((it) => it.tokens), x.tokens);
        x.items = x.items.map((it, k) => ({ ...it, tokens: inner[k] }));
      }
      if (!x.items?.length) delete x.items;
    });
    const reserve = Math.max(0, Math.min(limit - fit, Math.round(limit - at)));
    const slices: ContextSlice[] = [
      ...used.filter((x) => x.tokens > 0 || x.key === 'system' || x.key === 'messages'),
      { key: 'reserve', label: reserveLabel(step), tokens: reserve },
      { key: 'free', label: 'Free', tokens: limit - fit - reserve },
    ];
    const busy = this.host.running || this.host.compacting;
    const foldable = findCut(s.messages, room * TAIL_FRACTION) > 0 || pruneMessages(s.messages).results + pruneMessages(s.messages).images > 0;
    const out: ContextBreakdown = {
      tokens: Math.round(total),
      limit,
      threshold: at / limit,
      autoCompact: cfg.autoCompact !== false,
      ...(step ? { priceStep: step } : {}),
      basis: reported ? 'reported' : 'estimated',
      slices,
      messages: s.messages.length,
      compactable: !busy && s.messages.length >= MIN_COMPACT_MESSAGES && foldable,
      compactions: s.compactions?.length ?? 0,
      updatedAt: Date.now(),
    };
    const last = s.compactions?.[s.compactions.length - 1];
    // The share of the last request's input its provider read from the prompt cache, when it said
    if (reported && mark.cacheRead !== undefined && mark.tokens > 0) out.cached = Math.min(1, mark.cacheRead / mark.tokens);
    if (last) out.lastCompaction = { at: last.createdAt, reason: last.reason, tokensBefore: last.tokensBefore, tokensAfter: last.tokensAfter };
    return out;
  }

  /** Records what the last model call cost as the base of the context estimate (the reply is now part of the history). */
  markPrompt(): void {
    const u = this.lastUsage;
    if (!u || !u.promptTokens) return;
    const s = this.host.session;
    s.lastPrompt = { tokens: u.promptTokens + u.completionTokens, at: s.messages.length };
    // What the provider read from its prompt cache, for the meter's detail (only when it reports it)
    if (u.cacheReadTokens !== undefined) s.lastPrompt.cacheRead = Math.min(u.cacheReadTokens, u.promptTokens);
    const estimated = this.baseTokens(this.host.sessionConfig()) + estimateTokens(this.modelView());
    if (estimated > 0) this.estimateScale = Math.min(2, Math.max(0.67, s.lastPrompt.tokens / estimated));
    this.emitInfo();
  }

  // ---------- Before a model call, and /compact ----------

  /** What every request costs before any conversation: the system prompt and the tool definitions. */
  private baseTokens(cfg: AppConfig): number {
    return estimateTokens([{ role: 'system', content: joinPrompt(this.host.promptParts(cfg)) }]) + this.specTokens;
  }

  /**
   * Before each model call: prune old tool output past 60% of the window, and compact past the threshold (or before
   * the model's price step) when pruning was not enough.
   */
  async autoCompactIfNeeded(cfg: AppConfig, signal: AbortSignal): Promise<void> {
    const s = this.host.session;
    if (cfg.autoCompact === false || s.messages.length < MIN_COMPACT_MESSAGES) return;
    const { room } = compactPoint(cfg);
    const tokens = this.info().tokens;
    // Where the provider caches the prefix, old output is set aside in batches (a change to it is paid for); elsewhere
    // as before: a little more past PRUNE_BUDGET, and in the stored messages past 60% of the window
    if (cfg.pruneToolResults !== false) {
      if (this.cachesPrefix(cfg)) this.pruneInBatches(room);
      else if (tokens >= room * PRUNE_THRESHOLD) this.prune(PRUNE_NORMAL, true);
      else if (tokens >= PRUNE_BUDGET) this.pruneForModel();
    }
    const { limit, at } = this.pointNow(cfg);
    if (this.info().tokens < at) return;
    const base = this.baseTokens(cfg);
    if (base >= at) {
      // Folding the conversation cannot help when the prompt and tools alone fill the window.
      if (!this.smallWindowNoticed.has(s.id)) {
        this.smallWindowNoticed.add(s.id);
        this.host.emit({ type: 'error', kind: 'notice', message: `Can't compact: the prompt and tools fill ${Math.round(base / 1000)}k of the ${Math.round(limit / 1000)}k context. Raise it in Settings or remove MCP servers.` });
      }
      return;
    }
    await this.compact('auto', undefined, signal, cfg);
  }

  /** Learns what window a local model really has, and says once when it leaves too little room (agent/window.ts). */
  async noteSmallWindow(cfg: AppConfig, signal: AbortSignal): Promise<void> {
    const message = await smallWindow(cfg, () => this.baseTokens(cfg), signal);
    if (message) this.host.emit({ type: 'error', kind: 'notice', message });
  }

  /** Where to compact now. The window is a must; a price step is not worth it when the prompt and tools take half of it, a summary failed in this run, or one was just made. */
  private pointNow(cfg: AppConfig): CompactPoint {
    const p = compactPoint(cfg);
    const skip = p.step && this.info().tokens >= p.at && (this.autoCompactFailed || this.justCompacted() || this.baseTokens(cfg) >= p.at / 2);
    return skip ? windowPoint(cfg) : p;
  }

  private justCompacted(): boolean {
    return this.compactedAt >= 0 && this.host.session.messages.length < this.compactedAt + 4;
  }

  /** /compact between runs. Resolves with ok=false and a reason when nothing happened. */
  async compactNow(focus?: string): Promise<{ ok: boolean; error?: string }> {
    if (this.host.running || this.host.compacting) return { ok: false, error: 'Wait for the current run to finish, then compact.' };
    if (this.host.session.messages.length < MIN_COMPACT_MESSAGES) return { ok: false, error: 'Nothing to compact yet.' };
    const cfg = this.host.sessionConfig();
    this.host.compacting = true;
    this.host.abortController = new AbortController();
    const signal = this.host.abortController.signal;
    try {
      const { model } = isOllama(cfg) ? ollamaOf(cfg) : makeClient(cfg);
      if (!model) throw new Error('No model selected. Open Settings and pick one.');
      const r = await this.compact('manual', focus, signal, cfg);
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? 'The summary could not be produced.' };
    } catch (err) {
      const message = errorMessage(err);
      this.host.emit({ type: 'compact_end', error: message });
      return { ok: false, error: message };
    } finally {
      this.host.compacting = false;
      this.host.abortController = null;
      this.host.emit({ type: 'session_changed', session: toMeta(this.host.session) });
    }
  }

  // ---------- Pruning ----------

  /**
   * Shortens old tool output (and old images) in place, through the store with reason 'prune'. Returns the tokens
   * saved; with `notice` the user sees a quiet note about it.
   */
  private prune(o: PruneOptions, notice: boolean): number {
    const s = this.host.session;
    const r = pruneMessages(s.messages, o);
    if (!r.results && !r.images) return 0;
    // The reported size of the last request covered the messages that just got shorter.
    const mark = s.lastPrompt;
    if (mark && mark.at <= s.messages.length) mark.tokens = Math.max(0, Math.round(mark.tokens - (estimateTokens(s.messages.slice(0, mark.at)) - estimateTokens(r.messages.slice(0, mark.at))) * this.estimateScale));
    this.host.store.replaceAll(s, r.messages, 'prune');
    this.host.store.save(s, false);
    if (notice) {
      const images = r.images ? ` and ${r.images} old image${r.images === 1 ? '' : 's'}` : '';
      this.host.emit({ type: 'error', kind: 'notice', message: `Cleared ${formatTokens(r.saved)} tokens of old tool output${images} to save context.` });
    }
    this.emitInfo();
    return r.saved;
  }

  /** The stored conversation as the model is sent it (sessions/model-view.ts): long output cut, old screenshots left out. */
  modelView(): Msg[] {
    return modelMessages(this.host.session.messages, new Set(this.host.session.prunedResults ?? []), { batchShots: this.cachesPrefix(this.host.sessionConfig()) });
  }

  /**
   * Whether the provider in use caches a request's prefix, so that changing an earlier message costs a cache write of
   * everything after it: every provider but Ollama and a local LM Studio (which keep the old way of pruning), unless
   * this session has seen it not cache (noteCache).
   */
  cachesPrefix(cfg: AppConfig): boolean {
    try {
      const type = resolveProvider(cfg).type;
      return type !== 'ollama' && type !== 'lmstudio' && this.cacheState().caching;
    } catch {
      return false;
    }
  }

  private cacheState(): CacheSeen {
    let st = this.cacheSeen.get(this.host.session.id);
    if (!st) {
      st = { caching: true, misses: 0, storedAt: this.host.session.messages.length ? this.host.session.updatedAt : undefined };
      this.cacheSeen.set(this.host.session.id, st);
    }
    return st;
  }

  /**
   * After each main model call: a reported cache read or write means the provider caches. A request that should have
   * read the cache (sent within CACHE_TTL_MS of the last reply, a prompt of CACHE_EXPECT_MIN_TOKENS or more) and reports
   * neither is a miss; CACHE_MISSES_TO_FALLBACK in a row and the session prunes the uncached way until a read or write.
   */
  private noteCache(usage: Usage): void {
    const st = this.cacheState();
    const warm = st.lastAt !== undefined && this.requestAt - st.lastAt < CACHE_TTL_MS && usage.promptTokens >= CACHE_EXPECT_MIN_TOKENS;
    if ((usage.cacheReadTokens ?? 0) > 0 || (usage.cacheWriteTokens ?? 0) > 0) {
      st.caching = true;
      st.misses = 0;
    } else if (warm && ++st.misses >= CACHE_MISSES_TO_FALLBACK) st.caching = false;
    st.lastAt = this.host.now();
  }

  /**
   * Where the prefix is cached: nothing until the view reaches the high-water mark, then old output set aside, oldest
   * first, until it is down to the low-water mark (sessions/model-view.ts batchMarks). Between batches the view, and so the
   * cached prefix, stays the same. After a pause longer than the cache lasts, the next request writes the whole
   * conversation anyway, so a batch then starts at COLD_BATCH_FROM of the way from the low mark to the high one.
   */
  private pruneInBatches(limit: number): void {
    const { high, low } = batchMarks(limit, PRUNE_THRESHOLD);
    let tokens = this.info().tokens;
    const st = this.cacheState();
    const last = st.lastAt ?? st.storedAt;
    const cold = last !== undefined && this.host.now() - last > CACHE_TTL_MS;
    if (tokens < (cold ? low + (high - low) * COLD_BATCH_FROM : high)) return;
    const s = this.host.session;
    const already = new Set(s.prunedResults ?? []);
    // resultsToPrune lists the newest first
    const candidates = resultsToPrune(s.messages, already, (m) => m.role === 'user' && !isSyntheticUser(m)).reverse();
    const byId = new Map<string, Msg>();
    for (const m of s.messages) if (m.role === 'tool') byId.set(m.tool_call_id, m);
    const chosen: string[] = [];
    for (const id of candidates) {
      if (tokens <= low) break;
      chosen.push(id);
      tokens -= pruneSaving(byId.get(id)?.content) * this.estimateScale;
    }
    this.pruneForModel(chosen);
  }

  /**
   * Past PRUNE_BUDGET tokens, long before a large window would prune, old tool output is set aside in what the model is
   * sent (only its start and end go with each later request). The session keeps it whole, so the tool rows still show
   * all of it, and an output once set aside stays so: the requests keep the same prefix until the next time.
   */
  private pruneForModel(chosen?: string[]): void {
    const s = this.host.session;
    const already = new Set(s.prunedResults ?? []);
    const ids = chosen ?? resultsToPrune(s.messages, already, (m) => m.role === 'user' && !isSyntheticUser(m));
    if (!ids.length) return;
    const before = estimateTokens(this.modelView());
    s.prunedResults = [...already, ...ids];
    const after = estimateTokens(this.modelView());
    // The reported size of the last request covered the output now set aside.
    const mark = s.lastPrompt;
    if (mark) mark.tokens = Math.max(0, Math.round(mark.tokens - (before - after) * this.estimateScale));
    this.host.store.save(s, false);
    this.emitInfo();
  }

  // ---------- Compaction ----------

  /**
   * The compaction pipeline: prune, then summarise everything before a verbatim tail. When the summary fails or is
   * not smaller, and the session is over the threshold (or `force`: the provider said the request is too long),
   * prune harder, then drop the oldest messages. Emits compact_start / compact_end around a summary attempt.
   * `ok` is true when the conversation was folded or, failing that, made small enough.
   */
  async compact(
    reason: 'auto' | 'manual',
    focus: string | undefined,
    signal: AbortSignal,
    cfg: AppConfig,
    opts: { force?: boolean } = {},
  ): Promise<{ ok: boolean; info?: CompactionInfo; error?: string }> {
    const s = this.host.session;
    const { at, room } = compactPoint(cfg);
    const over = () => opts.force === true || this.info().tokens >= at;
    const before = this.info().tokens;
    const pruned = cfg.pruneToolResults !== false ? this.prune(PRUNE_NORMAL, true) : 0;
    const tail = room * TAIL_FRACTION;
    let cut = this.cutFor(tail, room);
    // /compact between runs has no request in progress. When nothing precedes the last request (one long turn that
    // has finished), the whole conversation is folded, and the brief carries that request word for word.
    // (With an earlier brief in front there is only that brief to fold, which gains nothing.)
    if (!cut && reason === 'manual' && !this.host.running && !isCompactPreamble(s.messages[0]) && s.messages.some((m) => m.role === 'assistant')) cut = s.messages.length;
    if (!cut && over()) {
      // The last turn alone is too big. Shortening its older tool output keeps the most (the heads stay) without a
      // model call; only if that is not enough is the start of the turn folded, with the request kept verbatim.
      if (cfg.pruneToolResults !== false) {
        const cleared = this.prune(PRUNE_HARD, false);
        if (cleared > 0 && !over()) {
          this.host.emit({ type: 'error', kind: 'notice', message: `Cleared ${formatTokens(cleared)} tokens of old tool output in this turn.` });
          return { ok: true };
        }
      }
      cut = findCut(s.messages, tail, { insideTurn: true });
    }
    // A summary failed earlier in this run, or one was just made and the conversation has hardly grown: no new attempt.
    const recent = this.justCompacted();
    const trySummary = cut > 0 && !(reason === 'auto' && (this.autoCompactFailed || recent));
    let error: string | undefined;
    if (trySummary) {
      // PreCompact: a hook may block the summary, and what it prints is instructions for it.
      const pre = await this.host.fireHook('PreCompact', { trigger: reason, custom_instructions: focus ?? '' }, { match: [reason], signal });
      if (pre?.block) {
        const message = `A PreCompact hook blocked the compaction: ${plainReason(pre.block)}`;
        this.host.emit({ type: 'error', kind: 'notice', message });
        if (reason === 'auto') this.autoCompactFailed = true;
        return { ok: false, error: message };
      }
      const instructions = [focus?.trim(), ...(pre?.context ?? [])].filter(Boolean).join('\n\n') || undefined;
      this.host.emit({ type: 'compact_start', reason });
      try {
        const folded = s.messages.slice(0, cut);
        const briefFor = (text: string) => compactedPreamble(text, filesTouched(folded), this.requestToCarry(folded), this.foldedLoads(cfg, cut));
        const smaller = (text: string) => estimateMessageTokens({ role: 'user', content: text }) < estimateTokens(folded);
        // Compact: a hook may write the summary, or refuse it as one of PreCompact does
        const conversation = () => renderForSummary(folded, summaryBudgetChars(contextLimit(cfg)));
        const theirs = await compactHooks(this.host, { trigger: reason, custom_instructions: instructions ?? '', conversation }, signal);
        if (signal.aborted) throw new Error('Compaction was stopped.');
        if (theirs.block !== undefined) {
          const message = `A Compact hook blocked the compaction${theirs.block ? `: ${theirs.block}` : ''}`;
          if (reason === 'auto') this.autoCompactFailed = true;
          this.host.emit({ type: 'compact_end', error: message });
          return { ok: false, error: message };
        }
        if (theirs.summary && !smaller(briefFor(theirs.summary))) {
          this.host.emit({ type: 'error', kind: 'notice', message: "A Compact hook's summary was not smaller than the messages, so the model writes one." });
          theirs.summary = undefined;
        }
        const summary = theirs.summary ?? (await this.summarize(cfg, folded, instructions, signal));
        if (signal.aborted) throw new Error('Compaction was stopped.');
        const brief = briefFor(summary);
        if (!smaller(brief)) throw new Error('The summary was not smaller than the messages.');
        const info = this.fold(cut, brief, summary, { reason, before, pruned, stage: 'summary' });
        await this.host.fireHook('PostCompact', { trigger: reason, compact_summary: summary }, { match: [reason], signal });
        return { ok: true, info };
      } catch (err) {
        error = signal.aborted ? 'Compaction was stopped.' : errorMessage(err);
        if (reason === 'auto') this.autoCompactFailed = true;
        if (signal.aborted || !over()) {
          this.host.emit({ type: 'compact_end', error });
          return { ok: false, error };
        }
        this.host.emit({ type: 'compact_end' });
      }
    } else if (!cut) error = 'Nothing to compact yet.';
    // (nothing is dropped to stay under a price)
    if (!over() || (!opts.force && this.info().tokens < windowPoint(cfg).at)) return pruned > 0 ? { ok: true } : { ok: false, error: error ?? 'Nothing to compact yet.' };
    // Never leave the session over the limit: shorten every old tool result, then drop the oldest messages.
    const why = trySummary && error ? `Couldn't summarise: ${error.replace(/\.$/, '')}` : this.autoCompactFailed ? "Couldn't summarise earlier in this run" : 'Nothing to summarise';
    const hard = cfg.pruneToolResults !== false ? this.prune(PRUNE_HARD, false) : 0;
    if (hard > 0 && !over()) {
      this.host.emit({ type: 'error', kind: 'notice', message: `${why}. Cleared ${formatTokens(hard)} more tokens of old tool output instead.` });
      return { ok: true };
    }
    let dropAt = this.cutFor(tail, room);
    if (!dropAt) dropAt = findCut(s.messages, tail, { insideTurn: true });
    const dropped = s.messages.slice(0, dropAt);
    const count = dropped.filter((m) => !isCompactPreamble(m) && !isContextNote(m)).length;
    const note = droppedPreamble(count, filesTouched(dropped), this.requestToCarry(dropped), this.foldedLoads(cfg, dropAt));
    if (!dropAt || estimateMessageTokens({ role: 'user', content: note }) >= estimateTokens(dropped)) {
      // Told once until the conversation has grown: every turn of the run would end up here again.
      if (this.stuckAt < 0 || s.messages.length >= this.stuckAt + 4) {
        this.stuckAt = s.messages.length;
        this.host.emit({ type: 'error', kind: 'notice', message: `${why}. The next request may not fit, so raise the context size or start a new session.` });
      }
      return { ok: false, error: error ?? 'Nothing to compact yet.' };
    }
    const info = this.fold(dropAt, note, `${count} earlier message${count === 1 ? ' was' : 's were'} dropped because a summary could not be produced.`, { reason, before, pruned: pruned + hard, stage: 'dropped' });
    this.host.emit({ type: 'error', kind: 'notice', message: `${why}. Dropped the ${count} oldest message${count === 1 ? '' : 's'}.` });
    return { ok: true, info };
  }

  /** What a brief carries of the loads before `cut`: the tool groups and the skills whose text goes with it */
  private foldedLoads(cfg: AppConfig, cut: number): string {
    const { messages } = this.host.session;
    const kept = messages.slice(cut);
    return [this.host.foldedGroupsText(cfg, kept), foldedSkillsText(messages.slice(0, cut), kept, contextLimit(cfg))].filter(Boolean).join('\n\n');
  }

  /**
   * The cut for a tail of about `tail` tokens; when that leaves too little before it to be worth a brief (a long
   * answer just before the last request fills the tail), keep only the last request onward instead.
   */
  private cutFor(tail: number, limit: number): number {
    const msgs = this.host.session.messages;
    const cut = findCut(msgs, tail);
    const least = findCut(msgs, 0);
    if (least > cut && estimateTokens(msgs.slice(0, cut)) < limit * 0.1) return least;
    return cut;
  }

  /**
   * The user's latest request, when `folded` (the start of the conversation) takes it away from the kept part: its
   * text, or the verbatim copy an earlier brief carried. The new brief keeps it word for word.
   */
  private requestToCarry(folded: Msg[]): string | undefined {
    const all = this.host.session.messages;
    const latest = lastUserIndex(all);
    if (latest >= folded.length) return undefined; // the request is in the kept part
    if (latest >= 0) {
      const c = all[latest].content;
      if (typeof c === 'string') return c;
      return Array.isArray(c) ? c.map((p) => ('text' in p ? p.text : '')).join('\n') : undefined;
    }
    return carriedRequest(folded.find(isCompactPreamble));
  }

  /**
   * Replaces messages[0..cut) by the brief, keeps the rest word for word, shifts the checkpoints that point into the
   * kept part and records the compaction (with the folded messages, so the transcript still shows them).
   */
  private fold(cut: number, brief: string, summary: string, o: { reason: 'auto' | 'manual'; before: number; pruned: number; stage: 'summary' | 'dropped' }): CompactionInfo {
    const s = this.host.session;
    const folded = s.messages.slice(0, cut);
    // Kept thinking blocks are bound to the conversation before them, which the brief replaces: the API would refuse
    // them (or drop them), and a fold made here replays none, as the API reference asks of client-side compaction. So
    // they go, and the native path's mark of where it stopped sending thinking starts over with the new history.
    const kept = withoutNative(s.messages.slice(cut));
    this.host.sessionThinking().stripBefore = 0;
    const seeded = foldSeed(s, cut);
    this.host.store.replaceAll(s, [{ role: 'user', content: brief }, ...kept], 'compaction');
    s.lastPrompt = undefined;
    // Checkpoints in the kept part move with it (the brief takes index 0); earlier ones cannot be rewound to any more.
    const turns: Turn[] = [];
    for (const t of s.turns ?? []) {
      if (t.at < cut) continue;
      t.at = t.at - cut + 1;
      turns.push(t);
    }
    s.turns = turns;
    if (this.host.currentTurn && !turns.includes(this.host.currentTurn)) this.host.currentTurn = null;
    const info: CompactionInfo = {
      id: randomUUID(),
      createdAt: Date.now(),
      reason: o.reason,
      tokensBefore: o.before,
      tokensAfter: this.info().tokens,
      summary,
      messages: folded.filter((m) => !isCompactPreamble(m) && !isContextNote(m)).length,
      kept: kept.length,
      stage: o.stage,
    };
    if (o.pruned > 0) info.pruned = o.pruned;
    s.compactions ??= [];
    s.compactions.push({ ...info, folded, ...(seeded === undefined ? {} : { seeded }) });
    this.compactedAt = s.messages.length;
    this.host.store.save(s, false);
    this.host.emit({ type: 'compact_end', compaction: info });
    this.emitInfo();
    return info;
  }

  /** The brief of `folded`, by the model set for summaries; when that one fails, by the session's own */
  private summarize(cfg: AppConfig, folded: Msg[], focus: string | undefined, signal: AbortSignal): Promise<string> {
    const failed = (model: string, why: string) => this.host.emit({ type: 'error', kind: 'notice', message: `Your model for summaries, ${model}, failed: ${why.replace(/\.$/, '')}. The session's own model writes this one.` });
    return askFor(cfg, 'compaction', (on, tries = MAX_ATTEMPTS) => this.summaryBy(on, cfg, folded, focus, signal, tries), { signal, failed });
  }

  /** `on`: the config of the model that writes; what it reads must fit its window, what it writes that of the session (`cfg`) too */
  private async summaryBy(on: AppConfig, cfg: AppConfig, folded: Msg[], focus: string | undefined, signal: AbortSignal, tries: number): Promise<string> {
    const limit = Math.min(contextLimit(on), contextLimit(cfg));
    const plan = latestPlan(this.host.session);
    // Words, not tokens: about three quarters of a token each; the brief has to stay well under what it replaces.
    const maxWords = Math.round(Math.min(summaryMaxTokens(limit), estimateTokens(folded) * 0.5) * 0.75);
    const extras = { focus, maxWords, tasks: this.host.session.tasks, plan: plan ? { title: plan.title, status: plan.status } : undefined };
    const maxTokens = summaryMaxTokens(limit);
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(SUMMARY_TIMEOUT_MS)]);
    const ask = (budget: number): Promise<string> => {
      const sent = Date.now();
      return askText(on, summaryRequest(folded, extras, budget), { maxTokens, signal: timeout, onUsage: (usage) => this.host.charge(callSource(on), usage, { for: 'compaction', ms: Date.now() - sent }), tries });
    };
    const budget = summaryBudgetChars(contextLimit(on));
    let raw: string;
    try {
      raw = await ask(budget);
    } catch (err) {
      // The summary request itself did not fit (the estimate was off for this model): once more with half the transcript.
      if (timeout.aborted || !isContextLengthError(err)) throw err;
      raw = await ask(Math.floor(budget / 2));
    }
    const summary = cleanSummary(raw);
    if (summary.length < 40) throw new Error('The model returned no usable summary.');
    return summary;
  }
}
