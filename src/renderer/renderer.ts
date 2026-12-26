import type {
  AgentEvent,
  AppConfig,
  ChangeDiff,
  ChangeEntry,
  ContextInfo,
  FileHit,
  ImageAttachment,
  McpServerInfo,
  MessageOrigin,
  SiloHarnessApi,
  ProjectRules,
  QueuedMessage,
  RulesApi,
  SessionMeta,
  TaskItem,
  TerminalTabInfo,
  TranscriptItem,
} from '../shared/types';
import { brandMark, hydrateIcons, icon } from './icons.js';
import { byId, chatHasKeys, cleanError, escapeHtml, isTextField, writeClipboard } from './dom.js';
import { asArgs, inputProgressText, resetFileCache, statusVerb } from './tool-calls/index.js';
import { closeMenu, initTooltips, isMenuOpen } from './widgets/index.js';
import { MODES } from './bars/index.js';
import { createCards, type PlanCard } from './transcript/index.js';
import { attachmentLabel, createAttachmentTray, dataUrlToBlob, setupDropFiles } from './composer/index.js';
import { createChatCards } from './transcript/index.js';
import { createGoalStrip, createQueueList, createVoiceInput } from './composer/index.js';
import { normalizeContext } from './transcript/index.js';
import { mockMcpSource, type MockMcpSource } from './mcp/index.js';
import { rememberMcpNames } from './mcp/index.js';
import { createComposerView } from './composer/index.js';
import { createPanels, mockRulesSource } from './settings/index.js';
import { cleanTasks, createTaskList } from './tool-calls/index.js';
import { createSidebar, nextOf, type SidebarView } from './sessions/index.js';
import type { SetupChecks } from './bars/index.js';
import type { Schedule } from '../shared/schedules';
import { bus } from './bus.js';
import { onPush, rpc } from './rpc.js';
import { stampReply } from './transcript/index.js';
import { appendTranscriptItem, setTranscriptSink, transcriptItemRenderer, type ExtraTranscriptItem } from './transcript/index.js';
import { PROPOSAL_TOOLS, proposalEnded, setupDreamingView } from './pages/index.js';
import { createModsHost } from './mods/index.js';
import { createSettingsPage, landingFor, setupProjectNotice } from './settings/index.js';
import { createCasesPage, createCustomizePage, createPages, navOf, type PageRoute, type PagesView } from './pages/index.js';
import { createScheduledPage } from './pages/index.js';
import { createDreamingPage } from './pages/index.js';
import { setNameLookup } from './tool-calls/index.js';
import { appNotice, unframe } from './transcript/index.js';
import { sessionProvider } from './bars/index.js';
import { type ActionId, actionOfKeys, createShortcutsSheet } from './widgets/index.js';
import { createPalette } from './palette/index.js';
import { createCommandRuns, createSlashMenu } from './composer/index.js';
import { createConfirmDialog } from './widgets/index.js';
import { createSidePane, type PaneTab } from './side-pane/index.js';
import { createConnection } from './bars/index.js';
import { createToolGroups } from './tool-calls/index.js';
import { createTurnChanges, createTurnFold, showFoundText } from './transcript/index.js';
import { type CardDeps, createApprovals } from './tool-calls/index.js';
import { createTranscript } from './transcript/index.js';
import { createRewind } from './transcript/index.js';
import { createSessionMessages } from './transcript/index.js';
import { createChildCards, createSessionsView } from './sessions/index.js';
import { createSidebarRoom, createStatusLine } from './bars/index.js';
import { createHeader } from './bars/index.js';
import { createEffortPill } from './bars/index.js';

declare global {
  interface Window {
    oc: SiloHarnessApi;
    __oc_debug?: {
      /**
       * A user bubble, optionally with images (data: URLs), the mentioned paths a reloaded transcript would carry and
       * the checkpoint index (turn) that gives it a Rewind action (clicking it really rewinds the current session)
       */
      user(text: string, images?: string[], mentions?: string[], turn?: number): void;
      /** Shows the task list card with these tasks (an empty list or null hides it); nothing reaches the main process */
      tasks(tasks: TaskItem[] | null): void;
      renderMarkdown(md: string): void;
      emit(ev: AgentEvent): void;
      /** Feeds the Diff pane from memory instead of oc.changes (pass null to go back to the real tracker) */
      mockChanges(list: ChangeEntry[] | null, diffs?: Record<string, Partial<ChangeDiff>>): void;
      terminal: {
        /** A terminal tab's text (scrollback and screen, wrapped rows joined); the active tab by default */
        screen(id?: string): string;
        /** The terminal tabs in strip order */
        tabs(): TerminalTabInfo[];
        /** true: an in-memory fake shell instead of oc.terminal (echo, pwd, cd, ls, clear, colors, sleep N, exit); false: the real one again */
        mock(on: boolean): void;
        /** Types into a tab as the user would (the active tab by default), e.g. "echo hi\r" */
        input(text: string, id?: string): void;
      };
      /** Adds an image to the composer through the same pipeline as paste, drop and the picker */
      attach(dataUrl: string, name?: string): Promise<ImageAttachment>;
      /** The composer's attachments, in order */
      attachments(): ImageAttachment[];
      /** Messages waiting in the queue, oldest first */
      queue(): QueuedMessage[];
      mcp: {
        /** Settings → MCP servers (and /mcp) show these servers from memory instead of oc.mcp; actions change only that copy. null goes back to oc.mcp */
        mock(servers: McpServerInfo[] | null): void;
      };
      /** Sets the context meter directly (null hides it) */
      context(info: ContextInfo | null): void;
      files: {
        /** The @ picker shows these hits (whatever the query, up to its limit) instead of asking oc.files.search; null goes back to it */
        mock(hits: FileHit[] | null): void;
      };
      rules: {
        /** Settings → Permissions shows these rules from memory instead of oc.rules; removing one changes only that copy. null goes back to oc.rules */
        mock(rules: ProjectRules | null): void;
      };
      /**
       * Renders the welcome screen's setup strip from these checks (true = fine; a key left out counts as fine)
       * instead of the real ones, which stop re-checking meanwhile; null goes back to the real checks
       */
      setup(checks: Partial<SetupChecks> | null): void;
      /**
       * The welcome screen's folder menu lists these folders instead of config.recentDirs (after the Silo folder;
       * picking one really switches to it); null goes back to config.recentDirs
       */
      recent(dirs: string[] | null): void;
    };
  }
}

const oc = window.oc;
const $ = byId;

hydrateIcons();

const shell = document.querySelector<HTMLElement>('.shell')!;
const mainEl = document.querySelector<HTMLElement>('.main')!;
const transcriptWrap = document.querySelector<HTMLElement>('.transcript-wrap')!;
const messagesEl = $('messages');
const emptyState = $('empty-state');
const inputEl = $<HTMLTextAreaElement>('input');
const sendBtn = $<HTMLButtonElement>('send-btn');
const stopBtn = $<HTMLButtonElement>('stop-btn');
const modeBtn = $<HTMLButtonElement>('mode-btn');
const modelBtn = $<HTMLButtonElement>('model-btn');
const cwdBtn = $<HTMLButtonElement>('cwd-btn');
const slashMenu = $('slash-menu');
const mentionMenu = $('mention-menu');
const settingsDialog = $<HTMLDialogElement>('settings');
const shortcutsDialog = $<HTMLDialogElement>('shortcuts');
const browsingPill = $('browsing-pill');
const confirmDialog = $<HTMLDialogElement>('confirm-dialog');
const browserView = $('browser-view');
const attachBtn = $<HTMLButtonElement>('attach-btn');
const attachInput = $<HTMLInputElement>('attach-input');
const attachNote = $('attach-note');
const queueEl = $('queue');
const taskListEl = $('task-list');
const lightbox = $<HTMLDialogElement>('lightbox');
const lightboxImg = $<HTMLImageElement>('lightbox-img');
const lightboxCaption = $('lightbox-caption');
const statusFlash = $('status-flash');

$('empty-mark').innerHTML = brandMark(40);

let config: AppConfig;
/** The variables a module made below writes and code here reads too: one object both sides hold */
const state = {
  /** `config` itself stays here (most of this file reads it); a module reads and replaces it through this accessor */
  get config(): AppConfig {
    return config;
  },
  set config(next: AppConfig) {
    config = next;
  },
  /** From a confirmed Rewind until the transcript is back: sending and other rewinds wait */
  rewinding: false,
  /** Bumped by every turn sync and every re-render, so a transcript read that started earlier is dropped */
  turnSync: 0,
  activePlan: null as PlanCard | null,
  debugMcp: null as MockMcpSource | null,
  debugRules: null as RulesApi | null,
};
/** Bumped by every tasks_updated event (and the debug hook), so a session read that started earlier cannot overwrite the list */
let tasksEpoch = 0;
/** Paths picked from the @ menu in this window: their tokens become chips in the bubbles sent from here (even @Makefile) */
const pickedPaths = new Set<string>();

