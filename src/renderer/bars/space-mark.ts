// The space this window is in: its name and a dot in its colour at the start of the title bar, on every page, and beside
// the title of Settings, which are the space's. A window outside every space shows nothing. And File → New space…, which
// opens the dialog from here.

import type { SpaceShown } from '../../shared/spaces';
import { h } from '../dom.js';
import { onPush, rpc } from '../rpc.js';
import { openSpaceDialog, type SpaceDialogDeps } from '../widgets/index.js';

/** A space's dot and its name, for a line of text */
export function spaceTag(space: SpaceShown): HTMLElement {
  const el = h('span', { class: 'space-tag' }, h('span', { class: 'space-dot', 'aria-hidden': 'true' }), h('span', { class: 'space-name' }, space.name));
  el.style.setProperty('--dot', space.hex);
  return el;
}

/** Marks the window with its space; gives what opens the dialog for a new one (File → New space… does too) */
export function setupSpaceMark(d: Pick<SpaceDialogDeps, 'cleanError' | 'hideBrowser' | 'afterClose'>): () => void {
  void rpc('spaces.list').then(
    ({ here }) => {
      if (!here) return;
      const mark = h('div', { class: 'space-mark', role: 'note', 'aria-label': `Space ${here.name}`, 'data-tip': 'The space this window is in' }, h('span', { class: 'space-dot', 'aria-hidden': 'true' }), h('span', { class: 'space-name' }, here.name));
      mark.style.setProperty('--dot', here.hex);
      document.querySelector('.topbar')?.prepend(mark);
      document.querySelector('#settings-heading')?.append(h('span', { class: 'sp-unseen' }, ' · '), spaceTag(here));
    },
    () => undefined,
  );
  const newSpace = (): void =>
    void rpc('spaces.list').then(({ colours, all }) => openSpaceDialog({ ...d, colours, taken: all.map((s) => s.colour), create: (o) => rpc('spaces.create', o) }), () => undefined);
  onPush('spaces:new', newSpace);
  return newSpace;
}
