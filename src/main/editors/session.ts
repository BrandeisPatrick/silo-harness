// One session of an editor's panel: the messages it sends become runs of a session of the app, whose events go back as
// the editor's session updates. Its approval cards, questions and plans are asked there, and its mode, model and
// effort are set there.

import { randomUUID } from 'node:crypto';
import type { AgentEvent, PermissionMode, PlanInfo, SessionModel, TranscriptItem } from '../../shared/types';
import type { AppHost } from '../app';
import { formatTokens, toTranscript } from '../sessions';
import { envOf } from '../platform';
import { listModels, modelOf, providerNames, providerView, resolveProvider } from '../providers';
import { skillsOn, loadSkills, SLASH_RE } from '../workspace';
import { INTERNAL, INVALID_PARAMS, INVALID_REQUEST, type Params, RpcError } from './connection';
import { answersOf, callOf, contentsOf, EDITS, fileOf, formOf, madeDiff, messageOf, plain, proposedDiff, resultOf } from './content';

/** What the editor said it can show (initialize) */
export interface EditorAbilities {
  /** Forms, which ask_user's questions become */
  questions: boolean;
  /** Notes beside the conversation */
  notices: boolean;
  /** The divider of a shortened conversation */
  compaction: boolean;
}

export interface EditorLink {
  can: EditorAbilities;
  update(update: Params): void;
  request(method: string, params: Params): Promise<unknown>;
  /** The conversation changed: what the list of sessions says of it */
  saved(info: { title: string }): void;
}

const MODES: { id: PermissionMode; name: string; description: string }[] = [
  { id: 'ask', name: 'Ask', description: 'Commands and edits ask first' },
  { id: 'acceptEdits', name: 'Accept edits', description: 'Edits in the folder run; commands still ask' },
  { id: 'auto', name: 'Auto', description: 'Runs on its own; risky actions still ask' },
  { id: 'plan', name: 'Plan', description: 'Only looks, then proposes a plan' },
  { id: 'bypass', name: 'Bypass', description: 'Runs everything without asking; only for a machine you can throw away' },
];

/** Tool calls that are shown as something else (a plan's steps, the plan itself, a form) */
const QUIET = new Set(['update_tasks', 'submit_plan', 'ask_user']);
/** How long a message waits for the MCP servers to start */
const SERVERS_WAIT_MS = 15_000;
/** A service that lists more models than this is no menu: only the ones you named are offered */
const MAX_LISTED = 60;

const isLocal = (type: string): boolean => type === 'ollama' || type === 'lmstudio';

type Of<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>;
type RunEnd = Of<'run_end'>;

interface Call {
  name: string;
  args: unknown;
  file?: string;
  /** What the file held before the call */
  before?: string | null;
}

export class EditorSession {
  readonly id: string;
  private busy = false;
  private cancelled = false;
  private readonly calls = new Map<string, Call>();
  /** The reply being written, and the thinking before it */
  private reply = '';
  private thought = '';
  private lastError = '';
  private accepted = false;
  private plan: PlanInfo | null = null;
  private title = '';
  private ends: ((ev: RunEnd) => void)[] = [];
  private stops: (() => void)[] = [];
  private compactionId = '';
  /** What the session cost, when every call of it has a known price */
  private usd: number | undefined;
  /** Models the services listed, by provider */
  private readonly listed = new Map<string, string[]>();
  private options = '';

  constructor(
    readonly app: AppHost,
    readonly cwd: string,
    private readonly link: EditorLink,
    /** The MCP servers, starting; resolves with what to say about those that did not */
    private readonly servers: Promise<string[]>,
  ) {
    this.id = app.runtime.foregroundId();
    app.events.on((sid, ev) => {
      if (sid === this.id) this.on(ev);
    });
    app.onConfig(() => this.optionsChanged());
    app.runtime.onModel(() => this.optionsChanged());
    this.title = this.session.title;
    this.options = JSON.stringify(this.configOptions());
  }

  private get session() {
    return this.app.store.get(this.id)!;
  }

