// The space this window is in: its name and a dot in its colour at the start of the title bar, on every page. A window
// outside every space shows nothing. And File → New space…, which opens the dialog from here.

import { h } from '../dom.js';
import { onPush, rpc } from '../rpc.js';
import { openSpaceDialog, type SpaceDialogDeps } from '../widgets/index.js';

export function setupSpaceMark(d: Pick<SpaceDialogDeps, 'cleanError' | 'hideBrowser' | 'afterClose'>): void {
  void rpc('spaces.list').then(
    ({ here }) => {
      if (!here) return;
      const mark = h('div', { class: 'space-mark', role: 'note', 'aria-label': `Space ${here.name}`, 'data-tip': 'The space this window is in' }, h('span', { class: 'space-dot', 'aria-hidden': 'true' }), h('span', { class: 'space-name' }, here.name));
      mark.style.setProperty('--dot', here.hex);
      document.querySelector('.topbar')?.prepend(mark);
    },
    () => undefined,
  );
  onPush('spaces:new', () => {
    void rpc('spaces.list').then(({ colours }) => openSpaceDialog({ ...d, colours, create: (o) => rpc('spaces.create', o) }), () => undefined);
  });
}
