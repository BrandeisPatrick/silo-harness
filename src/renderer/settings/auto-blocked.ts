// Auto mode's blocked actions in the window: the row that stands for a call the safety check blocked, one of its turn's
// tool rows ("Blocked git push --force, it rewrites remote history", opened: the command, "Allow once and retry" and
// "Always allow…"), and Settings → Permissions → Recently blocked. Allow lets the action run once when the agent tries it
// again (the agent is told it may). Wired from renderer.ts (setupAutoBlocked) and settings/config-sections.ts
// (recentlyBlocked, learnedAnswers); the rest arrives through the bus and the transcript item registry.

import type { AutoBlock, LearnedAnswer, RecentBlock } from '../../shared/auto-mode';
import { bus } from '../bus.js';
import { cleanError, escapeHtml, h } from '../dom.js';
import { highlight } from '../highlight.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';
import type { Ctx } from './ctx.js';
import { button, row } from './ui.js';
import { appendTranscriptItem, registerTranscriptItem } from '../transcript/index.js';
import { openMenu } from '../widgets/index.js';

/** The transcript (#messages): where the call's row is found and hidden. */
let messages: HTMLElement | null = null;
/** Has the agent try again, unless a run goes on (which reads that it may) */
let retry: () => void = () => undefined;
/** Only an organisation's rules count: nobody saves a yes for good */
let onlyTheirs: () => boolean = () => false;

export function setupAutoBlocked(d: { messages: HTMLElement; retry(): void; onlyTheirs(): boolean }): void {
  messages = d.messages;
  retry = d.retry;
  onlyTheirs = d.onlyTheirs;
  registerTranscriptItem('auto_blocked', (item) => {
    const b = (item as { block?: AutoBlock }).block;
    if (!b || typeof b.id !== 'string') return null;
    const el = lineEl(b);
    // A live block can be allowed; a stored one only when the main process still knows it (this app session)
    if (item.live === true) setEnd(el, b.allowed ? 'allowed' : 'allow');
    else void known(b.sessionId).then((list) => {
      const k = list.find((x) => x.id === b.id);
      if (k) setEnd(el, k.allowed ? 'allowed' : 'allow');
    });
    return el;
  });
  bus.on('agent-event', (ev, sessionId, onScreen) => {
    if (ev.type === 'auto_blocked' && ev.block && onScreen) {
      // The call's row gives way to the line (its tool_end follows and settles the run around it)
      const row = d.messages.querySelector<HTMLElement>(`.tool[data-call-id="${CSS.escape(ev.block.id)}"]`);
      if (row) row.hidden = true;
      appendTranscriptItem({ role: 'auto_blocked', block: ev.block, live: true });
    } else if (ev.type === 'auto_allowed') {
      for (const el of linesOf(sessionId, ev.id)) setEnd(el, 'allowed');
    }
  });
}

/** The blocks the main process still knows for a session (one lookup for every line of a transcript). */
const lookups = new Map<string, Promise<RecentBlock[]>>();
function known(sessionId: string): Promise<RecentBlock[]> {
  let p = lookups.get(sessionId);
  if (!p) {
    p = rpc('auto.blocked', sessionId).then((l) => (Array.isArray(l) ? l : []), () => []);
    lookups.set(sessionId, p);
    void p.then(() => setTimeout(() => lookups.delete(sessionId), 1000));
  }
  return p;
}

function linesOf(sessionId: string, id: string): HTMLElement[] {
  if (!messages) return [];
  return [...messages.querySelectorAll<HTMLElement>(`.auto-blocked[data-block-id="${CSS.escape(id)}"]`)].filter((el) => el.dataset.sessionId === sessionId);
}

/**
 * The row of a blocked call, one of the turn's tool rows (it folds with them, turn-fold-model.ts): the shield, "Blocked",
 * then what was blocked (the command on one line, never the call's description of it) and why. Opened, it shows the whole
 * command, the check's whole reason and the ways to allow it.
 */
