// Telemetry (docs/telemetry.md): the runs, model calls and tool calls of an app as OpenTelemetry spans and counters, sent to
// the address in `telemetry.endpoint`; without one nothing is even counted. Names, times, numbers, dollars and how it ended.
// Never a text: no prompt, answer, argument, result, path, session name or error message.

import { randomBytes } from 'node:crypto';
import type { AgentEvent, AppConfig } from '../../shared/types';
import { builtInToolNames } from '../agent';
import type { App } from '../app';
import { resolveProvider } from '../providers';
import { postTelemetry } from '../web';
import { hostOf } from './audit-line';

type Value = string | number | undefined;
type Attributes = Record<string, Value>;
interface Span {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: unknown[];
  status: { code?: number };
}
interface Sum {
  name: string;
  unit: string;
  attributes: Attributes;
  value: number;
}

const SOON_MS = 5000;
/** The server did not answer */
const AGAIN_MS = 60_000;
const POST_MS = 10_000;
/** At quit nobody waits longer than this */
const LAST_MS = 1500;
/** Spans that wait for a server that is away; the oldest go first */
const MOST = 2000;
const AT_ONCE = 500;

const [INSIDE, CLIENT] = [1, 3];
const FAILED = 2;
const COUNTERS: Record<string, string> = { 'silo.runs': '{run}', 'silo.model.calls': '{call}', 'silo.tokens': '{token}', 'silo.cost': 'USD', 'silo.tool.calls': '{call}' };

const id = (bytes: number): string => randomBytes(bytes).toString('hex');
const nano = (ms: number): string => `${Math.round(ms)}000000`;
const attributesOf = (a: Attributes): unknown[] =>
  Object.entries(a).flatMap(([key, v]) => (v === undefined || v === '' ? [] : [{ key, value: typeof v === 'string' ? { stringValue: v } : key.endsWith('.usd') ? { doubleValue: v } : { intValue: String(Math.round(v)) } }]));

/** What waits to be sent, and the counts since this process began */
export class TelemetryOut {
  private spans: Span[] = [];
  private readonly sums = new Map<string, Sum>();
  private readonly began = Date.now();
  private changed = false;
  private timer: NodeJS.Timeout | null = null;
  private sending: Promise<void> | null = null;
  private told = '';
  /** Given up at quit, what is on its way too */
  private ending = new AbortController();

  constructor(
    private readonly to: () => AppConfig['telemetry'],
    private readonly about: Attributes,
    private readonly soonMs = SOON_MS,
  ) {}

  on(): boolean {
    return Boolean(this.to()?.endpoint);
  }

  span(s: { trace: string; span?: string; parent?: string; name: string; kind?: number; from: number; to: number; failed?: boolean; attributes: Attributes }): void {
    if (!this.on()) return;
    this.spans.push({ traceId: s.trace, spanId: s.span ?? id(8), ...(s.parent ? { parentSpanId: s.parent } : {}), name: s.name, kind: s.kind ?? INSIDE, startTimeUnixNano: nano(s.from), endTimeUnixNano: nano(Math.max(s.from, s.to)), attributes: attributesOf(s.attributes), status: s.failed ? { code: FAILED } : {} });
    if (this.spans.length > MOST) this.spans.splice(0, this.spans.length - MOST);
    this.timer ??= this.later(this.soonMs);
  }

  add(name: keyof typeof COUNTERS, value: number, attributes: Attributes): void {
    if (!this.on() || !(value > 0)) return;
    const key = JSON.stringify([name, attributes]);
    const sum = this.sums.get(key) ?? { name, unit: COUNTERS[name], attributes, value: 0 };
    sum.value += value;
    this.sums.set(key, sum);
    this.changed = true;
    this.timer ??= this.later(this.soonMs);
  }

  private later(ms: number): NodeJS.Timeout {
    const t = setTimeout(() => void this.send(), ms);
    t.unref?.();
    return t;
  }

