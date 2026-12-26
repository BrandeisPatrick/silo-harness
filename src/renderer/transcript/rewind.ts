// Rewind: a user bubble carries its checkpoint (the turn it started). Its Rewind action, or Esc Esc and the message picked
// from the list, asks first and says what will happen to the files, then takes the session back to that checkpoint: the
// conversation (its message goes back into the composer), the files, or both. Also the bubbles' checkpoints, read back
// after a run, a fork or a compaction, and the busy state that hides the Rewind buttons.

import type { FilesBack, ImageAttachment, QueuedMessage, RewindResult, SiloHarnessApi, TranscriptItem } from '../../shared/types';
import { bus } from '../bus.js';
import { messageId } from '../composer/index.js';
import { cleanError } from '../dom.js';
import { rpc } from '../rpc.js';
import type { ConfirmOptions, ConfirmWords } from '../side-pane/index.js';
import { openMenu } from '../widgets/index.js';
import { unframe } from './origin.js';

export interface RewindDeps {
  /** renderer.ts's shared state: `rewinding` and `turnSync` are read and written on both sides */
  state: { rewinding: boolean; turnSync: number };
  oc: Pick<SiloHarnessApi, 'sessions'>;
  shell: HTMLElement;
  messagesEl: HTMLElement;
  sendBtn: HTMLElement;
  inputEl: HTMLTextAreaElement;
  transcript: { userText(msg: HTMLElement): string | undefined };
  setTurn(msg: HTMLElement, turn: number | undefined): void;
  turnOf(msg: HTMLElement): number | null;
  taskList: { setRunning(running: boolean): void };
  currentSessionId(): string;
  running(): boolean;
  compacting(): { standalone: boolean } | null;
  confirmAction(opts: ConfirmOptions): Promise<boolean>;
  renderTranscript(items: TranscriptItem[]): void;
  showTasks(tasks: unknown): void;
  addSystemMessage(text: string, kind?: 'info' | 'error' | 'notice', group?: string): HTMLElement;
  /** Into the chat bar of the session, or kept for it */
  giveBack(session: string, message: QueuedMessage): void;
  dialogOpen(): boolean;
  showInlineError(anchor: HTMLElement, message: string): void;
  refreshSessions(): Promise<unknown>;
  changesPane: { refresh(): Promise<void> };
  refreshContext(): Promise<void>;
}

/**
 * What is said of the files before a rewind or an undo: those that go back, those that stay as they are and why, and the
 * box that takes the ones along that something else may have changed
 */
export function filesSaid(back: FilesBack): Required<Pick<ConfirmWords, 'items' | 'more'>> & Pick<ConfirmWords, 'checkbox'> {
  return {
    items: [...back.restored, ...back.deleted.map((f) => `${f} (new, so it is removed)`)],
    more: [
      ...(back.changed.length ? [{ text: 'These files may hold later changes by you, another session or a command, so they stay as they are:', items: back.changed }] : []),
      ...(back.skipped.length ? [{ text: 'Silo has no copy of what these held (too large, or neither text nor a document), so they stay as they are:', items: back.skipped }] : []),
    ],
    ...(back.changed.length ? { checkbox: { label: 'Put them back too. What they hold now goes to the Trash.', checked: false } } : {}),
  };
}

/** What became of the files: "2 files restored", "1 removed", "1 left as it is", and the paths for a tooltip. */
export function filesBack(res: Pick<RewindResult, 'restored' | 'deleted' | 'skipped' | 'changed' | 'trashed'>): { parts: string[]; tip: string } {
  const paths = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && Boolean(p)) : []);
  const [restored, removed, skipped, left] = [res.restored, res.deleted, res.skipped, res.changed].map(paths);
  const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;
  const parts: string[] = [];
  if (restored.length) parts.push(`${files(restored.length)} restored`);
  if (removed.length) parts.push(parts.length ? `${removed.length} removed` : `${files(removed.length)} removed`);
  if (skipped.length) parts.push(parts.length ? `${skipped.length} could not be restored` : `${files(skipped.length)} could not be restored`);
  if (left.length) parts.push(`${parts.length ? left.length : files(left.length)} left as ${left.length === 1 ? 'it is' : 'they are'}`);
  const list = (label: string, a: string[]) => (a.length ? `${label}: ${a.slice(0, 8).join(', ')}${a.length > 8 ? ` and ${a.length - 8} more` : ''}` : '');
  return { parts, tip: [list('Restored', restored), list('Removed', removed), list('Not restored', skipped), list('Left as they are', left), list('What they held is in the Trash', paths(res.trashed))].filter(Boolean).join('\n') };
}

