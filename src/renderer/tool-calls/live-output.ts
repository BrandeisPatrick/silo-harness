// What a command prints while it runs: its last five lines under the live line, the last few hundred in the opened row,
// and the quiet button that lets it go on in the background. The text comes from the command, so it is only ever text.

import { h } from '../dom.js';
import { fileLines } from './blocks.js';
import { stripCwd } from './paths.js';

export interface Printed {
  text: string;
  /** Lets the command go on in the background, when it can by now */
  toBackground?: () => void;
}

/** Lines under a row that is shut */
const FEW = 5;

/** Under a line's words: the last lines of `p` (`few`), and the button. Without `p` both go. */
export function showPrinted(summary: HTMLElement, p: Printed | undefined, few = true): void {
  let out = summary.querySelector<HTMLElement>(':scope > .live-out');
  const last = p && few ? fileLines(stripCwd(p.text)).filter((l) => l.trim()).slice(-FEW).join('\n') : '';
  if (!last) out?.remove();
  else {
    if (!out) summary.append((out = h('span', { class: 'live-out' })));
    if (out.textContent !== last) out.textContent = last;
  }
  let btn = summary.querySelector<HTMLButtonElement>(':scope > .live-leave');
  const go = p?.toBackground;
  if (!go) btn?.remove();
  else {
    if (!btn) summary.append((btn = h('button', { type: 'button', class: 'live-leave', title: 'The command goes on in the Terminal pane, and the agent goes on too (⌃B)' }, 'Run in background', h('kbd', {}, '⌃B'))));
    btn.onclick = (e) => {
      // (the line under it opens and shuts at a click)
      e.preventDefault();
      e.stopPropagation();
      go();
    };
  }
  summary.classList.toggle('has-live', Boolean(last || go));
}

/** The same in an opened row: all there is, at its end unless the user scrolled up in it. Without `p` it goes. */
export function showPrintedIn(body: HTMLElement, p: Printed | undefined): void {
  let out = body.querySelector<HTMLElement>(':scope > .out.live');
  const text = p ? stripCwd(p.text).replace(/\n$/, '') : '';
  if (!text) return void out?.remove();
  if (!out) body.append((out = h('div', { class: 'out live' }, h('pre', {}))));
  const pre = out.querySelector('pre')!;
  if (pre.textContent === text) return;
  const atEnd = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
  pre.textContent = text;
  if (atEnd) pre.scrollTop = pre.scrollHeight;
}
