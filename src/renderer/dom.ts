// Small DOM helpers shared by the renderer modules.

import { icon } from './icons.js';

/** The element with this id; the window's markup is static, so a missing one is a bug worth throwing for. */
export function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

type Attrs = Record<string, string | number | boolean | undefined | null>;

/** Creates an element. String children are inserted as text, never as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c);
  }
  return el;
}

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0;pointer-events:none' });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

const copyTimers = new WeakMap<HTMLElement, number>();

/**
 * Copies text and flips the button to a check (and "Copied" if it has a text label) for 1.5s.
 * The button's markup is expected to be `icon + optional <span>label</span>`.
 */
export async function copyWithFeedback(btn: HTMLElement, text: string): Promise<void> {
  const ok = await writeClipboard(text);
  if (!ok) return;
  const label = btn.querySelector('span');
  const size = Number(btn.querySelector('svg')?.getAttribute('width')) || 16;
  const prev = copyTimers.get(btn);
  if (prev) window.clearTimeout(prev);
  btn.classList.add('copied');
  btn.querySelector('svg')?.remove();
  btn.insertAdjacentHTML('afterbegin', icon('check', size));
  if (label) label.textContent = 'Copied';
  copyTimers.set(
    btn,
    window.setTimeout(() => {
      btn.classList.remove('copied');
      btn.querySelector('svg')?.remove();
      btn.insertAdjacentHTML('afterbegin', icon('copy', size));
      if (label) label.textContent = 'Copy';
      copyTimers.delete(btn);
    }, 1500),
  );
}

export function basename(p: string): string {
  const clean = p.replace(/\/+$/, '');
  const i = clean.lastIndexOf('/');
  return i >= 0 ? clean.slice(i + 1) : clean;
}

export function dirname(p: string): string {
  const clean = p.replace(/\/+$/, '');
  const i = clean.lastIndexOf('/');
  return i > 0 ? clean.slice(0, i + 1) : i === 0 ? '/' : '';
}

/** "14ms", "1.2s", "45s", "2m 05s" */
export function formatDuration(ms: number): string {
  if (ms < 100) return `${Math.max(1, Math.round(ms))}ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

/** "842", "12.4k", "124k", "1.2M" */
export function formatCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

/** An error from the main process as the user should read it: without Electron's "Error invoking remote method" wrapping */
export function cleanError(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^(?:Error:\s*)+/, '');
}

/** "512 B", "4.2 KB", "230 KB", "1.6 MB" (1 KB = 1024 bytes) */
export function formatBytes(n: number): string {
  const b = Math.max(0, Math.round(Number(n) || 0));
  if (b < 1000) return `${b} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = b / 1024;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)} ${units[u]}`;
}

/**
 * Whether the user can see a card in the transcript, so that a key may answer it: no dialog over the window, no page in
 * the transcript's place (its box is empty then), and some of the card inside the part that is scrolled into view.
 */
export function cardSeen(card: HTMLElement): boolean {
  return cardPlace(card) === 'seen';
}

/** `hidden`: behind a dialog or a page. `scrolled`: only scrolled out of view (a scroll brings it back). */
export function cardPlace(card: HTMLElement): 'seen' | 'scrolled' | 'hidden' {
  if (!card.isConnected || document.querySelector('dialog[open]')) return 'hidden';
  const r = card.getBoundingClientRect();
  if (!r.width || !r.height) return 'hidden';
  const box = card.closest('.transcript')?.getBoundingClientRect();
  const shown = Math.min(r.bottom, box?.bottom ?? window.innerHeight) - Math.max(r.top, box?.top ?? 0);
  return shown >= Math.min(r.height, 40) ? 'seen' : 'scrolled';
}

/**
 * A key pressed here is for the chat. In the side bar and in the side pane Esc and ⌘↵ are that place's own (they leave
 * the search, close a form, commit), so they answer no card and no plan that waits beside it.
 */
export function chatHasKeys(t: EventTarget | null): boolean {
  return !(t instanceof Element && t.closest('.sidebar, .side-pane'));
}

/** A list of the chat bar (commands, files) is open: its keys (↓, Tab, Esc) are its own */
export function composerListOpen(): boolean {
  return document.querySelector('.slash-menu:not([hidden])') !== null;
}

/** The chat bar holds words for the agent: no command, and no note for the project's instructions */
export function composerWords(): boolean {
  return /^[^/#\s]/.test(byId<HTMLTextAreaElement>('input').value.trim());
}

export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'submit', 'range', 'color'].includes(el.type);
  return (el as HTMLElement).isContentEditable === true;
}

/** Fields of one line, where Enter has nothing else to do */
const ONE_LINE = /^(?:text|password|number|search|url|email|tel|date|time)$/;

/**
 * The keys of every form: Enter in a one-line field does what its main button does, ⌘Enter does it from anywhere in it
 * (and ⌘S, for who writes a file). Escape goes back, and never further than the form.
 */
export function formKeys(form: HTMLElement, go: () => void, leave?: () => void): void {
  form.addEventListener('keydown', (e) => {
    if (e.isComposing || e.defaultPrevented || e.altKey) return;
    const cmd = e.metaKey || e.ctrlKey;
    const oneLine = e.target instanceof HTMLInputElement && ONE_LINE.test(e.target.type);
    if (e.key === 'Enter' ? cmd || (oneLine && !e.shiftKey) : e.key === 's' && cmd) {
      e.preventDefault();
      e.stopPropagation();
      go();
    } else if (e.key === 'Escape' && leave) {
      e.preventDefault();
      e.stopPropagation();
      leave();
    }
  });
}

/** A press beside the dialog closes it: one that begins there, not the end of a selection that was dragged past its edge */
export function closeOutside(dialog: HTMLDialogElement): void {
  let outside = false;
  dialog.addEventListener('pointerdown', (e) => (outside = e.target === dialog));
  dialog.addEventListener('click', (e) => {
    if (outside && e.target === dialog) dialog.close();
  });
}
