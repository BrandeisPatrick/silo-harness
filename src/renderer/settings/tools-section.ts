// Settings → Tools: what the agent can do, by kind: each tool with where it comes from, how a call to it goes and a
// switch, and one switch for a whole kind. The switch writes tools.off in your own settings.json (agent/tools-list.ts);
// what a project's file or a rule takes away is changed where it is written, so its switch shows a lock.

import type { ToolInfo } from '../../shared/tools-list';
import { h } from '../dom.js';
import { onPush } from '../rpc.js';
import type { Ctx, Section } from './ctx.js';
import { PART_SOURCES } from './model.js';
import { card, disclosure, labelControls, lockButton, note, row, sectionTitle, switchControl, type Disclosure } from './ui.js';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** How a call goes when no rule names the tool, or the one that does */
export function howItGoes(t: ToolInfo): string {
  if (t.off) return t.off.by === 'rule' ? `Refused by ${t.off.rule}` : t.off.by === 'project' ? 'Off in this project' : 'Off';
  if (t.goes === 'allow') return `Allowed by ${t.rule}`;
  if (t.goes === 'ask') return `Always asks: ${t.rule}`;
  return t.goes === 'free' ? 'Runs by itself' : 'By permission mode';
}

export function toolsSection(ctx: Ctx): Section {
  const el = h('section', {}, sectionTitle('Tools'), note('What the agent can do. One that is off is not offered to the model and costs no tokens. A change counts from your next message.'));
  const listEl = h('div', {});
  el.append(listEl);
  const folds = new Map<string, Disclosure>();

  async function setOff(names: string[], off: boolean, fail: (message: string) => void): Promise<void> {
    try {
      render(await ctx.call('tools.setOff', names, off));
    } catch (err) {
      const message = ctx.cleanError(err);
      await load();
      fail(message);
    }
  }

  /** Where one that you did not turn off is changed */
  const locked = (t: ToolInfo): HTMLElement | null => {
    if (!t.off || t.off.by === 'you') return null;
    const inFile = t.off.by === 'project' || Boolean(t.off.file);
    const lock = lockButton('', () => (inFile ? ctx.show('developer', { row: 'file-project' }) : ctx.show('permissions', { row: 'rules' })));
    lock.title = inFile ? 'Set in the project’s settings.json' : 'A permission rule';
    lock.setAttribute('aria-label', lock.title);
    return lock;
  };

  function toolRow(t: ToolInfo): HTMLElement {
    const input = switchControl(!t.off, (on) => void setOff([t.name], !on, () => undefined));
    input.disabled = Boolean(t.off && t.off.by !== 'you');
    const more = t.rules ? h('button', { type: 'button', class: 'sp-link', 'aria-label': `${plural(t.rules, 'rule')} for ${t.name}` }, plural(t.rules, 'rule')) : null;
    more?.addEventListener('click', () => ctx.show('permissions', { row: 'rules' }));
    const r = row({ id: `tool-${t.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}`, title: t.name, desc: t.what, keywords: `tool ${t.group} ${PART_SOURCES[t.from]} ${howItGoes(t)}` });
    r.el.classList.add('sp-tool');
    r.el.classList.toggle('sp-off', Boolean(t.off));
    r.descEl.title = t.what;
    r.control.append(...[h('span', { class: 'sp-tool-how' }, howItGoes(t)), more, locked(t), input].filter((x) => x !== null));
    labelControls(input, r.titleId, r.descEl.id);
    return r.el;
  }

  function group(name: string, tools: ToolInfo[]): HTMLElement {
    const free = tools.filter((t) => !t.off || t.off.by === 'you');
    const on = tools.filter((t) => !t.off).length;
    const fold = folds.get(name) ?? disclosure(name, { remember: `tools.${name}`, cls: 'sp-tools' });
    folds.set(name, fold);
    const all = switchControl(on > 0, (to) => void setOff(free.filter((t) => Boolean(t.off) === to).map((t) => t.name), !to, (m) => problem(fold, m)));
    all.disabled = !free.length;
    all.setAttribute('aria-label', `All of ${name}`);
    const line = `${on === tools.length ? plural(on, 'tool') : `${on} of ${tools.length} on`}${tools[0].from === 'builtin' ? '' : `, ${PART_SOURCES[tools[0].from]}`}`;
    const head = fold.querySelector<HTMLElement>('.sp-disclosure-row')!;
    head.replaceChildren(head.firstElementChild!, h('span', { class: 'sp-tools-line' }, line), all);
    fold.body.replaceChildren(...tools.map(toolRow));
    return fold;
  }

  const problem = (fold: HTMLElement, message: string) => fold.querySelector('.sp-disclosure-row')?.after(note(message, 'error'));

  function render(tools: ToolInfo[]): void {
    // (a switch that was just used keeps the focus, though its row is made anew)
    const at = document.activeElement;
    const kept = at instanceof HTMLInputElement && listEl.contains(at) ? (at.closest<HTMLElement>('.sp-row')?.id ?? at.getAttribute('aria-label')) : null;
    const names = [...new Set(tools.map((t) => t.group))];
    listEl.replaceChildren(card(null, ...names.map((g) => group(g, tools.filter((t) => t.group === g)))));
    if (kept) ([...listEl.querySelectorAll<HTMLInputElement>('input.switch')].find((i) => i.closest('.sp-row')?.id === kept || i.getAttribute('aria-label') === kept))?.focus({ preventScroll: true });
    ctx.refreshSearch();
  }

  async function load(): Promise<'ok' | 'absent'> {
    try {
      render(await ctx.call('tools.list'));
    } catch (err) {
      if (ctx.isUnknown(err)) return 'absent';
      listEl.replaceChildren(note(`The tools could not be read: ${ctx.cleanError(err)}`, 'error'));
    }
    return 'ok';
  }
  // A server came or went, a rule or a file changed: the main process says so when the line of a part is another
  const again = () => {
    if (listEl.isConnected && listEl.offsetParent) void load();
  };
  onPush('parts:changed', again);
  onPush('settings:changed', again);

  return { id: 'tools', el, load };
}
