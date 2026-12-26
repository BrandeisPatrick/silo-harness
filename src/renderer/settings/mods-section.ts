// Settings → Mods and the looks of Settings → Appearance, which share the list of mods. Mods: safe mode, New ⌄ (From a
// template…, Install…) and Reload, then the mods that add something (panels, side-pane tabs, composer strips, workers,
// slash commands), Built-in / Yours / This project, one line each (icon, name, switch); opening one shows its
// description, version, what it asks for, what it adds, its problems and its own settings. The looks (look-tab.ts) are
// Appearance's tabs (Background, Chat bar, Conversation): no switches, a preview of what is in use or of the version
// tried, Use, and every version as a card. While searching, every card and every tab's rows are searched. Follows
// mods:changed live. Deleting every mod of yours is Settings → Developer → Reset.

import type { LookKind, ModInfo, ModLookTarget, ModPermission, ModSettingField } from '../../shared/mods';
import { escapeHtml, h } from '../dom.js';
import { icon, isIconName } from '../icons.js';
import { onPush } from '../rpc.js';
import { deriveModId, parseInteger } from './model.js';
import {
  grantSheet,
  isLookOnly,
  isModTab,
  LOOK_TABS,
  LOOK_WORDS,
  lookSets,
  lookTabOf,
  MOD_GROUPS,
  MOD_TABS,
  modChip,
  modIconFile,
  modTabs,
  permissionWords,
  SEAT_WORDS,
  validModId,
  type ModTab,
  type NewModKind,
} from '../mods/index.js';
import { lookTab, type LookTab } from './look-tab.js';
import { actions, button, card, chip, newMenu, offNote, row, sectionTitle, segmented, selectControl, switchControl, textControl, type Row } from './ui.js';
import { projectName, tilde } from '../home.js';
import type { Ctx, Section } from './ctx.js';

/** The look tabs, which Settings → Appearance shows: its tab strip and panel, and the Section-like hooks for them */
export interface LooksPart {
  el: HTMLElement;
  tab(): ModTab;
  showTab(tab: string, opts?: { preview?: string }): void;
  /** Brings the tab holding `el` on screen; false when `el` is not on a look tab */
  uncover(el: HTMLElement): boolean;
  sync(): void;
  /** Settings → Appearance came on screen or went (the live previews run only while it shows) */
  visible(on: boolean): void;
  closed(): void;
}

const NEW_TITLE: Record<NewModKind, string> = { rail: 'New mod', tab: 'New mod', composer: 'New mod', worker: 'New mod', background: 'New background', 'look:composer': 'New chat bar look', 'look:conversation': 'New conversation look' };
const safeKey = (key: string) => key.replace(/[^a-z0-9-]+/gi, '_');

