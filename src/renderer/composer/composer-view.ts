// The chat bar's wiring: its action button, sending (with "#" lines for the instructions file, the local commands and
// the registered ones), the queue a message waits in during a run, the @ picker, the bar's height, ⌘↑/⌘↓ history, its
// keys, image attachments (paste, the paperclip) and the vision note, the image lightbox, Esc Esc and the status
// area's flash. renderer.ts calls createComposerView where the @ picker stood.

import type { AppConfig, CommandInfo, CommandResult, FileHit, ImageAttachment, ModelCapabilities, QueuedMessage, SendResult, SiloHarnessApi } from '../../shared/types';
import type { createStatusLine } from '../bars/index.js';
import { byId as $, cleanError, escapeHtml, isTextField } from '../dom.js';
import { icon, type IconName } from '../icons.js';
import { rpc } from '../rpc.js';
import type { ConfirmOptions } from '../side-pane/index.js';
import type { createTranscript, PlanCard } from '../transcript/index.js';
import { closeMenu, isMenuOpen } from '../widgets/index.js';
import { imageType, type AddResult, type AttachmentTray, type ImageInput } from './attachments.js';
import { createComposerHistory, createDoublePress, createInstructionFiles, memoryText, oneLine } from './composer.js';
import { createMentionPicker, normalizeMention } from './mentions.js';
import type { QueueList } from './queue.js';
import type { SlashMenu } from './slash-menu.js';

type Transcript = ReturnType<typeof createTranscript>;
type StatusLine = ReturnType<typeof createStatusLine>;

export interface ComposerViewDeps {
  /** renderer.ts's shared state: `sending`, `rewinding` and `activePlan` are read on both sides, `config` is its config's accessor */
  state: { config: AppConfig; rewinding: boolean; sending: boolean; activePlan: PlanCard | null };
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
  statusLine: Pick<StatusLine, 'syncPlanHint'>;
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
  addNoticeCard: Transcript['addNoticeCard'];
  running: StatusLine['running'];
  compacting: StatusLine['compacting'];
  compactNow: StatusLine['compactNow'];
  statusState: StatusLine['state'];
  setStatus: StatusLine['setStatus'];
  confirmAction(opts: ConfirmOptions): Promise<boolean>;
  hideSlashMenu: SlashMenu['hideSlashMenu'];
  updateSlashMenu: SlashMenu['updateSlashMenu'];
  moveSlashSelection: SlashMenu['moveSlashSelection'];
  acceptSlashSelection: SlashMenu['acceptSlashSelection'];
  titleEditing(): boolean;
  startTitleEdit(): void;
  addMcpCard(): Promise<void>;
  syncBrowserView(): void;
  openSettings(section?: string): void;
  dialogOpen(): boolean;
  pageOpen(): boolean;
  showInlineError(anchor: HTMLElement, message: string): void;
  /** Moves an empty session into a git worktree first when the welcome screen asks for one; why it could not, or null */
  startWorktree(text: string): Promise<string | null>;
}