  /** Once the editor knows the session: the commands, the models the local services have, how full the context is */
  begin(): void {
    this.link.update({ sessionUpdate: 'available_commands_update', availableCommands: this.commands() });
    if (this.session.messages.length) this.app.runtime.agentFor(this.id).emitContext();
    void this.listLocalModels();
  }

  // ---------- Messages ----------

  /** One message, until everything it started is done: why it stopped */
  async prompt(blocks: unknown): Promise<{ stopReason: string }> {
    if (this.busy) throw new RpcError(INVALID_REQUEST, 'Silo is still at work on the last message.');
    const message = messageOf(blocks, this.cwd);
    if (!message.text.trim() && !message.attachments.length) throw new RpcError(INVALID_PARAMS, 'The message is empty.');
    this.busy = true;
    this.cancelled = false;
    try {
      const notes = await Promise.race([this.servers, new Promise<string[]>((r) => setTimeout(r, SERVERS_WAIT_MS, []).unref()), this.stopped().then(() => [])]);
      for (const n of notes.splice(0)) this.note(n);
      if (this.cancelled) return { stopReason: 'cancelled' };
      // What went on by itself (a long command ended) comes first
      while (this.app.runtime.isRunning(this.id)) await this.nextEnd();
      return await this.run(message);
    } finally {
      this.busy = false;
      if (this.session.messages.length) this.link.saved({ title: this.session.title });
    }
  }

  /** Stops what is going on; the message answers `cancelled` once it has ended */
  cancel(): void {
    this.cancelled = true;
    this.app.runtime.stop(this.id);
    for (const f of this.stops.splice(0)) f();
  }

  private stopped(): Promise<void> {
    return new Promise((r) => this.stops.push(r));
  }

  private nextEnd(): Promise<RunEnd> {
    return new Promise((r) => this.ends.push(r));
  }

  private async run(message: ReturnType<typeof messageOf>): Promise<{ stopReason: string }> {
    let { text } = message;
    const [, name = '', args = ''] = SLASH_RE.exec(text.trim()) ?? [];
    if (name === 'compact') {
      const r = await this.app.runtime.agentFor(this.id).compactNow(args || undefined);
      if (!r.ok && !this.cancelled) this.say(r.error ?? 'Nothing was shortened.');
      return { stopReason: this.cancelled ? 'cancelled' : 'end_turn' };
    }
    let end: RunEnd | null = null;
    this.accepted = false;
    this.lastError = '';
    this.plan = null;
    if (name && this.app.commands.list().some((c) => c.name === name)) {
      const next = this.nextEnd();
      const r = (await this.app.invokeRpc('commands.run', [name, args])) as { error?: string; notice?: string; send?: string };
      if (r.error) throw new RpcError(INVALID_PARAMS, r.error);
      if (r.notice) this.say(r.notice);
      if (r.send) text = r.send;
      else if (!this.app.runtime.isRunning(this.id)) return { stopReason: 'end_turn' };
      else end = await next;
    }
    if (!end) {
      const next = this.nextEnd();
      const sent = this.app.runtime.send(this.id, text, message.attachments, message.blocks ? { blocks: message.blocks } : {});
      if (!sent.ok) throw new RpcError(INTERNAL, sent.error ?? 'The run could not start.');
      end = await next;
    }
    // A plan the user agrees to is built in the same turn
    while (end.reason === 'plan' && this.plan && !this.cancelled) {
      const next = this.nextEnd();
      if (!(await this.decide(this.plan))) return { stopReason: this.cancelled ? 'cancelled' : 'end_turn' };
      end = await next;
    }
    return this.over(end);
  }

  private over(end: RunEnd): { stopReason: string } {
    if (this.cancelled || end.reason === 'aborted') return { stopReason: 'cancelled' };
    // The message never got to the model: a hook refused it
    if (!this.accepted) throw new RpcError(INTERNAL, end.hook || this.lastError || 'A hook stopped the message.');
    if (end.reason === 'error') throw new RpcError(INTERNAL, this.lastError || 'The model call failed.');
    if (end.hook) this.note(end.hook);
    if (end.reason === 'max_turns') return { stopReason: 'max_turn_requests' };
    if (end.reason === 'loop') this.say('Stopped: the model made the same call again and again with the same result.');
    return { stopReason: 'end_turn' };
  }

