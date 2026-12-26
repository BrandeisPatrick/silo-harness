// Tool rows, and the runs of them that fold into one line. With Tool activity set to Summary (the default) every run of
// calls in a turn, a single call included, is one quiet `.tool-group` line ("npm test", "Read 3 files, ran 2
// commands"), with the thinking between the calls inside it; opened, it shows the rows (a lone row of a finished run
// opens with it). An edit or a write stands on a line of its own that names its file ("Edited cart.js  +4 −2"): it never
// folds into the calls around it, only the changes of one file in a row do (splitRun in tool-activity.ts). With Every
// call only runs of three or more reads, searches, listings and MCP calls fold, as they always did. A run is whatever
// stands between two other things (a reply, a waiting approval or question card, answers, a plan, an image, a notice),
// so a stored session folds the same way. An answered approval leaves no line of its own: the call's row says what was
// decided.

import type { AppConfig, FileChange, SandboxMark } from '../../shared/types';
import { statHtml } from '../widgets/index.js';
import { icon, isIconName, type IconName } from '../icons.js';
import { activityWords, CHANGES, fileName, oneCall, splitRun } from './tool-activity.js';
import { createAnswers } from './answers.js';
import { mcpParts } from './labels.js';
import { showPrinted } from './live-output.js';
import { createToolCard, rowWords, type ToolCard } from './tool-card.js';
import { mcpFoldWords } from '../mcp/index.js';
import { escapeHtml } from '../dom.js';

export interface ToolGroupsDeps {
  /** The transcript the rows and groups live in */
  messages: HTMLElement;
  config(): AppConfig | undefined;
  /** A run is going on in the session on screen: its last run of calls is live */
  running(): boolean;
  /** Appends a node to the transcript (transcript.ts); the streaming reply and the thinking block are closed first */
  addNode(el: HTMLElement): void;
  endAssistant(): void;
  finishThinking(): void;
  scrollToBottom(): void;
  /**
   * A call drawn as a line of its own rather than a tool row (session_send: "Messaged …", session-messages.ts), or
   * null. Its element is not a .tool, so it never folds into a run of calls; the approval card attaches to it as usual.
   */
  ownRow?(name: string, args: unknown): ToolCard | null;
  /** Lets the running command of this call go on in the background */
  toBackground(call: string): void;
}