export function createRewind(deps: RewindDeps) {
  const { state, oc, shell, messagesEl, sendBtn, inputEl, transcript, setTurn, turnOf, taskList, currentSessionId, running, compacting, confirmAction, renderTranscript, showTasks, addSystemMessage, giveBack, dialogOpen, showInlineError, refreshSessions, changesPane, refreshContext } = deps;

  const sameText = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

  /**
   * Gives the bubbles on screen their checkpoints from the transcript the main process holds: the newest transcript
   * message goes to the newest bubble with the same text, and so on backwards. Bubbles without a match (and commands
   * handled here) get none.
   */
  function applyTurns(items: TranscriptItem[]): void {
    const users = items.filter((it): it is Extract<TranscriptItem, { role: 'user' }> => it?.role === 'user');
    const bubbles = [...messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.user:not([data-local])')];
    const turns = new Map<HTMLElement, Extract<TranscriptItem, { role: 'user' }>>();
    let end = bubbles.length - 1;
    for (let i = users.length - 1; i >= 0 && end >= 0; i--) {
      // A message from elsewhere is on screen without its frame
      const text = unframe(users[i].origin, typeof users[i].text === 'string' ? users[i].text : '').text;
      let j = end;
      while (j >= 0 && !sameText(transcript.userText(bubbles[j]) ?? '', text)) j--;
      if (j < 0) continue;
      turns.set(bubbles[j], users[i]);
      end = j - 1;
    }
    for (const el of messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.user')) {
      setTurn(el, turns.get(el)?.turn);
      if (turns.get(el)?.undone) el.dataset.undone = 'true';
    }
  }

  /** After a run (or a fork): the bubbles learn their checkpoints from the transcript, read back from the main process. */
  async function syncTurns(): Promise<void> {
    const my = ++state.turnSync;
    const id = currentSessionId();
    if (!id || running()) return;
    let items: TranscriptItem[];
    try {
      // Read without bringing it on screen: the user may switch away while this is in flight.
      items = await rpc('sessions.transcript', id);
    } catch {
      return; // a new run started meanwhile; its end syncs again
    }
    if (my !== state.turnSync || id !== currentSessionId() || running() || state.rewinding || !Array.isArray(items)) return;
    applyTurns(items);
  }

  /** A compaction folded the conversation: none of the earlier messages can be rewound to any more. */
  function clearTurns(): void {
    state.turnSync++;
    for (const el of messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.user[data-turn]')) setTurn(el, undefined);
  }

  /** Rewind waits for an idle agent: its buttons are hidden during a run, a compaction or another rewind. */
  function syncBusyUi(): void {
    shell.classList.toggle('rewind-off', running() || compacting() !== null || state.rewinding);
    taskList.setRunning(running());
  }

  function setRewinding(v: boolean): void {
    state.rewinding = v;
    syncBusyUi();
  }

  /** "Rewound · 2 files restored · 1 removed · 1 left as it is", and the paths for its tooltip. */
  function rewindNotice(res: RewindResult, talkOnly: boolean): { text: string; tip: string } {
    const { parts, tip } = filesBack(res);
    return { text: `Rewound · ${parts.length ? parts.join(' · ') : talkOnly ? 'the files stay as they are' : 'no files changed'}`, tip };
  }

  /** The bubble's images, ready for the composer: they were made smaller when they were first attached */
  function imagesOf(msg: HTMLElement): ImageAttachment[] {
    const shown = [...msg.querySelectorAll<HTMLImageElement>('.bubble-image img')].filter((img) => (img.getAttribute('src') ?? '').startsWith('data:image/'));
    return shown.map((img, i) => {
      const dataUrl = img.getAttribute('src')!;
      const at = dataUrl.indexOf(',') + 1;
      return { id: messageId(), name: shown.length > 1 ? `Image ${i + 1}` : 'Image', mime: dataUrl.slice(5, dataUrl.search(/[;,]/)), dataUrl, width: img.naturalWidth, height: img.naturalHeight, size: Math.floor(((dataUrl.length - at) * 3) / 4) };
    });
  }

  /** What the message says, in the list and quoted in the confirmation: its text (a long one cut short), or its images. */
  function wordsOf(msg: HTMLElement): string {
    const text = (transcript.userText(msg) ?? '').trim();
    if (text) return text.length > 280 ? `${text.slice(0, 280).trimEnd()}…` : text;
    const images = msg.querySelectorAll('.bubble-image').length;
    return images ? `${images} image${images === 1 ? '' : 's'}` : '';
  }

  /** "3 files": what the turn of a message changed, as the card under its answer has it (turn-changes.ts) */
  function changedBy(msg: HTMLElement): string {
    let el = msg.nextElementSibling;
    while (el && !el.matches('.msg.user, .turn-changes')) el = el.nextElementSibling;
    const n = el instanceof HTMLElement && el.matches('.turn-changes') ? (JSON.parse(el.dataset.files ?? '[]') as unknown[]).length : 0;
    return n ? `${n} file${n === 1 ? '' : 's'}` : '';
  }

  /** Esc Esc and /rewind: the messages there is a way back to, the newest first; a single one is asked about at once. */
  function chooseMessage(): void {
    const msgs = [...messagesEl.querySelectorAll<HTMLElement>(':scope > .msg.user[data-turn]')].reverse();
    const go = (msg: HTMLElement): void => {
      // (where the focus is again when the question is answered with no)
      inputEl.focus();
      msg.scrollIntoView({ block: 'nearest' });
      void rewindTo(msg, sendBtn);
    };
    if (msgs.length < 2) return msgs.forEach(go);
    const bar = inputEl.closest<HTMLElement>('.composer')!;
    openMenu([{ label: 'Go back to', items: msgs.map((m) => ({ label: wordsOf(m), hint: changedBy(m), onSelect: () => go(m) })) }], { anchor: bar, placement: 'top-start', minWidth: bar.offsetWidth, className: 'rewind-menu', first: true });
  }

  /** The question before a rewind: what it does, and as soon as there are files to put back, whether to them or to the conversation alone */
  function question(msg: HTMLElement, back: FilesBack): ConfirmOptions {
    const files = filesSaid(back);
    const both = { description: "Removes later messages and undoes the agent's file edits since then, but not changes made by commands.", ...files };
    return {
      title: 'Rewind to this message?',
      ...(wordsOf(msg) ? { quote: { text: wordsOf(msg) } } : {}),
      ...both,
      ...(files.items.length || back.changed.length
        ? {
            ways: {
              chosen: 'both',
              list: [
                { id: 'both', label: 'Conversation and files', ...both },
                { id: 'talk', label: 'Only the conversation', description: 'Removes later messages. Every file stays as it is, and the agent is told so.' },
                { id: 'files', label: 'Only the files', description: "Undoes the agent's file edits since then, but not changes made by commands. The conversation stays, and the agent is told so.", ...files },
              ],
            },
          }
        : {}),
      confirmLabel: 'Rewind',
      danger: true,
    };
  }

  /** "Only the files": those of this turn and of every later one go back, the conversation stays */
  async function undoFrom(session: string, turn: number, agreed: string[]): Promise<void> {
    setRewinding(true);
    try {
      const res = await rpc('sessions.undoTurn', session, turn, agreed, true);
      bus.emit('notice', session, `${res.undone ? 'Undone' : 'Nothing undone'} · ${filesBack(res).parts.join(' · ') || 'no files changed'}`, 'notice');
    } catch (err) {
      bus.emit('notice', session, `Couldn't undo: ${cleanError(err)}`, 'error');
    }
    setRewinding(false);
    // The cards of these turns have nothing to undo any more
    void syncTurns();
  }

  /**
   * The bubble's Rewind (and the list's): ask, take the session back to the message's checkpoint, and hand the message
   * back to the composer. `button` is where a "has to wait" error shows.
   */
  async function rewindTo(msg: HTMLElement, button: HTMLElement): Promise<void> {
    const turn = turnOf(msg);
    if (turn === null || state.rewinding) return;
    const busy = () => {
      if (!running() && !compacting()) return false;
      showInlineError(button.isConnected && button.offsetParent ? button : sendBtn, running() ? 'Rewind after the run ends, or stop it with Esc.' : 'Rewind after compacting ends.');
      return true;
    };
    if (busy()) return;
    const session = currentSessionId();
    // (when it cannot be told now, the rewind itself leaves files that something else changed, and says so)
    const would = await rpc('sessions.filesBack', session, turn).catch((): FilesBack => ({ restored: [], deleted: [], changed: [], skipped: [] }));
    if (session !== currentSessionId()) return;
    const ask = question(msg, would);
    if (!(await confirmAction(ask)) || state.rewinding || !msg.isConnected || busy()) return;
    const way = ask.ways?.chosen;
    const agreed = ask.checkbox?.checked ? would.changed : [];
    if (way === 'files') return undoFrom(session, turn, agreed);
    const attachments = imagesOf(msg);
    setRewinding(true);
    let res: RewindResult;
    try {
      res = await oc.sessions.rewind(session, turn, agreed, way === 'talk');
      if (!res || typeof res !== 'object' || !Array.isArray(res.transcript)) throw new Error('The app did not answer.');
    } catch (err) {
      setRewinding(false);
      bus.emit('notice', session, `Couldn't rewind: ${cleanError(err)}`, 'error');
      return;
    }
    setRewinding(false);
    // The message comes back into the composer of its session (after anything already typed there), caret at the end.
    const back = (): void => giveBack(session, { id: messageId(), text: typeof res.text === 'string' ? res.text : '', attachments, createdAt: Date.now() });
    if (session !== currentSessionId()) {
      // The user went on to another one: its transcript is read when it comes back
      bus.emit('notice', session, rewindNotice(res, way === 'talk').text, 'notice');
      back();
      void refreshSessions();
      return;
    }
    renderTranscript(res.transcript);
    if (res.session && typeof res.session === 'object' && res.session.id === currentSessionId()) showTasks(res.session.tasks);
    const notice = rewindNotice(res, way === 'talk');
    const note = addSystemMessage(notice.text, 'notice');
    if (notice.tip) note.querySelector('span')?.setAttribute('data-tip', notice.tip);
    back();
    if (!dialogOpen()) inputEl.focus();
    void refreshSessions();
    void changesPane.refresh();
    void refreshContext();
  }

  return { syncTurns, clearTurns, syncBusyUi, chooseMessage, rewindTo };
}
