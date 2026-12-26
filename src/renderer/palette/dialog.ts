// The command palette's dialog: one field and what it finds, group by group. The arrow keys and Enter choose, Esc goes
// back to where the focus was. What there is to find entries.ts says.

import { closeOutside, h } from '../dom.js';
import { icon } from '../icons.js';
import { actionOfKeys, closeMenu } from '../widgets/index.js';
import { findEntries, type PaletteEntry, type PaletteGroup } from './model.js';

export interface PaletteDeps {
  /** What it finds, as it is now; a group that has to be asked for joins once it is there */
  groups(): (PaletteGroup | Promise<PaletteGroup>)[];
  /** Where else to look for what is typed: the last lines of every search */
  further(query: string): PaletteEntry[];
  /** Another dialog is open: the palette does not open over it */
  dialogOpen(): boolean;
  /** The native browser view floats above the page; it is hidden while the palette is open */
  hideBrowser(): void;
  afterClose(): void;
}

export function createDialog(d: PaletteDeps): { toggle(): void } {
  const input = h('input', { id: 'palette-input', type: 'text', role: 'combobox', placeholder: 'Find an action, a session, a setting or a /command', 'aria-label': 'Command palette', 'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-autocomplete': 'list', spellcheck: 'false', autocomplete: 'off' });
  const list = h('div', { id: 'palette-list', class: 'palette-list', role: 'listbox', 'aria-label': 'What it found' });
  const dialog = h('dialog', { id: 'palette', class: 'dialog palette-dialog', 'aria-label': 'Command palette' }, h('label', { class: 'palette-field' }, h('span', { html: icon('search', 16) }), input), list);
  document.body.append(dialog);

  /** By their place in groups(): undefined while one is on its way */
  let groups: (PaletteGroup | undefined)[] = [];
  let shown: PaletteEntry[] = [];
  let active = 0;
  /** Counts the openings: a group that arrives late belongs to the one that asked */
  let opening = 0;

  function mark(i: number): void {
    active = i;
    [...list.querySelectorAll<HTMLElement>('.palette-row')].forEach((row, k) => {
      row.classList.toggle('active', k === i);
      row.setAttribute('aria-selected', String(k === i));
      if (k === i) row.scrollIntoView({ block: 'nearest' });
    });
    if (shown[i]) input.setAttribute('aria-activedescendant', `palette-${i}`);
    else input.removeAttribute('aria-activedescendant');
  }

  function draw(keep?: PaletteEntry): void {
    const query = input.value;
    const found = findEntries(groups.filter((g) => g !== undefined), query);
    if (query.trim()) found.push({ label: 'Look further', entries: d.further(query.trim()) });
    shown = found.flatMap((g) => g.entries);
    let i = 0;
    list.replaceChildren(
      ...found.map((g) => {
        const name = h('div', { class: 'palette-label', 'aria-hidden': 'true' }, g.label);
        const rows = g.entries.map((entry) => {
          const at = i++;
          const row = h(
            'div',
            { class: 'palette-row', role: 'option', id: `palette-${at}` },
            h('span', { class: `palette-icon ${entry.mark ?? ''}`, html: entry.mark === 'waiting' ? '<span class="status-dot attention"></span>' : entry.mark ? icon('circle-alert', 16) : entry.icon ? icon(entry.icon, 16) : '' }),
            h('span', { class: 'palette-name' }, entry.label),
            entry.note ? h('span', { class: 'palette-note' }, entry.note) : null,
            entry.keys ? h('span', { class: 'palette-keys' }, ...entry.keys.map((k) => h('kbd', {}, k))) : null,
          );
          // (the pointer resting where a list is drawn does not choose: only a move does)
          row.addEventListener('pointermove', () => active !== at && mark(at));
          row.addEventListener('click', () => choose(at));
          return row;
        });
        return h('div', { role: 'group', 'aria-label': g.label }, name, ...rows);
      }),
    );
    mark(Math.max(0, keep ? shown.indexOf(keep) : 0));
    if (!keep) list.scrollTop = 0;
  }

  function choose(i: number): void {
    const entry = shown[i];
    if (!entry) return;
    // Closed first: the focus goes back to where it was, and from there the action takes it where it wants
    dialog.close();
    entry.run();
  }

  input.addEventListener('input', () => draw());
  dialog.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) mark((active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(active);
    } else if (e.key === 'Tab') {
      // The field is the only thing here to go to
      e.preventDefault();
    } else {
      // The key of an action works here as well: the palette makes way for it
      const id = actionOfKeys(e);
      if (id && id !== 'palette') dialog.close();
    }
  });
  closeOutside(dialog);
  dialog.addEventListener('close', () => {
    // The event comes a moment after close(): opened again in between, it is old news
    if (dialog.open) return;
    list.replaceChildren();
    d.afterClose();
  });

  return {
    toggle(): void {
      if (dialog.open) return dialog.close();
      if (d.dialogOpen()) return;
      closeMenu();
      d.hideBrowser();
      const mine = ++opening;
      groups = d.groups().map((g, i) => {
        if (!(g instanceof Promise)) return g;
        void g.then(
          (late) => {
            if (mine !== opening || !dialog.open) return;
            groups[i] = late;
            // (what was chosen with the arrow keys stays chosen; else the best is on top, wherever it came from)
            draw(active ? shown[active] : undefined);
          },
          () => undefined,
        );
        return undefined;
      });
      input.value = '';
      dialog.showModal();
      input.focus();
      draw();
    },
  };
}