export function createToolGroups({ messages: messagesEl, config, running, addNode, endAssistant, finishThinking, scrollToBottom, ownRow, toBackground }: ToolGroupsDeps) {
  /** The rows of the calls in flight, by call id */
  const toolCards = new Map<string, ToolCard>();
  let lastToolCard: ToolCard | null = null;
  const cardByEl = new WeakMap<HTMLElement, ToolCard>();

  function summaryMode(): boolean {
    return (config()?.toolActivity ?? 'summary') !== 'all';
  }

  /** Whether a top-level node can be part of a run of calls */
  function foldable(n: Element): boolean {
    const c = n.classList;
    if (c.contains('tool-group') || c.contains('thinking')) return true;
    if (c.contains('tool')) return summaryMode() || c.contains('groupable');
    // An approval belongs with its call once it is decided; while it waits it stays in the open, under the run
    return summaryMode() && c.contains('approval') && c.contains('done');
  }

  function groupCards(group: Element): ToolCard[] {
    return [...group.querySelectorAll<HTMLElement>(':scope > .group-body > .tool')].filter((el) => !el.hidden).map((el) => cardByEl.get(el)).filter((c): c is ToolCard => Boolean(c));
  }

  /**
   * The group is the run of the turn going on now: nothing but thinking, approval cards or hidden rows came after it. One
   * with a call that has not ended is live whatever stands after it (a note that the mode changed): in the past tense it
   * would tell of a command that still waits for its card.
   */
  function liveGroup(group: Element): boolean {
    if (!running() || !summaryMode()) return false;
    if (groupCards(group).some((c) => c.running)) return true;
    for (let n = group.nextElementSibling; n; n = n.nextElementSibling) {
      if (n.classList.contains('thinking') || n.classList.contains('approval') || n.classList.contains('question-card') || n.classList.contains('rule-saved') || (n as HTMLElement).hidden) continue;
      return false;
    }
    return true;
  }

  function updateGroup(group: Element | null): void {
    if (!group) return;
    const cards = groupCards(group);
    const live = liveGroup(group);
    // Opened while live, the line is the heading of the list under it, in the present ("Running 2 commands"): the
    // row of the call in flight is right there, so the line does not repeat it
    const heading = live && (group as HTMLDetailsElement).open;
    const tense = heading ? 'present' : 'past';
    const verb = group.querySelector<HTMLElement>(':scope > summary > .group-verb')!;
    const arg = group.querySelector<HTMLElement>(':scope > summary > .group-arg')!;
    const calls = cards.map((c) => ({
      name: c.name,
      path: typeof c.args.path === 'string' ? c.args.path : undefined,
      created: c.created,
      url: typeof c.args.url === 'string' ? c.args.url : undefined,
      denied: c.outcome === 'denied',
      notRun: c.outcome === 'not-run',
      failed: c.outcome === 'failed',
      stopped: c.outcome === 'interrupted',
      server: mcpParts(c.name)?.server,
      ...rowWords(c.el),
    }));
    const words = activityWords(calls, { tense });
    // A run of MCP calls from one or two servers: "Used docs and files", and "tracker needs sign-in" for its failure
    const mcpFold = mcpFoldWords(
      cards.map((c) => ({ server: mcpParts(c.name)?.server, outcome: c.outcome, problem: c.problem })),
      { tense },
    );
    // While the run goes on, the shut line reads like the row of the call in flight; opened, it heads the list; once the
    // run is over, what the run did. The icon is the call in flight's while it is live, open or shut.
    const flight = live ? (cards.filter((c) => c.running).pop() ?? cards[cards.length - 1]) : undefined;
    const now = heading ? undefined : flight;
    // One call: the line names it ("npm test", and "exit 1" on its right)
    const one = !live && calls.length === 1 ? oneCall(calls[0]) : null;
    if (now) {
      const rowVerb = now.el.querySelector<HTMLElement>(':scope > summary > .tool-verb');
      const rowArg = now.el.querySelector<HTMLElement>(':scope > summary > .tool-arg');
      verb.textContent = rowVerb?.textContent ?? '';
      verb.classList.toggle('mono', Boolean(rowVerb?.classList.contains('mono')));
      arg.textContent = rowArg?.textContent ?? '';
      arg.classList.toggle('mono', Boolean(rowArg?.classList.contains('mono')));
    } else if (one) {
      verb.textContent = one.verb;
      verb.classList.remove('mono');
      arg.textContent = one.what;
      arg.classList.toggle('mono', !one.verb && !calls[0].server);
    } else {
      // The changes of one file name it
      const file = cards.every((c) => CHANGES.has(c.name)) && typeof cards[0]?.args.path === 'string' ? fileName(cards[0].args.path) : '';
      verb.textContent = mcpFold.text ?? (file && !words.denied ? words.text.split(' ')[0] : words.text);
      verb.classList.remove('mono');
      arg.textContent = file;
      arg.classList.remove('mono');
    }
    group.classList.toggle('live', live);
    showPrinted(group.querySelector<HTMLElement>(':scope > summary')!, now?.printed);
    // The icon of the call in flight while the run goes on, then the first kind's
    const iconOf = (c: ToolCard | undefined) => c?.el.dataset.icon ?? '';
    const want = flight ? iconOf(flight) : iconOf(cards[0]);
    const kind: IconName = isIconName(want) ? (want as IconName) : 'files';
    const groupIcon = group.querySelector<HTMLElement>(':scope > summary > .group-icon')!;
    if ((groupIcon.dataset.kind ?? 'files') !== kind) {
      groupIcon.dataset.kind = kind;
      groupIcon.innerHTML = icon(kind);
    }
    // A live line shimmers (styles.css) instead of spinning; a group of reads in Every call spins as it always did
    const busy = !summaryMode() && cards.some((c) => c.running);
    const failed = cards.filter((c) => c.outcome === 'failed').length;
    // A folded run says "N failed" in red on its right; a group of reads (Every call) marks its icon, as it always did
    groupIcon.className = `group-icon${busy ? ' spin' : failed && !summaryMode() ? ' err' : ''}`;
    // On the right: the lines edits and writes added and removed, then what failed and what was denied
    let added = 0;
    let removed = 0;
    for (const c of cards) {
      added += c.diff?.added ?? 0;
      removed += c.diff?.removed ?? 0;
    }
    const meta: string[] = [];
    if (added || removed) meta.push(`<span class="group-stat">${statHtml(added, removed)}</span>`);
    if (failed) meta.push(`<span class="group-failed meta-err">${escapeHtml(mcpFold.failed ?? (one?.how || `${failed} failed`))}</span>`);
    else if (one?.how) meta.push(`<span class="group-denied">${escapeHtml(one.how)}</span>`);
    if (words.denied) meta.push(`<span class="group-denied">${words.denied} denied</span>`);
    if (words.notRun) meta.push(`<span class="group-denied">${words.notRun} not run</span>`);
    // Auto mode's safety check of the call in flight (renderer.ts markChecking): the shut line says so, as its row does
    if (now?.el.classList.contains('checking')) meta.unshift('<span class="tool-check">Checking…</span>');
    group.querySelector(':scope > summary > .group-meta')!.innerHTML = meta.join(' ');
    const summary = group.querySelector<HTMLElement>(':scope > summary')!;
    summary.setAttribute('aria-label', [now || one ? `${verb.textContent} ${arg.textContent}`.trim() : (mcpFold.text ?? words.text), ...meta.map((m) => m.replace(/<[^>]+>/g, ''))].join(', '));
    syncCap(group);
  }

  /** An opened list longer than the cap scrolls; its last row fades out until the end is reached (styles.css). */
  function syncCap(group: Element): void {
    const body = group.querySelector<HTMLElement>(':scope > .group-body');
    if (!body || !(group as HTMLDetailsElement).open) return;
    const more = body.scrollHeight - body.scrollTop - body.clientHeight > 2;
    body.classList.toggle('more', more);
  }

  function createGroup(): HTMLDetailsElement {
    const group = document.createElement('details');
    group.className = 'tool-group';
    // A finished line that stands for one call opens straight to that call's details. Not a live one: more calls can
    // join it, and that row would stay open among them.
    group.addEventListener('toggle', () => {
      // A live line's words follow it: the call in flight while shut, the heading of the list while open
      if (group.classList.contains('live')) updateGroup(group);
      // A turn's only group, unfolded, shows its calls as the card's rows (turn-fold.ts): no row opens by itself
      if (!group.open || group.classList.contains('flat')) return;
      const cards = groupCards(group);
      if (cards.length === 1 && !group.classList.contains('live')) cards[0].el.open = true;
      syncCap(group);
    });
    group.innerHTML =
      `<summary><span class="tool-chevron">${icon('chevron-right')}</span><span class="group-icon">${icon('files')}</span>` +
      `<span class="tool-verb group-verb"></span><span class="tool-arg group-arg"></span><span class="tool-meta group-meta"></span></summary><div class="group-body"></div>`;
    const body = group.querySelector<HTMLElement>(':scope > .group-body')!;
    body.addEventListener('scroll', () => syncCap(group), { passive: true });
    // A row opened to its output (or shut again) changes the list's height
    body.addEventListener('toggle', () => syncCap(group), true);
    // With Every call nothing is folded by default
    group.open = !summaryMode();
    return group;
  }

  /** Puts `nodes` in this order right after `after` (or first in `parent`), moving only those that are not there yet. */
  function placeAfter(parent: Element, after: Element | null, nodes: Element[]): void {
    let cursor = after;
    for (const n of nodes) {
      const next = cursor ? cursor.nextElementSibling : parent.firstElementChild;
      if (next !== n) {
        if (cursor) cursor.after(n);
        else parent.prepend(n);
      }
      cursor = n;
    }
  }

  /**
   * Makes the run of calls around `anchor` (a row, a decided approval, a group, a thinking block) look as it should:
   * a group for each part of it (splitRun) that has enough calls, the rows in the open where it has not. Thinking before
   * the first call and after the last stays outside. Only what is out of place moves.
   */
  function settleRun(anchor: Element): void {
    const top = anchor.parentElement?.classList.contains('group-body') ? anchor.closest('.tool-group')! : anchor;
    if (top.parentElement !== messagesEl || !foldable(top)) return;
    let first = top;
    let last = top;
    while (first.previousElementSibling && foldable(first.previousElementSibling)) first = first.previousElementSibling;
    while (last.nextElementSibling && foldable(last.nextElementSibling)) last = last.nextElementSibling;
    const tops: Element[] = [];
    for (let n: Element | null = first; n; n = n === last ? null : n.nextElementSibling) tops.push(n);
    const groups = tops.filter((n) => n.classList.contains('tool-group'));
    const items = tops.flatMap((n) => (n.classList.contains('tool-group') ? [...n.querySelector(':scope > .group-body')!.children] : [n]));
    const before = first.previousElementSibling;
    const isCall = (n: Element) => n.classList.contains('tool');
    const calls = items.filter((n) => isCall(n) && !(n as HTMLElement).hidden) as HTMLElement[];
    const parts = splitRun(calls.map((c) => ({ name: c.dataset.tool ?? '', path: c.dataset.path })));
    const folds = parts.map((p) => p.length >= (CHANGES.has(calls[p[0]].dataset.tool ?? '') ? 2 : summaryMode() ? 1 : 3));
    const partOf = new Map<Element, number>(parts.flatMap((p, i) => p.map((c): [Element, number] => [calls[c], i])));
    // What is no call goes with one: an answered approval or a hidden row with the call before it, thinking between two
    // lines with the one that folds, so that it stays out of sight
    const home = items.map((n, i) => {
      const own = partOf.get(n);
      if (own !== undefined) return own;
      const part = (list: Element[]) => partOf.get(list.find((x) => partOf.has(x))!);
      const prev = part(items.slice(0, i).reverse());
      const next = part(items.slice(i + 1));
      if (!n.classList.contains('thinking')) return prev ?? next;
      if (prev === undefined || next === undefined) return undefined;
      return folds[prev] ? prev : folds[next] ? next : undefined;
    });
    const used = new Map<number, HTMLElement>();
    const row: Element[] = [];
    items.forEach((n, i) => {
      const part = home[i];
      if (part === undefined || !folds[part]) row.push(n);
      else if (!used.has(part)) {
        // The line that holds the part's first call already, when no other part has it
        const at = calls[parts[part][0]].closest<HTMLElement>('.tool-group');
        const group = at && ![...used.values()].includes(at) ? at : createGroup();
        used.set(part, group);
        row.push(group);
      }
    });
    placeAfter(messagesEl, before, row);
    for (const [part, group] of used) placeAfter(group.querySelector(':scope > .group-body')!, null, items.filter((_, i) => home[i] === part));
    const kept = new Set<Element>(used.values());
    for (const g of groups) if (!kept.has(g)) g.remove();
    for (const g of kept) updateGroup(g);
  }

  /** Folds the whole conversation again (the setting changed): every group opens up, then each run settles. */
  function refoldAll(): void {
    for (const g of [...messagesEl.querySelectorAll<HTMLElement>(':scope > .tool-group')]) {
      const body = g.querySelector(':scope > .group-body')!;
      g.replaceWith(...body.children);
    }
    for (const n of [...messagesEl.children]) if (n.isConnected && n.parentElement === messagesEl && (n.classList.contains('tool') || n.classList.contains('approval'))) settleRun(n);
  }

  /** Something that is not part of a run went into the transcript: the run before it is over, its line says what it did. */
  function endLiveRun(): void {
    for (const g of messagesEl.querySelectorAll(':scope > .tool-group.live')) updateGroup(g);
  }

  function addToolCard(name: string, args: unknown, id?: string): ToolCard {
    endAssistant();
    finishThinking();
    const card = name === 'ask_user' ? createAnswers(args) : (ownRow?.(name, args) ?? createToolCard(name, args));
    if (id) {
      toolCards.set(id, card);
      // A call Auto mode blocks gives way to its line (auto-blocked.ts), which finds the row by it
      card.el.dataset.callId = id;
    }
    cardByEl.set(card.el, card);
    lastToolCard = card;
    addNode(card.el);
    settleRun(card.el);
    return card;
  }

  function finishToolCard(ev: { id?: string; name: string; result: string; ok: boolean; image?: string; durationMs?: number; sandbox?: SandboxMark; change?: FileChange }, known?: ToolCard): void {
    const card = known ?? (ev.id ? toolCards.get(ev.id) : undefined);
    if (!card) return;
    const group = card.el.closest('.tool-group');
    card.finish({ result: ev.result, ok: ev.ok, image: ev.image, durationMs: ev.durationMs, ...(ev.sandbox ? { sandbox: ev.sandbox } : {}), ...(ev.change ? { change: ev.change } : {}) });
    if (ev.id) toolCards.delete(ev.id);
    // A row can leave (a shown image) or come out of hiding (an image that could not be shown): the run settles again
    if (card.el.isConnected) settleRun(card.el);
    else if (group?.isConnected) settleRun(group);
    scrollToBottom();
  }

  /** What a running command prints (tool_output), and whether it can go to the background by now */
  function notePrinted(ev: { id: string; text: string; background?: true }): void {
    const card = toolCards.get(ev.id);
    if (!card?.notePrinted) return;
    card.notePrinted({ text: ev.text, ...(ev.background ? { toBackground: () => toBackground(ev.id) } : {}) });
    updateGroup(card.el.closest('.tool-group'));
    scrollToBottom();
  }

  /** ⌃B: how every running command that can goes to the background; undefined when there is none */
  function leaving(): (() => void) | undefined {
    const ways = [...toolCards.values()].flatMap((c) => c.printed?.toBackground ?? []);
    return ways.length ? () => ways.forEach((go) => go()) : undefined;
  }

  return {
    summaryMode,
    foldable,
    notePrinted,
    leaving,
    settleRun,
    refoldAll,
    endLiveRun,
    addToolCard,
    finishToolCard,
    /** The row added last (the approval and question cards attach to it while it runs) */
    lastCard: () => lastToolCard,
    /** A running call's row by its id */
    cardFor: (id: string) => toolCards.get(id),
    /** The last run of calls is live while a run goes on (a session brought on screen mid-run, too) */
    updateLastGroup: () => updateGroup([...messagesEl.querySelectorAll(':scope > .tool-group')].pop() ?? null),
    /** The run ended: every row still running is marked interrupted and its run settles */
    interruptAll: () => {
      for (const card of toolCards.values()) {
        card.interrupt();
        settleRun(card.el);
      }
      toolCards.clear();
    },
    /** The transcript was cleared */
    reset: () => {
      lastToolCard = null;
      toolCards.clear();
    },
  };
}
