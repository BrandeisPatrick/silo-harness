// The keyboard shortcuts sheet (⌘/ and the side bar's keyboard button): every key of the list in actions.ts, in a dialog.

import { byId, closeOutside, escapeHtml } from '../dom.js';
import { ACTIONS } from './actions.js';
import { closeMenu } from './popover.js';

export interface ShortcutsDeps {
  dialog: HTMLDialogElement;
  /** Another dialog is open: the sheet does not open over it */
  dialogOpen(): boolean;
  /** The native browser view floats above the page; it is hidden while the sheet is open */
  hideBrowser(): void;
  /** The sheet closed: the browser view comes back and the composer takes the focus */
  afterClose(): void;
}

export function createShortcutsSheet({ dialog: shortcutsDialog, dialogOpen, hideBrowser, afterClose }: ShortcutsDeps): { openShortcuts(): void } {
  const kbds = (keys: string[]) => keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('');
  byId('shortcut-list').innerHTML = ACTIONS.map(
    ({ label, keys, alt }) => keys && `<dt>${escapeHtml(label)}</dt><dd>${kbds(keys)}${alt ? `<span class="kbd-sep">/</span>${kbds(alt)}` : ''}</dd>`,
  ).filter(Boolean).join('');

  function openShortcuts(): void {
    if (dialogOpen()) return;
    closeMenu();
    hideBrowser();
    shortcutsDialog.showModal();
    shortcutsDialog.focus({ preventScroll: true });
  }
  byId('shortcuts-btn').onclick = openShortcuts;
  byId('shortcuts-close').onclick = () => shortcutsDialog.close();
  closeOutside(shortcutsDialog);
  shortcutsDialog.addEventListener('close', afterClose);

  return { openShortcuts };
}
