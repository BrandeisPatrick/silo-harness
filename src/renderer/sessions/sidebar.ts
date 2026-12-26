// The sidebar: navigation rows (New session, Search, Scheduled, Customize, Dreaming; Scheduled and Dreaming open their
// pages in the main column), the sessions as a tree in day groups,
// search across titles and conversations, and the footer (model chip, shortcuts, settings). The logic without the
// DOM is in sidebar-model.ts; renderer.ts keeps the session list, the switch and the actions, and hands them in.

import type { SessionMeta, SessionStatus, AppConfig } from '../../shared/types';
import type { SearchHit } from '../../shared/history';
import type { FlowRunSummary } from '../../shared/flows';
import type { SessionWork } from '../../shared/subagents';
import type { ConfirmOptions } from '../side-pane/index.js';
import { brandMark } from '../icons.js';
import { basename, escapeHtml } from '../dom.js';
import { closeMenu, menuAnchoredTo, openMenu, type MenuSection } from '../widgets/index.js';
import { bus } from '../bus.js';
import { activeProvider } from '../bars/index.js';
import { onPush, rpc } from '../rpc.js';
import type { FoundText } from '../transcript/index.js';
import { isRunRow, sessionOfRun, type SideMeta, withRuns } from './run-rows.js';
import { ancestorsOf, groupOf, parentOf, shapeResults, shortDate, visibleRows, waitsUnseen, type Row, type SearchResult } from './sidebar-model.js';
import { describeRows, groupEl, highlight, sessionEl } from './sidebar-rows.js';
import { createRuns } from './sidebar-runs.js';
import { createWorkLines } from './sidebar-work.js';

export interface SidebarDeps {
  /** <aside id="sidebar"> */
  root: HTMLElement;
  sessions(): SessionMeta[];
  currentId(): string;
  status(id: string): SessionStatus;
  /** `found`: the text a search result quotes, to show in the conversation */
  open(id: string, found?: FoundText): Promise<unknown>;
  fork(id: string): Promise<unknown>;
  /** "Save as a case…": the form that makes an example of what was asked */
  saveCase(id: string): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  /** Deletes these sessions, which the user agreed to */
  removeAll(ids: string[]): Promise<unknown>;
  /** A run of a flow in the Flow tab */
  showRun(runId: string): void;
  /** Renames; shows its own error next to `anchor`; true when it worked */
  rename(id: string, title: string, anchor: HTMLElement): Promise<boolean>;
  /** Re-reads the session list */
  refresh(): Promise<unknown>;
  openSettings(section?: string): void;
  /** Opens the Customize, the Scheduled tasks or the Dreaming page in the main column */
  openPage(page: 'customize' | 'scheduled' | 'dreaming'): void;
  /** The page in the main column, when one is open (its row shows selected) */
  page(): 'customize' | 'scheduled' | 'dreaming' | null;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  showError(anchor: HTMLElement, message: string): void;
  cleanError(err: unknown): string;
  /** A short confirmation in the status area */
  flash(text: string): void;
  focusComposer(): void;
  /** Opens the sidebar when it is collapsed */
  expand(): void;
}

/** Fakes for the debug hook (__oc_debug.sidebar.mock): each key replaces one source; null puts the real one back. */
export interface SidebarMocks {
  /** history.search returns these hits for any query (shaped like the real ones) */
  search?: SearchHit[] | null;
  /** history.export returns this path (null: as if the save was cancelled) */
  export?: string | null;
  /** sessions.merge returns this; a successful one also marks the session merged in the overlay */
  merge?: { ok: boolean; error?: string } | null;
  /** Fields laid over the metas from the main process, by session id (e.g. mergedInto, origin, status) */
  metas?: Record<string, Partial<SessionMeta>> | null;
  /** The runs of flows, in place of the app's */
  runs?: FlowRunSummary[] | null;
  /** What sub-sessions did, by session id, in place of the app's */
  work?: Record<string, SessionWork> | null;
}

