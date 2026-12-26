// The one pattern of the pages that list what a person can add (Agents, Skills, Flows, Mods, MCP servers, Plugins;
// docs/customize.md): the title with a sentence on what it is, New ⌄ at the right with Import… and Open folder in its
// menu, and one list by whose a thing is. A row is its name, one line and a switch. Its name is a button that opens the
// editor under it, by mouse or keyboard; one editor at a time, and what was typed in it is not thrown away.

import type { RpcEvents, RpcMethods } from '../../shared/rpc';
import { escapeHtml, h } from '../dom.js';
import { projectName } from '../home.js';
import { icon } from '../icons.js';
import { onPush } from '../rpc.js';
import { type Whose, WHOSE } from '../widgets/index.js';
import type { Ctx, Section } from './ctx.js';
import type { FormPanel } from './form.js';
import { card, labelControls, type MenuItem, newMenu, note, redraw, row, type Row, switchControl } from './ui.js';

export interface Part {
  /** Its name among the others of the page: it is found again by this when the list was drawn anew */
  key: string;
  whose: Whose;
  row: Row;
  /** The button its name is */
  opener: HTMLButtonElement;
}

/** What opens under a row, or at the top for a new one */
export type PartForm = FormPanel & {
  /** Where the focus goes when it opens */
  first: HTMLElement;
  /** The project on screen when it was opened */
  folder?: string;
  /** … when it writes to that one: under no row while another is on screen, which may have one of the same name */
  project?(): string | undefined;
  /** It is taken away: a picker of its own closes */
  gone?(): void;
};

type MakeForm = () => Promise<PartForm> | PartForm;

export interface PartsPageOptions {
  id: Section['id'];
  title: string;
  /** One sentence on what it is */
  about: string;
  /** Words the search finds the page by */
  keywords: string;
  /** What New ⌄ offers */
  menu: () => MenuItem[];
}

export interface PartsPage {
  el: HTMLElement;
  /** Title, sentence and New ⌄: a row to the search, and the place for what a plugin sets */
  top: Row;
  newBtn: HTMLButtonElement;
  /** Where a form of a new one goes */
  forms: HTMLElement;
  list: HTMLElement;
  /** A line under the title: what was done, or could not be */
  say(text: string, error?: boolean): void;
  /** "Open folder", for the menu */
  folder(which: Parameters<RpcMethods['app.reveal']>[0]): MenuItem;
  /** Draws the list. `none`: what it says while there is nothing. `after`: what the section adds, before the focus goes back. */
  draw(parts: Part[], none: string, after?: () => void): void;
  /** Reads the list again when a part or a plugin came or went, and on `more`: also behind another page, which the search looks in too */
  follow(reload: () => Promise<unknown>, ...more: (keyof RpcEvents)[]): void;
  part(key: string): Part | undefined;
  /**
   * Opens an editor under the row `key`, or at the top (''); false: another one has unsaved text, or it could not be read.
   * `left`: it has what was typed before a reload or a quit; it comes back where it was, and nothing moves to it.
   */
  open(key: string, make: MakeForm, left?: boolean): Promise<boolean>;
  /** A click on a row: opens its editor, or closes it when nothing was typed */
  toggle(key: string, make: MakeForm): void;
  /** The editor that is open; `key` is '' for one at the top */
  form(): { el: PartForm; key: string } | null;
  /** Takes the editor away and goes back to where it was opened from */
  close(): void;
  /** … after a save, once the list was drawn: the row says "Saved", or the page where it is when another project is on screen */
  saved(key: string): void;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Makes a row's name the button that opens it. A click on its line does the same. */
export function opener(r: Row, toggle: () => void): HTMLButtonElement {
  const name = r.el.querySelector<HTMLElement>('.sp-row-name')!;
  const b = h('button', { type: 'button', class: 'sp-open', 'aria-expanded': 'false', 'aria-describedby': r.descEl.id, html: icon('chevron-right', 14) });
  name.replaceWith(b);
  b.append(name);
  b.addEventListener('click', toggle);
  r.el.classList.add('sp-part');
  r.el.querySelector('.sp-row-text')!.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('button, a, input, select, label')) toggle();
  });
  return b;
}

