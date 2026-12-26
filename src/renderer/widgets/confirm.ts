// The in-app confirmation dialog (Rewind, Undo, "Add to the project's instructions", …): one question at a time,
// answered with a promise.

import type { ConfirmOptions, ConfirmWords } from '../side-pane/index.js';
import { byId, closeOutside, escapeHtml } from '../dom.js';
import { icon } from '../icons.js';
import { closeMenu } from './popover.js';

/** How long a question with several ways has to be there before Enter answers it */
const READ_MS = 500;

export interface ConfirmDeps {
  dialog: HTMLDialogElement;
  /** The native browser view floats above the page; it is hidden while the dialog is open */
  hideBrowser(): void;
  /** The dialog closed: the browser view comes back */
  afterClose(): void;
}

/** Asked before a form closes with something typed in it that is kept nowhere */
export const DISCARD: ConfirmOptions = { title: 'Discard what you typed?', confirmLabel: 'Discard', danger: true };

export function createConfirmDialog({ dialog: confirmDialog, hideBrowser, afterClose }: ConfirmDeps): { confirmAction(opts: ConfirmOptions): Promise<boolean> } {
  const box = byId<HTMLInputElement>('confirm-check-input');

  /** The words of the confirmation, or of the way that is chosen in it */
  function say(words: ConfirmWords): void {
    const desc = byId('confirm-desc');
    desc.textContent = words.description ?? '';
    desc.hidden = !words.description;
    const list = byId('confirm-list');
    const rows = (items: string[]): HTMLElement[] => items.map((t) => Object.assign(document.createElement('li'), { textContent: t }));
    list.replaceChildren(...rows(words.items ?? []));
    list.hidden = !words.items?.length;
    const more = byId('confirm-more');
    more.replaceChildren(
      ...(words.more ?? []).flatMap(({ text, items }) => {
        const ul = Object.assign(document.createElement('ul'), { className: 'confirm-list' });
        ul.append(...rows(items));
        return [Object.assign(document.createElement('p'), { textContent: text }), ul];
      }),
    );
    more.hidden = !words.more?.length;
    byId('confirm-check-label').textContent = words.checkbox?.label ?? '';
    box.checked = Boolean(words.checkbox?.checked);
    byId('confirm-check').hidden = !words.checkbox;
  }

  /**
   * A small in-app confirmation (the native browser view is hidden while it is open). Danger: the warning badge, a red
   * button and the focus on Cancel; otherwise the accent badge with `icon` and the focus on the button.
   */
  function confirmAction(opts: ConfirmOptions): Promise<boolean> {
    if (confirmDialog.open) return Promise.resolve(false);
    closeMenu();
    byId('confirm-title').textContent = opts.title;
    const badge = confirmDialog.querySelector<HTMLElement>('.confirm-icon');
    if (badge) {
      badge.innerHTML = icon(opts.danger ? 'triangle-alert' : (opts.icon ?? 'info'));
      badge.classList.toggle('tone-accent', !opts.danger);
    }
    const quote = opts.quote && opts.quote.text ? opts.quote : null;
    const quoteEl = byId('confirm-quote');
    const quoteLabel = byId('confirm-quote-label');
    const quoteText = byId('confirm-quote-text');
    quoteEl.hidden = !quote;
    quoteEl.classList.toggle('mono', Boolean(quote?.mono));
    quoteLabel.innerHTML = quote?.label ? `${icon('file-text', 14)}<span>${escapeHtml(quote.label)}</span>` : '';
    quoteLabel.hidden = !quote?.label;
    quoteText.textContent = quote?.text ?? '';
    quoteText.scrollTop = 0;
    const { ways } = opts;
    const way = () => ways?.list.find((w) => w.id === ways.chosen) ?? opts;
    say(way());
    box.onchange = () => {
      const { checkbox } = way();
      if (checkbox) checkbox.checked = box.checked;
    };
    const ok = byId<HTMLButtonElement>('confirm-ok');
    const waysEl = byId('confirm-ways');
    waysEl.hidden = !ways;
    waysEl.replaceChildren(
      ...(ways?.list ?? []).map((w) => {
        const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'confirm-way', value: w.id, checked: w.id === ways!.chosen });
        radio.onchange = () => {
          ways!.chosen = w.id;
          say(w);
        };
        const label = Object.assign(document.createElement('label'), { className: 'confirm-check' });
        label.append(radio, w.label);
        return label;
      }),
    );
    // Enter on a way is the answer: whoever got here by keyboard need not walk to the button. Not the Enter still held
    // from before, nor a second one pressed right after it, which came before anybody could read the question.
    let shown = Infinity;
    waysEl.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      if (!e.repeat && performance.now() - shown >= READ_MS) ok.click();
    };
    const cancel = byId<HTMLButtonElement>('confirm-cancel');
    cancel.hidden = Boolean(opts.notice);
    ok.textContent = opts.confirmLabel;
    ok.className = `btn ${opts.danger ? 'danger' : 'primary'}`;
    hideBrowser();
    confirmDialog.showModal();
    shown = performance.now();
    (waysEl.querySelector<HTMLElement>('input:checked') ?? (opts.danger || opts.read ? cancel : ok)).focus();
    // The buttons stay where they are when another way has less to say
    const main = confirmDialog.querySelector<HTMLElement>('.confirm-main')!;
    main.style.minHeight = '';
    if (ways) main.style.minHeight = `${main.offsetHeight}px`;
    return new Promise((resolve) => {
      const finish = (value: boolean) => {
        ok.onclick = null;
        cancel.onclick = null;
        confirmDialog.removeEventListener('close', onClose);
        if (confirmDialog.open) confirmDialog.close();
        resolve(value);
      };
      // Only a close of this confirmation counts. A dialog's 'close' event arrives with the next painted frame, so the
      // one from the confirmation before this can still be on its way (always in a hidden or covered window, and when
      // one confirmation follows another at once): it finds the dialog open again and must not cancel it.
      const onClose = () => {
        if (!confirmDialog.open) finish(false);
      };
      ok.onclick = () => {
        finish(true);
      };
      cancel.onclick = () => finish(false);
      confirmDialog.addEventListener('close', onClose);
    });
  }
  confirmDialog.addEventListener('close', afterClose);
  closeOutside(confirmDialog);

  return { confirmAction };
}