  // ---------- What the agent does, as the editor shows it ----------

  private text(sessionUpdate: string, messageId: string, text: string): void {
    this.link.update({ sessionUpdate, messageId, content: { type: 'text', text } });
  }

  /** Words of Silo's own in the conversation, set apart from the model's */
  private say(text: string): void {
    this.text('agent_message_chunk', randomUUID(), `*${text.replace(/\*/g, '\\*')}*\n\n`);
  }

  private note(text: string): void {
    if (this.link.can.notices) this.link.update({ sessionUpdate: 'notice', severity: 'info', title: text });
    else this.say(text);
  }

  private on(ev: AgentEvent): void {
    switch (ev.type) {
      case 'user_message':
        this.accepted = true;
        if (ev.origin === 'goal' && this.session.goal?.reason) this.note(`Goal check ${this.session.goal.checks}, not met yet: ${this.session.goal.reason}`);
        break;
      case 'text_delta':
        this.text('agent_message_chunk', (this.reply ||= randomUUID()), ev.text);
        break;
      case 'text_done':
        this.reply = '';
        break;
      case 'thinking_delta':
        this.text('agent_thought_chunk', (this.thought ||= randomUUID()), ev.text);
        break;
      case 'thinking_done':
        this.thought = '';
        break;
      case 'reply_discarded':
        // What the editor has of the reply cannot be taken back
        if (this.reply) this.text('agent_message_chunk', this.reply, '\n\n');
        this.reply = this.thought = '';
        this.say('The connection broke; the reply starts over.');
        break;
      case 'tool_start':
        this.started(ev);
        break;
      case 'tool_end':
        this.ended(ev);
        break;
      case 'approval_request':
        void this.approve(ev);
        break;
      case 'question_request':
        void this.question(ev);
        break;
      case 'plan_proposed':
        this.plan = ev.plan;
        break;
      case 'tasks_updated':
        this.link.update({ sessionUpdate: 'plan', entries: ev.tasks.map((t) => ({ content: t.title, priority: 'medium', status: t.status })) });
        break;
      case 'cost':
        this.usd = ev.usd;
        break;
      case 'context':
        this.usage(ev.context.tokens, ev.context.limit);
        break;
      case 'compact_start':
        this.compactionId = randomUUID();
        if (this.link.can.compaction) this.link.update({ sessionUpdate: 'compaction_update', compactionId: this.compactionId, status: 'in_progress' });
        break;
      case 'compact_end':
        this.compacted(ev);
        break;
      case 'session_changed':
        this.renamed();
        break;
      case 'error':
        if (ev.kind === 'notice') this.note(ev.message);
        else this.lastError = ev.message;
        break;
      case 'run_end':
        this.reply = this.thought = '';
        if (ev.continued) break;
        this.renamed();
        for (const f of this.ends.splice(0)) f(ev);
        break;
    }
  }

  private usage(used: number, size: number): void {
    this.link.update({ sessionUpdate: 'usage_update', used: Math.max(0, Math.round(used)), size, ...(this.usd === undefined ? {} : { cost: { amount: this.usd, currency: 'USD' } }) });
  }

  private renamed(): void {
    const { title } = this.session;
    if (title === this.title || !this.session.messages.length) return;
    this.title = title;
    this.link.update({ sessionUpdate: 'session_info_update', title, updatedAt: new Date().toISOString() });
    this.link.saved({ title });
  }

  private compacted(ev: Of<'compact_end'>): void {
    const c = ev.compaction;
    if (this.link.can.compaction) {
      const status = c ? 'completed' : this.cancelled ? 'cancelled' : 'failed';
      this.link.update({ sessionUpdate: 'compaction_update', compactionId: this.compactionId, status, ...(c?.summary ? { summary: [{ type: 'text', text: c.summary }] } : {}), ...(ev.error ? { error: ev.error } : {}) });
    } else if (c) this.say(`Shortened the conversation to free context (${formatTokens(c.tokensBefore)} → ${formatTokens(c.tokensAfter)} tokens).`);
  }

