// Draws a Picture (flow-model.ts): a card for every step, a box around a group, and the lines between them. Every card
// keeps its element while its step is there, and only what changed is written, so a run that reports several times a
// second moves no focus, no scroll position and nothing the user has open. What a card opens is handed in as an element.

import { escapeHtml, h } from '../dom.js';
import { type Card, columnsOf, type Mark, neighbour, type Picture, place, type Placed, type Row } from './flow-model.js';

/** The small mark in front of a name, 16px: a ring, an arc that turns, a filled circle with a tick. Its colours are flows.css. */
const MARKS: Record<Mark, string> = {
  todo: '<circle cx="8" cy="8" r="5.5"/>',
  running: '<circle class="flow-track" cx="8" cy="8" r="5.5"/><path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5"/>',
  paused: '<circle cx="8" cy="8" r="5.5"/><path d="M6.75 6.25v3.5M9.25 6.25v3.5"/>',
  waiting: '<circle cx="8" cy="8" r="4.5"/>',
  done: '<circle class="flow-solid" cx="8" cy="8" r="6.25"/><path class="flow-cut" d="M5.5 8.25l1.75 1.75 3.25-3.5"/>',
  failed: '<circle class="flow-solid" cx="8" cy="8" r="6.25"/><path class="flow-cut" d="M6.1 6.1l3.8 3.8M9.9 6.1l-3.8 3.8"/>',
  skipped: '<path d="M4.75 8h6.5"/>',
  stopped: '<circle cx="8" cy="8" r="5.5"/><path d="M6.25 6.25h3.5v3.5h-3.5z"/>',
};

export const markHtml = (mark: Mark): string => `<svg class="flow-mark ${mark}" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${MARKS[mark]}</svg>`;

export interface GraphDeps {
  /** Scrolls, and gives the drawing its width */
  scroller: HTMLElement;
  /** A click or ↵ on a card */
  open(id: string): void;
  /** What stands in a card below its lines, the same elements as long as it is the same; `open`: the user opened it */
  more(id: string): { els: HTMLElement[]; open: boolean };
}

/** A card's elements and what was last written into each */
interface Drawn {
  li: HTMLElement;
  main: HTMLButtonElement;
  more: HTMLElement;
  parts: Record<'mark' | 'name' | 'who' | 'note' | 'time', HTMLElement>;
  wrote: Map<string, string>;
}

