// The cards that sub-sessions wait for, in the session they work for: over its chat bar, one at a time, the one that
// waits longest first, each under the name of the session it comes from. It is the same card as in that session, so an
// answer here is the answer there. The keys that answer the card of the session on screen from the chat bar never reach
// these: they answer with the focus on them (↓ goes there while the session has no card of its own).

import type { AgentEvent, SessionMeta, SessionStatus } from '../../shared/types';
import { bus } from '../bus.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';
import { type CardDeps, createApprovals } from '../tool-calls/index.js';

type Card = Extract<AgentEvent, { type: 'approval_request' | 'question_request' }>;

export interface ChildCardsDeps {
  /** What a card needs of the window */
  cards: CardDeps;
  host: HTMLElement;
  currentId(): string;
  status(id: string): SessionStatus;
  /** The session on screen has a card of its own */
  ownCard(): boolean;
  show(id: string): Promise<unknown>;
}

export function createChildCards(d: ChildCardsDeps) {
  const { host } = d;
  let metas: SessionMeta[] = [];
  /** The cards that wait, the oldest first */
  let waits: { from: string; ev: Card }[] = [];
  /** Answered or ended: a list read a moment before may still have them */
  const over = new Set<string>();
  let shown = '';
  const holder = h('div', { class: 'child-card' });
  const link = h('button', { type: 'button', class: 'child-card-link' });
  const more = h('span', { class: 'child-card-more' });
  const head = h('div', { class: 'child-card-head', role: 'status' }, h('span', { class: 'child-card-icon', 'aria-hidden': 'true', html: icon('sub-session', 14) }), link, more);
  host.append(head, holder);

  const cards = createApprovals({
    ...d.cards,
    lastCard: () => null,
    addNode: (el) => holder.replaceChildren(el),
    endAssistant: () => {},
    finishThinking: () => {},
    scrollToBottom: () => {},
    settleRun: () => {},
    onWaiting: () => {},
    aside: { ownCard: d.ownCard },
  });

  const meta = (id: string): SessionMeta | undefined => metas.find((m) => m.id === id);
  /** Whether a session works for the one on screen: a sub-session of it, or of one of those */
  function inside(id: string): boolean {
    const seen = new Set<string>();
    for (let m = meta(id); m?.origin === 'spawn' && m.parentId && !seen.has(m.id); m = meta(m.parentId)) {
      if (m.parentId === d.currentId()) return true;
      seen.add(m.id);
    }
    return false;
  }

  function draw(): void {
    const first = waits[0];
    host.hidden = !first;
    if (first?.ev.id !== shown) {
      cards.dispose();
      holder.replaceChildren();
      shown = first?.ev.id ?? '';
      if (first?.ev.type === 'approval_request') cards.addApprovalCard(first.ev);
      else if (first) cards.addQuestionCard(first.ev);
    }
    if (!first) return;
    const name = meta(first.from)?.title ?? 'A sub-session';
    link.textContent = name;
    link.title = `Open ${name}`;
    link.onclick = () => void d.show(first.from);
    more.textContent = ` ${first.ev.type === 'question_request' ? 'asks you' : 'waits for you'}${waits.length > 1 ? ` · ${waits.length - 1} more after it` : ''}`;
    host.setAttribute('aria-label', `Card of the sub-session ${name}`);
  }

  function add(from: string, ev: Card): void {
    if (over.has(ev.id) || waits.some((w) => w.ev.id === ev.id)) return;
    waits.push({ from, ev });
    draw();
  }
  function drop(gone: (w: { from: string; ev: Card }) => boolean): void {
    for (const w of waits) if (gone(w)) over.add(w.ev.id);
    waits = waits.filter((w) => !over.has(w.ev.id));
    draw();
  }

  bus.on('agent-event', (ev, id) => {
    if (ev.type === 'approval_resolved' || ev.type === 'question_resolved') {
      over.add(ev.id);
      if (waits.some((w) => w.ev.id === ev.id)) drop((w) => w.ev.id === ev.id);
    } else if (ev.type === 'run_end') {
      if (waits.some((w) => w.from === id)) drop((w) => w.from === id);
    } else if ((ev.type === 'approval_request' || ev.type === 'question_request') && inside(id)) add(id, ev);
  });

  /** Another session is on screen, or the list has changed: the cards of those that work for it now */
  let looking = 0;
  async function look(): Promise<void> {
    const my = ++looking;
    waits = waits.filter((w) => inside(w.from));
    draw();
    const asking = metas.filter((m) => ['approval', 'question'].includes(d.status(m.id).attention ?? '') && inside(m.id) && !waits.some((w) => w.from === m.id));
    for (const m of asking) {
      const live = await rpc('sessions.live', m.id).catch(() => null);
      if (my !== looking) return;
      if (inside(m.id)) for (const ev of [...(live?.approvals ?? []), ...(live?.questions ?? [])]) add(m.id, ev);
    }
  }
  bus.on('sessions', (list) => {
    metas = list;
    void look();
  });
  bus.on('session-shown', () => void look());
  draw();

  return {
    /** What waits here, for the live checks */
    debug: () => waits.map((w) => ({ from: meta(w.from)?.title, name: w.ev.type === 'approval_request' ? w.ev.name : 'ask_user', shown: w.ev.id === shown })),
  };
}
