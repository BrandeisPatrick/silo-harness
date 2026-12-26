// The chat bar's wiring: its action button, sending (with "#" lines for the instructions file, the local commands and
// the registered ones), the queue a message waits in during a run, the @ picker, the bar's height, ⌘↑/⌘↓ history, its
// keys, image attachments (paste, the paperclip) and the vision note, the image lightbox, Esc Esc and the status
// area's flash. renderer.ts calls createComposerView where the @ picker stood.

import type { AppConfig, CommandInfo, CommandResult, FileHit, ImageAttachment, ModelCapabilities, QueuedMessage, SendResult, SiloHarnessApi } from '../../shared/types';
import type { createStatusLine } from '../bars/index.js';
import { bus } from '../bus.js';
import { byId as $, chatHasKeys, cleanError, escapeHtml, isTextField } from '../dom.js';
import { icon, type IconName } from '../icons.js';
import { rpc } from '../rpc.js';
import type { ConfirmOptions } from '../side-pane/index.js';
import type { createTranscript, PlanCard } from '../transcript/index.js';
import { closeMenu, isMenuOpen, stillAnswering } from '../widgets/index.js';
import { imageType, type AddResult, type AttachmentTray, type ImageInput } from './attachments.js';
import { createComposerHistory, createDoublePress, createInstructionFiles, memoryText, oneLine } from './composer.js';
import { createDrafts, messageId } from './drafts.js';
import { createMentionPicker, normalizeMention } from './mentions.js';
import type { QueueList } from './queue.js';
import type { CommandRuns } from './command-runs.js';
import type { SlashMenu } from './slash-menu.js';
import { WINDOW_COMMANDS, windowCommand } from './window-commands.js';

type Transcript = ReturnType<typeof createTranscript>;
type StatusLine = ReturnType<typeof createStatusLine>;

export interface ComposerViewDeps {
  /** The session on screen ('' before the first one is) */
  sessionId(): string;
  /** renderer.ts's shared state: `rewinding` and `activePlan` are read on both sides, `config` is its config's accessor */
  state: { config: AppConfig; rewinding: boolean; activePlan: PlanCard | null };
  oc: Pick<SiloHarnessApi, 'send' | 'instructions' | 'skills' | 'abort' | 'modelCapabilities' | 'browser'>;
  inputEl: HTMLTextAreaElement;
  sendBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  attachBtn: HTMLButtonElement;
  attachInput: HTMLInputElement;
  attachNote: HTMLElement;
  mentionMenu: HTMLElement;
  slashMenu: HTMLElement;
  messagesEl: HTMLElement;
  emptyState: HTMLElement;
  queueEl: HTMLElement;
  transcriptWrap: HTMLElement;
  lightbox: HTMLDialogElement;
  lightboxImg: HTMLImageElement;
  lightboxCaption: HTMLElement;
  statusFlash: HTMLElement;
  tray: AttachmentTray;
  queueList: QueueList;
  pickedPaths: Set<string>;
  transcript: Pick<Transcript, 'userText' | 'atBottom'>;
  statusLine: Pick<StatusLine, 'syncKeys'>;
  approvals: { waiting(): unknown };
  DEFAULT_PLACEHOLDER: string;
  setBasePlaceholder(text: string): void;
  composerHasContent(): boolean;
  searchFiles(query: string, limit: number): Promise<FileHit[]>;
  sessionProvider(config: AppConfig): { name: string; model: string };
  scrollToBottom: Transcript['scrollToBottom'];
  endAssistant: Transcript['endAssistant'];
  addUserMessage: Transcript['addUserMessage'];
  bubbleImage: Transcript['bubbleImage'];
  addSystemMessage: Transcript['addSystemMessage'];
  running: StatusLine['running'];
  compacting: StatusLine['compacting'];
  statusState: StatusLine['state'];
  setStatus: StatusLine['setStatus'];
  confirmAction(opts: ConfirmOptions): Promise<boolean>;
  hideSlashMenu: SlashMenu['hideSlashMenu'];
  updateSlashMenu: SlashMenu['updateSlashMenu'];
  moveSlashSelection: SlashMenu['moveSlashSelection'];
  acceptSlashSelection: SlashMenu['acceptSlashSelection'];
  titleEditing(): boolean;
  startTitleEdit(): void;
  /** What the window's own slash commands do (command-runs.ts) */
  commandRuns(): CommandRuns;
  syncBrowserView(): void;
  openSettings(section?: string): void;
  dialogOpen(): boolean;
  pageOpen(): boolean;
  showInlineError(anchor: HTMLElement, message: string): void;
  /** The welcome screen asks for a git worktree: moves the empty session into one; why it could not, or null */
  startWorktree(session: string, text: string): Promise<string | null>;
  worktreeWanted(): boolean;
}