export function createGraph({ scroller, open, more }: GraphDeps) {
  const el = h('div', { class: 'flow-graph' });
  const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  lines.setAttribute('class', 'flow-lines');
  lines.setAttribute('aria-hidden', 'true');
  const list = h('ol', { class: 'flow-steps' });
  el.append(lines, list);

  const cards = new Map<string, Drawn>();
  const groups = new Map<string, { li: HTMLElement; title: HTMLElement; time: HTMLElement; list: HTMLElement; more: HTMLElement }>();
  let picture: Picture | null = null;
  let placed: Placed | null = null;
  let drewLines = '';

  function makeCard(id: string): Drawn {
    const part = (name: string): HTMLElement => h('span', { class: `flow-${name}` });
    const parts = { mark: part('state'), name: part('name'), who: part('who'), note: part('note'), time: part('time') };
    const main = h('button', { type: 'button', class: 'flow-main', 'data-step': id }, parts.mark, parts.name, parts.note, parts.who, parts.time);
    const moreEl = h('div', { class: 'flow-more' });
    main.onclick = () => open(id);
    sizes.observe(moreEl);
    return { li: h('li', { class: 'flow-card' }, main, moreEl), main, more: moreEl, parts, wrote: new Map() };
  }

  /** Writes only what is not there already */
  function write(d: Drawn, key: string, value: string, set: (v: string) => void): void {
    if (d.wrote.get(key) === value) return;
    d.wrote.set(key, value);
    set(value);
  }

  function drawCard(c: Card): Drawn {
    let d = cards.get(c.id);
    if (!d) cards.set(c.id, (d = makeCard(c.id)));
    const { main, parts } = d;
    write(d, 'mark', c.mark, () => {
      parts.mark.innerHTML = markHtml(c.mark);
      d!.li.dataset.state = c.mark;
    });
    // "Command npm test": what kind of step it is, then its line
    write(d, 'who', JSON.stringify([c.who, c.code]), () => {
      parts.who.replaceChildren(c.who, ...(c.code ? [' ', h('code', {}, c.code)] : []));
      parts.who.title = c.code ?? c.who;
    });
    for (const key of ['name', 'note', 'time'] as const) {
      write(d, key, c[key], (v) => {
        parts[key].textContent = v;
        // A cut line is whole under the pointer
        if (key !== 'time') parts[key].title = v;
      });
    }
    write(d, 'used', c.used, (v) => (parts.time.title = v));
    write(d, 'bad', String(c.bad), () => parts.note.classList.toggle('bad', c.bad));
    write(d, 'label', c.label, (v) => main.setAttribute('aria-label', v));
    write(d, 'current', String(c.current), () => (c.current ? main.setAttribute('aria-current', 'true') : main.removeAttribute('aria-current')));
    const { els, open: isOpen } = more(c.id);
    arrange(d.more, els);
    const opens = typeof c.opens === 'string' ? c.opens : 'entries' in c.opens ? 'list' : 'session';
    write(d, 'opens', opens, (v) => (main.dataset.opens = v));
    const folds = opens === 'text' || opens === 'list';
    write(d, 'expanded', folds ? String(isOpen) : '', (v) => (v ? main.setAttribute('aria-expanded', v) : main.removeAttribute('aria-expanded')));
    return d;
  }

  function drawGroup(r: Extract<Row, { group: string }>): HTMLElement {
    let g = groups.get(r.group);
    if (!g) {
      const title = h('span', { class: 'flow-group-name' });
      const time = h('span', { class: 'flow-time' });
      const inner = h('ol', { class: 'flow-steps' });
      const moreEl = h('div', { class: 'flow-more' });
      sizes.observe(moreEl);
      g = { li: h('li', { class: 'flow-group' }, h('div', { class: 'flow-group-head' }, title, time), inner, moreEl), title, time, list: inner, more: moreEl };
      groups.set(r.group, g);
    }
    if (g.title.textContent !== r.title) {
      g.title.textContent = r.title;
      g.title.title = r.title;
      g.list.setAttribute('aria-label', r.title);
    }
    if (g.time.textContent !== r.time) g.time.textContent = r.time;
    if (g.li.dataset.state !== r.mark) g.li.dataset.state = r.mark;
    arrange(g.list, r.cards.map((c) => drawCard(c).li));
    arrange(g.more, r.signs ? more(r.group).els : []);
    return g.li;
  }

  /** Puts the elements in order; one that is in its place is not touched (it may have the focus) */
  function arrange(parent: HTMLElement, items: HTMLElement[]): void {
    for (const child of [...parent.children]) if (!items.includes(child as HTMLElement)) child.remove();
    items.forEach((item, i) => {
      if (parent.children.item(i) !== item) parent.insertBefore(item, parent.children.item(i));
    });
  }

  function draw(next: Picture, name: string): void {
    picture = next;
    if (list.getAttribute('aria-label') !== name) list.setAttribute('aria-label', name);
    const ids = new Set(next.rows.flatMap((r) => ('card' in r ? [r.card.id] : [r.group, ...r.cards.map((c) => c.id)])));
    arrange(list, next.rows.map((r) => ('card' in r ? drawCard(r.card).li : drawGroup(r))));
    for (const [id, d] of cards) {
      if (ids.has(id)) continue;
      sizes.unobserve(d.more);
      cards.delete(id);
    }
    for (const [id, g] of groups) {
      if (ids.has(id)) continue;
      sizes.unobserve(g.more);
      groups.delete(id);
    }
    el.classList.toggle('live', next.live);
    layout();
  }

  /** The cards get their widths, are measured, and everything takes its place. */
  function layout(): void {
    const width = scroller.clientWidth;
    if (!picture || !width || !el.isConnected) return;
    const cols = columnsOf(picture, width);
    const put = (e: HTMLElement | SVGElement, key: 'left' | 'top' | 'width' | 'height', px: number): void => {
      if (e.style[key] !== `${px}px`) e.style[key] = `${px}px`;
    };
    for (const [id, c] of cols.cards) {
      const { li } = cards.get(id)!;
      put(li, 'width', c.width);
      if (li.dataset.shape !== c.shape) li.dataset.shape = c.shape;
    }
    const high = new Map([...cols.cards.keys()].map((id) => [id, cards.get(id)!.main.offsetHeight + cards.get(id)!.more.offsetHeight + 2]));
    const now = place(picture, cols, (id) => high.get(id) ?? groups.get(id)?.more.offsetHeight ?? 0);
    placed = now;
    const box = (e: HTMLElement, id: string, inside?: string): void => {
      const b = now.boxes.get(id)!;
      // A card in a group is placed from the inside of the group's border
      const from = inside ? now.boxes.get(inside)! : null;
      put(e, 'left', b.x - (from ? from.x + 1 : 0));
      put(e, 'top', b.y - (from ? from.y + 1 : 0));
      put(e, 'width', b.w);
      put(e, 'height', b.h);
    };
    for (const r of picture.rows) {
      if ('card' in r) box(cards.get(r.card.id)!.li, r.card.id);
      else {
        box(groups.get(r.group)!.li, r.group);
        for (const c of r.cards) box(cards.get(c.id)!.li, c.id, r.group);
      }
    }
    put(el, 'width', now.width);
    put(el, 'height', now.height);
    drawLines(now);
  }

  function drawLines(p: Placed): void {
    const html =
      p.downs.map((l) => `<g class="flow-down${l.reached ? ' reached' : ''}"><path d="${l.d}"/><path class="flow-tip" d="M${l.head.x - 4} ${l.head.y - 6}h8L${l.head.x} ${l.head.y}z"/></g>`).join('') +
      // Those in use last: they lie over the others
      [...p.loops]
        .sort((a, b) => Number(a.used) - Number(b.used))
        .map((l) => `<g class="flow-loop${l.used ? ' used' : ''}"><path d="${l.d}"/><path class="flow-tip" d="M${l.head.x + 6} ${l.head.y - 4}v8L${l.head.x} ${l.head.y}z"/><text x="${l.label.x}" y="${l.label.y}" dominant-baseline="central">${escapeHtml(l.label.text)}</text></g>`)
        .join('');
    const key = `${p.width} ${p.height} ${html}`;
    if (key === drewLines) return;
    drewLines = key;
    lines.setAttribute('width', String(p.width));
    lines.setAttribute('height', String(p.height));
    lines.innerHTML = html;
  }

  // The pane's width, and what stands open in a card (a note being written, a list that grew)
  const sizes = new ResizeObserver(() => layout());
  sizes.observe(scroller);

  el.addEventListener('keydown', (e) => {
    const from = (e.target as HTMLElement).closest<HTMLElement>('.flow-main')?.dataset.step;
    if (!from || !placed || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const to = neighbour(placed, from, e.key);
    if (to) focus(to);
  });

  function focus(id: string): void {
    cards.get(id)?.main.focus();
  }

  return {
    el,
    draw,
    layout,
    focus,
    /** Scrolls a card into view, when it is not */
    reveal: (id: string) => (cards.get(id)?.li ?? groups.get(id)?.more)?.scrollIntoView({ block: 'nearest' }),
    /** For the live checks: what is drawn where */
    debug: () => placed && { width: placed.width, height: placed.height, boxes: [...placed.boxes.values()], downs: placed.downs.length, loops: placed.loops.map((l) => ({ used: l.used, label: l.label.text, d: l.d })) },
  };
}
