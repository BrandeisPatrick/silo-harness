// Settings → Plugins (docs/plugins.md): install from a Git link after seeing what is in it, and the installed ones, each
// with a switch and what it brings, or what it still needs of you. One opens to its parts, its settings, a look for a newer
// version, and Remove.

import type { PluginCatalog, PluginEdit, PluginFacts, PluginInfo, PluginPart, PluginPartKind, PluginReview } from '../../shared/plugins';
import { dirname, h } from '../dom.js';
import { tilde } from '../home.js';
import { onPush } from '../rpc.js';
import type { Ctx, Section } from './ctx.js';
import { formField, formPanel } from './form.js';
import { pluginRowId, waitsFor } from './model.js';
import { aside, folds, type PartForm, partsPage, type Part } from './parts-page.js';
import { settingRows } from './plugin-fields.js';
import { changesBlock, mineBlock, movedBlock, setsBlocks, setsCount, toldBlock } from './plugin-sets.js';
import { actions, busy, button, chip, disclosure, iconButton, labelControls, lockButton, newChip, note, offNote, row, switchControl, textControl, type Row } from './ui.js';

/** What runs comes first: that is what the user agrees to */
const KINDS: { kind: PluginPartKind; one: string; many: string }[] = [
  { kind: 'hook', one: 'hook', many: 'hooks' },
  { kind: 'server', one: 'MCP server', many: 'MCP servers' },
  { kind: 'skill', one: 'skill', many: 'skills' },
  { kind: 'command', one: 'command', many: 'commands' },
  { kind: 'agent', one: 'agent', many: 'agents' },
  { kind: 'flow', one: 'flow', many: 'flows' },
  { kind: 'case', one: 'case', many: 'cases' },
  { kind: 'mod', one: 'mod', many: 'mods' },
];
/** A marketplace this long has a search field */
const SEARCH_FROM = 9;
const MAX_SHOWN = 60;

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const count = (parts: PluginPart[], kind: PluginPartKind): number => parts.filter((p) => p.kind === kind).length;

/** "2 hooks, 1 MCP server, 3 skills" */
export function partsLine(parts: PluginPart[]): string {
  return KINDS.flatMap((k) => (count(parts, k.kind) ? [`${count(parts, k.kind)} ${count(parts, k.kind) === 1 ? k.one : k.many}`] : [])).join(', ');
}

/** All that a plugin brings */
const brings = (p: PluginFacts): string => [partsLine(p.parts), setsCount(p), p.instructions ? 'instructions' : ''].filter(Boolean).join(', ');
/** … or what else it is for */
const holds = (p: PluginFacts): string => brings(p) || (p.needs.length ? `Brings together ${p.needs.map((n) => n.name).join(', ')}` : 'Nothing this app uses');

/** "github.com/acme/tools · 1.2.0 · 3f2a1bc · signed by Acme", by the name its marketplace gives the key. `unsigned`: what to say of one that nobody signed */
export function originLine(p: Pick<PluginFacts, 'source' | 'version' | 'commit' | 'signed'>, unsigned = ''): string {
  const signed = !p.signed ? unsigned : p.signed.by ? `signed by ${p.signed.by}` : 'signed, with a key that nobody here names';
  return [p.source, p.version, p.commit, signed].filter(Boolean).join(' · ');
}

/** Each part under its kind, the ones that run with exactly what they run */
function partsList(p: PluginFacts): HTMLElement[] {
  return KINDS.flatMap(({ kind, one, many }) => {
    const its = p.parts.filter((x) => x.kind === kind);
    if (!its.length) return [];
    const runs = kind === 'hook' || kind === 'server';
    return [
      h(
        'div',
        { class: 'sp-plug-block' },
        h('div', { class: 'sp-detail-title' }, cap(its.length === 1 ? one : many), kind === 'mod' ? h('span', { class: 'sp-plug-aside' }, `off until you turn ${its.length === 1 ? 'it' : 'them'} on in Mods`) : null),
        h(
          'ul',
          { class: 'sp-plug-parts' },
          ...its.map((x) =>
            h(
              'li',
              { class: runs ? 'runs' : '' },
              h('span', { class: 'sp-plug-name' }, x.name, newChip(x)),
              x.detail ? h(runs ? 'code' : 'span', { class: 'sp-plug-what' }, x.detail) : null,
              ...(x.with ?? []).map((w) => h('code', { class: 'sp-plug-what more' }, w)),
              x.reads?.length ? h('span', { class: 'sp-plug-reads' }, `Reads ${x.reads.join(', ')}`) : null,
              x.says ? h('span', { class: 'sp-plug-reads' }, x.says) : null,
            ),
          ),
        ),
      ),
    ];
  });
}

