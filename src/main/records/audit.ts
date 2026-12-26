// What the audit log is told of an app: its runs, each tool call with what let it run, changed modes, settings, rules,
// trust and keys, deleted sessions. It listens to the events and changes there are; what only another feature knows (a
// signature, a plugin, a phone's link) that feature notes itself, through the 'audit' service.

import type { AgentEvent, AppConfig } from '../../shared/types';
import type { AuditNote } from '../../shared/records';
import type { App } from '../app';
import { onKeyChange } from '../platform';
import { resolveProvider } from '../providers';
import type { Session } from '../sessions';
import { settingsChanges } from './audit-changes';
import { hostOf, targetOf } from './audit-line';
import { auditOn } from './audit-on';
import { retentionAtWork } from './retention';

type Note = (n: AuditNote, always?: boolean) => void;

interface Going {
  run: string;
  started: number;
  /** The run's line is written once its message says who sent it */
  told: boolean;
  /** Its tool calls that have started: what each is about */
  calls: Map<string, string>;
}

/** Notes what happens in the app until it quits. `run`: the name of the one run there is (`silo run`). */
export function follow(app: App, note: Note, run?: string): () => void {
  const going = new Map<string, Going>();

  /** Where it happened and with what */
  const about = (id: string): Pick<AuditNote, 'session' | 'folder' | 'mode' | 'model' | 'provider'> => {
    const cfg = app.configFor(id);
    const used = provider(cfg);
    return { session: id, folder: app.store.get(id)?.cwd ?? cfg.workingDirectory, mode: cfg.permissionMode, ...used };
  };
  const began = (id: string, g: Going, origin?: string) => {
    if (g.told) return;
    g.told = true;
    note({ event: 'run.start', ...about(id), run: g.run, plugin: app.store.get(id)?.flow?.plugin, parent: app.store.get(id)?.parentId, origin: origin ?? app.store.get(id)?.origin });
  };

  const onEvent = (id: string, ev: AgentEvent): void => {
    if (ev.type === 'run_start') {
      going.set(id, { run: run ?? ev.timing ?? '', started: Date.now(), told: false, calls: new Map() });
      return;
    }
    const g = going.get(id);
    if (!g) return;
    switch (ev.type) {
      case 'user_message':
        return began(id, g, ev.origin);
      case 'tool_start':
        began(id, g);
        g.calls.set(ev.id, targetOf(ev.name, ev.args));
        return;
      case 'call_unseen':
      case 'tool_end': {
        const d = ev.decided;
        const target = ev.type === 'call_unseen' ? targetOf(ev.name, ev.args) : g.calls.get(ev.id);
        if (ev.type === 'tool_end') g.calls.delete(ev.id);
        note({ event: 'tool', ...about(id), run: g.run, tool: ev.name, target, decision: d ? (d.ok ? 'allowed' : d.by === 'stop' ? 'not run' : 'refused') : 'not run', by: d?.by, rule: d?.rule, hook: d?.hook, from: d?.from, scope: d?.scope, ...(d?.ok ? { ok: ev.ok, ms: ev.type === 'tool_end' ? ev.durationMs : undefined } : {}) });
        return;
      }
      case 'run_end':
        began(id, g);
        going.delete(id);
        note({ event: 'run.end', ...about(id), run: g.run, reason: ev.hook ? 'hook' : ev.reason, ms: Date.now() - g.started, count: counts(ev) });
        return;
    }
  };

  const off = [
    app.events.on((id, ev) => {
      try {
        onEvent(id, ev);
      } catch (err) {
        console.warn('[audit] an event could not be noted:', err);
      }
    }),
    app.store.onMutation((s: Session, op) => {
      if (op.kind === 'mode') note({ event: 'mode', session: s.id, folder: s.cwd, value: op.mode });
      // (a new session nobody wrote in comes and goes with the window)
      if (op.kind === 'delete' && s.messages.length && !retentionAtWork()) note({ event: 'session.delete', session: s.id, folder: s.cwd, change: 'deleted' });
    }),
    onKeyChange((target, change) => note({ event: 'key', target, change })),
    settings(app, note),
  ];
  return () => off.forEach((f) => f());
}

function counts(ev: Extract<AgentEvent, { type: 'run_end' }>): Record<string, number> | undefined {
  const r = ev.result;
  if (!r) return undefined;
  return { modelCalls: r.modelCalls, toolCalls: r.toolCalls, blocked: r.blocked, tokens: r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite, ...(r.usd === undefined ? {} : { usd: r.usd }) };
}

function provider(cfg: AppConfig): { model?: string; provider?: string } {
  try {
    const p = resolveProvider(cfg);
    return { model: p.model, provider: hostOf(p.baseURL) };
  } catch {
    return {};
  }
}

/**
 * The settings, without what the project on screen sets: moving between projects changes the app's config and no setting.
 * (The app's own folder has no project file.)
 */
function settings(app: App, note: Note): () => void {
  let known = app.configIn(app.userData);
  return app.onConfig(() => {
    const now = app.configIn(app.userData);
    const was = known;
    known = now;
    try {
      // The change that turns the log off is the last thing in it
      const always = auditOn(was);
      settingsChanges(was, now, (n) => note(n, always));
    } catch (err) {
      console.warn('[audit] a change of the settings could not be noted:', err);
    }
  });
}
