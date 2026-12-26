// What a plugin does beyond its parts, laid out in Settings → Plugins (docs/plugins.md#a-whole-setup-in-one-plugin):
// the values of its settings.json, those that need a yes each with a tick of its own, what it tells every session, the
// text of the files an update changes, and the files you changed that it meets. Also the line a settings row gets when
// a plugin sets its field.

import type { PluginEdit, PluginFacts, PluginFileChange, PluginInfo, PluginMoved, PluginSet } from '../../shared/plugins';
import type { SettingsInfo } from '../../shared/settings-info';
import { h } from '../dom.js';
import { type DiffRow, diffStats, renderDiff, statHtml } from '../widgets/index.js';
import { settingName } from './setting-names.js';
import { changeRow, valueWords } from './trust-dialog.js';
import { button, disclosure, newChip, segmented, type Row } from './ui.js';

const block = (title: string, ...content: (HTMLElement | null)[]): HTMLElement => h('div', { class: 'sp-plug-block' }, h('div', { class: 'sp-detail-title' }, title), ...content);
/** "maxTurns" once, and its rows: a list of rules can have two, those you said yes to and those you did not */
const byKey = (sets: PluginSet[]): PluginSet[][] => [...new Set(sets.map((s) => s.key))].map((key) => sets.filter((s) => s.key === key));
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** How many settings it sets: "4 settings" */
export function setsCount(p: PluginFacts): string {
  const n = byKey(p.sets).length;
  return n ? `${n} setting${n === 1 ? '' : 's'}` : '';
}

/**
 * The values of its settings.json, first those that need a yes, each with a tick: on where there is one already.
 * `answer`: the user set or cleared it, and the value they read when they did.
 */
export function setsBlocks(p: PluginFacts, answer: (key: string, yes: boolean, tick: HTMLInputElement, shown: string) => void): HTMLElement[] {
  const value = (s: PluginSet) => {
    const li = changeRow({ key: s.key, after: s.after, ...(s.before !== undefined && !s.agreed ? { before: s.before } : {}) });
    // By its name in Settings; the key, as a file or the silo command writes it, stands small below
    const own = p.settings.find((o) => s.key === `userConfig.${o.key}`)?.title;
    li.dataset.key = s.key;
    li.querySelector('.trust-key')!.replaceChildren(h('span', { class: 'sp-plug-name' }, own ?? settingName(s.key), newChip(s)), h('span', { class: 'sp-plug-key' }, s.key));
    // (what ends with an update, though nobody said no to it)
    if (s.until && !s.agreed) {
      const { holds, had } = s.until;
      const ended = had.includes('\n') ? 'what you had agreed to ends with this version' : `you had agreed to ${valueWords(s.key, had)}`;
      li.querySelector('.trust-values')!.append(h('span', { class: 'sp-plug-until' }, `Until you agree: ${valueWords(s.key, holds).split('\n').join(', ') || 'not set'} (${ended})`));
    }
    if (s.yours) li.querySelector('.trust-values')!.append(h('span', { class: 'sp-plug-reads' }, 'yours is used'));
    return li;
  };
  const asked = byKey(p.sets.filter((s) => s.asks)).flatMap((rows) => {
    const open = rows.filter((s) => !s.agreed);
    const tick = h('input', { type: 'checkbox' });
    tick.checked = !open.length;
    tick.addEventListener('change', () => answer(rows[0].key, tick.checked, tick, (open[0] ?? rows[0]).after));
    const waits = open.length > 0 && open.every((s) => s.waits);
    // (nobody takes back a yes of the organisation's)
    const theirs = rows.every((s) => s.by);
    const say = waits ? 'It needs a setting of the plugin’s first.' : `${theirs ? 'Your organisation allows this' : 'Allow this'}: ${rows[0].asks}.`;
    tick.disabled = waits || theirs;
    const last = value(rows[rows.length - 1]);
    last.querySelector('.trust-values')!.append(h('label', { class: 'trust-tick' }, tick, h('span', {}, say)));
    return [...rows.slice(0, -1).map(value), last];
  });
  const rest = p.sets.filter((s) => !s.asks).map(value);
  return [
    ...(asked.length ? [block('Your settings it would change, each only with your yes', h('ul', { class: 'trust-changes sp-plug-sets' }, ...asked))] : []),
    ...(rest.length ? [block('Settings it brings, under your own', h('ul', { class: 'trust-changes sp-plug-sets' }, ...rest))] : []),
  ];
}