const tray = createAttachmentTray({
  root: $('attachments'),
  onChange: () => {
    updateSendButton();
    statusLine.syncKeys();
    void refreshVisionNote();
  },
  onPreview: (a) => openLightbox(a.dataUrl, a.name, attachmentLabel(a)),
  onFocusComposer: () => inputEl.focus(),
});

const queueList = createQueueList({
  root: queueEl,
  unqueue: async (msg, button) => {
    try {
      if (await oc.unqueue(msg.id)) return true;
      showInlineError(button, 'Already sent to the agent.');
    } catch (err) {
      showInlineError(button, `Couldn't remove the message: ${cleanError(err)}`);
    }
    return false;
  },
  sendNow: async (msg, button) => {
    try {
      // False: no longer queued (delivered, removed, or the run ended); its own event moves the row
      return await oc.sendNow(msg.id);
    } catch (err) {
      showInlineError(button, `Couldn't send the message now: ${cleanError(err)}`);
    }
    return false;
  },
  onChange: () => syncQueueHeight(),
});

/** The session's goal (/goal), over the chat bar */
const goalStrip = createGoalStrip({ root: $('goal-strip'), sessionId: () => currentSessionId(), failed: (button, text) => showInlineError(button, text) });
bus.on('session-shown', (id) => goalStrip.show(sessions().find((m) => m.id === id)?.goal));

/** The agent's task list, a card that is always last in the conversation (tasks_updated, SessionMeta.tasks) */
const taskList = createTaskList({ root: taskListEl, home: messagesEl, after: emptyState, onChange: () => scrollToBottom() });

/** A task list from an event or the debug hook. */
function showTasks(tasks: unknown): void {
  tasksEpoch++;
  taskList.set(cleanTasks(tasks));
}

/** The current session's task list from its meta (on load and after switching), unless an event came in since `epoch`. */
function showSessionTasks(meta: SessionMeta | null | undefined, epoch: number): void {
  if (!meta || meta.id !== currentSessionId() || epoch !== tasksEpoch) return;
  taskList.set(cleanTasks(meta.tasks));
}

/** True when the composer has text, images or images still being processed. */
function composerHasContent(): boolean {
  return Boolean(inputEl.value.trim()) || tray.items().length > 0 || tray.pending() > 0;
}

/** Nothing typed and nothing attached (keys like y/n/Enter then go to an approval or plan card). */
function composerEmpty(): boolean {
  return !inputEl.value && tray.items().length === 0 && tray.pending() === 0;
}

// ---------- Errors shown next to the control that failed ----------

