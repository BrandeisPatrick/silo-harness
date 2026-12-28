// Diff pane: the files changed in this session (oc.changes) as a list, and the selected file's diff. Over the list stands
// Commit, whose form takes the pane while it is open (commit-form.ts).

import type { ChangeDiff, ChangeEntry, ChangePart, ChangesApi } from '../../shared/types';
import { basename, dirname, escapeHtml } from '../dom.js';
import { lineDiff, numberRows, renderDiff, statHtml, type DiffRow } from '../widgets/index.js';
import { icon, type IconName } from '../icons.js';
import { type CommitForm, type CommitSource, createCommitForm } from './commit-form.js';
import { createDiffComments } from './diff-comments.js';
import { createDiffUndo } from './diff-undo.js';

/** What a confirmation says of what will be done */
export interface ConfirmWords {
  description?: string;
  /** What it acts on, as a short list under the description */
  items?: string[];
  /** Further lists under that one, each with its own words */
  more?: { text: string; items: string[] }[];
  /** A choice the confirmation offers; after a confirm, `checked` holds the answer */
  checkbox?: { label: string; checked: boolean };
}

export interface ConfirmOptions extends ConfirmWords {
  title: string;
  confirmLabel: string;
  /** Red confirm button, the warning triangle, and Cancel has the focus; otherwise the accent button has it */
  danger?: boolean;
  /** The badge's icon when not danger (default info) */
  icon?: IconName;
  /**
   * A text block between the title and the description, e.g. the line a "#" message adds (labelled with the file,
   * in mono) or the message a rewind returns to
   */
  quote?: { text: string; label?: string; mono?: boolean };
  /** Ways to do it, with the words for each in place of the ones above; `chosen` has the focus, and after a confirm it holds the answer */
  ways?: { chosen: string; list: (ConfirmWords & { id: string; label: string })[] };
  /** Something to know, not to decide: no Cancel */
  notice?: boolean;
  /** It runs something or is long: it is read before it is agreed to, so Return does not say yes */
  read?: boolean;
}

export interface ChangesPaneOptions {
  root: HTMLElement;
  list: HTMLElement;
  detail: HTMLElement;
  empty: HTMLElement;
  /** The change tracker */
  source: () => ChangesApi;
  onCount: (count: number) => void;
  onError: (anchor: HTMLElement, message: string) => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  cleanError: (err: unknown) => string;
  /** Called after a file was reverted on disk */
  onReverted?: (entry: ChangeEntry) => void;
  /** The session on screen, whose comments on the lines are shown */
  sessionId: () => string;
  /** Sends the comments on the lines to the agent; false: not sent */
  sendComments: (text: string) => Promise<boolean>;
  /** Committing and pull requests (app/commit.ts) */
  commit: () => CommitSource;
  /** Opens a pull request's page */
  openLink: (url: string) => void;
  focusComposer: () => void;
  /** Shows a document whose text is not compared: in the pane, or a PDF in the app for it */
  openPreview: (path: string) => Promise<void>;
}

export interface ChangesPane {
  /** Reloads the list (and the selected diff when the pane is visible) */
  refresh(): Promise<void>;
  setVisible(visible: boolean): void;
  /** A changes_updated event: update the count, and refresh soon if visible (showing the pane always refreshes) */
  updated(count: number): void;
  /** Lists only these files (a turn's), the first one selected, until the user asks for all of them */
  showOnly(paths: string[], first: string): void;
  /** Session switched: forget the selection and reload */
  reset(): void;
  count(): number;
  /** Opens the commit form (CommitForm.start) */
  commit: CommitForm['start'];
}

const STATUS_WORD: Record<ChangeEntry['status'], string> = { added: 'Added', modified: 'Modified', deleted: 'Deleted' };
const MAX_ROWS = 3000;

