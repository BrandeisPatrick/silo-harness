// A form inside a section (Add hook, an agent, an instructions file): labels at the left, the controls at the right,
// what went wrong under them, then Cancel and Save. Enter in a one-line field saves, ⌘Enter anywhere. What somebody typed
// is not lost to a key or a click: Escape and Cancel ask first, and a reload or a quit keeps it (kept).

import { cleanError, h } from '../dom.js';
import { projectName, tilde } from '../home.js';
import type { Ctx } from './ctx.js';
import { button, labelControls, nextId, segmented } from './ui.js';

/** What was typed in a form and not saved: there again after a reload or a quit, as the chat bar's message is */
export interface Kept<T> {
  get(): T | null;
  set(v: T): void;
  drop(): void;
}

export function kept<T>(name: string): Kept<T> {
  const key = `form:${name}`;
  return {
    get() {
      try {
        return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
      } catch {
        return null;
      }
    },
    set: (v) => localStorage.setItem(key, JSON.stringify(v)),
    drop: () => localStorage.removeItem(key),
  };
}

/** The forms that were typed in a moment ago and are not kept yet */
const late = new Set<() => void>();
globalThis.addEventListener?.('pagehide', () => late.forEach((keep) => keep()));

/** Whose file a form writes: yours, or that of the project it was opened in, by its name, since another may come on screen while it is open */
export function whoseField(scope: 'user' | 'project', folder: string, onPick: (scope: 'user' | 'project') => void): FormField {
  const pick = segmented([{ value: 'user' as const, label: 'You' }, { value: 'project' as const, label: projectName(folder) }], scope, onPick);
  pick.lastElementChild!.setAttribute('title', tilde(folder));
  return formField('For', pick);
}

/** … of one the project has already: its name alone */
export const projectField = (folder: string): FormField => formField('For', h('div', { class: 'sp-ff-text', title: tilde(folder) }, projectName(folder)));

export interface FormField {
  el: HTMLElement;
  setHint(text: string): void;
}

export function formField(label: string, control: HTMLElement, hint = ''): FormField {
  const id = nextId('sp-ff');
  const hintEl = h('div', { class: 'sp-ff-hint', id: `${id}-hint` });
  const setHint = (text: string) => {
    hintEl.textContent = text;
    hintEl.hidden = !text;
  };
  setHint(hint);
  labelControls(control, id, `${id}-hint`);
  return { el: h('div', { class: 'sp-ff' }, h('div', { class: 'sp-ff-label', id }, label), h('div', { class: 'sp-ff-control' }, control, hintEl)), setHint };
}

export interface FormOptions {
  /** Its name to a screen reader */
  label: string;
  id?: string;
  /** Inside a card: no border of its own */
  plain?: boolean;
  /** Absent: a form to read, with Close alone */
  save?: string;
  /** What else can be done with what it shows, at the left of Cancel and Save */
  aside?: HTMLElement[];
  /** Throws, in words for the user, when it cannot be saved: the form stays as it is */
  onSave?(): Promise<void>;
  onCancel(): void;
  confirm: Ctx['confirm'];
  /** Keeps what it holds now, and forgets it when it is saved or cancelled (kept). `typed`: it starts with what was kept */
  draft?: { keep(): void; drop(): void; typed: boolean };
}

export type FormPanel = HTMLElement & {
  problem(message: string): void;
  /** Somebody typed or chose something in it */
  typed(): boolean;
  /** As the Save button does; whether it was saved */
  store(): Promise<boolean>;
};

export function formPanel(o: FormOptions, ...fields: (FormField | HTMLElement)[]): FormPanel {
  const problem = h('div', { class: 'sp-ff-problem', role: 'alert', hidden: true });
  let typed = o.draft?.typed === true;
  const save = button(o.save ?? '', () => void store(), { primary: true });
  save.hidden = !o.save;
  const cancel = button(o.save ? 'Cancel' : 'Close', () => void leave());
  const el = h('div', { class: `sp-ff-panel${o.plain ? ' plain' : ''}`, ...(o.id ? { id: o.id } : {}), role: 'group', 'aria-label': o.label }, ...fields.map((f) => ('setHint' in f ? f.el : f)), problem, h('div', { class: 'sp-ff-end' }, ...(o.aside?.length ? [h('div', { class: 'sp-ff-aside' }, ...o.aside)] : []), cancel, save)) as unknown as FormPanel;
  el.problem = (message) => {
    problem.textContent = message;
    problem.hidden = !message;
  };
  let timer = 0;
  const keep = () => {
    clearTimeout(timer);
    late.delete(keep);
    o.draft?.keep();
  };
  /** It is saved, or not wanted */
  const over = () => {
    clearTimeout(timer);
    late.delete(keep);
    o.draft?.drop();
  };
  async function leave(): Promise<void> {
    const at = document.activeElement;
    if (typed && o.save && !(await o.confirm({ title: 'Discard what you typed?', confirmLabel: 'Discard', danger: true }))) {
      if (at instanceof HTMLElement) at.focus();
      return;
    }
    over();
    o.onCancel();
  }
  async function store(): Promise<boolean> {
    if (!o.onSave || save.disabled) return false;
    save.disabled = true;
    el.problem('');
    try {
      await o.onSave();
      over();
      return true;
    } catch (err) {
      el.problem(cleanError(err));
      return false;
    } finally {
      save.disabled = false;
    }
  }
  el.typed = () => typed;
  el.store = store;
  el.addEventListener('input', () => {
    typed = true;
    el.problem('');
    if (!o.draft) return;
    clearTimeout(timer);
    timer = window.setTimeout(keep, 300);
    late.add(keep);
  });
  el.addEventListener('keydown', (e) => {
    const oneLine = e.target instanceof HTMLInputElement && e.target.type === 'text';
    if ((e.key === 'Enter' && (e.metaKey || e.ctrlKey || oneLine)) || (e.key === 's' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      void store();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      void leave();
    }
  });
  return el;
}