  /** Sends what waits; one at a time */
  send(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    return (this.sending ??= this.post().finally(() => {
      this.sending = null;
      if ((this.spans.length || this.changed) && !this.timer) this.timer = this.later(this.told ? AGAIN_MS : this.soonMs);
    }));
  }

  private async post(): Promise<void> {
    const to = this.to();
    if (!to?.endpoint) {
      this.spans = [];
      this.changed = false;
      return;
    }
    const resource = { attributes: attributesOf(this.about) };
    const scope = { name: 'silo-harness' };
    const spans = this.spans.splice(0, AT_ONCE);
    const sums = this.changed;
    this.changed = false;
    const { signal } = this.ending;
    const [a, b] = await Promise.all([
      spans.length ? postTelemetry(to, 'traces', { resourceSpans: [{ resource, scopeSpans: [{ scope, spans }] }] }, POST_MS, signal) : null,
      sums ? postTelemetry(to, 'metrics', { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics: this.metrics() }] }] }, POST_MS, signal) : null,
    ]);
    // (what the server does not take is not offered again; the counters go on from where they are)
    if (a?.again) this.spans.unshift(...spans);
    if (b?.again) this.changed = true;
    const error = signal.aborted ? `${new URL(to.endpoint).host} did not answer in time` : ((a ?? b)?.error ?? '');
    // (at quit it is said with what is lost)
    if (error && error !== this.told && !signal.aborted) console.warn(`[telemetry] ${error}`);
    this.told = error;
  }

  private metrics(): unknown[] {
    const now = nano(Date.now());
    return Object.keys(COUNTERS).flatMap((name) => {
      const dataPoints = [...this.sums.values()].filter((s) => s.name === name).map((s) => ({ attributes: attributesOf(s.attributes), startTimeUnixNano: nano(this.began), timeUnixNano: now, ...(name === 'silo.cost' ? { asDouble: s.value } : { asInt: String(s.value) }) }));
      return dataPoints.length ? [{ name, unit: COUNTERS[name], sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints } }] : [];
    });
  }

  /** At quit: what waits and what is on its way have a moment, unless the server was just away. What is lost then is said. */
  async close(): Promise<void> {
    const { signal } = this.ending;
    const last = setTimeout(() => this.ending.abort(), LAST_MS);
    await this.sending;
    while ((this.spans.length || this.changed) && !this.told && !signal.aborted) await this.send();
    clearTimeout(last);
    this.ending = new AbortController();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const left = [this.spans.length ? `${this.spans.length} span${this.spans.length === 1 ? '' : 's'}` : '', this.changed ? 'the last counts' : ''].filter(Boolean).join(' and ');
    if (left && this.on()) console.warn(`[telemetry] Not sent: ${left}. ${this.told}`);
  }
}

interface Going {
  trace: string;
  span: string;
  parent?: string;
  from: number;
  calls: Map<string, number>;
}

/** A tool's name. One nothing was decided about may be no tool at all, but words of the model's: those are not passed on */
const toolName = (name: string, decided: boolean): string => (decided || builtInToolNames().includes(name) ? name : 'unknown');