export function createComposerView(deps: ComposerViewDeps) {
  const { state, oc, inputEl, sendBtn, stopBtn, attachBtn, attachInput, attachNote, mentionMenu, slashMenu, messagesEl, emptyState, queueEl, transcriptWrap, lightbox, lightboxImg, lightboxCaption, statusFlash, tray, queueList, pickedPaths, transcript, statusLine, approvals, DEFAULT_PLACEHOLDER, setBasePlaceholder, composerHasContent, searchFiles, sessionProvider, scrollToBottom, endAssistant, addUserMessage, bubbleImage, addSystemMessage, addNoticeCard, running, compacting, compactNow, statusState, setStatus, confirmAction, hideSlashMenu, updateSlashMenu, moveSlashSelection, acceptSlashSelection, titleEditing, startTitleEdit, addMcpCard, syncBrowserView, openSettings, dialogOpen, pageOpen, showInlineError, startWorktree } = deps;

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
    if (sendFace === face) return;
    sendFace = face;
    sendBtn.innerHTML = icon(face === 'stop' ? 'stop' : 'corner-down-left');
    sendBtn.classList.toggle('stop', face === 'stop');
    const label = face === 'stop' ? 'Stop' : face === 'queue' ? 'Queue message' : 'Send';
    sendBtn.setAttribute('aria-label', label);
    sendBtn.dataset.tip = label;
    sendBtn.dataset.tipKbd = face === 'stop' ? 'esc' : '↵';
  }


  async function send(): Promise<void> {
    if (state.sending || state.rewinding || !composerHasContent()) return;
    state.sending = true;
    try {
      // Images still being scaled down go along once they are ready.
      if (tray.pending()) await tray.idle();
      await sendComposer();
    } finally {
      state.sending = false;
      updateSendButton();
    }
  }

  async function sendToAgent(text: string, images: ImageAttachment[]): Promise<SendResult> {
    try {
      const res = await oc.send(text, images.length ? images : undefined);
      return res && typeof res === 'object' ? res : { ok: false, error: 'The app did not answer.' };
    } catch (err) {
      return { ok: false, error: cleanError(err) };
    }
  }

  /**
   * Text that goes straight to the agent (a reply's label, comments on the diff): never a command, note or mention, no
   * images from the tray, the chat bar untouched. During a run it waits in the queue. False: it was not sent.
   */
  async function sendPlain(text: string): Promise<boolean> {
    if (state.rewinding || state.sending) return false;
    const waits = running();
    if (!waits && state.activePlan?.pending()) await state.activePlan.decide('keep');
    let bubble = waits ? null : addUserMessage(text, []);
    if (bubble) endAssistant();
    const res = await sendToAgent(text, []);
    if (res.ok && res.queued && res.id) {
      bubble?.remove();
      queueList.add({ id: res.id, text, attachments: [], createdAt: Date.now() });
    } else if (res.ok && !bubble) {
      // The run ended in the meantime, so the message started a new one
      endAssistant();
      bubble = addUserMessage(text, []);
    }
    if (res.ok) return true;
    bubble?.remove();
    addSystemMessage(res.error ?? 'Could not start the run.', 'error');
    return false;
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
  function returnToComposer(messages: QueuedMessage[]): void {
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

  /** The message sent last was stopped before it was in the conversation: its bubble goes, its text and images come back. */
  function returnTyped(text: string, attachments: ImageAttachment[]): void {
    const bubble = [...messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.user:not([data-local])')].at(-1);
    if (bubble && transcript.userText(bubble) === text) bubble.remove();
    returnToComposer([{ id: '', text, attachments, createdAt: Date.now() }]);
  }

  /** While a run is in progress the message waits in the queue until the agent's next step. */
  async function queueMessage(text: string, images: ImageAttachment[]): Promise<void> {
    const res = await sendToAgent(text, images);
    const sent = images.map((a) => a.id);
    if (res.ok && res.queued && res.id) {
      queueList.add({ id: res.id, text, attachments: images, createdAt: Date.now() });
      tray.clear(sent);
    } else if (res.ok) {
      // The run ended in the meantime, so the message started a new one.
      endAssistant();
      addUserMessage(text, images.map(bubbleImage));
      tray.clear(sent);
    } else {
      restoreComposerText(text);
      showInlineError(sendBtn, `Couldn't queue the message: ${res.error ?? 'unknown error'}`);
    }
  }

  // ---------- "#": a line for the project's instructions file ----------

  /** Which instructions file "#" lines went to, per working directory (what the confirmation names) */
  const instructionFiles = createInstructionFiles();

  /**
   * A composer message starting with "#" is not sent to the model (nor queued during a run): after a confirmation its
   * text, without the "#", is appended to the project's instructions file. The composer keeps the text until it was
   * added; attached images are not part of it and stay in the composer.
   */
  async function addToInstructions(memory: string): Promise<void> {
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
      res = await api.append(memory);
    } catch (err) {
      addSystemMessage(`Couldn't add to ${file}: ${cleanError(err)}`, 'error');
      return;
    }
    const label = res && typeof res.label === 'string' && res.label.trim() ? res.label.trim() : file;
    instructionFiles.set(cwd, label);
    // The text leaves the composer (unless something else was put there meanwhile); the images stay.
    if (inputEl.value === typed) {
      inputEl.value = '';
      autosize();
      statusLine.syncPlanHint();
    }
    const left = tray.items().length;
    const imagesLeft = left ? ` · ${left === 1 ? 'the image stays' : 'images stay'} in the composer` : '';
    const note = addSystemMessage(`Added to ${label}${imagesLeft}`, 'notice');
    if (res && typeof res.path === 'string' && res.path) note.querySelector('span')?.setAttribute('data-tip', res.path);
    if (!dialogOpen()) inputEl.focus();
  }

  async function sendComposer(): Promise<void> {
    // "#…" goes to the project's instructions, never to the model
    const memory = memoryText(inputEl.value);
    if (memory !== null) return addToInstructions(memory);
    const text = inputEl.value.trim();
    const images = tray.items();
    if (!text && !images.length) return;
    inputEl.value = '';
    autosize();
    hideSlashMenu();
    mentionPicker.close();
    const compactCmd = images.length ? null : /^\/compact(?:\s+([\s\S]*))?$/.exec(text);
    if (compactCmd) {
      if (running() || compacting()) {
        // Not sent anywhere: it goes back into the composer for after the run.
        restoreComposerText(text);
        showInlineError(sendBtn, running() ? 'Compact after the run ends, or stop it with Esc.' : 'Already compacting.');
        return;
      }
      endAssistant();
      addUserMessage(text, [], null, { local: true });
      await compactNow(compactCmd[1]?.trim());
      return;
    }
    if (!images.length && text === '/mcp') {
      endAssistant();
      addUserMessage(text, [], null, { local: true });
      await addMcpCard();
      return;
    }
    if (!images.length && text === '/plugins') {
      openSettings('plugins');
      return;
    }
    if (!images.length && (text === '/skills' || text === '/help')) {
      endAssistant();
      addUserMessage(text, [], null, { local: true });
      const all = await oc.skills.list();
      const list = all.filter((sk) => !sk.off);
      const off = all.filter((sk) => sk.off).map((sk) => `\`${sk.name}\``);
      addNoticeCard(
        all.length
          ? `**Skills**\n\n${list
              // A skill with `user-invocable: false` has no slash command: its name shows bare, marked as the agent's
              .map((sk) => {
                const typed = sk.userInvocable !== false;
                return `- \`${typed ? '/' : ''}${sk.name}\` ${sk.description || 'No description'} *(${sk.source}${typed ? '' : ', agent only'})*`;
              })
              .join('\n')}${off.length ? `\n\nTurned off in Settings → Skills: ${off.join(', ')}` : ''}`
          : 'No skills yet. Add one under `.silo-harness/skills`.',
      );
      return;
    }
    const cmd = images.length ? null : /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text);
    if (cmd && !commandSend) {
      const registered = await registeredCommand(cmd[1]);
      if (registered) {
        endAssistant();
        const row = addUserMessage(text, [], null, { local: true });
        await runCommand(registered, cmd[2]?.trim() ?? '', () => row.remove());
        return;
      }
    }
    const skillName = images.length ? null : /^\/([\w:.-]+)(?:\s|$)/.exec(text)?.[1].toLowerCase();
    if (skillName && (await oc.skills.list().catch(() => [])).some((sk) => sk.off && sk.name.toLowerCase() === skillName)) {
      restoreComposerText(text);
      showInlineError(sendBtn, `/${skillName} is turned off in Settings → Skills.`);
      return;
    }
    if (running()) return queueMessage(text, images);
    const problem = await startWorktree(text);
    if (problem) {
      restoreComposerText(text);
      showInlineError(sendBtn, `Couldn't start in a worktree: ${problem}`);
      return;
    }
    // Replying instead of approving sends the plan back, with this message as the feedback (as in Claude Code).
    if (state.activePlan?.pending()) await state.activePlan.decide('keep');
    setBasePlaceholder(DEFAULT_PLACEHOLDER);
    if (statusState() !== 'run') setStatus('off');
    const bubble = addUserMessage(text, images.map(bubbleImage));
    endAssistant();
    const res = await sendToAgent(text, images);
    const sent = images.map((a) => a.id);
    if (res.ok && res.queued && res.id) {
      // A run was already going (e.g. this window was reloaded during one): the message waits in the queue instead.
      bubble.remove();
      if (!messagesEl.querySelector(':scope > :not(#empty-state)')) emptyState.hidden = false;
      queueList.add({ id: res.id, text, attachments: images, createdAt: Date.now() });
      tray.clear(sent);
    } else if (res.ok) tray.clear(sent);
    else {
      // Not in the conversation, so there is nothing to rewind to
      bubble.dataset.local = 'true';
      addSystemMessage(res.error ?? 'Could not start the run.', 'error');
    }
  }

  // ---------- Registered slash commands (app.commands in the main process) ----------

  /** Set while a command's `send` text goes out, so it is sent as a message and never run as a command again */
  let commandSend = false;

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
  async function runCommand(cmd: CommandInfo, args: string, dropRow: () => void): Promise<void> {
    let res: CommandResult;
    try {
      res = (await rpc('commands.run', cmd.name, args)) ?? {};
    } catch (err) {
      res = { error: cleanError(err) };
    }
    if (typeof res.notice === 'string' && res.notice) addSystemMessage(res.notice, 'notice');
    if (typeof res.card === 'string' && res.card) addNoticeCard(res.card);
    if (typeof res.error === 'string' && res.error) addSystemMessage(res.error, 'error');
    if (typeof res.insert === 'string' && res.insert) {
      restoreComposerText(res.insert);
      if (!dialogOpen()) inputEl.focus();
    }
    if (res.editTitle === true) startTitleEdit();
    if (typeof res.send === 'string' && res.send.trim()) {
      if (res.replace === true) dropRow();
      const typed = inputEl.value;
      inputEl.value = res.send;
      commandSend = true;
      try {
        await sendComposer();
      } finally {
        commandSend = false;
      }
      // Whatever was in the composer before stays there.
      if (typed && !inputEl.value) restoreComposerText(typed);
    }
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
  }

  // The bar is as tall as its text: a change of width (a pane opened or closed, the window resized) can rewrap it.
  {
    let width = 0;
    new ResizeObserver(() => {
      if (inputEl.clientWidth === width) return;
      width = inputEl.clientWidth;
      autosize();
    }).observe(inputEl);
  }

  /** ⌘↑ / ⌘↓: the messages sent in this session (the user bubbles on screen), newest first, then back to the draft */
  const composerHistory = createComposerHistory({
    input: inputEl,
    entries: () => [...messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.user:not(.session-msg)')].map((el) => transcript.userText(el) ?? ''),
    onRecall: () => {
      hideSlashMenu();
      mentionPicker.close();
      autosize();
      statusLine.syncPlanHint();
    },
  });

  sendBtn.onclick = () => (running() && !composerHasContent() ? void oc.abort() : void send());
  stopBtn.onclick = () => void oc.abort();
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
    statusLine.syncPlanHint();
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
    // ⌘↑ / ⌘↓ on the first / last line walk the sent messages (also while the slash menu shows)
    if (composerHistory.handleKey(e)) return;
    if (!slashMenu.hidden) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveSlashSelection(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        acceptSlashSelection();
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
      void send();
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

  // Esc Esc between runs opens the rewind confirmation. Every Esc is seen here first; only the ones that reach the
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

  /** An Esc that can be half of Esc Esc: a plain press, nothing running(), no dialog or menu open, no card waiting for an answer. */
  function escCounts(e: KeyboardEvent): boolean {
    return (
      !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.isComposing && !e.defaultPrevented &&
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

  return { updateSendButton, sendPlain, restoreComposerText, returnToComposer, returnTyped, registeredCommands, mentionPicker, autosize, composerHistory, attachImages, refreshVisionNote, openLightbox, syncQueueHeight, escEsc, escCounts, flashStatus };
}