  private started(ev: Of<'tool_start'>): void {
    if (QUIET.has(ev.name)) return;
    const file = EDITS.has(ev.name) ? fileOf(ev.name, ev.args, this.cwd) : undefined;
    this.calls.set(ev.id, { name: ev.name, args: ev.args, ...(file ? { file, before: contentsOf(file) } : {}) });
    this.link.update({ sessionUpdate: 'tool_call', toolCallId: ev.id, status: 'in_progress', ...callOf(ev.name, ev.args, this.cwd, ev.mcp) });
  }

  private ended(ev: Of<'tool_end'>): void {
    const call = this.calls.get(ev.id);
    if (!call) return;
    this.calls.delete(ev.id);
    const content = call.file && ev.ok ? madeDiff(call.name, call.args, call.file, call.before) : ev.ok ? resultOf(call.name, ev.result, ev.image) : [plain(ev.result)];
    // Another edit of the same file that waits its turn begins with what this one left
    if (call.file && ev.ok) for (const c of this.calls.values()) if (c.file === call.file) c.before = contentsOf(call.file);
    this.link.update({ sessionUpdate: 'tool_call_update', toolCallId: ev.id, status: ev.ok ? 'completed' : 'failed', content });
  }

  // ---------- What it asks ----------

  /** Asks for the user's choice: the option's id, or '' (none, the turn was cancelled, the editor could not ask) */
  private async choose(toolCall: Params, options: { optionId: string; name: string; kind: string }[]): Promise<string> {
    try {
      const r = (await this.link.request('session/request_permission', { toolCall, options })) as { outcome?: { outcome?: string; optionId?: string } } | null;
      const id = r?.outcome?.outcome === 'selected' ? r.outcome.optionId : '';
      return options.some((o) => o.optionId === id) ? id! : '';
    } catch (err) {
      if (!this.cancelled) this.note(`The editor could not ask for your permission: ${err instanceof Error ? err.message : String(err)}`);
      return '';
    }
  }

  private async approve(ev: Of<'approval_request'>): Promise<void> {
    const call = ev.callId ? this.calls.get(ev.callId) : undefined;
    const toolCallId = call ? ev.callId! : ev.id;
    const why = [ev.reason && `Why Silo asks: ${ev.reason}`, ev.note, ev.sandboxLine].filter(Boolean).join('\n\n');
    const words = { ...callOf(ev.name, call?.args ?? {}, this.cwd, ev.mcp), ...(call ? {} : { title: ev.detail.split('\n')[0] }) };
    // (what the title says whole is not said again)
    const shown = call?.file ? proposedDiff(call.name, call.args, call.file) : words.title === ev.detail ? [] : [plain(ev.detail, ev.name === 'bash' ? 'console' : '')];
    const content = [...(why ? [{ type: 'content', content: { type: 'text', text: why } }] : []), ...shown];
    const id = await this.choose({ toolCallId, status: 'pending', ...words, content }, [
      { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
      ...(ev.alwaysLabel ? [{ optionId: 'session', name: ev.alwaysLabel, kind: 'allow_always' }] : []),
      { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ]);
    const ok = id === 'once' || id === 'session';
    if (ok && call) this.link.update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });
    this.app.runtime.respondApproval(ev.id, ok, id === 'session');
  }

  private async question(ev: Of<'question_request'>): Promise<void> {
    let answers: unknown = null;
    try {
      const r = (await this.link.request('elicitation/create', { mode: 'form', ...formOf(ev.questions) })) as { action?: string; content?: unknown } | null;
      if (r?.action === 'accept') answers = answersOf(ev.questions, r.content);
    } catch {
      /* skipped */
    }
    this.app.runtime.respondQuestion(ev.id, answers);
  }