/** Tells `out` what happens in the app until the returned function is called */
export function measure(app: App, out: TelemetryOut): () => void {
  const going = new Map<string, Going>();

  const onEvent = (session: string, ev: AgentEvent): void => {
    const now = Date.now();
    const run = going.get(session);
    switch (ev.type) {
      case 'run_start': {
        // A sub-session's run is part of the run that started it
        const above = going.get(app.store.get(session)?.parentId ?? '');
        going.set(session, { trace: above?.trace ?? id(16), span: id(8), parent: above?.span, from: now, calls: new Map() });
        return;
      }
      case 'cost': {
        const c = ev.call;
        if (!c) return;
        const model = { 'gen_ai.request.model': c.model };
        const cacheRead = Math.min(c.cacheReadTokens ?? 0, c.promptTokens);
        const cacheWrite = Math.min(c.cacheWriteTokens ?? 0, c.promptTokens - cacheRead);
        out.span({ trace: run?.trace ?? id(16), parent: run?.span, name: `chat ${c.model}`, kind: CLIENT, from: now - (c.ms ?? 0), to: now, attributes: { 'gen_ai.operation.name': 'chat', ...model, 'server.address': service(app.configFor(session), c.model), 'gen_ai.usage.input_tokens': c.promptTokens, 'gen_ai.usage.output_tokens': c.completionTokens, 'silo.usage.cache_read_tokens': cacheRead, 'silo.usage.cache_write_tokens': cacheWrite, 'silo.cost.usd': c.usd, 'silo.purpose': c.for, 'gen_ai.conversation.id': session } });
        out.add('silo.model.calls', 1, { ...model, purpose: c.for });
        out.add('silo.tokens', c.promptTokens - cacheRead - cacheWrite, { ...model, type: 'input' });
        out.add('silo.tokens', cacheRead, { ...model, type: 'cache_read' });
        out.add('silo.tokens', cacheWrite, { ...model, type: 'cache_write' });
        out.add('silo.tokens', c.completionTokens, { ...model, type: 'output' });
        out.add('silo.cost', c.usd ?? 0, model);
        return;
      }
      case 'tool_start':
        run?.calls.set(ev.id, now);
        return;
      case 'call_unseen':
      case 'tool_end': {
        if (!run) return;
        const d = ev.decided;
        const outcome = d?.ok ? (ev.ok ? 'ok' : 'failed') : !d || d.by === 'stop' ? 'not run' : 'refused';
        const tool = toolName(ev.name, Boolean(d));
        const from = ev.type === 'call_unseen' ? now : ev.durationMs !== undefined ? now - ev.durationMs : (run.calls.get(ev.id) ?? now);
        if (ev.type === 'tool_end') run.calls.delete(ev.id);
        out.span({ trace: run.trace, parent: run.span, name: `execute_tool ${tool}`, from, to: now, failed: outcome === 'failed', attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': tool, 'silo.outcome': outcome, 'silo.decided_by': d?.by, 'gen_ai.conversation.id': session } });
        out.add('silo.tool.calls', 1, { 'gen_ai.tool.name': tool, outcome });
        return;
      }
      case 'run_end': {
        if (!run) return;
        going.delete(session);
        const outcome = ev.hook ? 'hook' : ev.reason;
        const r = ev.result;
        out.span({ trace: run.trace, span: run.span, parent: run.parent, name: 'invoke_agent', from: run.from, to: now, failed: outcome === 'error', attributes: { 'gen_ai.operation.name': 'invoke_agent', 'silo.outcome': outcome, 'silo.mode': app.configFor(session).permissionMode, 'silo.model_calls': r?.modelCalls, 'silo.tool_calls': r?.toolCalls, 'silo.cost.usd': r?.usd, 'gen_ai.conversation.id': session } });
        out.add('silo.runs', 1, { outcome });
        return;
      }
    }
  };
  return app.events.on((session, ev) => {
    if (!out.on()) return void going.clear();
    try {
      onEvent(session, ev);
    } catch (err) {
      console.warn('[telemetry] an event could not be counted:', err);
    }
  });
}

/** The host a model of the session answered at; another provider's (`models`) is not looked for */
function service(cfg: AppConfig, model: string): string | undefined {
  try {
    const p = resolveProvider(cfg);
    return p.model === model ? hostOf(p.baseURL) : undefined;
  } catch {
    return undefined;
  }
}

export function setupTelemetry(app: App, version: string, source: string): void {
  const out = new TelemetryOut(() => app.config().telemetry, { 'service.name': 'silo-harness', 'service.version': version, 'service.instance.id': id(16), 'silo.source': source, 'os.type': process.platform });
  const off = measure(app, out);
  app.onQuit(() => {
    off();
    return out.close();
  });
}