/** A row that opens to `detail`, inside it. `open` has the keys of those that are, and outlives a new list; `fill` draws it the first time. */
export function folds(r: Row, key: string, open: Set<string>, detail: HTMLElement, fill?: () => void): HTMLButtonElement {
  let filled = !fill;
  const show = () => {
    const now = open.has(key);
    detail.hidden = !now;
    if (now && !filled) {
      filled = true;
      fill!();
    }
    b.setAttribute('aria-expanded', String(now));
  };
  const b = opener(r, () => {
    if (!open.delete(key)) open.add(key);
    show();
  });
  detail.classList.add('sp-part-detail');
  r.el.append(detail);
  show();
  return b;
}

/** A quiet word after the name: a version, the model it runs on */
export function aside(r: Row, text: string, title = ''): HTMLElement {
  const el = h('span', { class: 'sp-part-aside', title }, text);
  r.el.querySelector('.sp-row-title')!.append(el);
  return el;
}

/** The switches of a list of names that are off ("skillsOff"): each adds its name to it or takes it out. `under`: a name that turns this one off too, whoever's it is */
export function offList(ctx: Ctx, field: 'skillsOff' | 'agentsOff' | 'flowsOff', top: Row): { clear(): void; add(name: string, r: Row, under?: string): void; sync(): void } {
  const names = (): string[] => ctx.config()[field] ?? [];
  let all: { name: string; under?: string; row: Row; input: HTMLInputElement }[] = [];
  /** They follow the config; one a settings file sets is locked */
  function sync(): void {
    const owner = ctx.ownerOf(field);
    for (const s of all) {
      const by = s.under !== undefined && s.under !== s.name && names().some((n) => same(n, s.under!));
      s.input.checked = !by && !names().some((n) => same(n, s.name));
      // (one an organisation turned off stays off, whoever's list the others are in)
      const held = (ctx.managed()?.lists?.[field] ?? []).some((n) => same(n, s.name) || (by && same(n, s.under!)));
      s.input.disabled = owner !== null || held || by;
      s.input.title = by && !held ? `Off with ${s.under}` : '';
      s.row.el.classList.toggle('sp-off', !s.input.checked);
      s.row.control.querySelector(':scope > .sp-lock')?.remove();
      if (owner || held) s.input.before(ctx.lock(held ? 'managed' : owner!));
    }
    // (one list for all of them: said once, above)
    ctx.markPlugin(top, field, 'Which are off');
  }
  return {
    clear: () => (all = []),
    add(name, r, under) {
      const input = switchControl(true, (on) => {
        const rest = names().filter((n) => !same(n, name));
        void ctx.save(r, field, on ? rest : [...rest, name]).then(sync);
      });
      r.control.append(input);
      labelControls(input, r.titleId, r.descEl.id);
      all.push({ name, under, row: r, input });
    },
    sync,
  };
}