/** What it tells every session */
export function toldBlock(p: PluginFacts): HTMLElement[] {
  return p.instructions ? [block('Tells every session', h('div', { class: 'sp-plug-told', tabindex: '0', role: 'region', 'aria-label': `What ${p.title} tells every session` }, p.instructions))] : [];
}

/** The rows of a difference as the main process writes it: "@@ line 4 @@", then lines that start with " ", "-" or "+" */
export function diffRows(text: string): DiffRow[] {
  const out: DiffRow[] = [];
  let no = 1;
  for (const line of text.split('\n')) {
    const at = /^@@ line (\d+) @@$/.exec(line);
    if (at) {
      no = Number(at[1]);
      if (out.length) out.push({ kind: 'ctx', text: '⋯' });
    } else if (line.startsWith('-')) out.push({ kind: 'del', text: line.slice(1) });
    else if (line.startsWith('+')) out.push({ kind: 'add', text: line.slice(1), no: no++ });
    else out.push(line.startsWith(' ') ? { kind: 'ctx', text: line.slice(1), no: no++ } : { kind: 'ctx', text: line });
  }
  return out;
}

/** A difference behind its name and how much it is */
function diffFold(label: string, file: string, text: string, open: boolean): HTMLElement {
  const rows = diffRows(text);
  const { added, removed } = diffStats(rows);
  const el = disclosure(label, { cls: 'sp-inner-fold sp-plug-file' }, renderDiff(file, rows));
  el.querySelector('.sp-disclosure')!.append(h('span', { class: 'diff-stat', html: statHtml(added, removed) }));
  el.setOpen(open);
  return el;
}

/** … and one that is there at once */
function diffUnder(label: string, file: string, text: string): HTMLElement {
  const rows = diffRows(text);
  const { added, removed } = diffStats(rows);
  return h('div', { class: 'sp-plug-file' }, h('div', { class: 'sp-plug-difflabel' }, label, h('span', { class: 'diff-stat', html: statHtml(added, removed) })), renderDiff(file, rows));
}

const KIND: Record<PluginFileChange['kind'], string> = { changed: '', new: 'new', gone: 'no longer there' };
/** So many differences are open when the card comes up */
const OPEN = 3;

/** Every file that is not the same in an update, with its text */
export function changesBlock(changes: PluginFileChange[]): HTMLElement[] {
  if (!changes.length) return [];
  const line = (c: PluginFileChange) => {
    const note = [KIND[c.kind], c.note ?? ''].filter(Boolean).join(', ');
    return c.diff ? diffFold([c.file, note].filter(Boolean).join(' · '), c.file, c.diff, changes.length <= OPEN) : h('div', { class: 'sp-plug-plainfile' }, c.file, h('span', {}, note));
  };
  return [block(changes.length === 1 ? 'The file that changed' : `The ${changes.length} files that changed`, ...changes.map(line))];
}

const THEIRS: Record<PluginEdit['theirs'], string> = { same: 'The new version leaves it as it was.', changed: 'The new version changes it too.', gone: 'The new version no longer has it.' };

/** The files you changed: yours stays unless you take the new version's */
export function mineBlock(mine: PluginEdit[], choose: (file: string, take: boolean) => void): HTMLElement[] {
  if (!mine.length) return [];
  const one = (m: PluginEdit) => {
    const pick = segmented<'keep' | 'take'>([{ value: 'keep', label: 'Keep mine' }, { value: 'take', label: 'Take theirs' }], 'keep', (v) => choose(m.file, v === 'take'));
    pick.setAttribute('aria-label', m.file);
    return h(
      'li',
      {},
      h('div', { class: 'sp-plug-mine' }, h('div', {}, h('div', { class: 'sp-plug-name' }, m.file), h('div', { class: 'sp-plug-reads' }, THEIRS[m.theirs])), pick),
      ...(m.yours ? [diffFold('Your change', m.file, m.yours, false)] : []),
      ...(m.diff ? [diffFold('Theirs', m.file, m.diff, m.theirs === 'changed')] : []),
    );
  };
  return [block(mine.length === 1 ? 'You changed this file' : 'You changed these files', h('ul', { class: 'trust-changes' }, ...mine.map(one)))];
}