/** The user's answers to a review: the settings they say yes to, and the files of theirs that give way to the new version's */
interface Answers {
  agree: Record<string, string[]>;
  take: Record<string, string[]>;
}
const put = (map: Record<string, string[]>, name: string, x: string, on: boolean): void => {
  const rest = (map[name] ?? []).filter((y) => y !== x);
  map[name] = on ? [...rest, x] : rest;
};
/** What a review asks about one plugin: its values, its files that are yours, and what it tells every session */
const askedOf = (p: PluginFacts, a: Answers): { mine: HTMLElement[]; sets: HTMLElement[] } => ({
  mine: mineBlock(p.mine ?? [], (file, take) => put(a.take, p.name, file, take)),
  sets: setsBlocks(p, (key, yes) => put(a.agree, p.name, key, yes)),
});

/** A plugin that comes along, as the one that needs it is laid out */
function broughtBlock(p: PluginFacts, answers: Answers): HTMLElement {
  const asked = askedOf(p, answers);
  return h(
    'div',
    { class: 'sp-plug-brought' },
    h('div', { class: 'sp-plug-head' }, h('div', { class: 'sp-detail-title' }, `${p.title}, which it needs`), h('div', { class: 'sp-plug-origin' }, originLine(p, 'not signed'))),
    p.description ? h('div', { class: 'sp-plug-about' }, p.description) : null,
    ...inWayNote(p),
    ...asked.mine,
    p.edited ? h('div', { class: 'sp-plug-about' }, p.edited) : null,
    ...partsList(p),
    ...asked.sets,
    ...toldBlock(p),
    ...remarks(p),
  );
}

/** A folder of its name that is there without a record */
const inWayNote = (p: PluginFacts): HTMLElement[] => (p.inWay ? [h('div', { class: 'sp-plug-about' }, `${p.inWay} It goes to the Trash when you install this.`)] : []);

/** What is left out, and what is wrong */
function remarks(p: PluginFacts): HTMLElement[] {
  return [
    p.notes.length ? note(`Not used here: ${p.notes.join('; ')}.`) : null,
    p.problems.length ? h('div', { class: 'sp-problem sp-plug-problems' }, h('span', {}, p.problems.join('\n'))) : null,
  ].filter((x): x is HTMLElement => !!x);
}

/** The foot of a review, which stays in view: how many yeses are open (a click goes to the next one), and what to do */
function reviewFoot(card: () => HTMLElement, bad: HTMLElement, ...buttons: HTMLElement[]): { el: HTMLElement; count(): void } {
  const ticks = () => [...card().querySelectorAll<HTMLInputElement>('.sp-plug-sets .trust-tick input')].filter((t) => !t.disabled);
  const waits = button('', () => {
    const next = ticks().find((t) => !t.checked);
    next?.closest('li')?.scrollIntoView({ block: 'center' });
    next?.focus({ preventScroll: true });
  });
  waits.classList.add('sp-plug-waits');
  const all = h('span', { class: 'sp-detail-muted' });
  const el = h('div', { class: 'sp-plug-foot' }, bad, h('div', { class: 'sp-form-line end' }, h('span', { class: 'sp-plug-open', role: 'status' }, waits, all), ...buttons));
  return {
    el,
    count() {
      const every = ticks();
      const open = every.filter((t) => !t.checked).length;
      waits.hidden = !open;
      waits.textContent = `${open} of ${every.length} ${every.length === 1 ? 'setting waits' : 'settings wait'} for your yes`;
      all.textContent = open || !every.length ? '' : every.length === 1 ? 'Its setting has your yes' : `All ${every.length} settings have your yes`;
    },
  };
}

