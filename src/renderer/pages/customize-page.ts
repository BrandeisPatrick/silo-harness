// The Customize page: every part of the harness that can be changed, one row each, drawn from the list the modules of
// the main process register their parts in (parts.list), so a new kind of part appears here by itself. A row says what
// the part is, what holds now and where that comes from; a click opens where it is changed. "This project" shows what
// the project's own files say instead, and only the parts they may set.

import type { PartInfo, PartOpens } from '../../shared/parts';
import { escapeHtml, h } from '../dom.js';
import { shortDir } from '../home.js';
import { icon } from '../icons.js';
import { onPush, rpc } from '../rpc.js';
import { PART_SOURCES } from '../settings/index.js';
import { keepFocus, pageHead, pageTabs, type PageHandle, type PageRoute } from './pages.js';

export type PartScope = 'user' | 'project';

export interface CustomizePageDeps {
  /** The folder on screen */
  cwd(): string;
  /** Opens where a part is changed. `scope`: whom something new there is for */
  open(part: PartInfo, opens: PartOpens, scope: PartScope): void;
}

export interface CustomizePage {
  render(route: PageRoute, root: HTMLElement): PageHandle | null;
  debug: { state(): { scope: PartScope; rows: { id: string; now: string; from: string }[] } };
}

export function createCustomizePage(d: CustomizePageDeps): CustomizePage {
  let parts: PartInfo[] = [];
  let scope: PartScope = 'user';
  let draw: (() => void) | null = null;

  async function load(): Promise<void> {
    parts = await rpc('parts.list');
    draw?.();
  }
  onPush('parts:changed', (list) => {
    parts = list;
    draw?.();
  });

  /** The rows on screen: every part, or those a project's files may set */
  const shown = () => (scope === 'user' ? parts : parts.filter((p) => p.project));

  function rowOf(p: PartInfo): HTMLElement {
    const mine = scope === 'user';
    const now = mine ? p.now : p.project!.text;
    const from = mine ? p.from.map((s) => PART_SOURCES[s]).join(', ') : '';
    // What the organisation holds of it: "Off" already stands above on your side, with whose it is
    const held = p.held && !(p.held.off && mine) ? `${p.held.off ? 'Off' : 'Limited'} · ${PART_SOURCES.managed}${p.held.text ? `. ${p.held.text}` : ''}` : '';
    const b = h(
      'button',
      { type: 'button', class: 'pg-row part-row', 'data-part': p.id, 'data-focus': `part-${p.id}` },
      h('span', { class: 'part-what' }, h('span', { class: 'pg-row-title' }, p.name), h('span', { class: 'pg-row-meta' }, p.what)),
      h(
        'span',
        { class: `part-now${now ? '' : ' none'}` },
        h('span', { class: 'part-value' }, now || 'Nothing set'),
        from ? h('span', { class: 'pg-row-meta part-from' }, from) : '',
        held ? h('span', { class: 'pg-row-meta part-held', title: held, html: `${icon('lock', 11)}<span>${escapeHtml(held)}</span>` }) : '',
      ),
    );
    b.addEventListener('click', () => d.open(p, mine ? p.opens : p.project!.opens, scope));
    return h('li', {}, b);
  }

  function body(root: HTMLElement): void {
    const list = shown();
    root.replaceChildren();
    for (const group of [...new Set(list.map((p) => p.group))]) {
      const rows = list.filter((p) => p.group === group);
      root.append(h('section', { class: 'part-group' }, h('h2', { class: 'pg-h3' }, group), h('ul', { class: 'pg-rows' }, ...rows.map(rowOf))));
    }
  }

  function render(route: PageRoute, root: HTMLElement): PageHandle | null {
    if (route.page !== 'customize') return null;
    if (route.scope) scope = route.scope;
    const col = h('div', { class: 'pg-col' });
    root.append(col);
    draw = () =>
      keepFocus(col, () => {
        const tabs = pageTabs<PartScope>('Whose settings', [{ value: 'user', label: 'You' }, { value: 'project', label: 'This project' }], scope, (v) => {
          scope = v;
          draw?.();
          col.querySelector<HTMLElement>('.pg-tab[aria-selected="true"]')?.focus();
        });
        const folder = shortDir(d.cwd()).split('/').pop();
        const list = h('div', { id: 'customize-body', role: 'tabpanel', 'aria-label': scope === 'user' ? 'You' : 'This project' });
        col.replaceChildren(
          pageHead('Customize', {
            sub: scope === 'user' ? 'Every part of Silo you can change, and what holds now.' : `What the files of ${folder} say, for everyone who works in it.`,
            actions: h('div', { class: 'pg-head-actions' }, tabs),
          }),
          list,
        );
        body(list);
      });
    draw();
    void load().catch(() => col.append(h('p', { class: 'pg-none' }, 'The list could not be read. Quit and open Silo again.')));
    return { route: () => ({ page: 'customize', ...(scope === 'project' ? { scope } : {}) }), dispose: () => (draw = null) };
  }

  return {
    render,
    debug: { state: () => ({ scope, rows: shown().map((p) => ({ id: p.id, now: scope === 'user' ? p.now : p.project!.text, from: p.from.join() })) }) },
  };
}