export interface SidebarView {
  /** Re-renders the list (statuses, titles, a new list) */
  render(): void;
  /** Search row → field, focused (⌘F) */
  openSearch(): void;
  /** Inline rename of a row */
  startRename(id: string): void;
  debug: {
    mock(m: SidebarMocks | null): void;
    /** What the list shows: rows in order with their kind, id, depth, indicator, group */
    state(): unknown;
    /** Forgets the remembered collapse state (groups and parents) */
    resetCollapse(): void;
  };
}

const GROUPS_KEY = 'sidebar.groups';
const PARENTS_KEY = 'sidebar.collapsed';
/** Search inside conversations starts at this many characters, after this pause */
const SEARCH_MIN = 2;
const SEARCH_DELAY = 200;

/** A method another feature registers that is not in this build: the control that needs it hides itself. */
function absent(err: unknown): boolean {
  return /Unknown RPC method|No handler registered/i.test(err instanceof Error ? err.message : String(err));
}

/** Probes a method once with a harmless call; true when it exists (any other failure still means it exists). */
async function probe(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return true;
  } catch (err) {
    return !absent(err);
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the state lasts until the window closes */
  }
}

export function createSidebar(d: SidebarDeps): SidebarView {
  const root = d.root;
  const $ = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const list = $<HTMLElement>('#session-list');
  const searchRow = $<HTMLButtonElement>('#search-row');
  const searchField = $<HTMLElement>('#search-field');
  const input = $<HTMLInputElement>('#session-search');
  const clearBtn = $<HTMLButtonElement>('#search-clear');
  const scheduledRow = $<HTMLButtonElement>('#scheduled-row');
  const customizeRow = $<HTMLButtonElement>('#customize-row');
  const dreamingRow = $<HTMLButtonElement>('#dreaming-row');
  const dreamingDot = $<HTMLElement>('#dreaming-dot');
  const modelChip = $<HTMLButtonElement>('#model-chip');
  const modelLabel = $<HTMLElement>('#model-label');
  $<HTMLElement>('#model-mark').innerHTML = brandMark(18);

  // ---------- State ----------
  let groupState = readJson<Record<string, boolean>>(GROUPS_KEY, {});
  if (!groupState || typeof groupState !== 'object' || Array.isArray(groupState)) groupState = {};
  let parentState = new Set<string>(readJson<string[]>(PARENTS_KEY, []).filter((x) => typeof x === 'string'));
  /** "Older" starts collapsed; every other group open, until the user says otherwise */
  const groupCollapsed = (label: string) => (label in groupState ? groupState[label] : label === 'Older');
  const setGroup = (label: string, collapsed: boolean) => {
    groupState[label] = collapsed;
    writeJson(GROUPS_KEY, groupState);
  };
  /** Kept are those that are the other way than they start: a session's family starts open, a run's steps folded */
  const parentCollapsed = (id: string) => parentState.has(id) !== isRunRow(id);
  const setParent = (id: string, collapsed: boolean) => {
    if (collapsed !== isRunRow(id)) parentState.add(id);
    else parentState.delete(id);
    writeJson(PARENTS_KEY, [...parentState].slice(-500));
  };

  let mocks: SidebarMocks = {};
  const overlay: Record<string, Partial<SessionMeta>> = {};
  const metas = (): SessionMeta[] => {
    const base = d.sessions();
    const extra = { ...overlay, ...(mocks.metas ?? {}) };
    if (!Object.keys(extra).length) return base;
    return base.map((m) => (extra[m.id] ? { ...m, ...extra[m.id] } : m));
  };
  const statusOf = (id: string): SessionStatus => {
    const fake = mocks.metas?.[id]?.status;
    return fake ? { ...d.status(id), ...fake } : d.status(id);
  };
  const runs = createRuns({ currentId: () => d.currentId(), changed: () => render() });
  const work = createWorkLines({ list, status: statusOf });
  /** The sessions with a row for each run of a flow, its steps under it. A run's row has its own status. */
  const tree = (): SideMeta[] => withRuns(metas(), runs.list(), { unseen: runs.unseen, status: statusOf });
  const rowStatus = (id: string): SessionStatus | undefined => (isRunRow(id) ? undefined : statusOf(id));

  /** What the menus and the search can offer (search: null until the first query has been tried) */
  const has = { search: null as boolean | null, export: false, merge: true };
  let rename: { id: string; value: string; fresh: boolean } | null = null;
  let menuFor = '';
  let rows: Row[] = [];
  let results: SearchResult[] = [];

  // Search
  let searchOpen = false;
  let hits: { query: string; hits: SearchHit[] } | null = null;
  let searching = '';
  let searchTimer: number | undefined;
  let searchSeq = 0;
  const query = () => input.value.trim();

  // ---------- Rendering ----------

  const rowKey = (el: Element | null): string | null => (el instanceof HTMLElement && list.contains(el) ? el.dataset.key ?? null : null);
  const byKey = (key: string) => list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  const focusables = () => [...list.querySelectorAll<HTMLElement>('.session-group, .session-item, .search-result')];

  function render(): void {
    syncNav();
    const focusKey = rowKey(document.activeElement);
    list.innerHTML = '';
    if (searchOpen && query()) renderResults();
    else renderTree();
    // Roving focus: one row is in the tab order (the focused one, else the session on screen, else the first).
    const all = focusables();
    const keep = (focusKey && byKey(focusKey)) || list.querySelector<HTMLElement>('.session-item.active') || all[0];
    for (const el of all) el.tabIndex = el === keep ? 0 : -1;
    if (rename) {
      const row = list.querySelector<HTMLElement>(`.session-item[data-id="${CSS.escape(rename.id)}"]`);
      if (row) mountRename(row);
      else rename = null;
    } else if (focusKey) byKey(focusKey)?.focus({ preventScroll: true });
    syncSpin();
  }

  function renderTree(): void {
    const currentId = d.currentId();
    runs.sync((id) => metas().flatMap((m) => (m.flow?.run === id ? [m.id] : [])));
    rows = visibleRows(tree(), { currentId, status: rowStatus, groupCollapsed, parentCollapsed });
    const frag = document.createDocumentFragment();
    for (const r of rows) {
      if (r.kind === 'group') {
        frag.appendChild(groupEl(r));
        continue;
      }
      const { id, run } = r.meta;
      // (a folded run stands for its step on screen)
      const active = id === currentId || Boolean(run && r.collapsed && run.steps.includes(currentId));
      frag.appendChild(sessionEl(r, { active, running: Boolean((rowStatus(id) ?? r.meta.status)?.running), menuOpen: menuFor === id, line: work.lineOf(r) }));
    }
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'session-empty';
      empty.textContent = 'No sessions yet';
      frag.appendChild(empty);
    }
    list.appendChild(frag);
    work.drawn(rows);
  }

  function renderResults(): void {
    const q = query();
    const all = metas();
    results = shapeResults(q, all, hits && hits.query === q ? hits.hits : null);
    const currentId = d.currentId();
    const frag = document.createDocumentFragment();
    for (const r of results) {
      const el = document.createElement('div');
      el.className = 'search-result' + (r.id === currentId ? ' active' : '');
      el.dataset.id = r.id;
      el.dataset.key = `r:${r.id}`;
      el.setAttribute('role', 'button');
      el.innerHTML =
        `<span class="result-head"><span class="result-title">${highlight(r.title, r.titleMatch)}</span><span class="result-date">${escapeHtml(shortDate(r.updatedAt))}</span></span>` +
        (r.snippet ? `<span class="result-snippet">${highlight(r.snippet.text, [r.snippet.start, r.snippet.end])}</span>` : '');
      frag.appendChild(el);
    }
    const pending = searching === q && q.length >= SEARCH_MIN;
    if (!results.length && !pending) {
      const empty = document.createElement('div');
      empty.className = 'session-empty';
      empty.textContent = has.search === false || q.length < SEARCH_MIN ? 'No session titles match.' : 'No sessions match.';
      frag.appendChild(empty);
    } else if (pending) {
      const note = document.createElement('div');
      note.className = 'session-empty searching';
      note.textContent = 'Searching conversations…';
      frag.appendChild(note);
    }
    list.appendChild(frag);
  }

  // Sidebar spinners turn on their own variable: the window's spin timer only runs while the session on screen does,
  // and a session running in the background must still look busy.
  let spinTimer: number | undefined;
  let spinStep = 0;
  function syncSpin(): void {
    const want = Boolean(list.querySelector('.session-item.running')) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (want && spinTimer === undefined) {
      spinTimer = window.setInterval(() => {
        spinStep = (spinStep + 1) % 12;
        const deg = `${spinStep * 30}deg`;
        list.querySelectorAll<HTMLElement>('.session-item .spinner').forEach((el) => el.style.setProperty('--side-spin', deg));
      }, 125);
    } else if (!want && spinTimer !== undefined) {
      window.clearInterval(spinTimer);
      spinTimer = undefined;
    }
  }

  // ---------- Inline rename (survives re-renders, e.g. the switch the first click of a double-click starts) ----------

  function mountRename(row: HTMLElement): void {
    if (!rename) return;
    const state = rename;
    const label = row.querySelector('.label');
    if (!label) return;
    row.classList.add('renaming');
    const field = document.createElement('input');
    field.className = 'rename-input';
    field.value = state.value;
    field.setAttribute('aria-label', 'Session title');
    field.spellcheck = false;
    label.replaceWith(field);
    row.querySelector('.trail')?.setAttribute('hidden', '');
    field.focus();
    if (state.fresh) field.select();
    state.fresh = false;
    const done = async (save: boolean) => {
      if (rename !== state) return;
      rename = null;
      const next = field.value.replace(/\s+/g, ' ').trim();
      const before = d.sessions().find((s) => s.id === state.id)?.title ?? '';
      render();
      const fresh = list.querySelector<HTMLElement>(`.session-item[data-id="${CSS.escape(state.id)}"]`);
      fresh?.focus({ preventScroll: true });
      if (save && next && next !== before) await d.rename(state.id, next, fresh ?? list);
    };
    field.addEventListener('input', () => (state.value = field.value));
    field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        void done(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        void done(false);
      }
    });
    field.addEventListener('blur', () =>
      setTimeout(() => {
        if (field.isConnected) void done(true);
      }, 0),
    );
    field.addEventListener('click', (e) => e.stopPropagation());
    field.addEventListener('dblclick', (e) => e.stopPropagation());
  }

  function startRename(id: string): void {
    const meta = d.sessions().find((s) => s.id === id);
    if (!meta) return;
    rename = { id, value: meta.title, fresh: true };
    render();
  }

  // ---------- Row actions ----------

  /** The session a row is nested under, when it is in the list */
  const parentMeta = (m: SessionMeta, all: SessionMeta[]) => {
    const pid = parentOf(m);
    return pid ? all.find((x) => x.id === pid) ?? null : null;
  };

  const rowFor = (id: string) => list.querySelector<HTMLElement>(`.session-item[data-id="${CSS.escape(id)}"]`);

  async function exportSession(m: SessionMeta): Promise<void> {
    try {
      const path = 'export' in mocks ? (mocks.export ?? null) : await rpc('history.export', m.id, 'markdown');
      if (path) d.flash(`Exported ${basename(path)}`);
    } catch (err) {
      d.showError(rowFor(m.id) ?? list, `Couldn't export: ${d.cleanError(err)}`);
    }
  }

  async function mergeSession(m: SessionMeta, into: SessionMeta): Promise<void> {
    const ok = await d.confirm({
      title: `Merge into "${into.title}"?`,
      description: 'A summary of its work is added there; both sessions stay.',
      confirmLabel: 'Merge',
      icon: 'git-merge',
    });
    if (!ok) return;
    let res: { ok: boolean; error?: string } | null = null;
    try {
      res = mocks.merge !== undefined && mocks.merge !== null ? mocks.merge : await rpc('sessions.merge', into.id, m.id);
    } catch (err) {
      d.showError(rowFor(m.id) ?? list, `Couldn't merge: ${d.cleanError(err)}`);
      return;
    }
    if (!res?.ok) {
      d.showError(rowFor(m.id) ?? list, `Couldn't merge: ${res?.error || 'the merge did not happen.'}`);
      return;
    }
    if (mocks.merge) overlay[m.id] = { ...overlay[m.id], mergedInto: into.id };
    await d.refresh();
    render();
  }

  /** The row with this id: a session, or a run of a flow */
  const metaOf = (id: string): SideMeta | undefined => (isRunRow(id) ? tree() : metas()).find((m) => m.id === id);

  /** A session on screen; a run's row brings up its session, and the run in the Flow tab */
  async function openRow(id: string): Promise<void> {
    if (!isRunRow(id)) return void (await d.open(id));
    const m = metaOf(id);
    if (!m) return;
    const session = sessionOfRun(m, (s) => statusOf(s).running);
    if (session && session !== d.currentId()) await d.open(session);
    d.showRun(m.run!.id);
  }

  async function deleteSteps(m: SideMeta): Promise<void> {
    const { steps, name } = m.run!;
    const n = `${steps.length} session${steps.length === 1 ? '' : 's'}`;
    const ok = await d.confirm({ title: `Delete the ${n} of "${name}"?`, description: 'The conversations of its steps go. The record of the run stays, and so does what it changed in the project.', confirmLabel: 'Delete', icon: 'trash' });
    if (ok) await d.removeAll(steps);
  }

  function runMenu(m: SideMeta): MenuSection[] {
    const { id, state, steps } = m.run!;
    const sections: MenuSection[] = [{ items: [{ label: 'Show in the Flow tab', icon: 'flow', onSelect: () => void openRow(m.id) }] }];
    const stop = async () => {
      const r = await rpc('flows.stop', id).catch((err: unknown) => ({ ok: false, error: d.cleanError(err) }));
      if (!r.ok) d.showError(rowFor(m.id) ?? list, `Couldn't stop it: ${r.error ?? 'try again.'}`);
    };
    if (state && state !== 'done' && state !== 'stopped') sections[0].items.push({ label: 'Stop', icon: 'square', onSelect: () => void stop() });
    if (steps.length) sections.push({ items: [{ label: 'Delete its sessions', icon: 'trash', danger: true, disabled: m.status?.running || steps.some((s) => statusOf(s).running), onSelect: () => void deleteSteps(m) }] });
    return sections;
  }

  function openRowMenu(m: SideMeta, anchor: HTMLElement | { x: number; y: number }): void {
    const all = metas();
    const meta = all.find((x) => x.id === m.id) ?? m;
    menuFor = m.id;
    rowFor(m.id)?.classList.add('menu-open');
    const open = (sections: MenuSection[]) =>
      openMenu(sections, {
        anchor,
        placement: 'bottom-start',
        minWidth: 200,
        onClose: () => {
          if (menuFor === m.id) menuFor = '';
          rowFor(m.id)?.classList.remove('menu-open');
        },
      });
    if (m.run) return void open(runMenu(m));
    // A running session is not forked, merged or deleted (stop it first); any other one can be, whatever else runs.
    const busy = statusOf(m.id).running;
    const parent = parentMeta(meta, all);
    const sections: MenuSection[] = [
      {
        items: [
          { label: 'Rename', icon: 'pencil', hint: 'F2', onSelect: () => startRename(m.id) },
          { label: 'Fork', icon: 'git-branch', disabled: busy, onSelect: () => void d.fork(m.id) },
        ],
      },
    ];
    const more: MenuSection = { items: [] };
    if (has.export || 'export' in mocks) more.items.push({ label: 'Export…', icon: 'file-export', description: 'Markdown', onSelect: () => void exportSession(meta) });
    if (meta.messageCount && !meta.parentId && meta.origin !== 'dream') more.items.push({ label: 'Save as a case…', icon: 'list-checks', onSelect: () => void d.saveCase(m.id).catch((err) => d.showError(rowFor(m.id) ?? list, d.cleanError(err))) });
    if ((has.merge || mocks.merge) && parent && !meta.mergedInto) {
      const short = parent.title.length > 28 ? `${parent.title.slice(0, 27)}…` : parent.title;
      more.items.push({ label: `Merge into "${short}"`, icon: 'git-merge', disabled: busy || statusOf(parent.id).running, onSelect: () => void mergeSession(meta, parent) });
    }
    if (more.items.length) sections.push(more);
    sections.push({ items: [{ label: 'Delete', icon: 'trash', danger: true, disabled: busy, onSelect: () => void d.remove(m.id) }] });
    open(sections);
  }

  function toggleParent(id: string, collapsed?: boolean): void {
    const next = collapsed ?? !parentCollapsed(id);
    if (next === parentCollapsed(id)) return;
    setParent(id, next);
    render();
  }

  function toggleGroup(label: string, collapsed?: boolean): void {
    const next = collapsed ?? !groupCollapsed(label);
    if (next === groupCollapsed(label)) return;
    setGroup(label, next);
    render();
  }

  /** Expands the group and every parent on the way to a session so its row is visible (a run stays folded: its row stands for the step). */
  function reveal(id: string): void {
    const all = tree();
    let changed = false;
    for (const a of ancestorsOf(all, id)) {
      if (!isRunRow(a) && parentCollapsed(a)) {
        setParent(a, false);
        changed = true;
      }
    }
    const g = groupOf(all, id, Date.now(), (m) => waitsUnseen(m, d.currentId(), rowStatus(m.id)));
    if (g && groupCollapsed(g)) {
      setGroup(g, false);
      changed = true;
    }
    if (changed) render();
  }

  // ---------- Events on the list ----------

  list.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.rename-input')) return;
    const group = t.closest<HTMLElement>('.session-group');
    if (group) return toggleGroup(group.dataset.group ?? '');
    const result = t.closest<HTMLElement>('.search-result');
    if (result) return void openResult(result.dataset.id ?? '');
    const row = t.closest<HTMLElement>('.session-item');
    if (!row) return;
    const id = row.dataset.id ?? '';
    if (t.closest('.tree-toggle')) {
      e.stopPropagation();
      return toggleParent(id);
    }
    const more = t.closest<HTMLElement>('.row-more');
    if (more) {
      e.stopPropagation();
      if (menuAnchoredTo(more)) return closeMenu();
      const m = metaOf(id);
      if (m) openRowMenu(m, more);
      return;
    }
    void openRow(id);
  });
  list.addEventListener('dblclick', (e) => {
    const t = e.target as HTMLElement;
    const row = t.closest<HTMLElement>('.session-item');
    if (!row || t.closest('.row-more, .rename-input, .tree-toggle')) return;
    e.preventDefault();
    startRename(row.dataset.id ?? '');
  });
  list.addEventListener('contextmenu', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.session-item');
    if (!row || (e.target as HTMLElement).closest('.rename-input')) return;
    e.preventDefault();
    const m = metaOf(row.dataset.id ?? '');
    if (m) openRowMenu(m, { x: e.clientX, y: e.clientY });
  });
  list.addEventListener('focusin', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('.session-group, .session-item, .search-result');
    if (!el) return;
    for (const other of focusables()) other.tabIndex = other === el ? 0 : -1;
  });
  list.addEventListener('keydown', (e) => {
    const el = e.target as HTMLElement;
    if (!el.matches('.session-group, .session-item, .search-result')) return;
    const all = focusables();
    const i = all.indexOf(el);
    const go = (n: HTMLElement | undefined | null) => {
      if (!n) return;
      e.preventDefault();
      n.focus();
      n.scrollIntoView({ block: 'nearest' });
    };
    const id = el.dataset.id ?? '';
    const isGroup = el.classList.contains('session-group');
    const isParent = el.classList.contains('has-children');
    const collapsed = el.classList.contains('collapsed');
    switch (e.key) {
      case 'ArrowDown':
        return go(all[i + 1]);
      case 'ArrowUp':
        if (i === 0 && searchOpen) {
          e.preventDefault();
          return input.focus();
        }
        return go(all[i - 1]);
      case 'Home':
        return go(all[0]);
      case 'End':
        return go(all[all.length - 1]);
      case 'ArrowLeft':
        e.preventDefault();
        if (isGroup) return toggleGroup(el.dataset.group ?? '', true);
        if (isParent && !collapsed) return toggleParent(id, true);
        if (el.dataset.parent) return go(rowFor(el.dataset.parent));
        return;
      case 'ArrowRight':
        e.preventDefault();
        if (isGroup) return toggleGroup(el.dataset.group ?? '', false);
        if (isParent && collapsed) return toggleParent(id, false);
        if (isParent) return go(all[i + 1]);
        return;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (isGroup) return toggleGroup(el.dataset.group ?? '');
        if (el.classList.contains('search-result')) return void openResult(id);
        return void openRow(id);
      case 'F2':
        if (isGroup || el.classList.contains('search-result')) return;
        e.preventDefault();
        e.stopPropagation();
        return startRename(id);
      case 'ContextMenu': {
        const m = metaOf(id);
        if (!m || isGroup) return;
        e.preventDefault();
        const r = el.getBoundingClientRect();
        return openRowMenu(m, { x: r.left + 24, y: r.bottom });
      }
      case 'Escape':
        if (searchOpen) {
          e.preventDefault();
          e.stopPropagation();
          input.focus();
        }
        return;
    }
  });

  // ---------- Search ----------

  function openSearch(): void {
    d.expand();
    if (!searchOpen) {
      searchOpen = true;
      searchRow.hidden = true;
      searchField.hidden = false;
    }
    input.focus();
    input.select();
    render();
  }

  function closeSearch(focusComposer = true): void {
    if (!searchOpen) return;
    searchOpen = false;
    input.value = '';
    hits = null;
    searching = '';
    window.clearTimeout(searchTimer);
    searchField.hidden = true;
    searchRow.hidden = false;
    clearBtn.hidden = true;
    render();
    if (focusComposer) d.focusComposer();
  }

  async function runSearch(q: string): Promise<void> {
    const my = ++searchSeq;
    let found: SearchHit[] = [];
    try {
      if (mocks.search) found = mocks.search.slice();
      else if (has.search !== false) found = await rpc('history.search', q, { limit: 40 });
    } catch (err) {
      if (absent(err)) has.search = false;
    }
    if (my !== searchSeq || query() !== q) return;
    if (!mocks.search && has.search === null) has.search = true;
    hits = { query: q, hits: Array.isArray(found) ? found : [] };
    searching = '';
    render();
  }

  function onQuery(): void {
    const q = query();
    clearBtn.hidden = !input.value;
    window.clearTimeout(searchTimer);
    searchSeq++;
    if (q.length >= SEARCH_MIN && (has.search !== false || mocks.search)) {
      searching = q;
      searchTimer = window.setTimeout(() => void runSearch(q), SEARCH_DELAY);
    } else searching = '';
    render();
  }

  function openResult(id: string): Promise<unknown> | void {
    if (!id) return;
    const quoted = results.find((r) => r.id === id)?.snippet;
    return d.open(id, quoted ? { query: query(), ...quoted } : undefined);
  }

  searchRow.addEventListener('click', () => openSearch());
  input.addEventListener('input', onQuery);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (input.value) {
        input.value = '';
        onQuery();
      } else closeSearch();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const first = list.querySelector<HTMLElement>('.search-result, .session-group, .session-item');
      first?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const first = list.querySelector<HTMLElement>('.search-result');
      if (first) void openResult(first.dataset.id ?? '');
    }
  });
  // An empty field gives the row back once the focus leaves the search (not when it moves into the results).
  input.addEventListener('blur', () =>
    setTimeout(() => {
      if (searchOpen && !input.value && !searchField.contains(document.activeElement) && !list.contains(document.activeElement)) closeSearch(false);
    }, 0),
  );
  clearBtn.addEventListener('click', (e) => {
    e.preventDefault();
    input.value = '';
    onQuery();
    input.focus();
  });

  // ---------- Navigation rows and footer ----------

  scheduledRow.addEventListener('click', () => d.openPage('scheduled'));
  customizeRow.addEventListener('click', () => d.openPage('customize'));
  dreamingRow.addEventListener('click', () => d.openPage('dreaming'));
  /** The row of the page in the main column shows selected, like a session on screen */
  function syncNav(): void {
    const page = d.page();
    for (const [row, id] of [[scheduledRow, 'scheduled'], [customizeRow, 'customize'], [dreamingRow, 'dreaming']] as const) {
      row.classList.toggle('active', page === id);
      if (page === id) row.setAttribute('aria-current', 'page');
      else row.removeAttribute('aria-current');
    }
  }
  /** A quiet dot on the row while a dream's proposals wait for the user */
  const syncDreaming = (s: { waiting?: number } | null | undefined) => {
    const n = Number(s?.waiting) || 0;
    dreamingDot.hidden = n === 0;
    dreamingRow.setAttribute('aria-label', n ? `Dreaming, ${n} suggestion${n === 1 ? '' : 's'} waiting` : 'Dreaming');
    dreamingRow.dataset.tip = n ? `${n} suggestion${n === 1 ? '' : 's'} waiting` : '';
    if (!n) delete dreamingRow.dataset.tip;
  };
  onPush('dreaming:changed', syncDreaming);
  modelChip.addEventListener('click', () => d.openSettings('model'));

  const syncModel = (c: AppConfig) => {
    if (!c) return;
    const p = activeProvider(c);
    const text = `${p.model || 'No model'} · ${p.label}`;
    modelLabel.textContent = text;
    modelChip.setAttribute('aria-label', `New sessions: ${text}. Open model settings`);
    modelChip.dataset.tip = `New sessions: ${text}`;
  };
  bus.on('config', syncModel);

  // Rows whose target is not in this build stay hidden.
  void probe(() => rpc('schedules.list')).then((ok) => (scheduledRow.hidden = !ok));
  void probe(() => rpc('parts.list')).then((ok) => (customizeRow.hidden = !ok));
  void rpc('dreaming.get').then(
    (s) => {
      dreamingRow.hidden = false;
      syncDreaming(s);
    },
    (err) => (dreamingRow.hidden = absent(err)),
  );
  void probe(() => rpc('history.stats')).then((ok) => (has.export = ok));

  // A session brought on screen (a fork from the menu, a notification, a search result) is shown where it sits; the
  // first one at start-up is not, so a collapsed family stays collapsed across launches.
  let shown = 0;
  bus.on('session-shown', (id) => {
    if (shown++ > 0) reveal(id);
    else render();
  });

  return {
    render,
    openSearch,
    startRename,
    debug: {
      mock(m: SidebarMocks | null) {
        if (!m) mocks = {};
        else {
          const next: SidebarMocks = { ...mocks };
          for (const k of Object.keys(m) as (keyof SidebarMocks)[]) {
            if (m[k] === null && k !== 'export') delete next[k];
            else (next as Record<string, unknown>)[k] = m[k];
          }
          mocks = next;
        }
        for (const k of Object.keys(overlay)) delete overlay[k];
        if (!m || 'runs' in m) runs.fake(mocks.runs ?? null);
        if (!m || 'work' in m) work.fake(mocks.work ?? null);
        hits = null;
        if (searchOpen && query()) onQuery();
        else render();
      },
      state() {
        return { search: searchOpen ? query() : null, has: { ...has }, rows: describeRows(list) };
      },
      resetCollapse() {
        groupState = {};
        parentState = new Set();
        writeJson(GROUPS_KEY, groupState);
        writeJson(PARENTS_KEY, []);
        render();
      },
    },
  };
}
