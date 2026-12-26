// The question before a project's settings.json applies: what it changes, each value as it is and as it would be, first
// where your conversation would go, then what would run, then the rest. An address the file brings for a provider has a
// tick of its own, off until you set it: without it the rest applies and that provider is not used.

import type { ProjectChange, ProjectChanges, ProjectSend } from '../../shared/settings-info';
import { isMode, MODES } from '../bars/index.js';
import { closeOutside, h } from '../dom.js';
import { shortDir } from '../home.js';

const isVariable = (r: ProjectChange): boolean => r.key.startsWith('env.');

/** "Runs these 12 commands on your Mac"; a variable that decides what runs is no command */
function runsTitle(runs: ProjectChange[]): string {
  const n = runs.filter((r) => !isVariable(r)).length;
  return n ? `Runs ${n === 1 ? 'this command' : `these ${n} commands`} on your Mac` : 'Changes which programs commands run';
}

/** A mode goes by its name, as everywhere */
export const valueWords = (key: string, text: string): string => (/^(permissionMode|subagents\.mode)$/.test(key) && isMode(text) ? MODES[text].label : text);

/** "theme   system → dark"; what is added to yours has no "before" */
export function changeRow(c: ProjectChange): HTMLElement {
  const words = (text: string): string => valueWords(c.key, text);
  const value = (text: string, none: string, cls: string) => h('span', { class: `trust-value ${cls}${text ? '' : ' none'}` }, words(text) || none);
  const values =
    c.before === undefined
      ? [value(c.after, 'nothing', 'after')]
      : [value(c.before, 'not set', 'before'), h('span', { class: 'trust-arrow', 'aria-label': 'becomes' }, '→'), value(c.after, 'not set', 'after')];
  return h('li', { class: 'trust-change' }, h('span', { class: 'trust-key' }, c.key), h('span', { class: 'trust-values' }, ...values));
}

const changeList = (changes: ProjectChange[]): HTMLElement => h('ul', { class: 'trust-changes' }, ...changes.map(changeRow));

function group(title: string, ...content: HTMLElement[]): HTMLElement {
  return h('section', { class: 'trust-group' }, h('h3', {}, title), ...content);
}

/** Every command in full, and when it runs; a variable that decides what runs reads as it would be set */
function runsList(runs: ProjectChange[]): HTMLElement {
  const line = (r: ProjectChange) =>
    isVariable(r)
      ? h('li', {}, h('code', {}, `${r.key.slice(4)}=${r.after}`), h('span', { class: 'trust-when' }, 'A variable for every command'))
      : h('li', {}, h('code', {}, r.after), h('span', { class: 'trust-when' }, r.key));
  return h('ul', { class: 'trust-runs', id: 'trust-runs', tabindex: '0', 'aria-label': 'Commands' }, ...runs.map(line));
}

/** Asks. The addresses you ticked, or null when you did not agree. */
export function askProjectTrust(changes: ProjectChanges): Promise<string[] | null> {
  const { sends, runs, others, same, again } = changes;
  const ticks: HTMLInputElement[] = [];

  const sendGroup = (s: ProjectSend): HTMLElement => {
    const el = group(s.what === 'hook' ? `Sends what its hooks see to ${s.host}` : `Sends your conversation to ${s.host}`, changeList(s.changes));
    if (s.origin) {
      const tick = h('input', { type: 'checkbox', value: s.origin });
      ticks.push(tick);
      el.append(h('label', { class: 'trust-tick' }, tick, h('span', {}, `Allow ${s.host}. Without this the rest applies, but not this provider.`)));
    }
    return el;
  };

  const nothing = !sends.length && !runs.length && !others.length;
  const body = h(
    'div',
    { class: 'dialog-body' },
    h('h2', { id: 'trust-title' }, again ? 'Apply what changed in the project’s settings?' : 'Apply the project’s settings?'),
    h('p', { class: 'trust-note', title: changes.path }, shortDir(changes.path)),
    ...sends.map(sendGroup),
    runs.length ? group(runsTitle(runs), runsList(runs)) : '',
    others.length ? group(sends.length || runs.length ? 'Also changes' : 'Changes', changeList(others)) : '',
    nothing ? h('p', { class: 'trust-note' }, again ? 'Nothing you would notice is different.' : 'It changes nothing you have set now.') : '',
    same.length ? h('p', { class: 'trust-note' }, `The same as yours now: ${same.join(', ')}.`) : '',
    h('p', { class: 'trust-note' }, 'It applies in this project until the file changes.'),
  );
  const cancel = h('button', { type: 'button', class: 'btn', id: 'trust-cancel' }, 'Cancel');
  const ok = h('button', { type: 'button', class: 'btn primary', id: 'trust-ok' }, 'Trust and apply');
  const dlg = h('dialog', { class: 'dialog trust-dialog', id: 'trust-dialog', 'aria-labelledby': 'trust-title' }, body, h('footer', { class: 'dialog-foot' }, h('span', { class: 'spacer' }), cancel, ok));

  return new Promise((resolve) => {
    let answer: string[] | null = null;
    ok.onclick = () => {
      answer = ticks.filter((t) => t.checked).map((t) => t.value);
      dlg.close();
    };
    cancel.onclick = () => dlg.close();
    closeOutside(dlg);
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(answer);
    });
    document.body.append(dlg);
    dlg.showModal();
    // What runs or sends is read before it is agreed to: Return does not say yes
    (sends.length || runs.length ? cancel : ok).focus();
  });
}