export function partsPage(ctx: Ctx, o: PartsPageOptions): PartsPage {
  const { wrap, btn } = newMenu(o.menu);
  btn.id = `${o.id}-new`;
  btn.setAttribute('aria-label', `New: ${o.title}`);
  const top = row({ id: `${o.id}-head`, title: o.title, desc: o.about, keywords: `${o.keywords} new add create import install open folder` }, wrap);
  top.el.classList.add('sp-parts-head');
  const name = top.el.querySelector('.sp-row-name')!;
  const title = h('h3', { class: 'sp-title' });
  name.replaceWith(title);
  title.append(name);
  const status = h('div', { class: 'sp-inline-status', role: 'status', hidden: true });
  const forms = h('div', { class: 'sp-parts-forms' });
  const list = h('div', { class: 'sp-parts-list' });
  const el = h('section', {}, top.el, status, forms, list);

  let parts: Part[] = [];
  let form: { el: PartForm; key: string } | null = null;
  /** The list is another by now, and is read when the editor closes */
  let late: (() => void) | null = null;
  const part = (key: string) => parts.find((p) => same(p.key, key));
  /** The project the open editor writes to, when another one is on screen */
  function away(): string {
    const project = form?.el.project?.() ?? '';
    return project === ctx.config().workingDirectory ? '' : project;
  }
  /** The row the open editor is under */
  const its = (): Part | undefined => (form?.key && !away() ? part(form.key) : undefined);

  /** … says that it is open */
  function mark(): void {
    const at = its();
    for (const p of parts) {
      // (a row that folds says so itself)
      if (p.row.el.querySelector(':scope > .sp-part-detail')) continue;
      p.row.el.classList.toggle('editing', p === at);
      p.opener.setAttribute('aria-expanded', String(p === at));
    }
  }

  function place(): void {
    if (!form) return;
    // (its row is gone, or is another project's: what was typed is kept, at the top)
    const at = its();
    if (at) at.row.el.after(form.el);
    // (nobody typed in it, and it was opened in another project)
    else if (!form.el.typed() && form.el.folder && form.el.folder !== ctx.config().workingDirectory) drop();
    // (moved only when it must: a field loses the focus with it)
    else if (form.el.parentElement !== forms) forms.append(form.el);
  }

  function drop(): void {
    form?.el.gone?.();
    form?.el.remove();
    form = null;
  }

  async function open(key: string, make: MakeForm, left = false): Promise<boolean> {
    if (form?.el.typed()) {
      form.el.problem('Save this one or cancel it first.');
      form.el.scrollIntoView({ block: 'nearest' });
      form.el.first.focus({ preventScroll: true });
      return false;
    }
    say('');
    try {
      const made = await make();
      drop();
      form = { el: made, key };
      place();
      mark();
      if (left) return true;
      (its()?.row.el ?? made).scrollIntoView({ block: 'start' });
      made.first.focus({ preventScroll: true });
      return true;
    } catch (err) {
      const at = key ? part(key)?.row : undefined;
      if (at) at.problem(ctx.cleanError(err));
      else say(ctx.cleanError(err), true);
      return false;
    }
  }

  function say(text: string, error = false): void {
    status.hidden = !text;
    status.classList.toggle('error', error);
    status.innerHTML = text ? `${icon(error ? 'circle-alert' : 'circle-check', 14)}<span>${escapeHtml(text)}</span>` : '';
  }

  const page: PartsPage = {
    el,
    top,
    newBtn: btn,
    forms,
    list,
    say,
    folder: (which) => ({ label: 'Open folder', icon: 'folder', run: () => void ctx.call('app.reveal', which).catch((err) => say(ctx.cleanError(err), true)) }),
    follow(reload, ...more) {
      const again = () => {
        // (Settings reads every list as it opens; under an editor the list stays as it is until that is closed)
        if (!el.closest('dialog')?.open) return;
        if (form) late = () => void reload().catch(() => undefined);
        else void reload().catch(() => undefined);
      };
      for (const push of ['parts:changed', 'plugins:changed', ...more] as const) onPush(push, again);
    },
    part,
    open,
    form: () => form,
    draw(next, none, after) {
      parts = next;
      late = null;
      redraw(list, () => {
        const groups = WHOSE.flatMap((g) => {
          const of = parts.filter((p) => p.whose === g.whose);
          return of.length ? [card(g.title, ...of.map((p) => p.row))] : [];
        });
        list.replaceChildren(...(groups.length ? groups : [note(none)]));
        // (an open editor goes back in as it was)
        place();
        after?.();
      });
      mark();
      ctx.refreshSearch();
    },
    toggle(key, make) {
      if (form && its() === part(key) && !form.el.typed()) page.close();
      else void open(key, make);
    },
    close() {
      const at = its()?.opener ?? btn;
      drop();
      mark();
      at.focus();
      late?.();
    },
    saved(key) {
      const elsewhere = away();
      drop();
      mark();
      const p = elsewhere ? undefined : part(key);
      (p?.opener ?? btn).focus();
      p?.row.saved();
      if (elsewhere) say(`${key} is saved in ${projectName(elsewhere)}, which is not the project on screen.`);
      late?.();
    },
  };
  return page;
}