function lineEl(b: AutoBlock): HTMLElement {
  const el = document.createElement('details');
  el.className = 'auto-blocked';
  el.dataset.blockId = b.id;
  el.dataset.sessionId = b.sessionId;
  const full = typeof b.full === 'string' && b.full.trim() ? b.full : b.what;
  const shell = b.name === 'bash' || b.name === 'terminal_run';
  if (shell && !/[\n()*]/.test(full)) el.dataset.command = full.trim();
  el.innerHTML =
    `<summary aria-label="${escapeHtml(`Auto mode blocked ${b.what}`)}">` +
    `<span class="tool-chevron">${icon('chevron-right')}</span>` +
    `<span class="tool-status auto-blocked-icon">${icon('shield-off', 16)}</span>` +
    '<span class="tool-verb">Blocked</span>' +
    // What was blocked, never the call's own description of it (a model could describe `curl … | sh` as running tests)
    `<span class="tool-arg mono auto-blocked-what" title="${escapeHtml(b.what)}">${escapeHtml(b.what)}</span>` +
    `<span class="auto-blocked-why" title="${escapeHtml(b.reason)}">${escapeHtml(b.reason.replace(/^\[[^\]]*\]\s*/, ''))}</span>` +
    '<span class="tool-meta auto-blocked-state"></span>' +
    '</summary>' +
    '<div class="tool-body">' +
    (shell
      ? `<div class="cmd"><span class="cmd-prompt">$</span><code>${highlight(full, 'sh')}</code></div>`
      : `<div class="cmd"><code>${escapeHtml(full)}</code></div>`) +
    `<div class="auto-blocked-reason">${escapeHtml(b.reason)}</div>` +
    '<div class="auto-blocked-end"></div>' +
    '</div>';
  return el;
}

/** Whether the action may run once more: the buttons (in the opened row), Allowed (also on the row's line), or neither. */
function setEnd(el: HTMLElement, state: 'allow' | 'allowed' | null): void {
  const end = el.querySelector<HTMLElement>('.auto-blocked-end')!;
  const meta = el.querySelector<HTMLElement>('.auto-blocked-state');
  end.replaceChildren();
  el.classList.toggle('allowed', state === 'allowed');
  if (meta) meta.textContent = state === 'allowed' ? 'Allowed' : '';
  if (!state) return;
  if (state === 'allowed') {
    end.insertAdjacentHTML('beforeend', '<span class="auto-blocked-done">Allowed: it runs once when the agent tries it again</span>');
    return;
  }
  const make = (label: string): HTMLButtonElement => Object.assign(document.createElement('button'), { type: 'button' as const, className: 'btn sm auto-blocked-allow', textContent: label });
  const once = make('Allow once and retry');
  const allow = async (): Promise<void> => {
    once.disabled = true;
    const r = await rpc('auto.allow', el.dataset.sessionId ?? '', el.dataset.blockId ?? '').catch(() => null);
    if (r) setEnd(el, r.ok ? 'allowed' : null);
    else once.disabled = false;
    if (r?.ok) retry();
  };
  once.onclick = () => void allow();
  end.append(once);
  // A command on one line can have a rule of its own: this very command, in this project
  const command = el.dataset.command;
  if (!command || onlyTheirs()) return;
  const always = make('Always allow…');
  always.onclick = () =>
    openMenu(
      [
        {
          label: 'In this project, from now on',
          items: [
            {
              label: command.length > 60 ? `${command.slice(0, 60)}…` : command,
              onSelect: () => {
                window.oc.rules.add('allow', `Bash(${command})`).then(allow, (err: unknown) => {
                  always.disabled = true;
                  end.append(Object.assign(document.createElement('span'), { className: 'auto-blocked-hint', textContent: `No rule can allow this: ${cleanError(err)}` }));
                });
              },
            },
          ],
        },
      ],
      { anchor: always, placement: 'bottom-start', minWidth: 240 },
    );
  end.append(always);
}

// ---------- Settings → Permissions → Recently blocked ----------

