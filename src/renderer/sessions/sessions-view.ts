// The sessions as the window knows them: the list and the statuses the sidebar shows, the session on screen (bringing
// one on screen renders its transcript, then what is in flight, then the events that arrived in between), new, delete
// and fork, and the title editing in the top bar.

import type { AgentEvent, CommandResult, LiveState, PlanInfo, QueuedMessage, SessionMeta, SessionStatus, SiloHarnessApi, TranscriptItem } from '../../shared/types';
import { bus, type NoticeKind } from '../bus.js';
import type { ComposerDrafts } from '../composer/index.js';
import { byId } from '../dom.js';
import { onPush, rpc } from '../rpc.js';
import { doesStep } from './run-rows.js';

export interface SessionsViewDeps {
  api: SiloHarnessApi['sessions'];
  input: HTMLTextAreaElement;
  running(): boolean;
  /** Renders the transcript of the session brought on screen (renderer.ts composes the cards) */
  renderTranscript(items: TranscriptItem[]): void;
  /** An event of the session on screen, replayed from its LiveState or from the buffer (renderer.ts) */
  handleEvent(ev: AgentEvent): void;
  /** `joined`: a run already going in the session just brought on screen (its last turn counts on) */
  setRunning(v: boolean, startedAt?: number, turnStartedAt?: number, joined?: boolean): void;
  /** Ends the plan status line once the plan was decided elsewhere */
  syncPlanStatus(): void;
  /** The session's newest plan was decided in the main process: its card follows */
  updatePlanCard(plan: PlanInfo): void;
  /** A compaction of the session shown before goes with it, and one under way in the session shown is said */
  dropCompaction(): void;
  startCompaction(reason: 'auto' | 'manual', startedAt: number): void;
  /** The queue rows of the session shown before go with it; the shown session's queued messages come back */
  queue: { clear(): QueuedMessage[]; add(m: QueuedMessage): void };
  /** The task list from the session's meta, unless a tasks_updated event came in since `epoch` */
  tasksEpoch(): number;
  showSessionTasks(meta: SessionMeta | null | undefined, epoch: number): void;
  resetChanges(): void;
  refreshContext(): Promise<void>;
  scrollToBottom(force?: boolean): void;
  /** The sidebar's list and the pages in the main column, set up by the feature wiring after this */
  renderList(): void;
  closePage(): void;
  focusComposer(): void;
  /** What the chat bar holds goes and comes with its session */
  drafts: Pick<ComposerDrafts, 'leave' | 'show'>;
  systemMessage(text: string, kind?: 'info' | 'error' | 'notice'): void;
  noticeCard(markdown: string, fold?: CommandResult['fold']): void;
  showError(anchor: HTMLElement, message: string): void;
  cleanError(err: unknown): string;
}