  /** Shows a plan and does what the user says: true when its build has begun */
  private async decide(plan: PlanInfo): Promise<boolean> {
    const toolCallId = `plan-${plan.id}`;
    const call = { toolCallId, title: plan.title, kind: 'switch_mode', content: [{ type: 'content', content: { type: 'text', text: plan.markdown } }] };
    this.link.update({ sessionUpdate: 'tool_call', status: 'pending', ...call });
    const id = await this.choose({ ...call, status: 'pending' }, [
      { optionId: 'build-acceptEdits', name: 'Build it, with edits allowed', kind: 'allow_always' },
      { optionId: 'build-ask', name: 'Build it, asking before each action', kind: 'allow_once' },
      { optionId: 'keep', name: 'Keep planning', kind: 'reject_once' },
    ]);
    const build = !this.cancelled && (id === 'build-acceptEdits' || id === 'build-ask');
    this.link.update({ sessionUpdate: 'tool_call_update', toolCallId, status: build ? 'completed' : 'failed' });
    this.plan = null;
    this.app.runtime.respondPlan(this.id, plan.id, build ? id : 'keep');
    return build;
  }

  // ---------- Its mode, model and effort ----------

  private config() {
    return this.app.configFor(this.id);
  }

  modes(): Params {
    return { currentModeId: this.config().permissionMode, availableModes: MODES };
  }

  setMode(id: unknown): void {
    if (!MODES.some((m) => m.id === id)) throw new RpcError(INVALID_PARAMS, `Silo has no mode "${String(id)}".`);
    this.app.setMode(this.cwd, id as PermissionMode);
  }

  /** The models to choose from, by the value the editor sends back */
  private models(): { group: string; name: string; options: { value: string; name: string; model: SessionModel }[] }[] {
    const cfg = this.config();
    const env = envOf(cfg);
    const now = modelOf(cfg);
    return providerNames(cfg).flatMap((group) => {
      const r = resolveProvider(cfg, group, env);
      const names = [...new Set([...(now.provider === group ? [now.model] : []), r.model, ...r.models, ...(this.listed.get(group) ?? [])])].filter(Boolean);
      // One that cannot answer is no choice: no key, or a server on this machine that is not running
      const there = !r.error && (!isLocal(r.type) || this.listed.has(group));
      if (!names.length || (!there && now.provider !== group)) return [];
      const shown = providerView(r).modelNames ?? {};
      return [{ group, name: r.label, options: names.map((model) => ({ value: `${group}/${model}`, name: shown[model] ?? model, model: { provider: group, model } })) }];
    });
  }

