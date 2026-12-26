// The files a turn changed, as one plain card under its answer: each name with its lines, Review (the Diff pane with
// these files) and, on the newest turn that changed any, Undo (its files go back to what they were before it, the
// conversation stays: undoTurn in src/main/sessions). turn-fold.ts says when a turn is over and which files it changed.

import { absolutePath, type ChangedFile, displayPath } from '../tool-calls/index.js';
import { bus } from '../bus.js';
import { cleanError, dirname, escapeHtml } from '../dom.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';
import type { ConfirmOptions } from '../side-pane/index.js';
import { filesBack, LEFT_ALONE, NO_COPY, putBackToo } from './rewind.js';
import { statHtml } from '../widgets/index.js';

export interface TurnChangesDeps {
  messages: HTMLElement;
  sessionId(): string;
  /** Opens the Diff pane on these files, the first one selected */
  review(paths: string[], first: string): void;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  showError(anchor: HTMLElement, message: string): void;
  focusComposer(): void;
}

export type TurnChanges = ReturnType<typeof createTurnChanges>;

/** More files than this are counted ("and 4 more"): Review lists them all */
const MAX_FILES = 6;

const count = (n: number): string => `${n} file${n === 1 ? '' : 's'}`;

export function createTurnChanges({ messages, sessionId, review, confirm, showError, focusComposer }: TurnChangesDeps) {
  /** The message that started the turn of a card (its checkpoint is what Undo goes back to) */
  const userOf = new WeakMap<HTMLElement, HTMLElement | null>();

  /** The newest card can be undone, once its message has its checkpoint */
  function syncUndo(): void {
    const cards = [...messages.querySelectorAll<HTMLElement>(':scope > .turn-changes')];
    cards.forEach((card, i) => {
      const user = userOf.get(card);
      const undone = user?.dataset.undone === 'true';
      card.querySelector<HTMLElement>('.undo')!.hidden = undone || i < cards.length - 1 || user?.dataset.turn === undefined;
      card.querySelector<HTMLElement>('.undone')!.hidden = !undone;
    });
  }
  // Messages learn their checkpoints after the run, and lose them to a compaction
  new MutationObserver(syncUndo).observe(messages, { attributes: true, attributeFilter: ['data-turn', 'data-undone'], subtree: true });

  async function undo(card: HTMLElement): Promise<void> {
    const user = userOf.get(card);
    const session = sessionId();
    const turn = Number(user?.dataset.turn);
    if (!user || !Number.isInteger(turn)) return;
    try {
      // The names come from what the undo would do: the card knows the calls of the turn, not what a file holds by now
      const back = await rpc('sessions.filesBack', session, turn);
      if (session !== sessionId()) return;
      const goes = [...back.restored, ...back.deleted.map((f) => `${f} (new, so it is removed)`)];
      const stays = [
        ...(back.changed.length ? [{ text: LEFT_ALONE, items: back.changed }] : []),
        ...(back.skipped.length ? [{ text: NO_COPY, items: back.skipped }] : []),
      ];
      if (!goes.length && !back.changed.length) {
        await confirm({ title: 'Nothing to undo', description: stays.length ? '' : 'The files are already as they were before your message.', more: stays, confirmLabel: 'Close', notice: true });
        return;
      }
      const too = putBackToo();
      const ok = await confirm({
        title: "Undo this turn's changes?",
        description: `${goes.length ? 'These files go back to what they were before your message. ' : ''}What commands changed stays, and so does the conversation.`,
        items: goes,
        more: stays,
        ...(back.changed.length ? { checkbox: too } : {}),
        confirmLabel: 'Undo',
        icon: 'undo',
      });
      if (!ok || session !== sessionId()) return;
      const res = await rpc('sessions.undoTurn', session, turn, too.checked ? back.changed : []);
      if (res.undone) {
        // The button goes, and it had the focus back from the question
        const had = document.activeElement === document.body || card.contains(document.activeElement);
        user.dataset.undone = 'true';
        if (had) focusComposer();
      }
      bus.emit('notice', session, `${res.undone ? 'Undone' : 'Nothing undone'} · ${filesBack(res).parts.join(' · ') || 'no files changed'}`, 'notice');
    } catch (err) {
      showError(card.querySelector<HTMLElement>('.undo')!, `Couldn't undo: ${cleanError(err)}`);
    }
  }

  function draw(card: HTMLElement, files: ChangedFile[]): void {
    const total = files.reduce((t, f) => ({ added: t.added + f.added, removed: t.removed + f.removed }), { added: 0, removed: 0 });
    const stat = (n: { added: number; removed: number }): string => (n.added || n.removed ? statHtml(n.added, n.removed) : '');
    const row = (f: ChangedFile): string => {
      const shown = displayPath(f.path);
      const dir = dirname(shown).replace(/\/$/, '');
      return (
        `<button type="button" class="turn-file" data-path="${escapeHtml(f.path)}" title="${escapeHtml(shown)}"><span class="turn-file-name">${escapeHtml(shown.slice(shown.lastIndexOf('/') + 1))}</span>` +
        `${dir ? `<span class="turn-file-dir">${escapeHtml(dir)}</span>` : ''}${f.created ? '<span class="turn-file-new">new</span>' : ''}<span class="turn-file-stat">${stat(f)}</span></button>`
      );
    };
    const more = files.length - MAX_FILES;
    card.innerHTML =
      `<div class="turn-changes-head"><span class="turn-changes-title">${count(files.length)} changed</span>${files.length > 1 ? `<span class="turn-file-stat">${stat(total)}</span>` : ''}<span class="spacer"></span>` +
      `<span class="undone" hidden>Undone</span><button type="button" class="btn sm undo" hidden>${icon('undo', 14)}<span>Undo</span></button><button type="button" class="btn sm review">${icon('file-diff', 14)}<span>Review</span></button></div>` +
      `<div class="turn-files">${files.slice(0, MAX_FILES).map(row).join('')}${more > 0 ? `<button type="button" class="turn-file more">and ${more} more</button>` : ''}</div>`;
    const paths = files.map((f) => absolutePath(f.path));
    card.querySelector<HTMLElement>('.review')!.onclick = () => review(paths, paths[0]);
    card.querySelector<HTMLElement>('.undo')!.onclick = () => void undo(card);
    for (const el of card.querySelectorAll<HTMLElement>('.turn-file')) el.onclick = () => review(paths, absolutePath(el.dataset.path ?? '') || paths[0]);
  }

  return {
    /** The turn whose nodes these are changed `files` and is over with `answer`: the card stands right under it (none: no card). */
    sync(nodes: HTMLElement[], files: ChangedFile[], answer: HTMLElement | undefined, user: HTMLElement | null): void {
      let card = nodes.find((n) => n.classList.contains('turn-changes'));
      // New documents that each have a card of their own under the answer (chat-cards.ts) need no second one
      const documents = new Set(nodes.flatMap((n) => [...n.querySelectorAll<HTMLElement>('.file-card[data-path]')]).map((c) => absolutePath(c.dataset.path ?? '')));
      if (!answer || files.every((f) => f.created && documents.has(absolutePath(f.path)))) {
        card?.remove();
        return;
      }
      const want = JSON.stringify(files);
      if (!card) {
        card = document.createElement('div');
        card.className = 'turn-changes';
        card.setAttribute('role', 'group');
        card.setAttribute('aria-label', 'Changed files');
      }
      if (card.dataset.files !== want) {
        card.dataset.files = want;
        draw(card, files);
      }
      userOf.set(card, user);
      if (answer.nextElementSibling !== card) answer.after(card);
      syncUndo();
    },
  };
}
