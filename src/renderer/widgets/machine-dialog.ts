// "On another machine": which one (the names in ~/.ssh/config are suggested) and which folder there. Connect stays in the
// dialog until the machine answered, so what went wrong is said where it can be corrected.

import { closeOutside, formKeys } from '../dom.js';
import { closeMenu } from './popover.js';

export interface MachineDialogDeps {
  hosts(): Promise<string[]>;
  /** Connects and switches to the folder; rejects with what the user should read */
  open(host: string, folder: string): Promise<void>;
  cleanError(err: unknown): string;
  /** The native browser view floats above the page; it is hidden while the dialog is open */
  hideBrowser(): void;
  afterClose(): void;
}

export function openMachineDialog(d: MachineDialogDeps): void {
  closeMenu();
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog machine-dialog';
  dlg.setAttribute('aria-labelledby', 'machine-title');
  dlg.innerHTML =
    '<form><div class="dialog-body"><h2 id="machine-title">Work on another machine</h2>' +
    '<p class="machine-note">Over SSH, with the keys and settings this Mac already has.</p>' +
    '<label class="field"><span class="field-label">Machine</span><input id="machine-host" list="machine-hosts" placeholder="me@example.com" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>' +
    '<datalist id="machine-hosts"></datalist>' +
    '<label class="field"><span class="field-label">Folder</span><input id="machine-folder" value="~" autocomplete="off" autocapitalize="off" spellcheck="false"></label>' +
    '<p class="machine-problem" id="machine-problem" role="alert" hidden></p></div>' +
    '<footer class="dialog-foot"><span class="spacer"></span><button type="button" class="btn" id="machine-cancel">Cancel</button><button type="submit" class="btn primary" id="machine-connect">Connect</button></footer></form>';
  const el = <T extends HTMLElement>(id: string) => dlg.querySelector<T>(`#${id}`)!;
  const host = el<HTMLInputElement>('machine-host');
  const folder = el<HTMLInputElement>('machine-folder');
  const connect = el<HTMLButtonElement>('machine-connect');
  const problem = el('machine-problem');
  void d.hosts().then(
    (names) => el('machine-hosts').replaceChildren(...names.map((value) => Object.assign(document.createElement('option'), { value }))),
    () => undefined,
  );
  // What was wrong was about what stood there
  dlg.addEventListener('input', () => (problem.hidden = true));
  el('machine-cancel').onclick = () => dlg.close();
  dlg.querySelector('form')!.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (connect.disabled) return;
    problem.hidden = true;
    connect.disabled = true;
    connect.textContent = 'Connecting…';
    try {
      await d.open(host.value, folder.value);
      dlg.close();
    } catch (err) {
      problem.textContent = d.cleanError(err);
      problem.hidden = false;
      connect.disabled = false;
      connect.textContent = 'Connect';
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
  host.focus();
}