  configOptions(): Params[] {
    const cfg = this.config();
    const now = modelOf(cfg);
    const { effort } = providerView(resolveProvider(cfg, now.provider, envOf(cfg)));
    const groups = this.models().map((g) => ({ ...g, options: g.options.map(({ value, name }) => ({ value, name })) }));
    const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
    return [
      { id: 'mode', name: 'Mode', description: 'What runs without asking you', category: 'mode', type: 'select', currentValue: cfg.permissionMode, options: MODES.map(({ id, ...m }) => ({ value: id, ...m })) },
      ...(groups.length ? [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: `${now.provider}/${now.model}`, options: groups }] : []),
      ...(effort
        ? [{ id: 'effort', name: 'Effort', description: 'How much the model thinks', category: 'thought_level', type: 'select', currentValue: effort.chosen ?? 'default', options: [{ value: 'default', name: effort.default ? `Default (${effort.default})` : 'Default' }, ...effort.levels.map((l) => ({ value: l, name: cap(l) }))] }]
        : []),
    ];
  }

  setOption(id: unknown, value: unknown): void {
    if (id === 'mode') return this.setMode(value);
    const now = modelOf(this.config());
    if (id === 'model') {
      const picked = this.models().flatMap((g) => g.options).find((o) => o.value === value);
      if (!picked) throw new RpcError(INVALID_PARAMS, `Silo has no model "${String(value)}".`);
      return this.app.runtime.setModel(this.id, picked.model);
    }
    const effort = this.configOptions().find((o) => o.id === 'effort') as { options: { value: string }[] } | undefined;
    if (id !== 'effort' || !effort?.options.some((o) => o.value === value)) throw new RpcError(INVALID_PARAMS, `Silo has no ${String(id)} "${String(value)}".`);
    this.app.runtime.setModel(this.id, { provider: now.provider, model: now.model, ...(value === 'default' ? {} : { effort: value as SessionModel['effort'] }) });
  }

  /** Tells the editor when the mode, the model or the effort is another than it knows */
  private optionsChanged(): void {
    const configOptions = this.configOptions();
    const now = JSON.stringify(configOptions);
    if (now === this.options) return;
    const mode = (o: Params[]) => o.find((x) => x.id === 'mode')?.currentValue;
    if (mode(configOptions) !== mode(JSON.parse(this.options) as Params[])) this.link.update({ sessionUpdate: 'current_mode_update', currentModeId: mode(configOptions) });
    this.options = now;
    this.link.update({ sessionUpdate: 'config_option_update', configOptions });
  }

  /** A server on this machine has the models that were downloaded: they go into the menu */
  private async listLocalModels(): Promise<void> {
    const cfg = this.config();
    const env = envOf(cfg);
    const now = modelOf(cfg).provider;
    await Promise.all(
      providerNames(cfg).map(async (name) => {
        const r = resolveProvider(cfg, name, env);
        if (!isLocal(r.type) && name !== now) return;
        const models = await listModels(r, 4000).catch(() => []);
        if (models.length && models.length <= MAX_LISTED) this.listed.set(name, models);
      }),
    );
    this.optionsChanged();
  }

  // ---------- Commands and history ----------

  private commands(): Params[] {
    const cfg = this.config();
    const skills = skillsOn(loadSkills(this.cwd, this.app.appRoot), cfg.skillsOff).filter((s) => s.userInvocable && s.body);
    const all = [
      { name: 'compact', description: 'Summarise the conversation to free context', argsHint: 'what to keep in mind' },
      ...this.app.commands.list(),
      ...skills.map((s) => ({ name: s.name, description: s.description || `The skill ${s.name}`, argsHint: s.argumentHint })),
    ];
    return all.map((c) => ({ name: c.name, description: c.description, ...(c.argsHint ? { input: { hint: c.argsHint } } : {}) }));
  }

  /** The conversation so far, as it would have been told live */
  replay(): void {
    let n = 0;
    for (const it of toTranscript(this.session)) this.replayItem(it, `replay-${n++}`);
    if (this.session.tasks?.length) this.on({ type: 'tasks_updated', tasks: this.session.tasks });
  }

  private replayItem(it: TranscriptItem, id: string): void {
    if (it.role === 'user') this.text('user_message_chunk', id, it.text);
    else if (it.role === 'assistant') this.text('agent_message_chunk', id, it.text);
    else if (it.role === 'thinking') this.text('agent_thought_chunk', id, it.text);
    else if (it.role === 'plan') this.text('agent_message_chunk', id, `**${it.plan.title}**\n\n${it.plan.markdown}`);
    else if (it.role === 'compaction' && this.link.can.compaction) this.link.update({ sessionUpdate: 'compaction_update', compactionId: it.compaction.id, status: 'completed', summary: [{ type: 'text', text: it.compaction.summary }] });
    else if (it.role === 'tool' && !QUIET.has(it.name)) {
      let args: unknown = {};
      try {
        args = JSON.parse(it.args);
      } catch {
        /* as the model wrote it, and it was no JSON */
      }
      const file = EDITS.has(it.name) && it.ok ? fileOf(it.name, args, this.cwd) : undefined;
      // (what a written file replaced is not known any more)
      const content = file && it.name === 'edit_file' ? proposedDiff(it.name, args, file) : it.ok ? resultOf(it.name, it.result) : [plain(it.result)];
      this.link.update({ sessionUpdate: 'tool_call', toolCallId: id, status: it.ok ? 'completed' : 'failed', ...callOf(it.name, args, this.cwd), content });
    }
  }

  async close(): Promise<void> {
    this.cancel();
    await this.app.runQuit();
    await Promise.race([this.app.mcp?.close().catch(() => undefined), new Promise((r) => setTimeout(r, 3000).unref())]);
  }
}
