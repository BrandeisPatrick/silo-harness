// The live lines of the sidebar: what each sub-session on screen does or did, and what those of one session do together.
// Its events change its own line in place, so a child at work never draws the list anew.

import type { AgentEvent, SessionStatus } from '../../shared/types';
import type { SessionWork } from '../../shared/subagents';
import { bus } from '../bus.js';
import { rpc } from '../rpc.js';
import { asArgs, toolLabel } from '../tool-calls/index.js';
import { dayGroup, type Row } from './sidebar-model.js';
import { runLine } from './run-rows.js';
import { setSubLine, type SubLine } from './sidebar-rows.js';
import { familyLine, takeEvent, type Work, workFrom, type WorkLine, workLine } from './work-rows.js';

type SessionRow = Extract<Row, { kind: 'session' }>;

const isShell = (name: string): boolean => name === 'bash' || name === 'terminal_run';
/** "Runs npm test", "Read src/app.ts" */
function callWords(name: string, args: unknown): string {
  const l = toolLabel(name, asArgs(args));
  return `${isShell(name) ? 'Runs' : l.verb} ${l.arg}`.trim();
}

export interface WorkLinesDeps {
  list: HTMLElement;
  status(id: string): SessionStatus;
}

export function createWorkLines({ list, status }: WorkLinesDeps) {
  const works = new Map<string, Work>();
  let rows: SessionRow[] = [];
  /** Asked for already, so a session without work is not asked for at each drawing */
  const asked = new Set<string>();
  /** The live checks' work, in place of the app's */
  let fake: Record<string, SessionWork> | null = null;
  let ticking = 0;

  const isSub = (r: SessionRow): boolean => r.meta.origin === 'spawn';
  /** What came of it stays in the list for the day; the session itself keeps it for good */
  const recent = (at: number | undefined, now: number): boolean => !!at && dayGroup(at, now) === 'Today';

  function ownLine(r: SessionRow, now: number): WorkLine | null {
    const w = isSub(r) ? works.get(r.meta.id) : undefined;
    const line = w ? workLine(w, now) : null;
    return line && (line.state === 'running' || line.state === 'waiting' || recent(w!.endedAt, now)) ? line : null;
  }

  function stateOf(id: string): WorkLine['state'] {
    const st = status(id);
    return st.attention ? 'waiting' : st.running ? 'running' : works.get(id)?.failed !== undefined ? 'failed' : 'done';
  }

  /** The line of a row: where a run is, a sub-session's own work, else what the ones it started do together */
  function lineOf(r: SessionRow, now = Date.now()): SubLine | null {
    // (a step that asks: its run waits)
    const run = r.meta.run && runLine({ ...r.meta.run, ...(r.indicator?.kind === 'run' ? { state: r.indicator.state } : {}) });
    if (run) return { text: run, facts: '' };
    const own = ownLine(r, now);
    if (own || r.subs.length < 2) return own;
    const states = r.subs.map(stateOf);
    const live = states.some((s) => s === 'running' || s === 'waiting');
    return live || r.subs.some((id) => recent(works.get(id)?.endedAt, now)) ? { text: familyLine(states), facts: '' } : null;
  }

  const rowEl = (id: string): HTMLElement | null => list.querySelector<HTMLElement>(`.session-item[data-id="${CSS.escape(id)}"]`);
  function paint(r: SessionRow, now: number): void {
    const el = rowEl(r.meta.id);
    if (el && !el.classList.contains('renaming')) setSubLine(el, lineOf(r, now));
  }
  /** The rows that say something of this session: its own, and that of the one that started it */
  function paintFor(id: string): void {
    const now = Date.now();
    for (const r of rows) if (r.meta.id === id || r.subs.includes(id)) paint(r, now);
    clock();
  }

  async function ask(ids: string[]): Promise<void> {
    if (!ids.length) return;
    ids.forEach((id) => asked.add(id));
    const found = fake ?? (await rpc('sessions.work', ids).catch(() => null));
    if (!found) return;
    for (const id of ids) if (found[id]) works.set(id, workFrom(found[id], Date.now(), callWords));
    ids.forEach(paintFor);
  }

  /** The times of those at work go on, once a second, in place */
  function clock(): void {
    const live = rows.some((r) => isSub(r) && works.get(r.meta.id)?.since);
    if (live && !ticking) {
      ticking = window.setInterval(() => {
        const now = Date.now();
        for (const r of rows) if (isSub(r) && works.get(r.meta.id)?.since) paint(r, now);
      }, 1000);
    } else if (!live && ticking) ticking = (window.clearInterval(ticking), 0);
  }

  const subs = new Set<string>();
  bus.on('agent-event', (ev: AgentEvent, id) => {
    if (!subs.has(id)) return;
    const before = works.get(id) ?? { ms: 0, tokens: 0 };
    const after = takeEvent(before, ev, Date.now(), callWords);
    if (after === before) return;
    works.set(id, after);
    if (ev.type === 'run_end' && !fake) void ask([id]);
    else paintFor(id);
  });

  return {
    lineOf,
    /** The list was drawn with these rows */
    drawn(next: Row[]): void {
      rows = next.filter((r): r is SessionRow => r.kind === 'session');
      subs.clear();
      for (const r of rows) {
        if (isSub(r)) subs.add(r.meta.id);
        r.subs.forEach((id) => subs.add(id));
      }
      void ask([...subs].filter((id) => !asked.has(id)));
      clock();
    },
    fake(next: Record<string, SessionWork> | null): void {
      fake = next;
      works.clear();
      asked.clear();
      void ask([...subs]);
    },
  };
}
