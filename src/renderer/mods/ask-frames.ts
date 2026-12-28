// What the main process asks a mod's views: to handle a hook, or to answer a tool the agent called. Each request goes to
// the views that registered for it, in the order mod.json lists them, as a JSON-RPC request; the page's answer goes back.

import type { ModHookRequest } from '../../shared/hooks';
import type { ModInfo, ModToolRequest } from '../../shared/mods';
import { onPush, rpc } from '../rpc.js';
import { hookViewOrder, isEmptyHookResult } from './logic.js';

type Reply = { result?: unknown; error?: string; skipped?: string };
type PageMessage = { result?: unknown; error?: { message?: unknown } };

/** What a request needs to know of a frame */
export interface AskedFrame {
  id: number;
  view: string;
  /** Hook events it handles (harness.hooks.on) and tools it answers (harness.tools.on) */
  hooks: Set<string>;
  tools: Set<string>;
}

export interface AskFramesDeps<F extends AskedFrame> {
  ready(): Promise<unknown>;
  mod(key: string): ModInfo | undefined;
  /** The mod's frames that said hello */
  live(mod: string): F[];
  post(f: F, message: unknown): void;
  note(f: F, kind: 'request' | 'response' | 'error', method: string, id: string, error?: string): void;
}

/** A mod just turned on, or its page just saved, is still loading: how long a tool call waits for a view that answers it */
const LOAD_WAIT_MS = 5000;

/** Starts answering the main process; returns what takes a page's answers (false: not one to a request of ours). */
export function askFrames<F extends AskedFrame>(d: AskFramesDeps<F>): (frame: number, id: string | number, m: PageMessage) => boolean {
  const waiting = new Map<string, (m: PageMessage) => void>();
  let seq = 0;

  /** Sends one request to a frame and waits up to `ms` for its answer. */
  function ask(f: F, method: 'hook' | 'tool', params: unknown, ms: number): Promise<{ result?: unknown; error?: string } | 'timeout'> {
    const id = `${method}-${++seq}`;
    const key = `${f.id}:${id}`;
    d.note(f, 'request', method, id);
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        waiting.delete(key);
        d.note(f, 'error', method, id, 'no answer');
        resolve('timeout');
      }, ms);
      waiting.set(key, (m) => {
        window.clearTimeout(timer);
        waiting.delete(key);
        d.note(f, m.error ? 'error' : 'response', method, id, m.error ? String(m.error.message ?? '') : undefined);
        resolve(m.error ? { error: String(m.error.message ?? 'The handler failed') } : { result: m.result });
      });
      d.post(f, { jsonrpc: '2.0', id, method, params });
    });
  }

  const notOn = (mod: ModInfo | undefined, need: 'hooks' | 'tools'): boolean => !mod || mod.state !== 'on' || !mod.granted.includes(need);
  const seconds = (ms: unknown): number => Math.round(Number(ms) / 100) / 10;

  /** Every view of the mod that registered for the event, in manifest order, until one decides something. */
  async function runHook(req: ModHookRequest): Promise<Reply> {
    const mod = d.mod(req.mod);
    if (notOn(mod, 'hooks')) return { skipped: 'the mod is not on' };
    const views = hookViewOrder(mod!, d.live(req.mod), req.event);
    if (!views.length) return { skipped: `no view of the mod handles ${req.event} (a view registers with harness.hooks.on)` };
    const deadline = Date.now() + Math.max(1, Number(req.timeoutMs) || 10_000);
    let answered = false;
    let firstError: string | undefined;
    for (const f of views) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      const r = await ask(f, 'hook', { event: req.event, input: req.input }, left);
      if (r === 'timeout') continue;
      answered = true;
      if (r.error !== undefined) {
        firstError ??= r.error;
        continue;
      }
      if (!isEmptyHookResult(r.result)) return { result: r.result };
    }
    if (!answered) return { skipped: `no view answered within ${seconds(req.timeoutMs)} s` };
    return firstError !== undefined ? { error: firstError } : { result: null };
  }

  /** The first view, in manifest order, that answers the tool. Only one runs it: a call may change something. */
  async function runTool(req: ModToolRequest): Promise<Reply> {
    const start = Date.now();
    const deadline = start + Math.max(1, Number(req.timeoutMs) || 60_000);
    for (;;) {
      const mod = d.mod(req.mod);
      if (notOn(mod, 'tools')) return { skipped: 'the mod is not on' };
      const order = (mod!.manifest?.contributes?.views ?? []).map((v) => v.id);
      const f = d.live(req.mod).filter((x) => x.tools.has(req.tool)).sort((a, b) => order.indexOf(a.view) - order.indexOf(b.view))[0];
      if (f) {
        const r = await ask(f, 'tool', { tool: req.tool, input: req.input ?? {}, ...(req.sessionId ? { sessionId: req.sessionId } : {}) }, Math.max(1, deadline - Date.now()));
        return r === 'timeout' ? { skipped: `its page did not answer within ${seconds(req.timeoutMs)} s` } : r;
      }
      if (Date.now() - start >= LOAD_WAIT_MS || Date.now() >= deadline) return { skipped: `no view of the mod that is loaded answers ${req.tool} (a view answers with harness.tools.on; a tab only once it was opened)` };
      await new Promise((r) => window.setTimeout(r, 100));
    }
  }

  /** Runs a request once the mods are known, and sends back what came of it. */
  function relay<R extends { id: string }>(req: R, run: (req: R) => Promise<Reply>, done: 'mods.hookResult' | 'mods.toolResult'): void {
    void d
      .ready()
      .then(() => run(req))
      .catch((err: unknown): Reply => ({ error: err instanceof Error ? err.message : String(err) }))
      .then((reply) => rpc(done, req.id, reply).catch(() => undefined));
  }
  onPush('mods:hook', (req) => {
    if (typeof req?.id === 'string' && typeof req.mod === 'string' && typeof req.event === 'string') relay(req, runHook, 'mods.hookResult');
  });
  onPush('mods:tool', (req) => {
    if (typeof req?.id === 'string' && typeof req.mod === 'string' && typeof req.tool === 'string') relay(req, runTool, 'mods.toolResult');
  });

  return (frame, id, m) => {
    const take = waiting.get(`${frame}:${id}`);
    take?.(m);
    return !!take;
  };
}