export function createComposerView(deps: ComposerViewDeps) {
  const { sessionId, state, oc, inputEl, sendBtn, stopBtn, attachBtn, attachInput, attachNote, mentionMenu, slashMenu, messagesEl, emptyState, queueEl, transcriptWrap, lightbox, lightboxImg, lightboxCaption, statusFlash, tray, queueList, pickedPaths, transcript, statusLine, approvals, DEFAULT_PLACEHOLDER, setBasePlaceholder, composerHasContent, searchFiles, sessionProvider, scrollToBottom, endAssistant, addUserMessage, bubbleImage, addSystemMessage, running, compacting, statusState, setStatus, confirmAction, hideSlashMenu, updateSlashMenu, moveSlashSelection, acceptSlashSelection, titleEditing, startTitleEdit, commandRuns, syncBrowserView, openSettings, dialogOpen, pageOpen, showInlineError, startWorktree, worktreeWanted } = deps;

  /**
   * The chat bar's action: the return glyph, muted with nothing to send and in the text colour once there is; while a
   * run is going and the field is empty it is the stop square, and with something typed it queues the message.
   */
  type SendFace = 'send' | 'queue' | 'stop';
  let sendFace: SendFace | null = null;
  function updateSendButton(): void {
    const content = composerHasContent();
    const face: SendFace = running() ? (content ? 'queue' : 'stop') : 'send';
    sendBtn.disabled = face === 'send' && !content;
    sendBtn.classList.toggle('ready', content);
    // (while a card waits Esc answers it, and does not stop the run)
    sendBtn.dataset.tipKbd = face !== 'stop' ? '↵' : approvals.waiting() ? '' : 'esc';
    if (sendFace === face) return;
    sendFace = face;
    sendBtn.innerHTML = icon(face === 'stop' ? 'stop' : 'corner-down-left');
    sendBtn.classList.toggle('stop', face === 'stop');
    const label = face === 'stop' ? 'Stop' : face === 'queue' ? 'Queue message' : 'Send';
    sendBtn.setAttribute('aria-label', label);
    sendBtn.dataset.tip = label;
  }


  // ---------- Sending ----------
  // Enter takes the message out of the chat bar at once and names the session it was typed in: the images may still be
  // made smaller, a worktree may be made for it, and the user may be somewhere else by the time it goes out.

  /** What is sent, and the plan it answers (that session's, waiting for a decision when Enter was pressed) */
  interface Outgoing {
    text: string;
    images: ImageAttachment[];
    /** Images still being made smaller */
    rest?: Promise<ImageAttachment[]>;
    /** The session starts in a worktree of its own, made first */
    worktree?: boolean;
    /** Not read as a command: a space stands before its "/", or Enter was pressed again on what nothing knows */
    plain?: boolean;
    plan: PlanCard | null;
  }

  const shown = (session: string): boolean => session === sessionId();
  const waitingPlan = (): PlanCard | null => (state.activePlan?.pending() ? state.activePlan : null);
  /** A line for the session's transcript: now, or when it is on screen again */
  const say = (session: string, text: string, kind: 'notice' | 'error' | 'card', fold?: CommandResult['fold']): void => bus.emit('notice', session, text, kind, fold);

  /** Per session, the end of its line of messages: they go out in the order they were typed, and no session waits for another */
  const lines = new Map<string, Promise<unknown>>();
  function inLine<T>(session: string, work: () => Promise<T>): Promise<T> {
    const mine = (lines.get(session) ?? Promise.resolve()).then(work);
    const end = mine
      .catch((err: unknown) => say(session, cleanError(err), 'error'))
      .finally(() => {
        if (lines.get(session) === end) lines.delete(session);
      });
    lines.set(session, end);
    return mine;
  }
  /** A message of the session on screen is on its way to the main process */
  const sending = (): boolean => lines.has(sessionId());

  /** What came back into the chat bar because nothing knows its command: Enter again sends it as it is */
  let held: { session: string; text: string } | null = null;

  /** Settled once the message is with the main process (or back in the chat bar) */
  async function send(): Promise<void> {
    const session = sessionId();
    if (!session || state.rewinding || !composerHasContent()) return;
    // "#…" goes to the project's instructions, never to the model
    const memory = memoryText(inputEl.value);
    if (memory !== null) return addToInstructions(session, memory);
    const text = inputEl.value.trim();
    const plain = /^\s/.test(inputEl.value) || (held?.session === session && held.text === text);
    held = null;
    const { items, waits, rest } = tray.take();
    inputEl.value = '';
    autosize();
    hideSlashMenu();
    mentionPicker.close();
    const out: Outgoing = { text, images: items, ...(waits ? { rest } : {}), worktree: worktreeWanted(), plain, plan: waitingPlan() };
    await inLine(session, () => sendTyped(session, out)).catch(() => undefined);
  }

  /**
   * Hands one message to the agent of its session. During a run it waits in the queue. What the chat bar or the
   * transcript show of it is drawn only while that session is on screen. Returns why it was not sent, or null.
   */
  async function sendMessage(session: string, { text: typed, images, rest, worktree, plan }: Outgoing): Promise<string | null> {
    let text = typed;
    const id = messageId();
    let all = images;
    // It can take seconds: the app keeps the message meanwhile
    if (rest || worktree) drafts.hold(session, id, { id, text, attachments: images, createdAt: Date.now() });
    const refused = (error: string): string => {
      drafts.giveBack(session, { id, text, attachments: all, createdAt: Date.now() });
      return error;
    };
    const problem = worktree ? await startWorktree(session, text) : null;
    const starts = shown(session) && !running();
    let bubble: HTMLElement | null = null;
    const draw = (attached: ImageAttachment[]): HTMLElement => {
      endAssistant();
      return addUserMessage(text, attached.map(bubbleImage));
    };
    if (rest) {
      if (starts && !problem) {
        bubble = draw(images);
        bubble.classList.add('waits');
        bubble.querySelector('.bubble')!.insertAdjacentHTML('beforeend', '<span class="spinner" role="img" aria-label="Preparing the image"></span>');
      }
      all = [...images, ...(await rest)];
      const waiting = bubble;
      bubble = waiting?.isConnected ? draw(all) : null;
      if (bubble) waiting!.replaceWith(bubble);
      if (!text && !all.length) {
        // The one image could not be read (said beside the paperclip)
        bubble?.remove();
        drafts.hold(session, id, null);
        return null;
      }
    }
    if (problem) return refused(`Couldn't start in a worktree: ${problem}`);
    if (starts) {
      // Replying instead of approving sends the plan back, with this message as the feedback (as in Claude Code).
      if (plan?.pending()) {
        // What was changed on the card goes along
        const edited = plan.edited();
        await plan.decide('keep');
        if (edited) text += `\n\nThe plan as I changed it:\n\n${edited}`;
      }
      if (shown(session) && !running()) {
        setBasePlaceholder(DEFAULT_PLACEHOLDER);
        if (statusState() !== 'run') setStatus('off');
        bubble ??= draw(all);
      }
    }
    let res: SendResult;
    try {
      res = (await oc.send(session, text, all.length ? all : undefined)) ?? { ok: false, error: 'The app did not answer.' };
    } catch (err) {
      res = { ok: false, error: cleanError(err) };
    }
    if (!res.ok || res.queued) {
      bubble?.remove();
      if (!messagesEl.querySelector(':scope > :not(#empty-state)')) emptyState.hidden = false;
    }
    if (!res.ok) return refused(res.error ?? 'Could not start the run.');
    drafts.hold(session, id, null);
    if (!shown(session) || !res.id) return null;
    if (res.queued) queueList.add({ id: res.id, text, attachments: all, createdAt: Date.now() });
    // (the run ended in the meantime, or the session was away: the message started a new one)
    else (bubble?.isConnected ? bubble : draw(all)).dataset.sent = res.id;
    return null;
  }

  /**
   * Text that goes straight to the agent (a reply's label, comments on the diff): never a command, note or mention, no
   * images from the tray, the chat bar untouched. During a run it waits in the queue. False: it was not sent.
   */
  async function sendPlain(text: string): Promise<boolean> {
    const session = sessionId();
    if (!session || state.rewinding) return false;
    const plan = waitingPlan();
    return inLine(session, async () => {
      if (plan?.pending() && !running()) await plan.decide('keep');
      const bubble = shown(session) && !running() ? addUserMessage(text, []) : null;
      if (bubble) endAssistant();
      const res = await oc.send(session, text).catch((err: unknown): SendResult => ({ ok: false, error: cleanError(err) }));
      if (!res.ok || res.queued) bubble?.remove();
      if (!res.ok) say(session, res.error ?? 'Could not start the run.', 'error');
      else if (shown(session) && res.queued && res.id) queueList.add({ id: res.id, text, attachments: [], createdAt: Date.now() });
      else if (shown(session) && !res.queued && !bubble) {
        endAssistant();
        addUserMessage(text, []);
      }
      return res.ok;
    });
  }

  /** Puts text back into the composer, on a new line after anything already typed. */
  function restoreComposerText(text: string): void {
    if (!text) return;
    mentionPicker.close();
    const current = inputEl.value.replace(/\s+$/, '');
    inputEl.value = current ? `${current}\n${text}` : text;
    const end = inputEl.value.length;
    inputEl.setSelectionRange(end, end);
    autosize();
  }

  /** Messages that did not reach the agent go back into the composer, text and images. */
  function returnToComposer(messages: Pick<QueuedMessage, 'text' | 'attachments'>[]): void {
    let left = 0;
    for (const m of messages) {
      restoreComposerText(typeof m.text === 'string' ? m.text : '');
      if (Array.isArray(m.attachments) && m.attachments.length) left += tray.restore(m.attachments);
    }
    if (left) showInlineError(attachBtn, `${left} image${left === 1 ? '' : 's'} did not fit: a message can have up to 8.`);
    // Focus comes to the composer unless the user is typing somewhere else (a terminal, the search field, the URL bar).
    const active = document.activeElement;
    if (!dialogOpen() && !titleEditing() && (active === inputEl || !isTextField(active))) inputEl.focus();
  }

  // ---------- "#": a line for the project's instructions file ----------

  /** Which instructions file "#" lines went to, per working directory (what the confirmation names) */
  const instructionFiles = createInstructionFiles();

  /**
   * A composer message starting with "#" is not sent to the model (nor queued during a run): after a confirmation its
   * text, without the "#", is appended to the project's instructions file. The composer keeps the text until it was
   * added; attached images are not part of it and stay in the composer.
   */
  async function addToInstructions(session: string, memory: string): Promise<void> {
    hideSlashMenu();
    mentionPicker.close();
    const api = oc.instructions;
    const typed = inputEl.value;
    const cwd = state.config.workingDirectory;
    const file = instructionFiles.get(cwd);
    const images = tray.items().length;
    const ok = await confirmAction({
      title: "Add to the project's instructions?",
      quote: { label: file, text: `- ${oneLine(memory)}`, mono: true },
      description: images ? `${images === 1 ? 'The attached image stays' : 'Attached images stay'} in the composer.` : undefined,
      confirmLabel: 'Add',
      icon: 'file-plus',
    });
    if (!ok) {
      if (!dialogOpen()) inputEl.focus();
      return;
    }
    let res: { path: string; label: string } | null;
    try {
      res = await api.append(session, memory);
    } catch (err) {
      say(session, `Couldn't add to ${file}: ${cleanError(err)}`, 'error');
      return;
    }
    const label = res && typeof res.label === 'string' && res.label.trim() ? res.label.trim() : file;
    instructionFiles.set(cwd, label);
    if (!shown(session)) return say(session, `Added to ${label}`, 'notice');
    // The text leaves the composer (unless something else was put there meanwhile); the images stay.
    if (inputEl.value === typed) {
      inputEl.value = '';
      autosize();
    }
    const left = tray.items().length;
    const imagesLeft = left ? ` · ${left === 1 ? 'the image stays' : 'images stay'} in the composer` : '';
    const note = addSystemMessage(`Added to ${label}${imagesLeft}`, 'notice');
    if (res && typeof res.path === 'string' && res.path) note.querySelector('span')?.setAttribute('data-tip', res.path);
    if (!dialogOpen()) inputEl.focus();
  }

  /** What Enter sent: a command of the window or of the app, else a message for the agent */
  async function sendTyped(session: string, out: Outgoing): Promise<void> {
    const { text } = out;
    const alone = !out.images.length && !out.rest;
    const back = (why: string): void => {
      drafts.giveBack(session, { id: messageId(), text, attachments: out.images, createdAt: Date.now() });
      if (shown(session)) showInlineError(sendBtn, why);
      else say(session, why, 'error');
    };
    /** The typed command's own bubble: no message of the conversation */
    const row = (): HTMLElement | null => {
      if (!shown(session)) return null;
      endAssistant();
      return addUserMessage(text, [], null, { local: true });
    };
    const typed = !out.plain && /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text);
    if (typed) {
      const [skills, registered] = await Promise.all([oc.skills.list().catch(() => []), registeredCommand(typed[1])]);
      const own = registered || skills.some((sk) => !sk.off && sk.userInvocable !== false && sk.name.toLowerCase() === typed[1].toLowerCase()) ? null : windowCommand(text);
      if (own) return runWindowCommand(session, out, own, row, back);
      if (registered && alone) {
        const line = row();
        // Not waited for: the session's next message does not depend on it
        void runCommand(session, registered, typed[2]?.trim() ?? '', () => line?.remove());
        return;
      }
    }
    // (a plugin's skill has a ":" in its name)
    const unknown = out.plain || !text.startsWith('/') ? '' : await rpc('commands.unknown', text, WINDOW_COMMANDS.map((c) => c.name)).catch(() => '');
    if (unknown) {
      held = { session, text };
      return back(`${unknown} ↵ again sends it as it is.`);
    }
    const waits = shown(session) && running();
    const error = await sendMessage(session, out);
    if (!error) return;
    if (waits && shown(session)) showInlineError(sendBtn, `Couldn't queue the message: ${error}`);
    else say(session, error, 'error');
  }

  /** One of the window's own commands (window-commands.ts) */
  async function runWindowCommand(session: string, out: Outgoing, { command, words }: NonNullable<ReturnType<typeof windowCommand>>, row: () => unknown, back: (why: string) => void): Promise<void> {
    if (out.images.length || out.rest) return back(`/${command.name} takes no images.`);
    if (words && !command.words) {
      held = { session, text: out.text };
      return back(`/${command.name} stands alone. ↵ again sends the text as it is.`);
    }
    // (they act on what is on screen)
    if (!shown(session)) return back(`/${command.name} did not run: another session was on screen.`);
    const no = await commandRuns()[command.name]({
      session,
      words,
      row: () => void row(),
      card: (markdown) => say(session, markdown, 'card'),
      note: (text) => say(session, text, 'notice'),
      send: async (text) => {
        const error = await sendMessage(session, { text, images: [], plan: null });
        if (error) say(session, error, 'error');
      },
    });
    if (no) back(no);
  }

  // ---------- Registered slash commands (app.commands in the main process) ----------

  async function registeredCommands(): Promise<CommandInfo[]> {
    try {
      const list = await rpc('commands.list');
      return Array.isArray(list) ? list.filter((c) => c && typeof c.name === 'string') : [];
    } catch {
      return [];
    }
  }

  async function registeredCommand(name: string): Promise<CommandInfo | undefined> {
    return (await registeredCommands()).find((c) => c.name === name);
  }

  /**
   * Runs a registered command and applies what it asks for: a notice or error row, composer text, the title edit, a
   * message to send. `dropRow` takes the typed command out of the transcript, when the message stands for it.
   */
  async function runCommand(session: string, cmd: CommandInfo, args: string, dropRow: () => void): Promise<void> {
    let res: CommandResult;
    try {
      res = (await rpc('commands.run', cmd.name, args, session)) ?? {};
    } catch (err) {
      res = { error: cleanError(err) };
    }
    if (typeof res.notice === 'string' && res.notice) say(session, res.notice, 'notice');
    if (typeof res.card === 'string' && res.card) say(session, res.card, 'card', res.fold);
    if (typeof res.error === 'string' && res.error) say(session, res.error, 'error');
    if (typeof res.insert === 'string' && res.insert) drafts.giveBack(session, { id: messageId(), text: res.insert, attachments: [], createdAt: Date.now() });
    if (res.editTitle === true && shown(session)) startTitleEdit();
    const next = typeof res.send === 'string' ? res.send.trim() : '';
    if (!next) return;
    if (res.replace === true) dropRow();
    // Sent as a message, never run as a command again; the chat bar keeps what was typed since
    const plan = shown(session) ? waitingPlan() : null;
    const error = await inLine(session, () => sendMessage(session, { text: next, images: [], plan })).catch(() => null);
    if (error) say(session, error, 'error');
  }

  const mentionPicker = createMentionPicker({
    input: inputEl,
    menu: mentionMenu,
    search: searchFiles,
    // Only one menu at a time above the composer.
    onOpen: () => hideSlashMenu(),
    onInsert: (hit) => pickedPaths.add(normalizeMention(hit.path)),
  });

  function autosize(): void {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(240, Math.max(44, inputEl.scrollHeight))}px`;
    updateSendButton();
    statusLine.syncKeys();
    drafts.touch();
  }

  /** What the chat bar holds, for each session (drafts.ts) */
  const drafts = createDrafts({ input: inputEl, tray, fill: returnToComposer, autosize });

  // The bar is as tall as its text: a change of width (a pane opened or closed, the window resized) can rewrap it.
  {
    let width = 0;
    new ResizeObserver(() => {
      if (inputEl.clientWidth === width) return;
      width = inputEl.clientWidth;
      autosize();
    }).observe(inputEl);
  }

  /** ↑ in an empty bar, ⌘↑ / ⌘↓: the messages sent in this session (the user bubbles on screen), newest first, then back to the draft */
  const composerHistory = createComposerHistory({
    input: inputEl,
    entries: () => [...messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.user:not(.session-msg)')].map((el) => transcript.userText(el) ?? ''),
    onRecall: () => {
      hideSlashMenu();
      mentionPicker.close();
      autosize();
    },
  });

  sendBtn.onclick = () => (running() && !composerHasContent() ? void oc.abort(sessionId()) : send());
  stopBtn.onclick = () => void oc.abort(sessionId());
  $('composer').addEventListener('mousedown', (e) => {
    const t = e.target as HTMLElement;
    if (t === e.currentTarget || t.classList.contains('composer-row') || t.id === 'attachments') {
      e.preventDefault();
      inputEl.focus();
    }
  });
  inputEl.addEventListener('input', () => {
    autosize();
    mentionPicker.sync();
    void updateSlashMenu();
  });
  inputEl.addEventListener('blur', () =>
    setTimeout(() => {
      hideSlashMenu();
      if (document.activeElement !== inputEl) mentionPicker.close();
    }, 150),
  );
  // The picker follows the caret within its token and closes once the caret leaves it.
  const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
  inputEl.addEventListener('keyup', (e) => {
    if (CARET_KEYS.has(e.key)) mentionPicker.follow();
  });
  inputEl.addEventListener('click', () => mentionPicker.follow());
  inputEl.addEventListener('keydown', (e) => {
    // ↑ ↓ ↵ Tab Esc go to the @ picker while it shows rows; otherwise Enter sends as usual.
    if (mentionPicker.handleKey(e)) return;
    // ↑ in an empty bar, and ⌘↑ / ⌘↓ on the first / last line, walk the sent messages (also while the slash menu shows)
    if (composerHistory.handleKey(e)) return;
    if (!slashMenu.hidden) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveSlashSelection(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        // (a command typed whole is run by Enter, not written once more)
        if (!acceptSlashSelection(e.key === 'Enter') && e.key === 'Enter' && !stillAnswering(e)) send();
        return;
      }
      if (e.key === 'Escape') {
        e.stopPropagation();
        hideSlashMenu();
        return;
      }
    }
    if (e.key === 'Backspace' && !inputEl.value && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
      const items = tray.items();
      if (items.length) {
        e.preventDefault();
        tray.remove(items[items.length - 1].id);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!stillAnswering(e)) send();
    }
  });

  // ---------- Image attachments: paste, drop (below) and the paperclip ----------

  /** Adds images to the composer; problems show next to the paperclip. */
  async function attachImages(inputs: ImageInput[]): Promise<AddResult> {
    const res = await tray.add(inputs);
    if (res.errors.length) showInlineError(attachBtn, res.errors.length > 1 ? `${res.errors[0]} (+${res.errors.length - 1} more)` : res.errors[0]);
    return res;
  }

  /** Chrome names a raw clipboard bitmap "image.png"; files copied in Finder keep their own names. */
  function pastedName(file: File): string {
    const name = file.name.trim();
    return !name || /^image\.(?:png|jpe?g|gif|webp)$/i.test(name) ? 'Pasted image' : name;
  }

  function clipboardImages(data: DataTransfer | null): File[] {
    if (!data) return [];
    let files = [...data.files];
    if (!files.length) {
      files = [...data.items]
        .filter((item) => item.kind === 'file')
        .map((item) => item.getAsFile())
        .filter((f): f is File => f !== null);
    }
    return files.filter((f) => imageType(f) !== '');
  }

  inputEl.addEventListener('paste', (e) => {
    const images = clipboardImages(e.clipboardData);
    if (!images.length) return;
    e.preventDefault();
    void attachImages(images.map((f) => ({ blob: f, name: pastedName(f) })));
  });

  attachBtn.onclick = () => attachInput.click();
  attachInput.addEventListener('change', () => {
    const files = [...(attachInput.files ?? [])];
    attachInput.value = '';
    if (files.length) void attachImages(files.map((f) => ({ blob: f, name: f.name || 'Image' })));
    inputEl.focus();
  });

  // The vision note: shown while images are attached and the configured model cannot see them.
  const capsCache = new Map<string, ModelCapabilities>();
  const capsInFlight = new Map<string, Promise<ModelCapabilities | null>>();
  let visionCheck = 0;

  function currentModel(): string {
    return sessionProvider(state.config).model;
  }

  const modelKey = () => `${sessionProvider(state.config).name}|${currentModel()}`;

  function fetchCapabilities(key: string): Promise<ModelCapabilities | null> {
    let p = capsInFlight.get(key);
    if (!p) {
      p = (async () => {
        try {
          const caps = await oc.modelCapabilities();
          if (!caps || typeof caps !== 'object') return null;
          // Filed under the model the answer is about (the config may have changed meanwhile).
          capsCache.set(caps.provider && caps.model ? `${caps.provider}|${caps.model}` : key, caps);
          return caps;
        } catch {
          return null; // not cached: asked again next time
        } finally {
          capsInFlight.delete(key);
        }
      })();
      capsInFlight.set(key, p);
    }
    return p;
  }

  async function refreshVisionNote(): Promise<void> {
    drafts.touch();
    const my = ++visionCheck;
    if (!state.config || (!tray.items().length && !tray.pending())) {
      attachNote.hidden = true;
      return;
    }
    const key = modelKey();
    const caps = capsCache.get(key) ?? (await fetchCapabilities(key));
    if (my !== visionCheck) return;
    if (caps?.vision !== false || modelKey() !== key) {
      attachNote.hidden = true;
      return;
    }
    const model = caps.model || currentModel() || 'This model';
    attachNote.innerHTML =
      `${icon('triangle-alert', 14)}<span>${escapeHtml(model)} can't see images. Choose a vision model in ` +
      `<button type="button" class="link-btn">Settings</button>.</span>`;
    attachNote.querySelector<HTMLButtonElement>('.link-btn')!.onclick = () => openSettings();
    attachNote.hidden = false;
  }

  // ---------- Image lightbox ----------

  function openLightbox(src: string, name?: string, caption?: string): void {
    if (!src || dialogOpen()) return;
    closeMenu();
    lightboxImg.src = src;
    lightboxImg.alt = name || 'Attached image';
    lightboxCaption.textContent = caption || name || '';
    lightboxCaption.hidden = !lightboxCaption.textContent;
    oc.browser.setVisible(false);
    lightbox.showModal();
    lightbox.focus({ preventScroll: true });
  }
  $('lightbox-close').onclick = () => lightbox.close();
  // A click anywhere but on the image closes it (the backdrop counts as the dialog itself).
  lightbox.addEventListener('click', (e) => {
    if (e.target !== lightboxImg) lightbox.close();
  });
  lightbox.addEventListener('close', () => {
    lightboxImg.removeAttribute('src');
    syncBrowserView();
  });

  // ---------- Queue ----------

  /** The queue floats above the status line; the transcript leaves room for it so the last message stays visible. */
  function syncQueueHeight(): void {
    const h = queueEl.hidden ? 0 : Math.ceil(queueEl.getBoundingClientRect().height);
    transcriptWrap.style.setProperty('--queue-h', `${h}px`);
    if (transcript.atBottom()) scrollToBottom();
  }
  new ResizeObserver(() => syncQueueHeight()).observe(queueEl);

  // Esc Esc between runs opens the list of messages to go back to. Every Esc is seen here first; only the ones that reach the
  // shortcut handler below unused count, so an Esc that closed a menu or answered a card in between breaks the pair.
  const escEsc = createDoublePress(600);
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') escEsc.saw(e.timeStamp);
      else if (e.key !== 'Shift' && e.key !== 'Meta' && e.key !== 'Control' && e.key !== 'Alt') escEsc.reset();
    },
    true,
  );

  /** An Esc that can be half of Esc Esc: a plain press in the chat, nothing running(), no dialog or menu open, no card waiting for an answer. */
  function escCounts(e: KeyboardEvent): boolean {
    return (
      !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.isComposing && !e.defaultPrevented && chatHasKeys(e.target) &&
      !running() && compacting() === null && !state.rewinding && !approvals.waiting() && !titleEditing() && !dialogOpen() && !isMenuOpen() && !pageOpen()
    );
  }

  let flashTimer: number | undefined;

  /** A short tooltip in the status area above the composer (#status-flash, also announced to screen readers). */
  function flashStatus(text: string, iconName: IconName = 'check'): void {
    statusFlash.innerHTML = `${icon(iconName, 14)}<span>${escapeHtml(text)}</span>`;
    statusFlash.classList.add('show');
    window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => statusFlash.classList.remove('show'), 1200);
  }

  return { drafts, sending, send, updateSendButton, sendPlain, registeredCommands, mentionPicker, autosize, composerHistory, attachImages, refreshVisionNote, openLightbox, syncQueueHeight, escEsc, escCounts, flashStatus };
}
