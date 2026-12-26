// "New space": a closed place for one customer. A name, the colour of its dot, and whether it also reads your own skills,
// agents and instructions. What is wrong with a name is said here, where it can be corrected.

import type { SpaceColour } from '../../shared/spaces';
import { closeOutside, formKeys } from '../dom.js';
import { closeMenu } from './popover.js';

export interface SpaceDialogDeps {
  colours: { colour: SpaceColour; hex: string }[];
  /** Those the spaces there are have: a new one starts with one of the others, so that no two windows look alike */
  taken: SpaceColour[];
  /** Makes it and opens its window; rejects with what the user should read */
  create(o: { name: string; colour: SpaceColour; mine: boolean }): Promise<void>;
  cleanError(err: unknown): string;
  /** The native browser view floats above the page; it is hidden while the dialog is open */
  hideBrowser(): void;
  afterClose(): void;
}

export function openSpaceDialog(d: SpaceDialogDeps): void {
  if (document.querySelector('dialog.space-dialog')) return;
  closeMenu();
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog space-dialog';
  dlg.setAttribute('aria-labelledby', 'space-title');
  dlg.innerHTML =
    '<form><div class="dialog-body"><h2 id="space-title">New space</h2>' +
    '<p class="space-note">A window of its own for one customer, with its own sessions, keys, sign-ins and settings.</p>' +
    '<label class="field"><span class="field-label">Name</span><input id="space-name" placeholder="acme" maxlength="32" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>' +
    '<div class="field" role="radiogroup" aria-labelledby="space-colour-label"><span class="field-label" id="space-colour-label">Colour</span><div class="space-colours"></div></div>' +
    '<label class="space-mine"><input type="checkbox" id="space-mine"><span>Also use my own skills, agents and instructions</span></label>' +
    '<p class="space-problem" role="alert" hidden></p></div>' +
    '<footer class="dialog-foot"><span class="spacer"></span><button type="button" class="btn" id="space-cancel">Cancel</button><button type="submit" class="btn primary" id="space-create">Create space</button></footer></form>';
  const el = <T extends HTMLElement>(q: string) => dlg.querySelector<T>(q)!;
  const name = el<HTMLInputElement>('#space-name');
  const create = el<HTMLButtonElement>('#space-create');
  const problem = el('.space-problem');
  const free = d.colours.find((c) => !d.taken.includes(c.colour)) ?? d.colours[0];
  el('.space-colours').append(
    ...d.colours.map(({ colour, hex }) => {
      const pick = Object.assign(document.createElement('input'), { type: 'radio', name: 'space-colour', value: colour, checked: colour === free.colour, ariaLabel: colour });
      pick.dataset.tip = colour[0].toUpperCase() + colour.slice(1);
      pick.style.setProperty('--dot', hex);
      return pick;
    }),
  );
  dlg.addEventListener('input', () => (problem.hidden = true));
  el('#space-cancel').onclick = () => dlg.close();
  dlg.querySelector('form')!.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (create.disabled) return;
    problem.hidden = true;
    create.disabled = true;
    try {
      await d.create({ name: name.value.trim(), colour: el<HTMLInputElement>('input[name="space-colour"]:checked').value as SpaceColour, mine: el<HTMLInputElement>('#space-mine').checked });
      dlg.close();
    } catch (err) {
      problem.textContent = d.cleanError(err);
      problem.hidden = false;
      create.disabled = false;
      name.focus();
    }
  });
  formKeys(dlg.querySelector('form')!, () => dlg.querySelector('form')!.requestSubmit());
  closeOutside(dlg);
  dlg.addEventListener('close', () => {
    dlg.remove();
    d.afterClose();
  });
  document.body.append(dlg);
  d.hideBrowser();
  dlg.showModal();
  name.focus();
}