export function modsSection(ctx: Ctx): { section: Section; looks: LooksPart } {
  const el = h('section', {}, sectionTitle('Mods'));

  let mods: ModInfo[] = [];
  const expanded = new Set<string>();
  let pendingRender = false;
  /** The look tab on screen in Appearance; kept while the app runs, so Settings reopens at it */
  let tab: ModTab = 'backgrounds';
  /** Whether Appearance is the page on screen */
  let looksOnScreen = false;

  // ---------- Toolbar: New ⌄ (From a template…, Install…), Reload ----------

  const status = h('div', { class: 'sp-inline-status', role: 'status', hidden: true });
  const showStatus = (text: string, error = false) => {
    status.hidden = !text;
    status.classList.toggle('error', error);
    status.innerHTML = text ? `${icon(error ? 'circle-alert' : 'circle-check', 14)}<span>${escapeHtml(text)}</span>` : '';
  };

  const { wrap: newWrap, btn: newBtn } = newMenu(
    () => [
      { label: 'From a template…', icon: 'file-plus', run: () => toggleForm(createForm) },
      { label: 'Install…', icon: 'download', run: () => toggleForm(installForm) },
    ],
    'sp-mods-new',
  );
  const reloadBtn = button('Reload', async (b) => {
    b.disabled = true;
    try {
      mods = await ctx.call('mods.reload');
      renderAll();
      showStatus('Mods reloaded.');
    } catch (err) {
      showStatus(`Couldn't reload: ${ctx.cleanError(err)}`, true);
    } finally {
      b.disabled = false;
    }
  }, { icon: 'refresh' });
  const toolbar = h('div', { class: 'sp-toolbar sp-only-browse' }, newWrap, reloadBtn);

  // Install: a folder or a Git URL
  const installInput = textControl({ value: '', placeholder: '~/Downloads/my-mod or https://github.com/you/mod.git', width: 420, mono: true, onCommit: () => {} });
  installInput.input.setAttribute('aria-label', 'Folder or Git URL');
  const installProblem = h('div', { class: 'sp-problem', role: 'alert', hidden: true });
  const doInstall = async (b: HTMLButtonElement) => {
    const source = installInput.input.value.trim();
    if (!source) return formProblem(installProblem, 'Enter a mod folder or a Git URL.');
    b.disabled = true;
    try {
      const made = await ctx.call('mods.install', source);
      formProblem(installProblem, null);
      installInput.set('');
      closeForms();
      expanded.add(made.key);
      mods = await ctx.call('mods.list');
      renderAll();
      if (isLookOnly(made.manifest)) {
        // A look lands on its tab, previewed there
        const t = LOOK_TABS.find((x) => modTabs(made).includes(x.tab));
        if (t) {
          const set = lookSets([made], 1)[0];
          ctx.show('appearance', { tab: t.tab });
          showTab(t.tab, { preview: set?.[t.kind] ?? undefined });
        }
        lookStatus(`Installed ${made.manifest?.name ?? made.id}.`);
      } else showStatus(`Installed ${made.manifest?.name ?? made.id}. Turn it on to use it.`);
    } catch (err) {
      formProblem(installProblem, ctx.cleanError(err));
    } finally {
      b.disabled = false;
    }
  };
  installInput.input.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') void doInstall(installGo);
  });
  const installGo = button('Install', (b) => void doInstall(b), { primary: true });
  const installForm = h(
    'div',
    { class: 'sp-form sp-only-browse', hidden: true, role: 'group', 'aria-label': 'Install a mod' },
    h('div', { class: 'sp-form-title' }, 'Install a mod'),
    h('div', { class: 'sp-form-line' }, installInput, installGo, button('Cancel', () => closeForms())),
    installProblem,
  );

  // New mod: name → id, seat, user or project
  let idEdited = false;
  const nameInput = textControl({ value: '', placeholder: 'Word count', width: 220, onCommit: () => {} });
  nameInput.input.setAttribute('aria-label', 'Name of the new mod');
  const idInput = textControl({ value: '', placeholder: 'word-count', width: 180, mono: true, onCommit: () => {} });
  idInput.input.setAttribute('aria-label', 'Id of the new mod');
  nameInput.input.addEventListener('input', () => {
    if (!idEdited) idInput.input.value = deriveModId(nameInput.input.value);
  });
  idInput.input.addEventListener('input', () => (idEdited = idInput.input.value !== ''));
  // A view in a seat or a look for a region ("look:conversation"); preset to the tab's kind
  let seat: NewModKind = 'rail';
  const seatSel = selectControl<NewModKind>(
    [
      { value: 'rail', label: 'Rail panel' },
      { value: 'tab', label: 'Side pane tab' },
      { value: 'composer', label: 'Composer strip' },
      { value: 'background', label: 'Background' },
      { value: 'look:conversation', label: 'Conversation look' },
      { value: 'look:composer', label: 'Chat bar look' },
    ],
    'rail',
    (v) => (seat = v),
    180,
  );
  seatSel.select.setAttribute('aria-label', 'What it adds');
  let scope: 'user' | 'project' = 'user';
  /** The project on screen when the form was opened: a mod is made there or, once another is, not at all */
  let folder = '';
  const scopeSeg = segmented<'user' | 'project'>(
    [
      { value: 'user', label: 'Yours' },
      { value: 'project', label: 'This project' },
    ],
    'user',
    (v) => (scope = v),
  );
  scopeSeg.setAttribute('aria-label', 'Where the mod lives');
  const createProblem = h('div', { class: 'sp-problem', role: 'alert', hidden: true });
  /** A look tab that opened the form: the mod it writes shows there, previewed (and Finder does not open) */
  let madeHere: ((m: ModInfo) => void) | null = null;
  const createGo = button('Create', async (b) => {
    const name = nameInput.input.value.trim();
    const id = idInput.input.value.trim() || deriveModId(name);
    if (!name) return formProblem(createProblem, 'Give the mod a name.');
    if (!validModId(id)) return formProblem(createProblem, 'Use 2 to 40 lower-case letters, digits or -, starting with a letter.');
    b.disabled = true;
    try {
      const made = await ctx.call('mods.create', seat.startsWith('look:') ? { id, name, look: seat.slice(5) as ModLookTarget, scope, folder } : { id, name, seat: seat as Exclude<NewModKind, `look:${string}`>, scope, folder });
      formProblem(createProblem, null);
      nameInput.set('');
      idInput.set('');
      idEdited = false;
      const here = madeHere;
      closeForms();
      expanded.add(made.key);
      mods = await ctx.call('mods.list');
      const fresh = mods.find((m) => m.key === made.key) ?? made;
      if (here && isLookOnly(fresh.manifest)) {
        renderAll();
        here(fresh);
        lookStatus(`Created ${name} in ${tilde(made.dir)}.`);
        return;
      }
      const madeTab = modTabs(made)[0];
      if (madeTab && madeTab !== 'mods') {
        ctx.show('appearance', { tab: madeTab });
        showTab(madeTab);
      }
      renderAll();
      showStatus(isLookOnly(fresh.manifest) ? `Created ${name} in ${tilde(made.dir)}.` : `Created ${name} in ${tilde(made.dir)}. Turn it on to use it.`);
      void ctx.call('mods.reveal', made.key).catch(() => {});
    } catch (err) {
      formProblem(createProblem, ctx.cleanError(err));
    } finally {
      b.disabled = false;
    }
  }, { primary: true });
  const field = (label: string, control: HTMLElement) => h('label', { class: 'sp-form-field' }, h('span', { class: 'sp-form-label' }, label), control);
  const createTitle = h('div', { class: 'sp-form-title' }, 'New mod');
  const createForm = h(
    'div',
    { class: 'sp-form sp-only-browse', hidden: true, role: 'group', 'aria-label': 'Create a mod' },
    createTitle,
    h('p', { class: 'sp-form-hint' }, 'Writes a starter mod and opens its folder.'),
    h('div', { class: 'sp-form-grid' }, field('Name', nameInput), field('Id', idInput), field('Adds', seatSel), h('div', { class: 'sp-form-field' }, h('span', { class: 'sp-form-label' }, 'Where'), scopeSeg)),
    h('div', { class: 'sp-form-line end' }, button('Cancel', () => closeForms()), createGo),
    createProblem,
  );

  function formProblem(elp: HTMLElement, message: string | null): void {
    elp.hidden = !message;
    elp.innerHTML = message ? `${icon('circle-alert', 14)}<span>${escapeHtml(message)}</span>` : '';
  }
  function closeForms(): void {
    folder = ctx.config().workingDirectory;
    scopeSeg.lastElementChild!.lastElementChild!.textContent = projectName(folder);
    installForm.hidden = true;
    createForm.hidden = true;
    newBtn.classList.remove('active');
    madeHere = null;
    // Back under the Mods tab's toolbar, where they live
    if (toolbar.nextElementSibling !== installForm) toolbar.after(installForm, createForm);
  }
  /** Opens a form under the toolbar (one at a time); picking the open one again closes it */
  function toggleForm(form: HTMLElement): void {
    const show = Boolean(form.hidden) || form.parentElement !== modsPanel;
    closeForms();
    if (show && form === createForm) {
      seat = MOD_TABS.find((t) => t.id === 'mods')!.newKind;
      seatSel.set(seat);
      createTitle.textContent = NEW_TITLE[seat];
    }
    form.hidden = !show;
    newBtn.classList.toggle('active', show);
    if (show) form.querySelector<HTMLElement>('input')?.focus();
  }
  /** The New form in a look tab, preset to its kind; what it writes is handed to `made` */
  function openCreateIn(kind: NewModKind, slot: HTMLElement, made: (m: ModInfo) => void): void {
    closeForms();
    slot.append(createForm);
    seat = kind;
    seatSel.set(kind);
    createTitle.textContent = NEW_TITLE[kind];
    madeHere = made;
    createForm.hidden = false;
    createForm.querySelector<HTMLElement>('input')?.focus();
  }
  function openInstallIn(slot: HTMLElement): void {
    closeForms();
    slot.append(installForm);
    installForm.hidden = false;
    installForm.querySelector<HTMLElement>('input')?.focus();
  }

  // ---------- Safe mode ----------

  const safeInput = switchControl(false, async (on) => {
    try {
      mods = await ctx.call('mods.setSafeMode', on);
      safe.saved();
      safe.problem(null);
      renderAll();
    } catch (err) {
      safeInput.checked = !on;
      safe.problem(`Couldn't change safe mode: ${ctx.cleanError(err)}`);
    }
  });
  const safe = row({ id: 'mods-safe', title: 'Safe mode', desc: 'Turns off mods that aren’t built in.', keywords: 'disable all off trouble turn off every mod that is not built in' }, safeInput);
  safe.el.classList.add('clickable');

  const off = offNote();
  const listEl = h('div', { class: 'sp-mod-list' });

  // ---------- The tab strip ----------

  const LOOK_IDS = MOD_TABS.filter((t) => t.id !== 'mods');
  const tabsEl = h('div', { class: 'sp-tabs sp-only-browse', role: 'tablist', 'aria-label': 'Looks' });
  const tabBtns = new Map<ModTab, HTMLButtonElement>();
  for (const t of LOOK_IDS) {
    const b = h('button', { type: 'button', class: 'sp-nav-item sp-tab', id: `sp-modtab-${t.id}`, role: 'tab', 'aria-controls': 'sp-modpanel', 'data-tab': t.id }, h('span', {}, t.title));
    b.addEventListener('click', () => showTab(t.id));
    tabBtns.set(t.id, b);
    tabsEl.append(b);
  }
  tabsEl.addEventListener('keydown', (e) => {
    const ids = LOOK_IDS.map((t) => t.id);
    const i = ids.indexOf((document.activeElement as HTMLElement | null)?.dataset.tab as ModTab);
    if (i < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % ids.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + ids.length) % ids.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = ids.length - 1;
    if (next < 0) return;
    e.preventDefault();
    showTab(ids[next]);
    tabBtns.get(ids[next])!.focus();
  });

  // ---------- Each look tab ----------

  /** The picture of yours last chosen, kept while the app runs (Default forgets it in the layout) */
  let lastImage: string | null = null;
  const dim = h('input', { type: 'range', min: '0', max: '100', step: '5', class: 'sp-range' });
  const dimValue = h('span', { class: 'sp-range-value' });
  // The preview follows the slider as it moves; the window, once it is let go (change)
  dim.addEventListener('input', () => {
    dimValue.textContent = `${dim.value}%`;
    lookTabs.get('backgrounds')?.dim(Number(dim.value) / 100);
  });
  dim.addEventListener('change', async () => {
    try {
      await ctx.call('mods.setLayout', { backgroundDim: Number(dim.value) / 100 });
      dimRow.saved();
      dimRow.problem(null);
    } catch (err) {
      dimRow.problem(`Couldn't save: ${ctx.cleanError(err)}`);
    }
  });
  const dimRow = row({ id: 'background-dim', title: 'Dim', desc: 'How strongly the app’s surfaces cover the background.', keywords: 'opacity translucent background' }, h('span', { class: 'sp-control-group' }, dim, dimValue));

  const lookStatusEl = h('div', { class: 'sp-inline-status sp-look-status', role: 'status', hidden: true });
  const lookStatus = (text: string, error = false) => {
    lookStatusEl.hidden = !text;
    lookStatusEl.classList.toggle('error', error);
    lookStatusEl.innerHTML = text ? `${icon(error ? 'circle-alert' : 'circle-check', 14)}<span>${escapeHtml(text)}</span>` : '';
  };

  /** Each look's preview CSS, by kind, ref and the mod's rev (an edit compiles it again) */
  const cssCache = new Map<string, Promise<string>>();
  const previewCss = (kind: ModLookTarget, ref: string, rev: string): Promise<string> => {
    const k = `${kind}|${ref}|${rev}`;
    let p = cssCache.get(k);
    if (!p) {
      p = ctx.call('mods.previewCss', { kind, ref }).then((r) => r?.css ?? '');
      p.catch(() => cssCache.delete(k));
      if (cssCache.size > 200) cssCache.clear();
      cssCache.set(k, p);
    }
    return p;
  };

  const lookTabs = new Map<ModTab, LookTab>();
  for (const info of LOOK_TABS) {
    lookTabs.set(
      info.tab,
      lookTab({
        ctx,
        info,
        previews: () => ctx.modPreviews?.() ?? null,
        mods: () => mods,
        adoptMods: (list) => {
          mods = list;
          renderAll();
        },
        picture: () => lastImage,
        settingRow: (m, f, prefix, pill) => settingRow(m, f, prefix, pill),
        dimRow: info.kind === 'background' ? dimRow : undefined,
        openCreate: (kind, slot, made) => openCreateIn(kind, slot, made),
        openInstall: (slot) => openInstallIn(slot),
        chooseImage: () => chooseImage(),
        css: (kind, ref, rev) => previewCss(kind, ref, rev),
        reveal: (m) => void ctx.call('mods.reveal', m.key).catch((err) => lookStatus(`Couldn't show the folder: ${ctx.cleanError(err)}`, true)),
        customise: (m) => customise(m, lookStatus),
        remove: async (m) => {
          await removeMod(m, lookStatus);
        },
      }),
    );
  }

  const heads: Partial<Record<ModTab, HTMLElement>> = {
    backgrounds: lookTabs.get('backgrounds')!.el,
    'chat-bar': lookTabs.get('chat-bar')!.el,
    conversation: lookTabs.get('conversation')!.el,
  };
  for (const [id, head] of Object.entries(heads)) {
    head.classList.add('sp-tab-head');
    head.dataset.subtab = id;
  }
  // One status line, moved under the grid's head of the look tab on screen
  const placeLookStatus = () => {
    const lt = lookTabs.get(tab);
    if (lt) lt.el.querySelector('.sp-look-grid-head')!.after(lookStatusEl);
  };

  let dialogOpen = false;
  // Appearance's tab strip and panel; the Mods page: safe mode, the toolbar, its forms and the list
  const panel = h('div', { id: 'sp-modpanel', role: 'tabpanel' }, ...Object.values(heads));
  const looksEl = h('div', { class: 'sp-looks' }, tabsEl, panel);
  const modsPanel = h('div', { class: 'sp-mods' }, off, card(null, safe), toolbar, installForm, createForm, status, listEl);
  el.append(modsPanel);

  function showTab(next: ModTab, opts?: { preview?: string }): void {
    if (!isModTab(next) || next === 'mods') return;
    if (next !== tab) {
      closeForms();
      lookStatus('');
    }
    tab = next;
    for (const [id, b] of tabBtns) {
      const on = id === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', `sp-modtab-${tab}`);
    for (const [id, head] of Object.entries(heads)) head!.classList.toggle('current', id === tab);
    placeLookStatus();
    for (const [t, lt] of lookTabs) lt.shown(dialogOpen && looksOnScreen && t === tab);
    if (opts?.preview !== undefined) {
      const lt = lookTabs.get(tab);
      const ref = opts.preview;
      lt?.preview(ref);
      // A mod that arrived a moment ago (its card in the chat links here) may not be in the list yet: read it again
      if (ref && lt && !lt.state().versions.includes(ref)) {
        void ctx
          .call('mods.list')
          .then((list) => {
            mods = list;
            renderAll();
            lt.preview(ref);
          })
          .catch(() => {});
      }
    }
  }

  // ---------- The list ----------

  function render(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && listEl.contains(active) && (active.matches('input:not([type=checkbox]), textarea'))) {
      pendingRender = true;
      return;
    }
    pendingRender = false;
    listEl.innerHTML = '';
    for (const g of MOD_GROUPS) {
      // A mod that is only looks has no row here: its looks are on Appearance's tabs. An empty group shows nothing.
      const items = mods.filter((m) => m.scope === g.scope && !isLookOnly(m.manifest));
      if (!items.length) continue;
      listEl.append(card(g.title, ...items.map((m) => modRow(m))));
    }
    ctx.refreshSearch();
    if (active instanceof HTMLElement && active.dataset.focusKey) listEl.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(active.dataset.focusKey)}"]`)?.focus();
  }
  listEl.addEventListener('focusout', () => {
    if (pendingRender) setTimeout(() => pendingRender && render(), 0);
  });

  function renderAll(): void {
    renderLooks();
    render();
  }

  // ---------- The look tabs ----------

  function renderLooks(): void {
    const l = ctx.config().mods?.layout ?? null;
    if (!l) return;
    if (l.backgroundImage) lastImage = l.backgroundImage;
    dim.value = String(Math.round((l.backgroundDim ?? 0.82) * 100));
    dimValue.textContent = `${dim.value}%`;
    for (const lt of lookTabs.values()) lt.render();
  }

  async function chooseImage(): Promise<void> {
    try {
      const before = ctx.config().mods?.layout?.backgroundImage ?? null;
      const l = await ctx.call('mods.chooseBackgroundImage');
      if (l.backgroundImage && l.backgroundImage !== before) {
        lastImage = l.backgroundImage;
        lookStatus('Your picture is behind the window now.');
      }
      renderLooks();
    } catch (err) {
      lookStatus(ctx.cleanError(err), true);
    }
  }

  async function customise(m: ModInfo, say: (text: string, error?: boolean) => void): Promise<void> {
    try {
      mods = await ctx.call('mods.customise', m.key);
      const copy = mods.find((x) => x.id === m.id && x.scope === 'user');
      if (copy) expanded.add(copy.key);
      renderAll();
      say(`Your copy of ${m.manifest?.name ?? m.id} replaces the built-in one.`);
    } catch (err) {
      say(`Couldn't customise: ${ctx.cleanError(err)}`, true);
    }
  }

  async function removeMod(m: ModInfo, say: (text: string, error?: boolean) => void): Promise<boolean> {
    const ok = await ctx.confirm({ title: `Remove ${m.manifest?.name ?? m.id}?`, description: `Its folder moves to the Trash${m.overrides ? ' and the built-in one comes back' : ''}${m.inUse?.length ? '; its looks go back to Default' : ''}.`, confirmLabel: 'Move to Trash', danger: true });
    if (!ok) return false;
    try {
      mods = await ctx.call('mods.remove', m.key);
      expanded.delete(m.key);
      renderAll();
      return true;
    } catch (err) {
      say(`Couldn't remove: ${ctx.cleanError(err)}`, true);
      return false;
    }
  }

  function modIcon(m: ModInfo): string {
    const name = m.manifest?.icon ?? '';
    if (isIconName(name)) return icon(name);
    const file = modIconFile(name);
    if (file) return `<img src="${escapeHtml(`${m.origin}/${file}`)}" alt="" width="16" height="16">`;
    return icon('puzzle');
  }

  /** One line: the mod's icon, its name (and a chip when something is wrong) and its switch; opening it shows the rest. */
  function modRow(m: ModInfo): HTMLElement {
    const name = m.manifest?.name ?? m.id;
    const open = expanded.has(m.key);
    const tabs = modTabs(m);
    const description = m.manifest?.description ?? (m.problems[0]?.message || '');
    // The description is not on the line, but the search still finds the mod by it
    const r = row({ id: `mod-${safeKey(m.key)}`, title: name, keywords: `${m.id} mod ${m.manifest?.author ?? ''} ${description} ${tabs.map((t) => MOD_TABS.find((x) => x.id === t)!.title).join(' ')}` });
    r.el.classList.add('sp-mod');
    r.el.dataset.tabs = 'mods';
    r.el.classList.toggle('open', open);
    const titleEl = r.el.querySelector('.sp-row-title')!;
    if (m.overrides) titleEl.append(h('span', { class: 'sp-pill' }, 'Customised'));
    const c = modChip(m);
    // Off is what the switch says; a problem or a pause is worth a word
    if (c && c.label !== 'Off') titleEl.append(chip(c.label, c.tone));

    // The icon opens the row (as a click on the name does)
    const expand = h('button', { type: 'button', class: 'sp-mod-expand sp-mod-icon', 'aria-expanded': String(open), 'aria-label': `Details of ${name}`, 'data-focus-key': `${m.key}|expand`, html: modIcon(m) });
    const text = r.el.querySelector<HTMLElement>('.sp-row-text')!;
    text.before(expand);

    const sw = switchControl(m.state === 'on', (on) => void setEnabled(m, on, sw));
    sw.setAttribute('aria-label', `${name}: ${m.state === 'on' ? 'on' : 'off'}`);
    sw.dataset.focusKey = `${m.key}|switch`;
    const why = m.scope !== 'bundled' ? ctx.managed()?.features.mods : undefined;
    sw.disabled = m.state === 'invalid' || Boolean(why);
    if (why) sw.title = why;
    r.control.append(sw);

    const detail = h('div', { class: 'sp-mod-detail', hidden: !open });
    if (open) fillDetail(detail, m, r);
    const toggle = () => {
      const now = !expanded.has(m.key);
      if (now) expanded.add(m.key);
      else expanded.delete(m.key);
      r.el.classList.toggle('open', now);
      expand.setAttribute('aria-expanded', String(now));
      detail.hidden = !now;
      if (now && !detail.childElementCount) fillDetail(detail, m, r);
    };
    expand.addEventListener('click', toggle);
    // A click on the row's text opens it too (not on the switch).
    text.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button, a, input')) return;
      toggle();
    });
    r.el.append(detail);
    return r.el;
  }

  async function setEnabled(m: ModInfo, on: boolean, sw: HTMLInputElement): Promise<void> {
    const r = { problem: (msg: string | null) => setRowProblem(sw, msg) };
    if (on && (m.scope !== 'bundled' || m.state === 'paused')) {
      const sheet = grantSheet(m);
      const ok = await ctx.confirm({
        title: sheet.title,
        icon: 'puzzle',
        quote: { label: sheet.lines.length ? 'It will be able to' : 'It asks for nothing', text: sheet.lines.length ? sheet.lines.map((l) => `•  ${l}`).join('\n') : 'It only shows its own views.' },
        description: sheet.warnings.join(' '),
        confirmLabel: m.state === 'paused' ? 'Allow and resume' : 'Turn on',
      });
      if (!ok) {
        sw.checked = false;
        return;
      }
    }
    try {
      mods = await ctx.call('mods.setEnabled', m.key, on);
      r.problem(null);
      renderAll();
    } catch (err) {
      sw.checked = !on;
      r.problem(`Couldn't turn it ${on ? 'on' : 'off'}: ${ctx.cleanError(err)}`);
    }
  }

  function setRowProblem(inside: HTMLElement, message: string | null): void {
    const p = inside.closest('.sp-row')?.querySelector<HTMLElement>('.sp-problem');
    if (!p) return;
    p.hidden = !message;
    p.innerHTML = message ? `${icon('circle-alert', 14)}<span>${escapeHtml(message)}</span>` : '';
  }

  function fillDetail(d: HTMLElement, m: ModInfo, r: Row): void {
    d.innerHTML = '';
    const block = (title: string, ...children: (Node | string)[]) => h('div', { class: 'sp-detail-block' }, h('div', { class: 'sp-detail-title' }, title), ...children);

    // What it is: its description and its version
    const about = [m.manifest?.description, m.manifest?.version && `Version ${m.manifest.version}`].filter(Boolean).join(' · ');
    if (about) d.append(h('p', { class: 'sp-detail-muted sp-mod-about' }, about));

    // Where it lives
    d.append(
      block(
        'Where it lives',
        h(
          'div',
          { class: 'sp-detail-line' },
          h('code', { class: 'sp-path', title: m.dir }, tilde(m.dir)),
          button('Reveal', () => void ctx.call('mods.reveal', m.key).catch((err) => r.problem(ctx.cleanError(err))), { icon: 'folder' }),
        ),
      ),
    );

    // What it adds
    const adds: string[] = [];
    for (const v of m.manifest?.contributes?.views ?? []) adds.push(`${v.title}: ${SEAT_WORDS[v.seat] ?? v.seat}`);
    for (const l of m.manifest?.contributes?.looks ?? []) adds.push(`${l.title}: ${LOOK_WORDS[l.target] ?? l.target}`);
    for (const c of m.manifest?.contributes?.commands ?? []) adds.push(`/${c.name}: ${c.description}`);
    const hooks = m.manifest?.contributes?.hooks ?? [];
    if (hooks.length) adds.push(`Hooks: ${hooks.map((x) => x.event).join(', ')}`);
    for (const t of m.manifest?.contributes?.tools ?? []) adds.push(`${t.name}, a tool for the agent: ${t.description}`);
    d.append(block('What it adds', adds.length ? h('ul', { class: 'sp-detail-list' }, ...adds.map((a) => h('li', {}, a))) : h('p', { class: 'sp-detail-muted' }, 'Nothing yet.')));

    // Permissions
    const asked = [...new Set<ModPermission>([...(m.manifest?.permissions ?? []), ...m.granted, ...m.wants])];
    const permList = h('ul', { class: 'sp-perm-list' });
    for (const p of asked) {
      const wanted = m.wants.includes(p);
      const granted = m.granted.includes(p) || (m.scope === 'bundled' && m.state === 'on' && !wanted);
      const li = h('li', { class: wanted ? 'wanted' : granted ? 'granted' : '' });
      li.innerHTML = `${icon(granted ? 'check' : wanted ? 'circle-alert' : 'circle', 14)}<span>${escapeHtml(permissionWords(p))}</span>${wanted ? '<span class="sp-chip warn">Not granted yet</span>' : ''}`;
      permList.append(li);
    }
    if (m.wantsStyles) permList.append(h('li', { class: '', html: `${icon('circle', 14)}<span>Restyle the app with its looks</span><span class="sp-chip">Asked at first use</span>` }));
    d.append(block('Permissions', asked.length || m.wantsStyles ? permList : h('p', { class: 'sp-detail-muted' }, 'None.')));

    // Problems
    if (m.problems.length) {
      const probs = [...m.problems].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
      d.append(
        block(
          'Problems',
          h(
            'ul',
            { class: 'sp-problem-list' },
            ...probs.map((p) => h('li', {}, h('span', { class: 'sp-problem-kind' }, p.kind === 'runtime' ? `Page${p.view ? ` ${p.view}` : ''}` : p.kind === 'file' ? 'Missing file' : p.warning ? 'mod.json (warning)' : 'mod.json'), h('pre', {}, p.message))),
          ),
        ),
      );
    }

    // Its settings
    const fields = m.manifest?.contributes?.settings ?? [];
    if (fields.length) {
      const form = h('div', { class: 'sp-mod-settings' });
      for (const f of fields) form.append(settingRow(m, f));
      d.append(block('Settings', form));
    }

    // Actions
    const meta = [m.manifest?.author && `By ${m.manifest.author}`, m.manifest?.license].filter(Boolean).join(' · ');
    const acts = actions(
      meta ? h('span', { class: 'sp-detail-muted' }, meta) : null,
      h('span', { class: 'spacer' }),
      m.scope === 'bundled'
        ? button('Customise', async (b) => {
            b.disabled = true;
            await customise(m, (text, error) => (error ? r.problem(text) : showStatus(text)));
            b.disabled = false;
          }, { icon: 'copy' })
        : null,
      m.scope === 'user'
        ? button('Remove', async (b) => {
            b.disabled = true;
            await removeMod(m, (text) => r.problem(text));
            b.disabled = false;
          }, { icon: 'trash', danger: true })
        : null,
    );
    d.append(acts);
  }

  /** One of a mod's own settings; `prefix` keeps the ids apart where the same setting shows twice (a card and a picker). */
  function settingRow(m: ModInfo, f: ModSettingField, prefix = '', pill?: string): HTMLElement {
    const value = m.settings[f.key] ?? (f as { default?: unknown }).default;
    const id = `${prefix ? `${prefix}-` : ''}modset-${safeKey(m.key)}-${f.key}`;
    const setValue = async (r: Row, v: unknown): Promise<boolean> => {
      try {
        mods = await ctx.call('mods.setSetting', m.key, f.key, v);
        const next = mods.find((x) => x.key === m.key);
        if (next) m.settings = next.settings;
        r.problem(null);
        r.saved();
        return true;
      } catch (err) {
        r.problem(ctx.cleanError(err));
        return false;
      }
    };
    let r: Row;
    if (f.type === 'boolean') {
      const sw = switchControl(Boolean(value), (on) => void setValue(r, on).then((ok) => !ok && (sw.checked = !on)));
      r = row({ id, title: f.title, desc: f.description, pill }, sw);
      r.el.classList.add('clickable');
    } else if (f.type === 'select') {
      const sel = selectControl(f.options.map((o) => ({ value: o, label: o })), String(value ?? f.options[0] ?? ''), (v) => void setValue(r, v), 180);
      r = row({ id, title: f.title, desc: f.description, pill }, sel);
    } else {
      const ctl = textControl({
        value: value === undefined || value === null ? '' : String(value),
        placeholder: f.type === 'string' ? f.placeholder : undefined,
        type: f.type === 'number' ? 'number' : 'text',
        width: f.type === 'number' ? 120 : 220,
        onCommit: async (text) => {
          let v: unknown = text;
          if (f.type === 'number') {
            const n = Number(String(text).trim());
            if (!String(text).trim() || !Number.isFinite(n)) return r.problem('Enter a number.');
            if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) return r.problem(`Must be${f.min !== undefined ? ` from ${f.min}` : ''}${f.max !== undefined ? ` to ${f.max}` : ''}.`);
            if (f.step === 1 || (f.step === undefined && Number.isInteger(f.min ?? 0) && Number.isInteger(f.max ?? 0) && /^-?\d+$/.test(String(text).trim()))) {
              const p = parseInteger(text, f.min ?? -1e12, f.max ?? 1e12);
              if (!p.ok) return r.problem(p.error);
              v = p.value;
            } else v = n;
          }
          if (await setValue(r, v)) ctl.set(String(v));
        },
      });
      r = row({ id, title: f.title, desc: f.description, pill }, ctl);
    }
    r.el.classList.add('sp-sub-row');
    return r.el;
  }

  onPush('mods:changed', (list) => {
    if (!Array.isArray(list)) return;
    mods = list;
    renderAll();
  });

  showTab(tab);

  // For the live checks: what each look tab shows, and trying a version there
  const dbgHost = (window as unknown as { __oc_debug?: Record<string, unknown> }).__oc_debug;
  if (dbgHost) {
    dbgHost.looks = {
      state: (t: ModTab) => lookTabs.get(t)?.state() ?? null,
      preview: (t: ModTab, ref: string | null | undefined) => lookTabs.get(t)?.preview(ref),
      kindOf: (t: ModTab): LookKind | null => lookTabOf(t)?.kind ?? null,
    };
  }

  const section: Section = {
    id: 'mods',
    el,
    sync(cfg) {
      safeInput.checked = Boolean(cfg.mods?.safeMode);
      const why = ctx.managed()?.features.mods;
      // (its switches are drawn with it)
      if (off.hidden === Boolean(why)) renderAll();
      off.show(why);
      ctx.refuse(safe, why);
      renderLooks();
    },
    async load() {
      dialogOpen = true;
      try {
        mods = await ctx.call('mods.list');
      } catch (err) {
        if (ctx.isUnknown(err)) return 'absent';
        showStatus(`Couldn't load the mods: ${ctx.cleanError(err)}`, true);
        return 'ok';
      }
      renderAll();
      for (const [t, lt] of lookTabs) lt.shown(looksOnScreen && t === tab);
      return 'ok';
    },
    closed() {
      dialogOpen = false;
      closeForms();
      showStatus('');
      lookStatus('');
      for (const lt of lookTabs.values()) lt.closed();
    },
  };

  const looks: LooksPart = {
    el: looksEl,
    tab: () => tab,
    showTab: (t, opts) => {
      if (isModTab(t)) showTab(t, opts);
    },
    uncover(target) {
      const head = target.closest<HTMLElement>('[data-subtab]');
      if (!head || !isModTab(head.dataset.subtab)) return false;
      showTab(head.dataset.subtab);
      return true;
    },
    sync: () => renderLooks(),
    visible(on) {
      looksOnScreen = on;
      for (const [t, lt] of lookTabs) lt.shown(dialogOpen && on && t === tab);
    },
    closed() {},
  };

  return { section, looks };
}