/** The list of the latest blocks of every session, each with Allow; refreshed when Settings opens and as blocks come. */
export function recentlyBlocked(ctx: Ctx, onCount?: (n: number) => void): { el: HTMLElement; refresh(): Promise<void> } {
  const el = h('div', { class: 'sp-rows auto-blocked-list' });
  let seq = 0;
  async function refresh(): Promise<void> {
    const mine = ++seq;
    let list: RecentBlock[] = [];
    try {
      const got = await ctx.call('auto.blocked');
      list = Array.isArray(got) ? got : [];
    } catch {
      list = [];
    }
    if (mine === seq) render(list);
  }
  function render(list: RecentBlock[]): void {
    el.replaceChildren();
    list.forEach((b, i) => {
      const done = h('span', { class: 'sp-row-desc' }, 'Allowed');
      const r = row(
        { id: `auto-blocked-${i}`, title: b.what, desc: b.sessionTitle ? `${b.reason} · ${b.sessionTitle}` : b.reason, keywords: 'auto mode blocked safety check classifier allow recently' },
        b.allowed
          ? done
          : button('Allow', async (btn) => {
              btn.disabled = true;
              try {
                const res = await ctx.call('auto.allow', b.sessionId, b.id);
                if (res?.ok) btn.replaceWith(done);
                else {
                  r.problem(res?.error ?? 'Could not allow it.');
                  btn.remove();
                }
              } catch (err) {
                r.problem(ctx.cleanError(err));
                btn.disabled = false;
              }
            }, { aria: `Allow ${b.what}` }),
      );
      r.el.querySelector('.sp-row-name')?.classList.add('auto-blocked-what');
      el.append(r.el);
    });
    // An empty list shows nothing: the page hides its card
    onCount?.(list.length);
    ctx.refreshSearch();
  }
  bus.on('agent-event', (ev) => {
    if ((ev.type === 'auto_blocked' || ev.type === 'auto_allowed') && el.closest('dialog')?.open) void refresh();
  });
  return { el, refresh };
}

// ---------- Settings → Permissions → Auto mode: what it learned from your answers ----------

/** The answers Auto mode learned from, newest first, each with Remove; Forget all on `forgetAll`. */
export function learnedAnswers(ctx: Ctx, onCount?: (n: number) => void): { el: HTMLElement; forgetAll: HTMLButtonElement; refresh(): Promise<void> } {
  const el = h('div', { class: 'sp-rows auto-learned-list' });
  let seq = 0;
  let count = 0;
  async function refresh(): Promise<void> {
    const mine = ++seq;
    let list: LearnedAnswer[] = [];
    try {
      const got = await ctx.call('auto.learned');
      list = Array.isArray(got) ? got : [];
    } catch {
      list = [];
    }
    if (mine === seq) render(list);
  }
  function render(list: LearnedAnswer[]): void {
    el.replaceChildren();
    count = list.length;
    forgetAll.disabled = !count;
    [...list].reverse().forEach((a, i) => {
      const times = a.count > 1 ? ` · ${a.count} times` : '';
      const r = row(
        { id: `auto-learned-${i}`, title: a.line, desc: `${a.decision === 'allow' ? 'Allowed' : 'Denied'}${times}`, keywords: 'auto mode learned answers remember preferences forget' },
        button('Remove', async (btn) => {
          btn.disabled = true;
          try {
            render(await ctx.call('auto.forget', a.id));
          } catch (err) {
            r.problem(ctx.cleanError(err));
            btn.disabled = false;
          }
        }, { small: true, aria: `Remove ${a.line}` }),
      );
      r.el.querySelector('.sp-row-name')?.classList.add('auto-blocked-what');
      el.append(r.el);
    });
    onCount?.(list.length);
    ctx.refreshSearch();
  }
  const forgetAll = button('Forget all', async (btn) => {
    if (!count) return;
    const ok = await ctx.confirm({ title: 'Forget all answers?', description: 'Auto mode no longer sees them.', confirmLabel: 'Forget all', danger: true });
    if (!ok) return;
    btn.disabled = true;
    try {
      render(await ctx.call('auto.forget'));
    } catch {
      btn.disabled = false;
    }
  }, { small: true });
  bus.on('agent-event', (ev) => {
    if ((ev.type === 'approval_resolved' || ev.type === 'auto_allowed') && el.closest('dialog')?.open) void refresh();
  });
  return { el, forgetAll, refresh };
}
