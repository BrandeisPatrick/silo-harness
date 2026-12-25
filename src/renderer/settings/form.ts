// A form inside a section (Add hook, an agent, an instructions file): labels at the left, the controls at the right,
// what went wrong under them, then Cancel and Save. Enter in a one-line field saves, ⌘Enter anywhere; Escape closes a
// form nobody typed in, and otherwise goes to Cancel, so that no typed text is lost to a key.

import { cleanError, h } from '../dom.js';
import { button, labelControls, nextId } from './ui.js';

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
  let typed = false;
  const save = button(o.save ?? '', () => void store(), { primary: true });
  save.hidden = !o.save;
  const cancel = button(o.save ? 'Cancel' : 'Close', () => o.onCancel());
  const el = h('div', { class: `sp-ff-panel${o.plain ? ' plain' : ''}`, ...(o.id ? { id: o.id } : {}), role: 'group', 'aria-label': o.label }, ...fields.map((f) => ('setHint' in f ? f.el : f)), problem, h('div', { class: 'sp-ff-end' }, ...(o.aside?.length ? [h('div', { class: 'sp-ff-aside' }, ...o.aside)] : []), cancel, save)) as unknown as FormPanel;
  el.problem = (message) => {
    problem.textContent = message;
    problem.hidden = !message;
  };
  async function store(): Promise<boolean> {
    if (!o.onSave || save.disabled) return false;
    save.disabled = true;
    el.problem('');
    try {
      await o.onSave();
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
  });
  el.addEventListener('keydown', (e) => {
    const oneLine = e.target instanceof HTMLInputElement && e.target.type === 'text';
    if ((e.key === 'Enter' && (e.metaKey || e.ctrlKey || oneLine)) || (e.key === 's' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      void store();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (typed && document.activeElement !== cancel) cancel.focus();
      else o.onCancel();
    }
  });
  return el;
}