function linesOf(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

function diffRows(d: ChangeDiff): DiffRow[] {
  if (d.status === 'added') return d.current ? numberRows(linesOf(d.current).map((t) => ({ kind: 'add' as const, text: t })), 1) : [];
  if (d.status === 'deleted') return d.original ? numberRows(linesOf(d.original).map((t) => ({ kind: 'del' as const, text: t })), 1) : [];
  const a = d.original.replace(/\r\n/g, '\n').replace(/\n$/, '');
  const b = d.current.replace(/\r\n/g, '\n').replace(/\n$/, '');
  return numberRows(lineDiff(a, b), 1);
}

export function createChangesPane(o: ChangesPaneOptions): ChangesPane {
  let entries: ChangeEntry[] = [];
  /** The session `entries` belong to: what is done to one of them names it, whatever is on screen by then */
  let owner = '';
  let selected: string | null = null;
  /** The list is cut down to these files */
  let only: Set<string> | null = null;
  let visible = false;
  let total = 0;
  let unavailable: string | null = null;
  let listToken = 0;
  let diffToken = 0;
  let refreshTimer: number | undefined;
  let busy = false;

  const undo = createDiffUndo({ undo: undoPart, putBack });
  const comments = createDiffComments({ sessionId: o.sessionId, send: o.sendComments, onLine: undo.follow, onChange: () => entries.forEach(syncCommentCount) });
  const commit = createCommitForm({
    source: o.commit,
    sessionId: o.sessionId,
    onOpen: (open) => o.root.classList.toggle('is-committing', open),
    onCommitted: () => {
      undo.undone(null);
      void refresh();
    },
    openLink: o.openLink,
    focusComposer: o.focusComposer,
    cleanError: o.cleanError,
  });
  // The list with its head, "3 changed files" and Commit
  const side = document.createElement('div');
  side.className = 'change-side';
  side.innerHTML = '<div class="change-list-head"><span class="change-total"></span></div>';
  side.firstElementChild!.append(commit.button);
  o.list.before(side);
  side.append(o.list);
  o.root.prepend(commit.el);

  /** What stands in the detail column: a diff or a message, and the bars under it */
  const setDetail = (el: HTMLElement | null): void => o.detail.replaceChildren(...(el ? [el, undo.bar, commit.bar, comments.bar] : []));
  /** A message in the diff's place */
  const setShell = (el: HTMLElement): void => {
    comments.detach();
    undo.attach(null);
    setDetail(el);
  };

  /** The number of comments on a file, in its row of the list */
  function syncCommentCount(e: ChangeEntry): void {
    const row = [...o.list.querySelectorAll<HTMLElement>('.change-item')].find((el) => el.dataset.path === e.path);
    const n = comments.countOf(e.path);
    row?.querySelector('.change-comments')?.remove();
    if (!row || !n) return;
    const label = `${n} comment${n === 1 ? '' : 's'}`;
    row.querySelector('.change-name')!.insertAdjacentHTML('afterend', `<span class="change-comments" aria-label="${label}" data-tip="${label}">${icon('message', 12)}${n}</span>`);
  }

  const setCount = (n: number) => {
    total = n;
    o.onCount(n);
  };

  function renderEmpty(): void {
    const note = unavailable ? `<p class="changes-note">${escapeHtml(unavailable)}</p>` : '';
    o.empty.innerHTML = `<span class="changes-empty-icon">${icon('file-diff', 20)}</span><p>No changes yet</p>${note}`;
    // The change undone was the last one: it can still be put back
    o.empty.append(undo.bar, commit.bar);
  }

  function renderList(): void {
    const empty = !entries.length;
    o.root.classList.toggle('is-empty', empty);
    o.empty.hidden = !empty;
    side.hidden = empty;
    o.list.hidden = empty;
    o.detail.hidden = empty;
    comments.setFiles(entries.map((e) => e.path));
    if (empty) {
      comments.detach();
      renderEmpty();
      o.list.innerHTML = '';
      setDetail(null);
      return;
    }
    const shown = only ? entries.filter((e) => only!.has(e.path)) : entries;
    side.querySelector('.change-total')!.innerHTML = only
      ? `${shown.length} file${shown.length === 1 ? '' : 's'} of this turn · <button type="button" class="link-btn change-all">Show all ${entries.length}</button>`
      : `${entries.length} changed file${entries.length === 1 ? '' : 's'}`;
    const rows = shown
      .map((e) => {
        const dir = dirname(e.relPath).replace(/\/$/, '');
        const active = e.path === selected;
        const stat = e.additions || e.deletions ? statHtml(e.additions, e.deletions) : '';
        return (
          `<button type="button" class="change-item ${e.status}${active ? ' active' : ''}" role="option" aria-selected="${active}" data-path="${escapeHtml(e.path)}" title="${escapeHtml(
            `${e.relPath} · ${STATUS_WORD[e.status]}${e.source === 'git' ? ' (seen by git)' : ''}`,
          )}">` +
          `<span class="change-dot" aria-hidden="true"></span>` +
          `<span class="change-name"><span class="change-base">${escapeHtml(basename(e.relPath))}</span>${dir ? `<span class="change-dir">${escapeHtml(dir)}</span>` : ''}</span>` +
          (e.source === 'git' ? '<span class="change-tag">git</span>' : e.committed ? '<span class="change-tag">committed</span>' : '') +
          (stat ? `<span class="change-stat">${stat}</span>` : '') +
          `</button>`
        );
      })
      .join('');
    o.list.innerHTML = rows;
    entries.forEach(syncCommentCount);
  }

  function detailHead(e: ChangeEntry): HTMLElement {
    const actions = document.createElement('div');
    actions.className = 'change-actions';
    actions.innerHTML =
      `<button type="button" id="change-revert" class="btn sm" data-tip="Undo everything done to this file">${icon('undo', 14)}<span>Undo</span></button>` +
      `<button type="button" id="change-open" class="btn sm" data-tip="Open with the default app"${e.status === 'deleted' ? ' disabled' : ''}>${icon('external-link', 14)}<span>Open in editor</span></button>`;
    actions.querySelector<HTMLButtonElement>('#change-revert')!.onclick = (ev) => void revert(e, ev.currentTarget as HTMLElement);
    actions.querySelector<HTMLButtonElement>('#change-open')!.onclick = (ev) => void openInEditor(e, ev.currentTarget as HTMLElement);
    return actions;
  }

  function kindTag(e: ChangeEntry): string {
    return e.status === 'modified' ? '' : `<span class="change-kind ${e.status}">${STATUS_WORD[e.status]}</span>`;
  }

  /** Header-only diff shell with a message body (loading, binary, errors). */
  function shell(e: ChangeEntry, message: string, cls = ''): HTMLElement {
    const el = renderDiff(e.relPath, [], { className: 'fill' });
    const stat = el.querySelector('.diff-stat')!;
    stat.innerHTML = e.additions || e.deletions ? statHtml(e.additions, e.deletions) : '';
    stat.insertAdjacentHTML('beforebegin', kindTag(e));
    el.querySelector('.diff-head')!.appendChild(detailHead(e));
    el.querySelector('.diff-body')!.innerHTML = `<div class="diff-note${cls ? ` ${cls}` : ''}">${message}</div>`;
    return el;
  }

  async function loadDiff(): Promise<void> {
    const e = entries.find((x) => x.path === selected);
    const token = ++diffToken;
    if (!e) {
      comments.detach();
      setDetail(null);
      return;
    }
    const api = o.source();
    // Keep the old diff on screen while a refresh of the same file loads; show a placeholder for a new file.
    if (o.detail.dataset.path !== e.path) {
      o.detail.dataset.path = e.path;
      setShell(shell(e, '<span class="spinner sm"></span><span>Loading diff…</span>'));
    }
    let d: ChangeDiff;
    try {
      d = await api.diff(owner, e.path);
    } catch (err) {
      if (token !== diffToken) return;
      setShell(shell(e, `${icon('circle-alert', 14)}<span>Couldn't load the diff: ${escapeHtml(o.cleanError(err))}</span>`, 'error'));
      return;
    }
    if (token !== diffToken || selected !== e.path) return;
    const body = o.detail.querySelector('.diff-body');
    const scroll = o.detail.dataset.path === e.path && body ? body.scrollTop : 0;
    let el: HTMLElement;
    let lines: DiffRow[] | null = null;
    if (d.binary) {
      el = shell(e, `${icon('info', 14)}<span>${d.inside ? 'The text in this file is not compared: it is larger than 2 MB, or it cannot be read.' : 'Binary file, no text diff'}</span>`);
      if (e.status !== 'deleted' && (d.inside || /\.pdf$/i.test(e.path))) el.querySelector('.diff-note')!.append(previewButton(e));
    } else {
      const rows = diffRows(d);
      const changed = rows.some((r) => r.kind !== 'ctx');
      if (!rows.length || (!changed && d.status === 'modified')) {
        el = shell(e, `${icon('info', 14)}<span>${!rows.length ? 'Empty file.' : d.inside ? 'The text is the same: only its look or its pictures changed.' : 'Only whitespace or line endings changed.'}</span>`);
      } else {
        el = renderDiff(e.relPath, rows, { className: 'fill', context: d.status === 'modified' ? 3 : undefined, limit: MAX_ROWS, keep: comments.keep(e.path, rows), indexed: true, tracked: d.tracked });
        lines = rows;
        el.querySelector('.diff-stat')!.insertAdjacentHTML('beforebegin', kindTag(e));
        el.querySelector('.diff-head')!.appendChild(detailHead(e));
      }
    }
    o.detail.dataset.path = e.path;
    const mount = () => {
      setDetail(el);
      const nb = el.querySelector('.diff-body');
      if (nb && scroll) nb.scrollTop = scroll;
    };
    // (the lines of a document are its text, and nothing that can be put back alone)
    undo.attach(lines && d.status === 'modified' && !d.inside ? { rows: lines, el } : null);
    if (lines) comments.attach({ path: e.path, relPath: e.relPath, rows: lines, el }, mount);
    else {
      comments.detach();
      mount();
    }
  }

  async function refresh(): Promise<void> {
    const api = o.source();
    const session = o.sessionId();
    const token = ++listToken;
    let list: ChangeEntry[];
    try {
      list = await api.list(session);
    } catch (err) {
      if (token !== listToken) return;
      unavailable = `Couldn't list changes: ${o.cleanError(err)}`;
      entries = [];
      setCount(0);
      renderList();
      return;
    }
    if (token !== listToken) return;
    unavailable = null;
    applyList(session, Array.isArray(list) ? list : []);
    if (visible) void commit.refresh();
  }

  function applyList(session: string, list: ChangeEntry[], preferIndex?: number): void {
    // Another session came on screen meanwhile: the pane shows that one's files
    if (session !== o.sessionId()) return;
    ++listToken;
    entries = list;
    owner = session;
    setCount(list.length);
    let shown = only ? list.filter((e) => only!.has(e.path)) : list;
    // Every changed file is the turn's, or none is left of it: the list is the usual one
    if (!shown.length || shown.length === list.length) {
      only = null;
      shown = list;
    }
    if (!shown.some((e) => e.path === selected)) {
      selected = shown.length ? shown[Math.max(0, Math.min(preferIndex ?? 0, shown.length - 1))].path : null;
    }
    renderList();
    if (visible) void loadDiff();
    else o.detail.dataset.path = '';
  }

  function select(path: string, focus = false): void {
    if (path === selected) return;
    selected = path;
    o.list.querySelectorAll<HTMLElement>('.change-item').forEach((el) => {
      const on = el.dataset.path === path;
      el.classList.toggle('active', on);
      el.setAttribute('aria-selected', String(on));
      if (on && focus) {
        el.focus();
        el.scrollIntoView({ block: 'nearest' });
      }
    });
    void loadDiff();
  }

  async function revert(e: ChangeEntry, anchor: HTMLElement): Promise<void> {
    if (busy) return;
    const session = owner;
    const api = o.source();
    const now = await api.diff(session, e.path).catch(() => null);
    const what = e.status === 'added' ? 'The new file goes to the Trash.' : e.status === 'deleted' ? 'This puts the original back.' : 'This puts the original back. The file as it is now goes to the Trash.';
    const ok = await o.confirm({
      title: `Undo the changes to ${e.relPath}?`,
      description: now?.others && e.status !== 'deleted' ? `${what} It may hold later changes by you, another session or a command.` : what,
      confirmLabel: 'Undo',
      danger: true,
    });
    if (!ok) return;
    busy = true;
    const index = entries.findIndex((x) => x.path === e.path);
    try {
      const list = await api.revert(session, e.path, Boolean(now?.others));
      if (selected === e.path) selected = null;
      o.onReverted?.(e);
      applyList(session, Array.isArray(list) ? list : [], index);
    } catch (err) {
      o.onError(document.getElementById('change-revert') ?? anchor, `Couldn't undo: ${o.cleanError(err)}`);
    } finally {
      busy = false;
    }
  }

  async function undoPart(part: ChangePart): Promise<void> {
    const e = entries.find((x) => x.path === selected);
    if (!e || busy) return;
    busy = true;
    const session = owner;
    const index = entries.indexOf(e);
    try {
      const list = await o.source().undoPart(session, e.path, part);
      o.onReverted?.(e);
      if (session !== o.sessionId()) return;
      undo.undone(e.relPath);
      applyList(session, list, index);
    } catch (err) {
      o.onError(document.getElementById('change-revert')!, `Couldn't undo: ${o.cleanError(err)}`);
      void loadDiff();
    } finally {
      busy = false;
    }
  }

  async function putBack(): Promise<void> {
    if (busy) return;
    busy = true;
    const session = owner;
    try {
      applyList(session, await o.source().putBack(session));
    } catch (err) {
      o.onError(undo.bar, `Couldn't put it back: ${o.cleanError(err)}`);
    } finally {
      undo.undone(null);
      busy = false;
    }
  }

  function previewButton(e: ChangeEntry): HTMLElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn sm';
    btn.textContent = 'Open preview';
    btn.onclick = () => o.openPreview(e.path).catch((err: unknown) => o.onError(btn, `Couldn't open the file: ${o.cleanError(err)}`));
    return btn;
  }

  async function openInEditor(e: ChangeEntry, anchor: HTMLElement): Promise<void> {
    const api = o.source();
    try {
      await api.openInEditor(e.path);
    } catch (err) {
      o.onError(anchor, `Couldn't open the file: ${o.cleanError(err)}`);
    }
  }

  side.addEventListener('click', (ev) => {
    if (!(ev.target as HTMLElement).closest('.change-all')) return;
    only = null;
    renderList();
  });
  o.list.addEventListener('click', (ev) => {
    const item = (ev.target as HTMLElement).closest<HTMLElement>('.change-item');
    if (item?.dataset.path) select(item.dataset.path);
  });
  o.list.addEventListener('keydown', (ev) => {
    const items = [...o.list.querySelectorAll<HTMLElement>('.change-item')];
    if (!items.length) return;
    const at = items.findIndex((el) => el.dataset.path === selected);
    let next = -1;
    if (ev.key === 'ArrowDown') next = Math.min(items.length - 1, at + 1);
    else if (ev.key === 'ArrowUp') next = Math.max(0, at - 1);
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = items.length - 1;
    if (next < 0) return;
    ev.preventDefault();
    select(items[next].dataset.path!, true);
    items[next].focus();
  });

  renderEmpty();

  return {
    refresh,
    setVisible(v: boolean) {
      if (v === visible) return;
      visible = v;
      if (v) void refresh();
      else {
        undo.undone(null);
        only = null;
      }
    },
    updated(count: number) {
      if (Number.isFinite(count)) setCount(count);
      if (!visible) return;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void refresh(), 120);
    },
    showOnly(paths: string[], first: string) {
      only = new Set(paths);
      selected = first;
      o.detail.dataset.path = '';
      void refresh();
    },
    reset() {
      only = null;
      selected = null;
      o.detail.dataset.path = '';
      undo.undone(null);
      commit.reset();
      void refresh();
    },
    count: () => total,
    commit: commit.start,
  };
}

/** An in-memory change source for the debug hook (screenshots without a live change tracker). */
export function mockChangesSource(list: ChangeEntry[], diffs: Record<string, Partial<ChangeDiff>> = {}): ChangesApi {
  let items = [...list];
  return {
    list: async () => items,
    diff: async (_session: string, path: string) => {
      const e = items.find((x) => x.path === path);
      if (!e) throw new Error(`Not a changed file: ${path}`);
      return { ...e, original: '', current: '', ...diffs[path] };
    },
    revert: async (_session: string, path: string) => {
      items = items.filter((x) => x.path !== path);
      return items;
    },
    undoPart: async () => items,
    putBack: async () => items,
    openInEditor: async () => undefined,
  };
}