let inlineError: HTMLElement | null = null;
let inlineErrorTimer: number | undefined;
function showInlineError(anchor: HTMLElement, message: string): void {
  inlineError?.remove();
  window.clearTimeout(inlineErrorTimer);
  const el = document.createElement('div');
  el.className = 'inline-error';
  el.setAttribute('role', 'alert');
  el.innerHTML = `${icon('circle-alert', 14)}<span>${escapeHtml(message)}</span>`;
  document.body.appendChild(el);
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  const left = Math.max(8, Math.min(r.left, window.innerWidth - 8 - w));
  let top = r.bottom + 6;
  const view = browserViewRect();
  if (top + hgt > window.innerHeight - 8 || (view && left < view.right && left + w > view.left && top < view.bottom && top + hgt > view.top)) top = r.top - 6 - hgt;
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(Math.max(8, top))}px`;
  inlineError = el;
  inlineErrorTimer = window.setTimeout(() => {
    el.remove();
    if (inlineError === el) inlineError = null;
  }, 5000);
}

function dialogOpen(): boolean {
  return document.querySelector('dialog[open]') !== null;
}

/** A page (Scheduled tasks, Dreaming) is in the main column in place of the session */
function pageOpen(): boolean {
  return shell.classList.contains('page-open');
}

function browserViewRect(): DOMRect | null {
  if (shell.classList.contains('browser-hidden') || dialogOpen() || pageOpen()) return null;
  return browserView.getBoundingClientRect();
}

initTooltips(browserViewRect);

// ---------- Transcript ----------

const transcript = createTranscript({
  messages: messagesEl,
  emptyState,
  workingDirectory: () => config?.workingDirectory ?? '',
  pickedPaths,
  changesApi: () => oc.changes,
  openLightbox: (src, name, caption) => openLightbox(src, name, caption),
  rewindTo: (msg, button) => rewindTo(msg, button),
  // The tool rows are set up right after this
  foldable: (el) => foldable(el),
  endLiveRun: () => endLiveRun(),
  showError: (anchor, message) => showInlineError(anchor, message),
  cleanError,
  // The chat cards are set up right after the tool rows
  replyEnded: (msg, raw) => chatCards.replyEnded(msg, raw),
  nodeAdded: (el) => turnFold.nodeAdded(el),
});
const { scrollToBottom, showJump, addNode, addThinking, bubbleImage, setTurn, turnOf, addUserMessage, addSystemMessage, addNoticeCard, addCompaction, assistantText, appendAssistantText, endAssistant, appendThinking, finishThinking } = transcript;

// The "Working for 18s" line over a turn's process, and the fold once it has its answer (turn-fold.ts)
const turnFold = createTurnFold({
  messages: messagesEl,
  config: () => config,
  changes: createTurnChanges({ messages: messagesEl, sessionId: () => currentSessionId(), review: (paths, first) => (changesPane.showOnly(paths, first), showPaneTab('diff')), confirm: (opts) => confirmAction(opts), showError: (anchor, message) => showInlineError(anchor, message), focusComposer: () => inputEl.focus() }),
});

// Messages between sessions: "Received message from …" and "Messaged …" lines (session-messages.ts)
const sessionMessages = createSessionMessages({ messages: messagesEl, sessions: () => sessions(), openSession: (id) => void openFromPage(id), openRun: (id) => pane.showRun(id), addUserRow: transcript.addUserRow });

// Tool rows, and the runs of them that fold into one line (tool-groups.ts)
const toolGroups = createToolGroups({ messages: messagesEl, config: () => config, running: () => running(), addNode, endAssistant, finishThinking, scrollToBottom, ownRow: sessionMessages.ownRow, toBackground: (call) => void rpc('sessions.toBackground', currentSessionId(), call) });
const { summaryMode, foldable, settleRun, refoldAll, endLiveRun, addToolCard, finishToolCard } = toolGroups;

// Pull request and document cards under the replies (chat-cards.ts)
const chatCards = createChatCards({
  messages: messagesEl,
  cwd: () => config?.workingDirectory ?? '',
  addNode,
  scrollToBottom,
  showPaneTab: (tab) => showPaneTab(tab),
  showError: (anchor, message) => showInlineError(anchor, message),
  cleanError,
  sessionId: () => currentSessionId(),
  send: (text) => sendPlain(text),
});

// Approval and question cards (approvals.ts)
const cardDeps: CardDeps = {
  input: inputEl,
  api: oc,
  setConfig: (next) => {
    config = next;
  },
  currentMode: () => currentMode(),
  applyConfigToUi: () => applyConfigToUi(),
  announceMode: (before) => announceMode(before),
  // Set up under the Permissions heading below, long before a card is answered
  refreshRules: () => rulesPanel.refresh(),
  dialogOpen,
  composerEmpty,
  systemMessage: addSystemMessage,
  cleanError,
};
const approvals = createApprovals({
  ...cardDeps,
  lastCard: toolGroups.lastCard,
  cardFor: toolGroups.cardFor,
  addNode,
  endAssistant,
  finishThinking,
  scrollToBottom,
  settleRun,
  send: () => sendBar(),
  onWaiting: (card) => {
    statusLine.setWaiting(card);
    turnFold.setWaiting(card !== null);
    updateSendButton();
  },
});
const { addApprovalCard, addQuestionCard } = approvals;

// Plan cards: the newest proposed plan has the buttons; Enter builds and Esc keeps planning while it is the last card.
const DEFAULT_PLACEHOLDER = inputEl.placeholder;
const RUNNING_PLACEHOLDER = 'Queue a message…';
/** The placeholder while no run is going (the default, or a plan's: cards.ts) */
let basePlaceholder = DEFAULT_PLACEHOLDER;

function setBasePlaceholder(text: string): void {
  basePlaceholder = text;
  syncPlaceholder();
}

function syncPlaceholder(): void {
  inputEl.placeholder = running() ? RUNNING_PLACEHOLDER : basePlaceholder;
}
const { planCards, addPlanCard, artifactCards, addArtifactCard, isLastCard, leavePlanPlaceholder } = createCards({
  state,
  oc,
  inputEl,
  modeBtn,
  slashMenu,
  MODES,
  approvals,
  DEFAULT_PLACEHOLDER,
  setBasePlaceholder,
  endAssistant,
  finishThinking,
  addNode,
  // Set up further down: reached once a card is on screen, never at start-up
  running: () => running(),
  statusState: () => statusState(),
  setStatus: (status) => setStatus(status),
  currentMode: () => currentMode(),
  applyConfigToUi: () => applyConfigToUi(),
  titleEditing: () => titleEditing(),
  showPaneTab: (tab) => showPaneTab(tab),
  dialogOpen,
  composerEmpty,
  composerHasContent,
  showInlineError,
});

function clearMessages(): void {
  approvals.dispose();
  showJump(false);
  messagesEl.querySelectorAll(':scope > :not(#empty-state)').forEach((n) => n.remove());
  emptyState.hidden = false;
  transcript.reset();
  toolGroups.reset();
  turnFold.reset();
  hiddenTools.clear();
  planCards.clear();
  artifactCards.clear();
  chatCards.reset();
  callArgs.clear();
  state.activePlan = null;
  state.turnSync++;
  // ⌘↑ walks the messages on screen: a walk through the previous session's is over
  composerHistory.reset();
  setBasePlaceholder(DEFAULT_PLACEHOLDER);
  if (statusState() !== 'run') setStatus('off');
  clearBrowsing();
  resetFileCache();
}

function renderTranscript(items: TranscriptItem[]): void {
  clearMessages();
  turnFold.rendering(true);
  // Only the newest plan can still be decided, and only if nothing was said after it.
  let lastPlan = -1;
  let lastUser = -1;
  items.forEach((item, i) => {
    if (item.role === 'plan') lastPlan = i;
    else if (item.role === 'user' && appNotice(item.origin, item.from, item.text ?? '') === null) lastUser = i;
  });
  items.forEach((item, i) => {
    if (item.role === 'user') {
      // The app's own line about other sessions (an exchange paused): a quiet notice, as it was when it came
      const notice = appNotice(item.origin, item.from, item.text ?? '');
      if (notice !== null) {
        addSystemMessage(notice, 'notice');
        return;
      }
      let el = sessionMessages.addLine(item.origin, item.text ?? '', item.from, item.turn);
      if (!el) {
        const images = Array.isArray(item.images) ? item.images.filter((src): src is string => typeof src === 'string' && Boolean(src)) : [];
        const shown = unframe(item.origin, item.text ?? '');
        el = addUserMessage(shown.text, images.map((src) => ({ src })), Array.isArray(item.mentions) ? item.mentions : null, { turn: item.turn, originLabel: item.origin ? originLabel(item.origin, item.from, shown.note) : undefined, markdown: writtenByModel(item.origin), folded: item.origin === 'dream' });
      }
      // How long the turn it starts worked: its header reads it (turn-fold.ts)
      if (typeof item.worked === 'number') el.dataset.worked = String(item.worked);
      if (item.undone) el.dataset.undone = 'true';
    } else if (item.role === 'assistant') {
      appendAssistantText(item.text);
      if (typeof item.at === 'number') stampReply(lastReply(), item.at);
      endAssistant();
    } else if (item.role === 'thinking') {
      addThinking(item.text, item.ms);
    } else if (item.role === 'plan') {
      addPlanCard(item.plan, { interactive: i === lastPlan && i > lastUser && item.plan?.status === 'proposed' });
    } else if (item.role === 'artifact') {
      addArtifactCard(item.artifact);
    } else if (item.role === 'compaction') {
      addCompaction(item.compaction);
    } else if (item.role === 'note') {
      connection.runError(addSystemMessage(item.text, item.level), item);
    } else if (item.role === 'tool') {
      if (item.name === 'submit_plan' && item.ok) return;
      const card = addToolCard(item.name, item.args);
      finishToolCard({ name: item.name, result: item.result, ok: item.ok, sandbox: item.sandbox, change: item.change }, card);
      chatCards.toolEnded(item.name, item.args, item.result, item.ok);
    } else {
      // A role a feature registered (transcript-items.ts)
      const extra = item as unknown as ExtraTranscriptItem;
      const el = transcriptItemRenderer(extra.role)?.(extra);
      if (el) appendExtraNode(el);
    }
  });
  // Cards of the last calls when no reply came after them (in a session still running, they wait no longer either)
  chatCards.flush();
  turnFold.rendering(false);
  scrollToBottom(true);
}

/** The newest reply in the transcript */
function lastReply(): HTMLElement | undefined {
  return [...messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.assistant')].pop();
}

/** A feature's transcript row: after the streaming reply and the thinking block are closed. */
function appendExtraNode(el: HTMLElement): void {
  endAssistant();
  finishThinking();
  addNode(el);
}
setTranscriptSink(appendExtraNode);

/** A message another session sent, a summary a merge wrote, or a dream's digest: written for a model, as Markdown. */
function writtenByModel(origin: MessageOrigin | undefined): boolean {
  return origin === 'session' || origin === 'command' || origin === 'dream';
}

/**
 * "from schedule", "from session Fix the tests", … for a user message that was not typed here. `note` is what the
 * message's frame said about the sender (a sub-session "finished a turn", "was stopped").
 */
function originLabel(origin: MessageOrigin, from?: string, note?: string): string | undefined {
  if (origin === 'user' || origin === 'queue') return undefined;
  if (origin === 'session') {
    const title = from ? sessions().find((m) => m.id === from)?.title : undefined;
    return `from session ${title ?? from ?? 'another session'}${note ? ` · ${note}` : ''}`;
  }
  if (origin === 'mod') return from ? `from mod ${from}` : 'from a mod';
  if (origin === 'schedule') return from ? `scheduled: ${from}` : 'scheduled';
  if (origin === 'remote') return 'from remote control';
  if (origin === 'dream') return 'from dreaming';
  if (origin === 'checks') return `keep fixing until green${note ? ` · ${note}` : ''}`;
  // A slash command put this into the conversation; with a session behind it, it is that session's merged summary.
  if (origin === 'command') {
    const title = from ? sessions().find((m) => m.id === from)?.title : undefined;
    return title ? `merged from ${title}` : from ? 'merged' : 'from a command';
  }
  return `from ${origin}`;
}

// ---------- Rewind: user bubbles carry their checkpoint (turn); Rewind goes back to it ----------

const { syncTurns, clearTurns, syncBusyUi, chooseMessage, rewindTo } = createRewind({
  state,
  oc,
  shell,
  messagesEl,
  sendBtn,
  inputEl,
  transcript,
  setTurn,
  turnOf,
  taskList,
  // Set up further down: reached once a rewind or a run is under way, never at start-up
  currentSessionId: () => currentSessionId(),
  running: () => running(),
  compacting: () => compacting(),
  confirmAction: (opts) => confirmAction(opts),
  renderTranscript,
  showTasks,
  addSystemMessage,
  giveBack: (session, message) => drafts.giveBack(session, message),
  dialogOpen,
  showInlineError,
  refreshSessions: () => refreshSessions(),
  changesPane: { refresh: () => changesPane.refresh() },
  refreshContext: () => refreshContext(),
});

// ---------- Run state: the status line, compaction status and the context meter (status-line.ts) ----------

const statusLine = createStatusLine({
  sessionId: () => currentSessionId(),
  boundary: transcriptWrap,
  api: oc,
  config: () => config,
  currentMode: () => currentMode(),
  composerHasContent,
  planPending: () => Boolean(state.activePlan?.pending()),
  planIsLast: () => Boolean(state.activePlan && isLastCard(state.activePlan.el)),
  startingOllama: () => connection.startingOllama(),
  updateSendButton: () => updateSendButton(),
  syncPlaceholder,
  syncBusyUi,
  setRunningStatus: (v) => sessionsView.setRunningStatus(v),
  updateLastGroup: () => toolGroups.updateLastGroup(),
  refreshSessions: () => refreshSessions(),
  openSettings: (section) => openSettings(section),
  cleanError,
});
const { setStatus, setStatusText, baseVerb, showPlanReady, syncPlanStatus, syncSpin, startCompaction, endCompaction, compactNow, contextMeter, refreshContext } = statusLine;
/** The session on screen started or stopped running: the status line, and the header of the turn going on */
function setRunning(v: boolean, startedAt = Date.now(), turnStartedAt?: number, joined = false): void {
  statusLine.setRunning(v, startedAt);
  turnFold.setRunning(v, startedAt, turnStartedAt, joined);
}
/** Whether a run is going on, the compaction in progress and the status line's state: read through these */
const running = statusLine.running;
const compacting = statusLine.compacting;
const statusState = statusLine.state;

// Browser tools: an "Agent is browsing" pill while one runs, and the Browser tab comes forward.
const browsingTools = new Set<string>();
function clearBrowsing(): void {
  browsingTools.clear();
  browsingPill.hidden = true;
}

/** Tool calls that do not get a row (the plan and artifacts arrive as cards instead), with their arguments. */
const hiddenTools = new Map<string, unknown>();
/** The arguments of the calls in flight, by id: a finished call's pull request or document card reads them */
const callArgs = new Map<string, unknown>();
const CARD_TOOLS = new Set(['submit_plan', 'create_artifact', 'next_step', ...PROPOSAL_TOOLS]);
/** Events that mean the model is not silent (or the request is over): a silence on the status line ends */
const ENDS_SILENCE = new Set<AgentEvent['type']>(['text_delta', 'thinking_delta', 'input_progress', 'thinking_done', 'reply_discarded', 'retry_status', 'tool_start', 'run_end']);
/** The status line shows a tool call's input being written (input_progress) */
let inputShown = false;
const CHECKING_TEXT = 'Checking…';

/**
 * Auto mode's safety check of a call began or ended (check_status): its row says "Checking…" meanwhile instead of
 * looking as if the command already ran. Returns the call's tool name when its row is on screen.
 */
function markChecking(id: string | undefined, on: boolean): string | undefined {
  const card = id ? toolGroups.cardFor(id) : undefined;
  if (!card) return undefined;
  card.el.classList.toggle('checking', on);
  const summary = card.el.querySelector(':scope > summary');
  const tag = summary?.querySelector(':scope > .tool-check');
  if (on && summary && !tag) {
    const el = document.createElement('span');
    el.className = 'tool-check';
    el.textContent = CHECKING_TEXT;
    const meta = summary.querySelector(':scope > .tool-meta');
    if (meta) meta.before(el);
    else summary.append(el);
  } else if (!on) tag?.remove();
  // The shut line of the run of calls reads like this row, "Checking…" included
  toolGroups.updateLastGroup();
  return card.el.dataset.tool;
}

function handleEvent(ev: AgentEvent, synthetic = false): void {
  if ((ev.type === 'tool_start' || ev.type === 'approval_request') && ev.mcp) rememberMcpNames(ev.name, ev.mcp);
  if (ENDS_SILENCE.has(ev.type)) statusLine.setSilence(null);
  if (inputShown && ev.type !== 'input_progress' && ENDS_SILENCE.has(ev.type)) {
    // The reply is complete (or taken back): the line goes back to what the run does; tool_start sets its verb below
    inputShown = false;
    setStatusText(baseVerb());
  }
  switch (ev.type) {
    case 'run_start':
      setRunning(true);
      break;
    case 'user_message': {
      const starts = () => {
        finishThinking();
        endAssistant();
        turnFold.turnStarted();
      };
      if (sessionMessages.addLine(ev.origin, String(ev.text ?? ''), ev.from, ev.turn, starts)) break;
      const notice = appNotice(ev.origin, ev.from, String(ev.text ?? ''));
      if (notice !== null) {
        // It starts a turn, or is read in one
        if (ev.origin === 'terminal') starts();
        addSystemMessage(notice, 'notice');
        break;
      }
      // A message typed here (or queued from here) already has its bubble; one from elsewhere gets one now, labelled.
      const shown = unframe(ev.origin, String(ev.text ?? ''));
      const label = originLabel(ev.origin, ev.from, shown.note);
      if (!label) break;
      starts();
      addUserMessage(shown.text, [], null, { turn: ev.turn, originLabel: label, markdown: writtenByModel(ev.origin), folded: ev.origin === 'dream' });
      break;
    }
    case 'thinking_delta':
      setStatusText('Thinking…');
      appendThinking(ev.text);
      break;
    case 'thinking_done':
      finishThinking();
      // The model call completed: what it streamed is the reply
      transcript.keepReply();
      break;
    case 'reply_discarded':
      // The call failed after it began to stream and is tried again: its text and thinking go
      transcript.discardReply();
      break;
    case 'text_delta':
      setStatusText(currentMode() === 'plan' ? 'Planning…' : 'Responding…');
      finishThinking();
      appendAssistantText(ev.text);
      break;
    case 'text_done':
      stampReply(lastReply(), Date.now());
      endAssistant();
      break;
    case 'tool_start': {
      const id = ev.id ?? ev.name;
      callArgs.set(id, ev.args);
      if (CARD_TOOLS.has(ev.name)) {
        hiddenTools.set(id, ev.args);
        setStatusText(ev.name === 'submit_plan' ? 'Writing the plan…' : statusVerb(ev.name));
        break;
      }
      setStatusText(statusVerb(ev.name));
      if (ev.name.startsWith('browser_')) {
        browsingTools.add(id);
        browsingPill.hidden = false;
        if (pane.visible() && pane.tab() !== 'browser') showPaneTab('browser');
      } else if (ev.name.startsWith('terminal_')) {
        // Same rule as the browser: a visible pane comes to the Terminal tab (without opening a shell of its own;
        // terminal_run opens the agent's tab); a hidden pane stays hidden.
        if (pane.visible() && pane.tab() !== 'terminal') {
          terminalPane.holdAutoOpen();
          showPaneTab('terminal');
        }
        const tabId = asArgs(ev.args).tab_id;
        if (typeof tabId === 'string' || typeof tabId === 'number') terminalPane.select(String(tabId).trim());
      }
      addToolCard(ev.name, ev.args, ev.id);
      break;
    }
    case 'tool_output':
      toolGroups.notePrinted(ev);
      break;
    case 'tool_end': {
      const id = ev.id ?? ev.name;
      chatCards.toolEnded(ev.name, callArgs.get(id), ev.result, ev.ok);
      callArgs.delete(id);
      if (hiddenTools.has(id)) {
        const args = hiddenTools.get(id);
        hiddenTools.delete(id);
        // A plan or artifact that could not be made is shown as a failed row, so the error is visible.
        const failed = !ev.ok || (ev.name === 'create_artifact' && /^\s*Error\b/.test(String(ev.result ?? '')));
        if (failed) finishToolCard({ ...ev, ok: false, id: undefined }, addToolCard(ev.name, args));
        // The next-step card under the reply (next-step.ts)
        else if (ev.name === 'next_step') appendTranscriptItem({ role: 'next_step', args, live: true });
        // A dream's proposal is its card (dreaming.ts)
        else if (PROPOSAL_TOOLS.includes(ev.name) && !proposalEnded(ev.name, String(ev.result ?? ''), true)) finishToolCard({ ...ev, id: undefined }, addToolCard(ev.name, args));
        if (ev.name !== 'submit_plan') setStatusText(baseVerb());
        break;
      }
      if (browsingTools.delete(id)) browsingPill.hidden = browsingTools.size === 0;
      finishToolCard(ev);
      setStatusText(baseVerb());
      break;
    }
    case 'usage':
      statusLine.reportUsage(Number(ev.promptTokens) || 0, Number(ev.completionTokens) || 0);
      break;
    case 'cost':
      statusLine.reportCost(typeof ev.label === 'string' ? ev.label : undefined);
      break;
    case 'input_progress':
      // The model is writing a call's input; the call's row comes once the reply is complete
      inputShown = true;
      setStatusText(inputProgressText(String(ev.name ?? ''), Number(ev.chars) || 0));
      break;
    case 'stream_idle':
      statusLine.setSilence(typeof ev.ms === 'number' ? { ms: ev.ms, dropMs: ev.dropMs, pings: ev.pings === true } : null);
      break;
    case 'check_status': {
      const tool = markChecking(ev.id, ev.running === true);
      if (ev.running) setStatusText(CHECKING_TEXT);
      else if (statusLine.statusText() === CHECKING_TEXT) setStatusText(tool ? statusVerb(tool) : baseVerb());
      break;
    }
    case 'hook_status':
    case 'retry_status':
      // A hook's statusMessage while it runs, or the wait before a model call is tried again (one line; the status
      // text never wraps)
      setStatusText(typeof ev.text === 'string' && ev.text.trim() ? ev.text.replace(/\s+/g, ' ').trim().slice(0, 120) : baseVerb());
      break;
    case 'approval_request':
      addApprovalCard(ev, synthetic);
      break;
    case 'question_request':
      addQuestionCard(ev, synthetic);
      break;
    case 'question_resolved':
      // Answered here, on the phone, or ended by a stop: the card goes; the call's row shows the answers
      approvals.questionResolved(ev.id);
      break;
    case 'approval_resolved':
      // Answered on the phone (or ended by a stop): the card on screen goes as if it had been answered here
      approvals.approvalResolved(ev);
      break;
    case 'plan_proposed':
      setStatusText('Plan ready for review');
      addPlanCard(ev.plan, { synthetic });
      scrollToBottom(true);
      if (!running()) showPlanReady();
      break;
    case 'changes_updated':
      changesPane.updated(Number(ev.count));
      break;
    case 'context':
      contextMeter.set(normalizeContext(ev.context));
      break;
    case 'compact_start':
      startCompaction(ev.reason === 'auto' ? 'auto' : 'manual');
      break;
    case 'compact_end':
      endCompaction();
      if (ev.compaction && typeof ev.compaction === 'object') {
        addCompaction(ev.compaction);
        // Checkpoints in the folded part are gone and the kept ones were renumbered: read them back (a run does at its end).
        clearTurns();
        void syncTurns();
      } else if (ev.error) {
        statusLine.compactFailed();
        addSystemMessage(String(ev.error), 'error');
      }
      break;
    case 'queue_delivered': {
      const msg = queueList.remove(ev.id);
      if (msg) {
        finishThinking();
        endAssistant();
        turnFold.turnStarted();
        addUserMessage(msg.text ?? '', (Array.isArray(msg.attachments) ? msg.attachments : []).map(bubbleImage));
      }
      break;
    }
    case 'queue_dropped': {
      // A run's own message (a hook refused it, or a stop came first) leaves the transcript as well
      messagesEl.querySelector(`:scope > .msg.user[data-sent="${CSS.escape(ev.id)}"]`)?.remove();
      void drafts.dropped(currentSessionId(), ev.id, queueList.remove(ev.id));
      break;
    }
    case 'tasks_updated':
      showTasks(ev.tasks);
      break;
    case 'artifact':
      if (!ev.artifact?.id) break;
      addArtifactCard(ev.artifact, { updated: ev.action === 'updated' });
      // The main process has already shown the artifact in the browser view; bring the Browser tab forward.
      showPaneTab('browser');
      break;
    case 'error':
      connection.runError(addSystemMessage(ev.message, ev.kind === 'notice' ? 'notice' : 'error'), ev, true);
      break;
    case 'session_changed':
      onSessionChanged(ev.session);
      break;
    case 'run_end':
      finishThinking();
      endAssistant();
      transcript.keepReply();
      approvals.interrupt();
      // An auto-compaction belongs to the run; its compact_end (if one still comes) only adds the divider or error.
      statusLine.dropRunCompaction();
      setRunning(false);
      endLiveRun();
      toolGroups.interruptAll();
      hiddenTools.clear();
      callArgs.clear();
      // Cards of calls that no reply came after
      chatCards.flush();
      clearBrowsing();
      // Why it stopped, in the main process's words (none when "Send now" cut it: the next run starts at once)
      if (ev.message && ev.reason !== 'error') addSystemMessage(ev.message);
      if (ev.reason === 'plan') showPlanReady();
      // The turn's header stops counting; with its answer in, the process folds away
      turnFold.runEnded(ev.reason);
      if (ev.reason === 'done') connection.runWorked();
      if (!ev.continued) {
        // Queued messages normally come back through queue_dropped before this; anything still listed goes back too.
        // After "Send now" they stay queued for the next run (and the chosen one becomes its bubble).
        for (const m of queueList.clear()) void drafts.dropped(currentSessionId(), m.id, m);
      }
      if (!dialogOpen() && !titleEditing() && !isTextField(document.activeElement)) inputEl.focus();
      // The messages of this run now have checkpoints (a debug run_end renders only)
      if (!synthetic) void syncTurns();
      break;
  }
}

oc.onAgentEvent((ev, sessionId) => {
  const id = typeof sessionId === 'string' && sessionId ? sessionId : currentSessionId();
  const onScreen = id === currentSessionId();
  bus.emit('agent-event', ev, id, onScreen);
  sessionsView.trackStatus(id, ev, onScreen);
  if (sessionsView.buffer(id, ev)) return;
  if (onScreen) handleEvent(ev);
  else if (ev.type === 'session_changed') onSessionChanged(ev.session);
});

// ---------- Composer ----------

// @ file mentions: the picker searches the working directory (oc.files.search, or the debug mock).
let debugFiles: FileHit[] | null = null;

function searchFiles(query: string, limit: number): Promise<FileHit[]> {
  return debugFiles ? Promise.resolve(debugFiles.slice(0, limit)) : oc.files.search(currentSessionId(), query, limit);
}

const { drafts, sending, send: sendBar, updateSendButton, sendPlain, registeredCommands, mentionPicker, autosize, composerHistory, attachImages, refreshVisionNote, openLightbox, syncQueueHeight, escEsc, escCounts, flashStatus } = createComposerView({
  sessionId: () => currentSessionId(),
  state,
  oc,
  inputEl,
  sendBtn,
  stopBtn,
  attachBtn,
  attachInput,
  attachNote,
  mentionMenu,
  slashMenu,
  messagesEl,
  emptyState,
  queueEl,
  transcriptWrap,
  lightbox,
  lightboxImg,
  lightboxCaption,
  statusFlash,
  tray,
  queueList,
  pickedPaths,
  transcript,
  statusLine,
  approvals,
  DEFAULT_PLACEHOLDER,
  setBasePlaceholder,
  composerHasContent,
  searchFiles,
  sessionProvider,
  scrollToBottom,
  endAssistant,
  addUserMessage,
  bubbleImage,
  addSystemMessage,
  running,
  compacting,
  statusState,
  setStatus,
  dialogOpen,
  pageOpen,
  showInlineError,
  startWorktree: (session, text) => connection.startWorktree(session, text),
  worktreeWanted: () => connection.worktreeWanted(),
  openSettings,
  // Set up further down: reached once the composer is used, never at start-up
  confirmAction: (opts) => confirmAction(opts),
  hideSlashMenu: () => hideSlashMenu(),
  updateSlashMenu: () => updateSlashMenu(),
  moveSlashSelection: (delta) => moveSlashSelection(delta),
  acceptSlashSelection: (enter) => acceptSlashSelection(enter),
  titleEditing: () => titleEditing(),
  startTitleEdit: () => startTitleEdit(),
  commandRuns: () => commandRuns,
  syncBrowserView: () => syncBrowserView(),
});

const voiceInput = createVoiceInput({ button: $<HTMLButtonElement>('voice-btn'), live: $('voice-live'), inputEl, sendBtn, busyKeys: () => dialogOpen() || isMenuOpen(), failed: (anchor, message) => showInlineError(anchor, message) });
bus.on('config', (cfg) => voiceInput.setOn(Boolean(cfg.voice?.provider)));

/** ⌘F: the sidebar's Search row turns into the field (the sidebar opens first when collapsed). */
function focusSearch(): void {
  sidebarView?.openSearch();
}

// ⌘⇧C copies the last reply's Markdown (what its Copy button copies) and says so in the status area.

async function copyLastReply(): Promise<void> {
  const msg = [...messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.assistant')].pop();
  const text = msg ? assistantText(msg) : '';
  if (!text.trim()) return flashStatus('No reply to copy yet', 'info');
  if (await writeClipboard(text)) flashStatus('Copied');
  else flashStatus("Couldn't copy the reply", 'circle-alert');
}

document.addEventListener('keydown', (e) => {
  const meta = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  // In a terminal, Esc and Ctrl combinations belong to the shell (xterm sends them on); ⌘ shortcuts still work.
  const inTerminal = terminalPane.hasFocus();
  if (inTerminal && (e.key === 'Escape' || (e.ctrlKey && !e.metaKey))) return;
  // On a page the session is not on screen: Esc does not stop its run
  if (e.key === 'Escape' && (running() || compacting()?.standalone) && !approvals.waiting() && !isMenuOpen() && !dialogOpen() && !pageOpen()) {
    void oc.abort(currentSessionId());
  } else if (e.key === 'Escape') {
    if (escCounts(e) && escEsc.counts()) {
      e.preventDefault();
      chooseMessage();
    }
  } else if (e.key === 'Tab' && e.shiftKey && document.activeElement === inputEl) {
    e.preventDefault();
    void toggleMode();
  } else if (e.key === 'F2' && !meta) {
    if (pageOpen()) return;
    e.preventDefault();
    startTitleEdit();
  } else if (!meta) {
    return;
  } else if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && k === 'b' && deeds.background.can?.()) {
    // (⌃B is ⌘B's other key, but not while a command runs that can go to the background)
    e.preventDefault();
    deeds.background.run();
  } else if (e.altKey && e.code === 'KeyI' && !e.shiftKey) {
    // ⌥⌘I with the browser's chrome focused: the page's DevTools (elsewhere the View menu's, for the app's own window)
    if (!pane.browserFocused()) return;
    e.preventDefault();
    pane.browserDevTools();
  } else if (!e.altKey && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '_' || (e.key === '0' && !e.shiftKey))) {
    // ⌘+ ⌘− ⌘0 with the browser's chrome focused zoom the page (taken here, the View menu does not zoom the app too)
    if (!pane.browserFocused()) return;
    e.preventDefault();
    pane.zoomBrowser(e.key === '0' ? 'reset' : e.key === '-' || e.key === '_' ? 'out' : 'in');
  } else if (pane.browserKey(k, e.shiftKey)) {
    e.preventDefault();
  } else if (k === 'k' && inTerminal) {
    e.preventDefault();
    terminalPane.clearActive();
  } else {
    const id = actionOfKeys(e);
    if (id === 'next-waiting' && !dialogOpen() && !nextWaiting()) flashStatus('Nothing else waits for you', 'info');
    if (!id || deeds[id].can?.() === false) return;
    e.preventDefault();
    deeds[id].run();
  }
});

const onSession = (): boolean => !dialogOpen() && !pageOpen();
const nextWaiting = () => (dialogOpen() || !sidebarView ? undefined : nextOf(sidebarView.wanting().waiting, pageOpen() ? '' : currentSessionId()));
const hasTurns = (): boolean => onSession() && !running() && !!messagesEl.querySelector(':scope > .msg.user[data-turn]');
/** What each action of the window does and when it can (always, unless it says), for its key and for the command palette (widgets/actions.ts has the list) */
const deeds: Record<ActionId, { run(): void; can?(): boolean }> = {
  palette: { run: () => palette.toggle() },
  'new-session': { run: () => void newSession() },
  'next-waiting': { can: () => Boolean(nextWaiting()), run: () => void sidebarView!.openRow(nextWaiting()!.id) },
  compose: { can: () => !dialogOpen(), run: () => (closeMenu(), pagesView?.close(), inputEl.focus()) },
  search: { run: focusSearch },
  rename: { can: () => !pageOpen(), run: () => startTitleEdit() },
  fork: { can: hasTurns, run: () => void forkSession(currentSessionId()) },
  'copy-reply': { can: () => !dialogOpen(), run: () => void copyLastReply() },
  stop: { can: running, run: () => void oc.abort(currentSessionId()) },
  background: { can: () => onSession() && !!toolGroups.leaving(), run: () => toolGroups.leaving()?.() },
  rewind: { can: hasTurns, run: () => chooseMessage() },
  voice: { can: () => onSession() && Boolean(config.voice?.provider), run: () => voiceInput.toggle() },
  sidebar: { run: () => sidebarRoom.toggle() },
  browser: { run: () => togglePane('browser') },
  diff: { run: () => togglePane('diff') },
  terminal: { run: () => toggleTerminal() },
  'new-terminal': { run: () => openNewTerminal() },
  flow: { run: () => togglePane('flow') },
  'mods-rail': { can: () => onSession() && !$('rail-toggle').hidden, run: () => $('rail-toggle').click() },
  model: { can: onSession, run: () => modelBtn.click() },
  mode: { can: onSession, run: () => modeBtn.click() },
  folder: { can: onSession, run: () => cwdBtn.click() },
  settings: { run: () => openSettings() },
  customize: { run: () => openPage({ page: 'customize' }) },
  cases: { run: () => openPage({ page: 'cases' }) },
  scheduled: { can: () => !$('scheduled-row').hidden, run: () => openPage({ page: 'scheduled' }) },
  'new-task': { can: () => !$('scheduled-row').hidden, run: () => openTaskForm() },
  dreaming: { can: () => !$('dreaming-row').hidden, run: () => openPage({ page: 'dreaming' }) },
  'new-space': { run: () => newSpace() },
  shortcuts: { run: () => openShortcuts() },
};


// ---------- Header / config: the mode, model and folder chips (header.ts) ----------

const header = createHeader({
  modeBtn,
  modelBtn,
  cwdBtn,
  boundary: transcriptWrap,
  api: oc,
  config: () => config,
  sessionId: () => currentSessionId(),
  setConfig: (next) => {
    config = next;
  },
  leavePlanPlaceholder,
  allowPendingApproval: () => approvals.allowPending(),
  renderRecent: () => connection.renderRecent(),
  connectionChanged: () => connection.configApplied(),
  summaryMode,
  refoldAll: () => {
    refoldAll();
    turnFold.refold();
  },
  refreshVisionNote,
  refreshChanges: () => changesPane.refresh(),
  refreshContext,
  openSettings: (section) => openSettings(section),
  focusComposer: () => inputEl.focus(),
  notice: addSystemMessage,
  showError: showInlineError,
  cleanError,
});
const { currentMode, announceMode, toggleMode, applyConfigToUi } = header;

// The effort pill next to the model (effort.ts)
createEffortPill({
  btn: $<HTMLButtonElement>('effort-btn'),
  boundary: transcriptWrap,
  api: oc,
  config: () => config,
  sessionId: () => currentSessionId(),
  setConfig: (next) => {
    config = next;
  },
  focusComposer: () => inputEl.focus(),
  showError: showInlineError,
  cleanError,
});

// ---------- Provider connection: the banner above the composer and the welcome screen's setup strip ----------

const connection = createConnection({
  config: () => config,
  setConfig: (next) => {
    config = next;
  },
  api: oc,
  emptyState,
  cwdBtn,
  modelBtn,
  // The pane is set up further down: reached when a line needs it, never at start-up
  terminalPane: () => terminalPane,
  terminalSource: () => terminalSource(),
  showPaneTab: (tab) => showPaneTab(tab),
  openSettings,
  confirmAction: (opts) => confirmAction(opts),
  dialogOpen,
  focusComposer: () => inputEl.focus(),
  showError: showInlineError,
  cleanError,
  notice: (text, group) => void addSystemMessage(text, 'notice', group),
  applyConfigToUi,
  refreshContext,
  hideBrowser: () => oc.browser.setVisible(false),
  syncBrowser: () => syncBrowserView(),
  send: (text) => void sendPlain(text),
  syncSpin,
});
const { chooseFolder } = connection;

const sidebarRoom = createSidebarRoom({ shell, hidePane: () => pane.hidePane(), moved: () => trackBounds(260) });
$('sidebar-toggle').onclick = sidebarRoom.toggle;


// ---------- Sessions ----------

/** The sidebar's list (sidebar.ts); set up under // [feature:sidebar]. */
let sidebarView: SidebarView | null = null;
/** The pages in the main column (pages.ts); set up under // [feature:pages]. */
let pagesView: PagesView | null = null;

const sessionsView = createSessionsView({
  api: oc.sessions,
  input: inputEl,
  running: () => running(),
  renderTranscript,
  handleEvent,
  setRunning,
  syncPlanStatus,
  updatePlanCard: (plan) => planCards.get(plan.id)?.update(plan),
  dropCompaction: statusLine.dropCompaction,
  startCompaction,
  drafts,
  queue: queueList,
  tasksEpoch: () => tasksEpoch,
  showSessionTasks,
  resetChanges: () => changesPane.reset(),
  refreshContext,
  scrollToBottom,
  renderList: () => sidebarView?.render(),
  closePage: () => pagesView?.close(),
  focusComposer: () => inputEl.focus(),
  systemMessage: addSystemMessage,
  noticeCard: addNoticeCard,
  showError: showInlineError,
  cleanError,
});
const childCards = createChildCards({
  host: $('child-cards'),
  cards: cardDeps,
  currentId: () => currentSessionId(),
  status: (id) => sessionsView.statusOf(id),
  ownCard: approvals.waiting,
  show: (id) => sessionsView.switchSession(id),
});
const { statusOf, startTitleEdit, renameSession, refreshSessions, onSessionChanged, showSession, switchSession, newSession, deleteSession, forkSession } = sessionsView;
/** The session on screen, the session list and whether the title is being edited: read through these */
const currentSessionId = sessionsView.currentId;
const sessions = sessionsView.list;
const titleEditing = sessionsView.titleEditing;
const renderSessionList = (): void => sidebarView?.render();

// ---------- Slash menu (skills) ----------

const { hideSlashMenu, updateSlashMenu, moveSlashSelection, acceptSlashSelection, slashItems, putCommand } = createSlashMenu({
  menu: slashMenu,
  input: inputEl,
  listSkills: () => oc.skills.list(),
  registeredCommands,
  closeMentions: () => mentionPicker.close(),
  autosize,
});
const commandRuns = createCommandRuns({ act: deeds, header, statusLine, openSettings, showPaneTab: (tab) => showPaneTab(tab), commit: (message, ready) => changesPane.commit(message, ready), addMcpCard: () => addMcpCard(), listSkills: () => oc.skills.list(), slashItems, config: () => config });

// ---------- Side pane: one strip of page tabs and tool tabs (Diff, Terminal, the mods' panes) ----------

const { confirmAction } = createConfirmDialog({ dialog: confirmDialog, hideBrowser: () => oc.browser.setVisible(false), afterClose: () => syncBrowserView() });

const pane = createSidePane({
  shell,
  main: mainEl,
  browserView,
  dialogs: [settingsDialog, shortcutsDialog, confirmDialog, lightbox],
  browser: oc.browser,
  changesApi: () => oc.changes,
  terminalApi: () => oc.terminal,
  dialogOpen,
  pageOpen,
  focusComposer: () => inputEl.focus(),
  showError: showInlineError,
  cleanError,
  confirm: confirmAction,
  sessionId: () => currentSessionId() ?? '',
  sendComments: sendPlain,
  statusOf: (id) => statusOf(id),
  openSession: (id) => void openFromPage(id),
});
const { changesPane, terminalPane, terminalSource, showPaneTab, togglePane, toggleTerminal, openNewTerminal, paneTabsChanged, paneLayoutChanged, syncBrowserView, setBrowserVisible, reportBounds, trackBounds, applyBrowserState } = pane;

// ---------- Settings ----------

// The page itself is src/renderer/settings/settings-page.ts; its hookup is under [feature:settings] below.

// ---------- MCP servers and permission rules: their Settings sections and /mcp (settings/panels.ts) ----------

const { mcpPanel, subscribeMcp, addMcpCard, rulesPanel } = createPanels({ state, oc, confirmAction, openSettings, addSystemMessage, addNode });

// ---------- Shortcuts sheet ----------

const { openShortcuts } = createShortcutsSheet({
  dialog: shortcutsDialog,
  dialogOpen,
  hideBrowser: () => oc.browser.setVisible(false),
  afterClose: () => {
    syncBrowserView();
    inputEl.focus();
  },
});

// ---------- Command palette ----------

const palette = createPalette({
  deeds,
  dialogOpen,
  hideBrowser: () => oc.browser.setVisible(false),
  afterClose: syncBrowserView,
  sessions: () => sessions(),
  currentId: () => (pageOpen() ? '' : currentSessionId()),
  openSession: (id) => void openFromPage(id),
  wanting: () => sidebarView?.wanting() ?? { waiting: [], failed: [] },
  openRow: (id) => void sidebarView?.openRow(id),
  openSettings: (section) => openSettings(section),
  tools: pane.tools,
  openTool: (tab) => showPaneTab(tab as PaneTab),
  slashItems,
  putCommand: (name) => {
    pagesView?.close();
    putCommand(name);
    updateSendButton();
  },
});


// ---------- Debug hook (renders into the UI only; nothing reaches the main process) ----------

window.__oc_debug = {
  user(text: string, images?: string[], mentions?: string[], turn?: number) {
    addUserMessage(text, Array.isArray(images) ? images.map((src) => ({ src })) : [], Array.isArray(mentions) ? mentions : null, {
      turn: typeof turn === 'number' ? turn : undefined,
    });
  },
  tasks(tasks: TaskItem[] | null) {
    showTasks(Array.isArray(tasks) ? tasks : []);
  },
  renderMarkdown(md: string) {
    endAssistant();
    appendAssistantText(md);
    endAssistant();
  },
  emit(ev: AgentEvent) {
    handleEvent(ev, true);
  },
  mockChanges(list: ChangeEntry[] | null, diffs: Record<string, Partial<ChangeDiff>> = {}) {
    pane.mockChanges(list, diffs);
  },
  terminal: {
    screen: (id?: string) => terminalPane.screenText(id),
    tabs: () => terminalPane.tabs(),
    mock(on: boolean) {
      pane.mockTerminal(on, config?.workingDirectory || undefined);
    },
    input: (text: string, id?: string) => terminalPane.input(text, id),
  },
  async attach(dataUrl: string, name?: string): Promise<ImageAttachment> {
    let blob: Blob;
    try {
      blob = dataUrlToBlob(String(dataUrl));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showInlineError(attachBtn, message);
      throw new Error(message);
    }
    const res = await attachImages([{ blob, name: name || 'Pasted image' }]);
    if (!res.added.length) throw new Error(res.errors[0] ?? 'The image was not attached.');
    return res.added[0];
  },
  attachments: () => tray.items(),
  queue: () => queueList.items(),
  mcp: {
    mock(servers: McpServerInfo[] | null) {
      state.debugMcp?.dispose();
      state.debugMcp = Array.isArray(servers) ? mockMcpSource(servers) : null;
      subscribeMcp();
      void mcpPanel.refresh();
    },
  },
  context(info: ContextInfo | null) {
    contextMeter.set(info ? normalizeContext(info) : null);
  },
  files: {
    mock(hits: FileHit[] | null) {
      debugFiles = Array.isArray(hits) ? hits.slice() : null;
      // A token already at the caret is searched again from the new source.
      mentionPicker.close();
      if (document.activeElement === inputEl) mentionPicker.sync();
    },
  },
  rules: {
    mock(rules: ProjectRules | null) {
      state.debugRules = rules && typeof rules === 'object' ? mockRulesSource(rules, config?.workingDirectory ?? '') : null;
      void rulesPanel.refresh();
    },
  },
  setup(checks: Partial<SetupChecks> | null) {
    connection.mockSetup(checks);
  },
  recent(dirs: string[] | null) {
    connection.mockRecent(dirs);
  },
};

// ---------- Feature wiring: each feature keeps its code in its own module, only the hookup lives here ----------

// [feature:mods]
// The mod host: the rail, mod tabs, the composer strip, backgrounds, injected styles and the bridge (mods-host.ts).
const modsHost = createModsHost({
  currentSessionId: () => currentSessionId(),
  sessions: () => sessions(),
  config: () => config,
  running: () => running(),
  toast: (text, kind) => flashStatus(text, kind === 'error' ? 'circle-alert' : 'info'),
  insertText: (text) => insertAtCursor(text),
  openSettings: (section, opts) => openSettings(section, opts),
  isSettingsSection: (s) => !!landingFor(s),
  switchSession: openFromPage,
  newSession,
  openPage: (page, opts) => (page === 'scheduled' && opts?.form === 'new' ? openTaskForm() : openPage({ page })),
  openLightbox,
  showPane: (tab) => showPaneTab(tab as PaneTab),
  closePane: (tab) => pane.closeTab(tab),
  paneTabsChanged,
  paneLayoutChanged,
  makeRoom: sidebarRoom.makeRoom,
  syncBrowserView,
  browserDebug: pane.browserDebug,
});
pane.setModTabs(modsHost.pane);

// [feature:pages]
// Scheduled tasks and Dreaming: pages in the main column (pages.ts), each a list and a page per task or project.
const scheduledPage = createScheduledPage({
  sessions: () => sessions(),
  status: statusOf,
  openSession: (id) => void openFromPage(id),
  currentSessionId: () => currentSessionId(),
  config: () => config,
  confirm: confirmAction,
  cleanError,
  showError: showInlineError,
});
const dreamingPage = createDreamingPage({
  sessions: () => sessions(),
  openSession: (id) => void openFromPage(id),
  cleanError,
  showError: showInlineError,
});
const customizePage = createCustomizePage({
  cwd: () => config?.workingDirectory ?? '',
  config: () => config,
  confirm: confirmAction,
  settings: (target) => openSettings(target),
  open(part, opens, scope) {
    if ('settings' in opens) return openSettings(opens.settings, { scope });
    if ('page' in opens) return openPage({ page: opens.page });
    if ('file' in opens) return void rpc('parts.openFile', part.id, scope).catch((err) => showInlineError(document.querySelector<HTMLElement>(`[data-part="${part.id}"]`)!, cleanError(err)));
    pagesView?.close();
    showPaneTab(opens.tab);
  },
});
const casesPage = createCasesPage({
  openPage,
  openSession: openFromPage,
  confirm: confirmAction,
  showError: showInlineError,
  cleanError,
  hideBrowser: () => setBrowserVisible(false),
  afterClose: syncBrowserView,
});
pagesView = createPages({
  shell,
  main: document.querySelector<HTMLElement>('.chat-col')!,
  topbar: document.querySelector<HTMLElement>('.topbar')!,
  changed: (open) => {
    closeMenu();
    if (open) setBrowserVisible(false);
    else {
      // The column comes back: the pane, the rail and the native browser view take their places again
      paneLayoutChanged();
      syncBrowserView();
    }
    renderSessionList();
  },
  render: (route, root, host) => (route.page === 'customize' ? customizePage.render(route, root) : route.page === 'cases' ? casesPage.render(route, root) : route.page === 'scheduled' || route.page === 'task' ? scheduledPage.render(route, root, host) : dreamingPage.render(route, root, host)),
});

/** Opens a page in the main column (Customize, Scheduled tasks, a task, Dreaming, a project) */
function openPage(route: PageRoute): void {
  if (confirmDialog.open) return;
  if (settingsDialog.open) settingsDialog.close();
  if (shortcutsDialog.open) shortcutsDialog.close();
  pagesView?.open(route);
}

/** The New task form, on the Scheduled tasks page */
function openTaskForm(opts: { template?: string; edit?: string } = {}): void {
  const cur = pagesView?.current();
  if (cur?.page !== 'scheduled' && cur?.page !== 'task') openPage({ page: 'scheduled' });
  scheduledPage.openForm(opts);
}

/** A session chosen on a page or in the sidebar: the chat view comes back with it */
async function openFromPage(id: string): Promise<void> {
  if (pagesView?.isOpen() && id === currentSessionId()) {
    pagesView.close();
    inputEl.focus();
    return;
  }
  await switchSession(id);
  // Whoever opens a session goes on in its chat bar (not from a row whose name is being changed)
  if (!dialogOpen() && !document.activeElement?.closest('.rename-input')) inputEl.focus();
}

Object.assign(window.__oc_debug!, {
  pages: {
    state: () => pagesView?.debug.state(),
    open: (route: PageRoute) => openPage(route),
    close: () => pagesView?.close(),
    back: () => pagesView?.back(),
    form: (opts?: { template?: string; edit?: string }) => openTaskForm(opts),
    customize: () => customizePage.debug.state(),
    scheduled: () => scheduledPage.debug.state(),
    dreaming: () => dreamingPage.debug.state(),
  },
});

// [feature:settings]
const settingsPage = createSettingsPage({
  dialog: settingsDialog,
  config: () => config,
  adoptConfig: (next) => {
    const prev = config;
    config = next;
    applyConfigToUi();
    if (prev && prev.workingDirectory !== next.workingDirectory) void changesPane.refresh();
    void refreshContext();
  },
  mcpPanel,
  rulesPanel,
  confirm: confirmAction,
  cleanError,
  chooseFolder,
  openShortcuts,
  currentSessionId: () => currentSessionId(),
  openSession: (id) => void openFromPage(id),
  openPage: (target) => (target === 'scheduled:new' ? openTaskForm() : openPage({ page: target })),
  sessionTitle: (id) => sessions().find((s) => s.id === id)?.title,
  fillComposer: (text) => fillComposer(text),
  modPreviews: () => modsHost.previews,
  beforeOpen: () => {
    if (confirmDialog.open) return false;
    closeMenu();
    if (shortcutsDialog.open) shortcutsDialog.close();
    oc.browser.setVisible(false);
    return true;
  },
  afterClose: syncBrowserView,
});
/**
 * Opens Settings at the section last open, or at `section`: a section id ("mods"), a section and a tab ("mods" with
 * { tab: 'backgrounds' }, or "mods:backgrounds"), or the id of a field on the page ("ollama-baseURL", "mcp-section").
 */
function openSettings(section?: string, opts?: { tab?: string; preview?: string; scope?: 'user' | 'project' }): void {
  // Scheduled and Dreaming were sections of Settings; they are pages now, as Customize is
  if (section === 'scheduled' || section === 'dreaming' || section === 'customize') return openPage({ page: section });
  settingsPage.open(typeof section === 'string' ? section : undefined, opts && typeof opts === 'object' ? opts : undefined);
}
$('settings-btn').onclick = () => openSettings();
(window.__oc_debug as unknown as Record<string, unknown>).settings = settingsPage.debug;

setupProjectNotice(addSystemMessage);

// [feature:sidebar]
sidebarView = createSidebar({
  root: $('sidebar'),
  sessions: () => sessions(),
  // While a page is open no session is on screen: none shows selected
  currentId: () => (pagesView?.isOpen() ? '' : currentSessionId()),
  status: statusOf,
  open: async (id, found) => {
    await openFromPage(id);
    if (found && id === currentSessionId()) showFoundText(messagesEl, found);
  },
  openPage: (page) => openPage({ page }),
  page: () => {
    const r = pagesView?.current();
    return r ? navOf(r) : null;
  },
  fork: forkSession,
  saveCase: (id) => casesPage.save(id),
  remove: deleteSession,
  removeAll: sessionsView.deleteSessions,
  showRun: pane.showRun,
  shownRun: pane.flowPane.onScreen,
  rename: renameSession,
  refresh: refreshSessions,
  openSettings,
  confirm: confirmAction,
  showError: showInlineError,
  cleanError,
  flash: (text) => flashStatus(text),
  focusComposer: () => inputEl.focus(),
  expand: sidebarRoom.expand,
});
Object.assign(window.__oc_debug!, { sidebar: sidebarView.debug, flow: pane.flowPane.debug, childCards: childCards.debug });

// [feature:tasks]

// [feature:images]
import { setupImageView } from './transcript/index.js';
setupImageView({ messages: messagesEl, openLightbox, showError: showInlineError });

// [feature:auto-blocked]
import { setupAutoBlocked } from './settings/index.js';
setupAutoBlocked({ messages: messagesEl, retry: () => void (running() || sendPlain('Try it again')), onlyTheirs: () => !!config.managed?.rules });

// [feature:next-step]
import { setupNextStep } from './transcript/index.js';
setupNextStep({
  messages: messagesEl,
  // A reply's label goes straight to the agent. Not sent (a run going, an error): false, and the card stays live.
  send: async (label) => !running() && sendPlain(label),
  ready: () => !running() && !state.rewinding && !sending(),
  canPick: (e) => {
    if (dialogOpen() || pageOpen() || isMenuOpen() || !slashMenu.hidden || titleEditing() || approvals.pending() || state.rewinding) return false;
    const t = e.target as HTMLElement;
    if (!chatHasKeys(t) || (isTextField(t) && t !== inputEl)) return false;
    return composerEmpty();
  },
});

// [feature:updates]
import { setupComingFrom, setupSpaceMark, setupUpdateLine } from './bars/index.js';
setupUpdateLine($('sidebar'));
setupComingFrom($('coming-from'));
const newSpace = setupSpaceMark({ cleanError, hideBrowser: () => oc.browser.setVisible(false), afterClose: () => syncBrowserView() });

// [feature:history]

// [feature:schedules]
// Schedule names by id, so a tool row that names a schedule by its id shows its name (tool-labels.ts)
const scheduleNames = new Map<string, string>();
const keepScheduleNames = (list: Schedule[]) => {
  scheduleNames.clear();
  for (const s of list ?? []) scheduleNames.set(s.id, s.name);
};
onPush('schedules:changed', keepScheduleNames);
void rpc('schedules.list').then(keepScheduleNames, () => undefined);
setNameLookup({
  session: (ref) => sessions().find((s) => s.id === ref)?.title,
  schedule: (id) => scheduleNames.get(id),
});

// [feature:subagents]

// [feature:remote]

// [feature:dreaming]
// Proposal cards in a dream's transcript and on the Dreaming page; the sidebar row is in sidebar.ts, the page in dreaming-page.ts
setupDreamingView({
  openSession: (id) => void openFromPage(id),
  sessionTitle: (id) => sessions().find((s) => s.id === id)?.title,
  showError: showInlineError,
  cleanError,
});

// ---------- Init ----------

subscribeMcp();
void mcpPanel.refresh();

(async () => {
  config = await oc.getConfig();
  applyConfigToUi();
  try {
    sidebarRoom.restore();
    pane.restore();
  } catch {
    /* ignore */
  }
  pane.applyPane(false);
  // After a reload the main process still holds the session on screen, possibly mid-run: show it as it stands
  // (its transcript, what is in flight and its queue).
  try {
    const current = await oc.sessions.current();
    if (current?.id) await showSession(current.id);
    else await refreshSessions();
  } catch (err) {
    addSystemMessage(cleanError(err), 'error');
  }
  void changesPane.refresh();
  reportBounds();
  autosize();
  applyBrowserState(await oc.browser.state());
  void pane.refreshBrowserNote();
  inputEl.focus();
})();

// ---------- Drop files: images are attached, other files insert their paths ----------

function insertAtCursor(text: string): void {
  mentionPicker.close();
  const start = inputEl.selectionStart ?? inputEl.value.length;
  const end = inputEl.selectionEnd ?? start;
  const before = inputEl.value.slice(0, start);
  const sep = before && !/\s$/.test(before) ? ' ' : '';
  inputEl.value = before + sep + text + inputEl.value.slice(end);
  const pos = (before + sep + text).length;
  inputEl.setSelectionRange(pos, pos);
  inputEl.focus();
  autosize();
  updateSendButton();
}
setupDropFiles({
  bar: $('composer'),
  pathOf: (f) => oc.pathForFile(f),
  covered: pageOpen,
  attachImages,
  insert: insertAtCursor,
  focus: () => {
    if (!dialogOpen()) inputEl.focus();
  },
});

// ---------- Filling the composer ----------

/** Puts `text` in the composer, replacing what was there, with the caret at its end (Ask the agent… in Settings). */
function fillComposer(text: string): void {
  // A page in the main column covers the composer: back to the session
  pagesView?.close();
  mentionPicker.close();
  // A draft stays: the prompt goes on a line of its own after it
  if (inputEl.value.trim()) text = `${inputEl.value.replace(/\s+$/, '')}\n${text}`;
  inputEl.value = text;
  autosize();
  updateSendButton();
  inputEl.focus();
  inputEl.setSelectionRange(text.length, text.length);
}

export {};