/**
 * Files of yours whose own one an update changed too, on the plugin's page until you take one of the two: both changes are
 * a click away. `open`: those that are open, by name; `look` gets them, and `use` puts the plugin's in the place of yours.
 */
export function movedBlock(p: Pick<PluginInfo, 'local' | 'unused'>, open: Set<string>, look: (m: PluginMoved) => Promise<PluginEdit>, use: (m: PluginMoved, b: HTMLButtonElement) => void): HTMLElement[] {
  const moved = p.local?.moved ?? [];
  if (!moved.length || p.unused) return [];
  const one = (m: PluginMoved) => {
    const by = m.version || 'An update';
    const fold = disclosure('Both changes', { cls: 'sp-inner-fold sp-plug-both' });
    let filled = false;
    const fill = () => {
      if (!fold.isOpen()) return void open.delete(m.file);
      open.add(m.file);
      if (filled) return;
      filled = true;
      look(m).then(
        (both) => {
          const shown = [...(both.yours ? [diffUnder('Your change', m.file, both.yours)] : []), ...(both.diff ? [diffUnder(m.version ? `The change in ${m.version}` : 'Theirs', m.file, both.diff)] : [])];
          fold.body.replaceChildren(...(shown.length ? shown : [h('div', { class: 'sp-plug-reads' }, 'Not text, or too long to show.')]));
        },
        (err: unknown) => {
          filled = false;
          fold.body.replaceChildren(h('div', { class: 'sp-plug-reads' }, err instanceof Error ? err.message : String(err)));
        },
      );
    };
    fold.querySelector('.sp-disclosure')!.addEventListener('click', fill);
    if (open.has(m.file)) {
      fold.setOpen(true);
      fill();
    }
    const says = m.theirs === 'gone' ? `${by} no longer has it. Yours is used.` : `${by} changed it too. Yours is used.`;
    const take = m.theirs === 'gone' ? 'Go without it' : 'Use the plugin’s';
    return h('li', {}, h('div', { class: 'sp-plug-mine' }, h('div', {}, h('div', { class: 'sp-plug-name' }, m.file), h('div', { class: 'sp-plug-reads' }, says)), button(take, (b) => use(m, b), { aria: `${take}: ${m.file}` })), fold);
  };
  return [block(moved.length === 1 ? 'An update changed a file you changed too' : 'An update changed files you changed too', h('ul', { class: 'trust-changes' }, ...moved.map(one)))];
}

// ---------- A settings row whose field a plugin sets ----------

type SetBy = NonNullable<SettingsInfo['plugins']>[string];

/** The plugin that sets a field, or one above it */
export function pluginOf(plugins: SettingsInfo['plugins'], field: string): { path: string; by: SetBy } | null {
  const parts = field.split('.');
  for (let i = parts.length; i > 0; i--) {
    const path = parts.slice(0, i).join('.');
    const by = plugins?.[path];
    if (by) return { path, by };
  }
  return null;
}

/** A quiet line under a row: which plugin sets its field, or that yours is used in its place, with the way back */
export function markPlugin(r: Row, set: { path: string; by: SetBy } | null, use: (path: string) => void, what = ''): void {
  const old = r.el.querySelector<HTMLElement>(':scope .sp-row-plugin');
  const key = set ? `${set.path}\n${set.by.title}\n${set.by.yours === true}` : '';
  if (old?.dataset.key === key) return;
  old?.remove();
  if (!set) return;
  const line = h('div', { class: 'sp-row-plugin', 'data-key': key });
  const say = (text: string) => (what ? `${what}: ${text}` : cap(text));
  if (!set.by.yours) line.append(say(`set by ${set.by.title}`));
  else line.append(h('span', {}, say(`yours is used, not ${set.by.title}’s`)), button('Use the plugin’s', () => use(set.path), { aria: `Use the plugin’s: ${what || r.el.querySelector('.sp-row-name')?.textContent || set.path}` }));
  // (a bare row shows its control alone: there the line goes beside it)
  if (r.el.classList.contains('bare')) r.el.append(line);
  else r.el.querySelector('.sp-row-text')!.insertBefore(line, r.el.querySelector('.sp-problem'));
}