export function pluginsSection(ctx: Ctx): Section {
  const page = partsPage(ctx, {
    id: 'plugins',
    title: 'Plugins',
    about: 'Skills, agents, flows, hooks, servers, mods and settings in one package. Those made for Claude Code work too.',
    keywords: 'plugin plugins marketplace git link package extension look inside',
    menu: () => [{ label: 'Import…', icon: 'download', run: () => void page.open('', linkForm) }, page.folder('plugins')],
  });
  const reviewEl = h('div', { class: 'sp-plug-review-slot' });
  /** What the organisation requires and could not be had */
  const lacksEl = h('div', {});
  const off = offNote();
  /** The record of them cannot be read, or could not */
  const recordEl = h('div', {});
  page.top.el.after(off, lacksEl);
  page.list.before(reviewEl, recordEl);
  /** Turned off by the organisation: nothing can be added, and what is there says it is not used */
  function showOff(): void {
    const why = ctx.managed()?.features.plugins;
    off.show(why);
    page.newBtn.disabled = Boolean(why);
    lacksEl.replaceChildren(...(why ? [] : (ctx.managed()?.lacks ?? []).map((text) => note(text))));
  }

  // ---------- The link ----------

  function linkForm(): PartForm {
    const input = textControl({ value: '', placeholder: 'https://github.com/owner/repo', width: 420, mono: true, id: 'plugin-link', onCommit: () => {} });
    const box = formPanel(
      {
        label: 'Add a plugin',
        id: 'plugin-form',
        save: 'Look inside',
        async onSave() {
          const source = input.input.value.trim();
          if (!source) throw new Error('Enter a Git link, owner/repo, or a folder.');
          await busy(box.querySelector<HTMLButtonElement>('.btn.primary'), () => fetchLink(source));
        },
        onCancel: () => page.close(),
        confirm: ctx.confirm,
      },
      h('div', { class: 'sp-form-title' }, 'Add a plugin'),
      formField('From', input, 'A Git link, owner/repo, or a folder on this Mac. Nothing is installed before you have seen what is in it.'),
    ) as PartForm;
    box.classList.add('sp-only-browse');
    box.first = input.input;
    return box;
  }

  /** The one thing being looked at; a newer look drops it */
  let token = '';
  let turn = 0;
  function drop(): void {
    turn++;
    if (token) void ctx.call('plugins.cancel', token).catch(() => undefined);
    token = '';
    reviewEl.replaceChildren();
  }
  function show(...what: HTMLElement[]): void {
    reviewEl.replaceChildren(...what);
    ctx.refreshSearch();
  }

  async function fetchLink(source: string): Promise<void> {
    undone();
    drop();
    const mine = turn;
    const got = await ctx.call('plugins.fetch', source).catch((err) => {
      if (mine === turn) throw err;
    });
    if (!got) return;
    const t = 'review' in got ? got.review.token : got.catalog.token;
    if (mine !== turn) return void ctx.call('plugins.cancel', t);
    token = t;
    page.close();
    if ('review' in got) return show(reviewCard(got.review));
    show(catalogCard(got.catalog));
    reviewEl.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
  }

  /** What was looked at goes, and the focus with it to where it came from */
  function cancel(): void {
    drop();
    page.newBtn.focus();
  }

  // ---------- One plugin, before it is installed ----------

  /** What becomes of the one that is installed */
  function takesPlace(r: PluginReview, was: NonNullable<PluginReview['replaces']>): string {
    if (r.moves) return `This version is installed, from ${was.source}. Its updates would come from ${r.source} from now on. What you filled in and agreed to stays.`;
    if (was.other) return `A plugin ${r.name} from ${was.source} is installed. This one takes its place. It is from somewhere else, so it does not get what you filled in and agreed to there.`;
    return `Takes the place of ${[was.version, was.commit].filter(Boolean).join(' · ') || 'the installed one'}. New and changed parts are marked, and the text of what changed is below.`;
  }

  function reviewCard(r: PluginReview, back?: () => void): HTMLElement {
    const runs = [r, ...r.brings].some((x) => x.parts.some((p) => p.kind === 'hook' || p.kind === 'server'));
    const values: Record<string, unknown> = {};
    const answers: Answers = { agree: {}, take: {} };
    const asked = askedOf(r, answers);
    const bad = h('div', { class: 'sp-problem', role: 'alert', hidden: true });
    const go = button(
      r.moves ? 'Change the source' : r.replaces ? (r.replaces.other ? 'Replace' : 'Update') : 'Install',
      (b) =>
        void busy(b, async () => {
          try {
            const list = await ctx.call('plugins.install', r.token, values, { ...answers, over: [r, ...r.brings].filter((x) => x.inWay).map((x) => x.name) });
            // Its details say where your files went
            for (const x of [r, ...r.brings]) if (x.edited || x.mine?.length) open.add(x.name);
            const same = was && !was.other;
            if (r.moves) done = { name: r.name, text: `It comes from ${r.source} now. The version is the same.`, back: false };
            else done = { name: r.name, text: `${[same ? 'Updated' : 'Installed', same && r.version ? 'to' : '', r.version, was && !same ? 'in its place' : ''].filter(Boolean).join(' ')}.`, back: !!was };
            render(list);
            token = '';
            drop();
            showDone();
          } catch (err) {
            bad.textContent = ctx.cleanError(err);
            bad.hidden = false;
          }
        }),
      { primary: true },
    );
    const was = r.replaces;
    const foot = reviewFoot(() => el2, bad, back ? button('Back', back) : button('Cancel', cancel), r.same ? h('span', { class: 'sp-detail-muted' }, 'Already the newest version.') : go);
    const el2: HTMLElement = h(
      'div',
      { class: 'sp-form sp-plug-review', role: 'group', 'aria-label': `What ${r.title} brings`, tabindex: '-1' },
      h('div', { class: 'sp-plug-head' }, h('div', { class: 'sp-form-title' }, r.title), h('div', { class: 'sp-plug-origin' }, originLine(r, 'not signed'))),
      r.description ? h('div', { class: 'sp-plug-about' }, r.description) : null,
      was ? note(takesPlace(r, was)) : null,
      ...inWayNote(r),
      ...asked.mine,
      r.edited ? h('div', { class: 'sp-plug-about' }, r.edited) : null,
      ...partsList(r),
      ...asked.sets,
      ...(r.changes ? [] : toldBlock(r)),
      ...r.brings.map((b) => broughtBlock(b, answers)),
      r.settings.length ? h('div', { class: 'sp-plug-block' }, h('div', { class: 'sp-detail-title' }, 'Settings'), ...settingRows(r.name, r.settings, (s, v) => void (values[s.key] = v), true).map((x) => x.el)) : null,
      ...changesBlock(r.changes ?? []),
      r.gone.length ? note(`No longer in it: ${r.gone.join(', ')}.`) : null,
      ...remarks(r),
      runs ? h('div', { class: 'sp-plug-warn' }, `${r.brings.length ? 'Their' : 'Its'} hooks and servers run on this Mac as you, outside the sandbox. Go on only if you trust who made ${r.brings.length ? 'them' : 'it'}.`) : null,
      foot.el,
    );
    el2.addEventListener('change', foot.count);
    foot.count();
    queueMicrotask(() => el2.focus({ preventScroll: true }));
    return el2;
  }

  // ---------- A marketplace ----------

  function catalogCard(c: PluginCatalog): HTMLElement {
    const list = h('div', { class: 'sp-plug-catalog' });
    const foot = h('div', { class: 'sp-detail-muted' });
    const search = textControl({ value: '', placeholder: 'Search', width: 200, onCommit: () => {} });
    search.input.setAttribute('aria-label', `Search ${c.name || 'the marketplace'}`);
    const whole = h(
      'div',
      { class: 'sp-form', role: 'group', 'aria-label': c.name || 'Marketplace' },
      h('div', { class: 'sp-plug-head' }, h('div', { class: 'sp-form-title' }, `${c.plugins.length} plugins in ${c.name || c.source}`), h('div', { class: 'sp-plug-origin' }, c.source)),
      c.note ? note(c.note) : null,
      c.plugins.length >= SEARCH_FROM ? h('div', { class: 'sp-form-line' }, search) : null,
      list,
      foot,
      h('div', { class: 'sp-form-line end' }, button('Close', cancel)),
    );
    function draw(): void {
      const words = search.input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hits = c.plugins.filter((p) => words.every((w) => `${p.name} ${p.description}`.toLowerCase().includes(w)));
      list.replaceChildren(
        ...hits.slice(0, MAX_SHOWN).map((p) => {
          const r = row({ id: `plugin-pick-${p.name.replace(/[^\w-]+/g, '_')}`, title: p.name, desc: p.description, keywords: 'marketplace' });
          if (p.installed) r.el.querySelector('.sp-row-title')?.append(chip('Installed', 'ok'));
          const pick = button('Look inside', (b) =>
            void busy(b, async () => {
              const mine = turn;
              try {
                const review = await ctx.call('plugins.pick', c.token, p.name);
                if (mine === turn) show(reviewCard(review, () => show(whole)));
              } catch (err) {
                r.problem(ctx.cleanError(err));
              }
            }),
          );
          pick.disabled = !!p.problem;
          if (p.problem) r.problem(p.problem);
          r.control.append(pick);
          return r.el;
        }),
      );
      foot.textContent = hits.length > MAX_SHOWN ? `${hits.length - MAX_SHOWN} more. Search to narrow.` : hits.length ? '' : 'Nothing matches.';
      foot.hidden = !foot.textContent;
    }
    search.input.addEventListener('input', draw);
    draw();
    return whole;
  }

  // ---------- The installed ones ----------

  let plugins: PluginInfo[] = [];
  const open = new Set<string>();
  /** Of files both changed: which are open, by plugin, and both changes as they were got */
  const bothOpen: Record<string, Set<string>> = {};
  const both = new Map<string, PluginEdit>();
  let fieldRows: { name: string; key: string; row: Row }[] = [];
  const fieldOf = (name: string, key: string) => fieldRows.find((f) => f.name === name && f.key === key)?.row;
  const rowOf = (name: string) => page.part(name)?.row;
  /** What was just done with one, on its row until the next look or the page closes; `back`: with the way back beside it */
  let done: { name: string; text: string; back: boolean } | null = null;
  const doneLine = () => page.list.querySelector<HTMLElement>('.sp-plug-done');
  function undone(): void {
    done = null;
    doneLine()?.remove();
  }
  /** Brings that line on screen, with the head of its row and not the end of an open one, and the focus to it */
  function showDone(): void {
    const line = doneLine();
    if (!line) return;
    line.closest('.sp-row')!.querySelector('.sp-row-text')!.scrollIntoView({ block: 'nearest' });
    line.scrollIntoView({ block: 'nearest' });
    line.focus({ preventScroll: true });
  }

  function pluginPart(p: PluginInfo): Part {
    const waits = p.enabled && !p.refused ? waitsFor(p) : [];
    const r = row({ id: pluginRowId(p.name), title: p.title, desc: waits.join(' · ') || holds(p), keywords: `plugin ${p.name} ${p.description} ${p.source} ${p.parts.map((x) => x.name).join(' ')}` });
    if (waits.length) r.descEl.replaceChildren(h('span', { class: 'sp-part-waits' }, h('span', { class: 'status-dot attention' }), h('span', {}, waits.join(' · '))));
    if (p.version) aside(r, p.version);
    const detail = h('div', { class: 'sp-plug-detail' });
    const revealButton = (dir: string, label: string) => iconButton('folder', label, () => void window.oc.changes.openInEditor(dir).catch((err: unknown) => r.problem(`Couldn't show the folder: ${ctx.cleanError(err)}`)));
    const reveal = button('Show folder', () => void window.oc.changes.openInEditor(p.dir).catch((err: unknown) => r.problem(`Couldn't show the folder: ${ctx.cleanError(err)}`)), { icon: 'folder', aria: `Show the folder of ${p.title}` });
    const check = button('Look for a newer one', (b) =>
      void busy(b, async () => {
        r.problem(null);
        undone();
        drop();
        const mine = turn;
        try {
          const review = await ctx.call('plugins.check', p.name);
          if (mine !== turn) return void ctx.call('plugins.cancel', review.token);
          if (review.same) {
            void ctx.call('plugins.cancel', review.token);
            newest(r);
            return;
          }
          token = review.token;
          show(reviewCard(review));
          reviewEl.scrollIntoView({ block: 'nearest' });
        } catch (err) {
          r.problem(ctx.cleanError(err));
        }
      }),
      { icon: 'refresh', aria: `Look for a newer ${p.title}` },
    );
    // (one the organisation allows no more is off, whatever you chose: that holds again once it is allowed)
    const isOn = p.enabled && !p.refused;
    const sw = switchControl(isOn, (on, box) => {
      void ctx.call('plugins.setEnabled', p.name, on).then(render, (err) => {
        box.checked = !on;
        r.problem(ctx.cleanError(err));
      });
    });
    sw.disabled = Boolean(p.required);
    r.control.append(...(p.required ? [lockButton(p.neededBy ? `${p.neededBy}, which your organisation requires, needs it` : 'Your organisation requires it', '', () => ctx.show('developer', { row: 'file-managed' }))] : []), sw);
    labelControls(sw, r.titleId, r.descEl.id);
    r.el.classList.toggle('sp-off', !p.enabled);
    r.el.classList.toggle('sp-refused', !!p.refused);
    const remove = button(
      'Remove',
      async () => {
        const ok = await ctx.confirm({ title: `Remove ${p.title}?`, description: `${users.length ? `${users.join(' and ')} need${users.length === 1 ? 's' : ''} it. ` : ''}Its folder, ${p.local ? 'your own files over it, ' : ''}and what it kept, move to the Trash.`, confirmLabel: 'Move to Trash', danger: true });
        if (ok) await ctx.call('plugins.remove', p.name).then(render, (err) => r.problem(`Couldn't remove: ${ctx.cleanError(err)}`));
      },
      { icon: 'trash', danger: true },
    );
    const fields = settingRows(p.name, p.settings, (s, v, f) => {
      f.problem(null);
      void ctx.call('plugins.setOptions', p.name, { [s.key]: v }).then(
        (list) => {
          render(list);
          fieldOf(p.name, s.key)?.saved();
        },
        (err) => f.problem(ctx.cleanError(err)),
      );
    });
    fieldRows.push(...fields.map((f, i) => ({ name: p.name, key: p.settings[i].key, row: f })));
    const sets = setsBlocks(p, (key, yes, tick, shown) => {
      void ctx.call('plugins.agree', p.name, key, yes, yes ? shown : undefined).then(render, (err) => {
        tick.checked = !yes;
        r.problem(ctx.cleanError(err));
      });
    });
    const back = p.before;
    const rollback = () =>
      back
        ? button(
            `Back to ${back.version || 'the version before'}`,
            (b) =>
              void busy(b, async () => {
                try {
                  const list = await ctx.call('plugins.rollback', p.name);
                  done = { name: p.name, text: `${back.version || 'The version before'} is back.`, back: false };
                  render(list);
                  showDone();
                } catch (err) {
                  r.problem(ctx.cleanError(err));
                }
              }),
            { aria: `Put ${p.title} ${back.version} back`.replace(/ +/g, ' ') },
          )
        : null;
    const settings = fields.length ? [h('div', { class: 'sp-plug-block' }, h('div', { class: 'sp-detail-title' }, 'Settings'), ...fields.map((f) => f.el))] : [];
    const users = plugins.filter((x) => x.name !== p.name && x.enabled && x.needs.some((n) => n.name === p.name)).map((x) => x.title);
    detail.append(
      ...(waits.length ? [h('div', { class: 'sp-plug-about' }, brings(p) ? `It brings ${brings(p)}.` : `${holds(p)}.`)] : []),
      h('div', { class: 'sp-plug-origin' }, [originLine(p), p.author && `by ${p.author}`].filter(Boolean).join(' · ')),
      ...(p.description ? [h('div', { class: 'sp-plug-about' }, p.description)] : []),
      ...(p.local && !p.unused ? [h('div', { class: 'sp-plug-kept' }, h('span', {}, `Yours in place of its own: ${p.local.files.join(', ')}`), revealButton(p.local.dir, 'Reveal your files'))] : []),
      ...(p.instead ?? []).map((i) => {
        const whose = i.whose === 'user' ? 'yours' : 'project';
        const mine = i.whose === 'user' ? `Your ${i.kind}` : `The project's ${i.kind}`;
        const says = i.behind ? `Its ${i.kind} ${i.name} goes before ${i.whose === 'user' ? 'yours' : "the project's"}, as your organisation allows the plugin only as signed. The other one is ${whose}:${i.name}.` : `${mine} ${i.name} is used instead of its own${i.kind === 'case' ? '' : `, which is ${p.name}:${i.name}`}.`;
        return h('div', { class: 'sp-plug-kept' }, h('span', {}, says), revealButton(dirname(i.file).replace(/\/$/, ''), `Reveal ${i.whose === 'user' ? 'your' : "the project's"} ${i.kind} ${i.name}`));
      }),
      ...movedBlock(
        p,
        (bothOpen[p.name] ??= new Set()),
        async (m) => {
          const key = [p.name, p.hash, m.file, m.version].join('\n');
          if (!both.has(key) || !m.seen) both.set(
              key,
              await ctx.call('plugins.difference', p.name, m.file).catch((err: unknown) => {
                throw new Error(ctx.cleanError(err));
              }),
            );
          return both.get(key)!;
        },
        (m, b) => void busy(b, async () => ctx.call('plugins.useOwn', p.name, m.file).then(render, (err) => r.problem(ctx.cleanError(err)))),
      ),
      ...(p.kept ? [h('div', { class: 'sp-plug-kept' }, h('span', {}, `Files of yours an update replaced: ${tilde(p.kept)}`), revealButton(p.kept, 'Reveal these files'))] : []),
      ...partsList(p),
      ...sets,
      ...settings,
      ...(p.instructions ? [disclosure('What it tells every session', { cls: 'sp-inner-fold' }, h('div', { class: 'sp-plug-told', tabindex: '0' }, p.instructions))] : []),
      ...(p.notes.length ? [note(`Not used here: ${p.notes.join('; ')}.`)] : []),
      actions(check, reveal, h('span', { class: 'spacer' }), rollback(), p.required ? null : remove),
    );
    if (done?.name === p.name) r.el.append(h('div', { class: 'sp-plug-done', tabindex: '-1', role: 'status' }, h('span', {}, done.text), done.back ? rollback() : null));
    if (p.problems.length) r.problem(p.problems.join('\n'));
    // (seen without opening the row: what the user wrote is not what runs)
    if (p.unused) r.el.append(h('div', { class: 'sp-plug-kept sp-plug-unused' }, h('span', {}, `Your organisation allows it only as it was signed, so what you changed in it is not used: ${p.unused.join(', ')}`), revealButton(p.local?.dir ?? p.dir, 'Reveal your files')));
    if (p.refused) ctx.refuse(r, p.refused);
    return { key: p.name, whose: 'user', row: r, opener: folds(r, p.name, open, detail) };
  }

  /** "Newest version", beside the name for a moment */
  function newest(r: Row): void {
    const c = chip('Newest version', 'ok');
    r.el.querySelector('.sp-row-title')?.append(c);
    window.setTimeout(() => c.remove(), 4000);
  }

  /** The rows are built anew: the focus stays on the control it was on */
  function keepFocus(): () => void {
    const at = document.activeElement;
    const in_ = plugins.find((p) => rowOf(p.name)?.el.contains(at));
    const controls = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('button, input, select, textarea')];
    if (!in_ || !(at instanceof HTMLElement)) return () => undefined;
    // (counted from the end: what is new in a row comes before its details)
    const n = controls(rowOf(in_.name)!.el).reverse().indexOf(at);
    return () => {
      const el = rowOf(in_.name)?.el;
      const next = el && n >= 0 ? controls(el).reverse()[n] : undefined;
      if (next?.tagName === at.tagName) next.focus({ preventScroll: true });
    };
  }

  function render(list: PluginInfo[]): void {
    const focus = keepFocus();
    plugins = list;
    fieldRows = [];
    page.draw(plugins.map(pluginPart), 'No plugins yet.');
    focus();
  }
  /** Where the record of them cannot be read, or could not */
  async function sayRecord(): Promise<void> {
    const text = await ctx.call('plugins.note').catch(() => null);
    recordEl.replaceChildren(...(text ? [note(text, 'error')] : []));
    // (there may be plugins, only which ones cannot be told)
    page.list.hidden = !!text && !plugins.length;
  }
  // (a file of yours with the name of something in one)
  page.follow(async () => {
    const list = await ctx.call('plugins.list');
    if (JSON.stringify(list) !== JSON.stringify(plugins)) render(list);
  });
  onPush('plugins:changed', (list) => {
    if (JSON.stringify(list) !== JSON.stringify(plugins)) render(list);
    void sayRecord();
  });

  return {
    id: 'plugins',
    el: page.el,
    sync: showOff,
    async load() {
      showOff();
      try {
        render(await ctx.call('plugins.list'));
        await sayRecord();
      } catch (err) {
        if (ctx.isUnknown(err)) return 'absent';
        page.list.replaceChildren(note(`Couldn't list the plugins: ${ctx.cleanError(err)}`, 'error'));
      }
      return 'ok';
    },
    closed: () => {
      done = null;
      drop();
      page.say('');
    },
  };
}