export function createSessionsView({ api, input: inputEl, running, renderTranscript, handleEvent, setRunning, syncPlanStatus, updatePlanCard, dropCompaction, startCompaction, queue, tasksEpoch, showSessionTasks, resetChanges, refreshContext, scrollToBottom, renderList, closePage, focusComposer, drafts, systemMessage: addSystemMessage, noticeCard, showError, cleanError }: SessionsViewDeps) {
  const sessionTitle = byId('session-title');
  const newSessionBtn = byId<HTMLButtonElement>('new-session-btn');

  /** The session on screen. Other sessions may be running too: their events only update `statuses`. */
  let currentSessionId = '';
  let sessions: SessionMeta[] = [];
  /** Per session: running, waiting for the user, unread (from the session list, kept current by every session's events) */
  const statuses = new Map<string, SessionStatus>();

  /** Set from a switch's transcript until its LiveState is applied: the session's events wait here meanwhile */
  let syncing: { id: string; buffer: AgentEvent[] } | null = null;

  function statusOf(id: string): SessionStatus {
    return statuses.get(id) ?? sessions.find((m) => m.id === id)?.status ?? { running: false };
  }

  /** Keeps the sidebar's status of a session current from its events (the main process's next list push confirms it). */
  function trackStatus(id: string, ev: AgentEvent, onScreen: boolean): void {
    const before = statusOf(id);
    let next: SessionStatus | null = null;
    // Its report is in the session it belongs to now: that one is the news
    if (ev.type === 'user_message' && ev.origin === 'session' && ev.from && statusOf(ev.from).unread && sessions.some((m) => m.id === ev.from && m.origin === 'spawn' && m.parentId === id)) statuses.set(ev.from, { ...statusOf(ev.from), unread: undefined, failed: undefined });
    // A step of a flow is no news either: its run is, when it rests (the main process says so when it was the user who wrote there)
    const step = sessions.some((m) => m.id === id && doesStep(m));
    if (ev.type === 'run_start') next = { running: true, unread: onScreen ? undefined : before.unread };
    // Cut by "Send now": the session runs on with the next message
    else if (ev.type === 'run_end' && ev.continued) return;
    else if (ev.type === 'run_end') next = { running: false, attention: ev.reason === 'plan' ? 'plan' : undefined, unread: onScreen || step ? undefined : true, failed: ev.reason === 'error' ? (ev.message ?? '') : undefined };
    else if (ev.type === 'approval_request') next = { ...before, attention: 'approval' };
    else if (ev.type === 'approval_resolved' && before.attention === 'approval') next = { ...before, attention: undefined };
    else if (ev.type === 'question_request') next = { ...before, attention: before.attention === 'approval' ? 'approval' : 'question' };
    else if (ev.type === 'question_resolved' && before.attention === 'question') next = { ...before, attention: undefined };
    // A message from another session marks a session that is not on screen at once (the main process stores it)
    else if (ev.type === 'user_message' && ev.origin === 'session' && !onScreen && !before.unread) next = { ...before, unread: true };
    if (!next) return;
    statuses.set(id, next);
    renderSessionList();
  }

  // Inline title editing (click or F2; Enter saves, Escape cancels)
  let titleEditing = false;

  function setTitle(text: string): void {
    if (!titleEditing) sessionTitle.textContent = text;
    document.title = text && text !== 'New session' ? `${text} — Silo Harness` : 'Silo Harness';
  }

  /** The sidebar lists a session without a message under its draft's first words; above its chat bar they would be there twice */
  const titleOf = (m: SessionMeta): string => (m.messageCount || !m.draft || m.titleLocked ? m.title : 'New session');

  async function renameSession(id: string, title: string, anchor: HTMLElement): Promise<boolean> {
    try {
      const meta = await api.rename(id, title);
      const i = sessions.findIndex((s) => s.id === id);
      if (i >= 0) sessions[i] = meta;
      if (id === currentSessionId) setTitle(meta.title);
      renderSessionList();
      return true;
    } catch (err) {
      showError(anchor, `Couldn't rename: ${cleanError(err)}`);
      return false;
    }
  }

  function startTitleEdit(): void {
    if (titleEditing || !currentSessionId) return;
    titleEditing = true;
    // The one being renamed: ⌘N or a click on another session ends the edit with that one on screen already
    const id = currentSessionId;
    const original = sessionTitle.textContent ?? '';
    sessionTitle.contentEditable = 'plaintext-only';
    sessionTitle.classList.add('editing');
    sessionTitle.focus();
    const range = document.createRange();
    range.selectNodeContents(sessionTitle);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    const finish = async (save: boolean) => {
      if (!titleEditing) return;
      titleEditing = false;
      sessionTitle.removeEventListener('keydown', onKey);
      sessionTitle.removeEventListener('blur', onBlur);
      sessionTitle.contentEditable = 'false';
      sessionTitle.classList.remove('editing');
      sessionTitle.scrollLeft = 0;
      const next = (sessionTitle.textContent ?? '').replace(/\s+/g, ' ').trim();
      const shown = () => id === currentSessionId;
      sessionTitle.textContent = shown() ? original : (sessions.find((s) => s.id === currentSessionId)?.title ?? original);
      if (!save || !next || next === original) return;
      if (shown()) sessionTitle.textContent = next;
      const ok = await renameSession(id, next, sessionTitle);
      if (!ok && shown()) sessionTitle.textContent = original;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void finish(true);
        focusComposer();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        void finish(false);
        focusComposer();
      }
    };
    const onBlur = () => void finish(true);
    sessionTitle.addEventListener('keydown', onKey);
    sessionTitle.addEventListener('blur', onBlur);
  }
  sessionTitle.addEventListener('click', () => startTitleEdit());
  sessionTitle.addEventListener('keydown', (e) => {
    if (!titleEditing && e.key === 'Enter') {
      e.preventDefault();
      startTitleEdit();
    }
  });

  // ---------- The list and the session on screen ----------

  function renderSessionList(): void {
    renderList();
  }

  /** Re-reads the session list; returns the meta of the session on screen. */
  async function refreshSessions(): Promise<SessionMeta | null> {
    const [list, current] = await Promise.all([api.list(), api.current()]);
    applySessionList(list, current);
    return sessions.find((m) => m.id === currentSessionId) ?? null;
  }

  /**
   * Takes a session list from the main process (a refresh or a 'sessions:changed' push). The session on screen stays
   * the one this window shows (a list that was read before a switch must not switch back); `current` only seeds it at
   * start-up and stands in for it while it has no messages yet (the store lists those only once they have some).
   */
  function applySessionList(list: SessionMeta[], current?: SessionMeta | null): void {
    if (!Array.isArray(list)) return;
    if (!currentSessionId && current) currentSessionId = current.id;
    const mine = list.find((m) => m.id === currentSessionId) ?? (current?.id === currentSessionId ? current : sessions.find((m) => m.id === currentSessionId));
    sessions = mine && !list.some((m) => m.id === mine.id) ? [mine, ...list] : list;
    statuses.clear();
    for (const m of sessions) if (m.status) statuses.set(m.id, { ...m.status });
    // The window knows best whether the session on screen runs (its own events), and it is being read.
    if (currentSessionId) statuses.set(currentSessionId, { ...statusOf(currentSessionId), running: running(), unread: undefined });
    if (mine) {
      setTitle(titleOf(mine));
      applySessionPlan(mine);
    }
    renderSessionList();
    bus.emit('sessions', sessions);
  }

  /** The session's newest plan may have been decided in the main process (e.g. by a build run): update its card. */
  function applySessionPlan(meta: SessionMeta): void {
    if (meta.id !== currentSessionId || !meta.plan?.id) return;
    updatePlanCard(meta.plan);
    syncPlanStatus();
  }

  function onSessionChanged(meta: SessionMeta): void {
    const i = sessions.findIndex((s) => s.id === meta.id);
    if (i >= 0) sessions[i] = { ...sessions[i], ...meta };
    if (meta.id === currentSessionId) setTitle(titleOf(meta));
    renderSessionList();
    applySessionPlan(meta);
    void refreshSessions();
  }

  // Lines about something the user did in a session that is not on screen by now (a command's answer, a commit made):
  // they are said when it is.
  const unsaid = new Map<string, [text: string, kind: NoticeKind, fold?: CommandResult['fold']][]>();
  const say = (text: string, kind: NoticeKind, fold?: CommandResult['fold']): void => void (kind === 'card' ? noticeCard(text, fold) : addSystemMessage(text, kind));
  bus.on('notice', (id, text, kind, fold) => {
    if (id === currentSessionId && !syncing) say(text, kind, fold);
    else unsaid.set(id, [...(unsaid.get(id) ?? []), [text, kind, fold]]);
  });

  /** Bumped by every showSession, so the slower of two quick switches gives way */
  let showSeq = 0;

  /**
   * Brings a session on screen, running or not: its transcript, then what is in flight (LiveState: the streaming reply,
   * running tools, waiting approval cards, the queue, the status line), then the events that arrived in between.
   * The main process takes the transcript and the live state at the same moment and sends every later event after its
   * reply, so the result is what a window that had watched from the start would show.
   */
  async function showSession(id: string): Promise<boolean> {
    const my = ++showSeq;
    const epoch = tasksEpoch();
    let items: TranscriptItem[];
    try {
      items = await api.switch(id);
    } catch (err) {
      if (my === showSeq) addSystemMessage(cleanError(err), 'error');
      return false;
    }
    if (my !== showSeq) return false;
    syncing = { id, buffer: [] };
    currentSessionId = id;
    statuses.set(id, { ...statusOf(id), unread: undefined });
    // What belonged to the session shown before: its compaction status, queue rows and draft go with it.
    dropCompaction();
    queue.clear();
    drafts.leave(id);
    renderTranscript(items);
    const [live, draft] = await Promise.all([
      // (an older main process: the session shows as idle)
      rpc('sessions.live', id).catch(() => null),
      rpc('drafts.get', id).catch(() => null),
    ]);
    if (my !== showSeq) return false;
    const buffered = syncing?.id === id ? syncing.buffer : [];
    syncing = null;
    applyLive(live);
    drafts.show(id, draft);
    for (const ev of buffered) handleEvent(ev);
    for (const [text, kind] of unsaid.get(id) ?? []) say(text, kind);
    unsaid.delete(id);
    showSessionTasks(await refreshSessions(), epoch);
    if (my !== showSeq) return false;
    resetChanges();
    void refreshContext();
    scrollToBottom(true);
    bus.emit('session-shown', id);
    return true;
  }

  /** Shows what is in flight in the session just rendered, through the same paths its events take. */
  function applyLive(live: LiveState | null): void {
    const on = Boolean(live?.running);
    if (on !== running() || on) setRunning(on, live?.startedAt ?? Date.now(), live?.turnStartedAt, true);
    if (live?.compacting) startCompaction(live.compacting.reason, live.compacting.startedAt);
    if (!live || !on) {
      syncPlanStatus();
      return;
    }
    // Queued messages from elsewhere (a schedule, another session) get their bubble when delivered (user_message).
    for (const m of live.queue ?? []) if (!m.origin || m.origin === 'user' || m.origin === 'queue') queue.add(m);
    for (const t of live.tools ?? []) {
      handleEvent({ type: 'tool_start', id: t.id, name: t.name, args: t.args, ...(t.mcp ? { mcp: t.mcp } : {}) });
      if (t.output) handleEvent({ type: 'tool_output', id: t.id, ...t.output });
    }
    for (const a of live.approvals ?? []) handleEvent(a);
    for (const q of live.questions ?? []) handleEvent(q);
    if (live.thinking) handleEvent({ type: 'thinking_delta', text: live.thinking });
    if (live.text) handleEvent({ type: 'text_delta', text: live.text });
  }

  async function switchSession(id: string): Promise<void> {
    if (id === currentSessionId) return;
    await showSession(id);
  }

  async function newSession(): Promise<void> {
    let meta: SessionMeta;
    try {
      meta = await api.create();
    } catch (err) {
      addSystemMessage(cleanError(err), 'error');
      return;
    }
    await showSession(meta.id);
    focusComposer();
  }
  newSessionBtn.onclick = () => void newSession();

  async function deleteSession(id: string): Promise<void> {
    if (statusOf(id).running) return;
    const meta = id === currentSessionId ? await api.current() : sessions.find((s) => s.id === id);
    if (meta?.messageCount && !window.confirm(`Delete "${meta.title}"? This cannot be undone.`)) return;
    try {
      const wasCurrent = id === currentSessionId;
      const next = await api.delete(id);
      if (wasCurrent) await showSession(next.id);
      else await refreshSessions();
    } catch (err) {
      addSystemMessage(cleanError(err), 'error');
    }
  }

  /** Deletes several sessions the user agreed to; the one on screen gives way to the newest that is left */
  async function deleteSessions(ids: string[]): Promise<void> {
    let next: SessionMeta | null = null;
    try {
      for (const id of ids) if (!statusOf(id).running) next = await api.delete(id);
    } catch (err) {
      addSystemMessage(cleanError(err), 'error');
    }
    if (next && ids.includes(currentSessionId)) await showSession(next.id);
    else await refreshSessions();
  }

  async function forkSession(id: string): Promise<void> {
    if (statusOf(id).running) return;
    try {
      const source = sessions.find((s) => s.id === id);
      const fork = await api.fork(id);
      await showSession(fork.id);
      addSystemMessage(`Forked "${source?.title ?? 'session'}". The original is unchanged.`, 'notice');
    } catch (err) {
      addSystemMessage(cleanError(err), 'error');
    }
  }

  // The main process keeps the list current for every session (status changes, new and removed sessions).
  onPush('sessions:changed', (list) => applySessionList(list));
  // A notification was clicked: its session comes on screen.
  onPush('sessions:show', (id) => {
    if (typeof id !== 'string' || !id) return;
    if (id !== currentSessionId) void showSession(id);
    // The session is the one behind a page (Scheduled tasks, Dreaming): the chat view comes back
    else closePage();
  });

  return {
    /** The session on screen */
    currentId: () => currentSessionId,
    /** The session list as last read, the session on screen included */
    list: () => sessions,
    statusOf,
    trackStatus,
    /** The window knows best whether the session on screen runs: its own events say so */
    setRunningStatus: (v: boolean) => {
      if (currentSessionId) statuses.set(currentSessionId, { ...statusOf(currentSessionId), running: v });
    },
    /** True (and kept) while a switch to `id` waits for its LiveState: the event is replayed after it */
    buffer: (id: string, ev: AgentEvent) => {
      if (syncing && syncing.id === id) {
        syncing.buffer.push(ev);
        return true;
      }
      return false;
    },
    titleEditing: () => titleEditing,
    setTitle,
    startTitleEdit,
    renameSession,
    refreshSessions,
    onSessionChanged,
    showSession,
    switchSession,
    newSession,
    deleteSession,
    deleteSessions,
    forkSession,
  };
}
