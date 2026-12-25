// What a person signs, at the step that waits: the question, the results as Markdown (a long one folded), the changed
// files, Approve, and Send back with a note. The answer names the state it is for (its hash). When that state changed
// in the meantime the new one is shown, a note that was begun stays, and a line says so.

import type { FlowSignoff } from '../../shared/flows';
import { basename, dirname, escapeHtml, h } from '../dom.js';
import { icon } from '../icons.js';
import { renderMarkdown } from '../markdown.js';

/** A result higher than this is folded */
const FOLD = 240;
const FILES_SHOWN = 6;
/** After the content changed under the pointer, a click meant for what stood there before is not taken */
const SETTLE_MS = 700;

export interface SignDeps {
  /** Sends the answer; false: it was not taken (the caller shows the new state, or an error through `fail`) */
  answer(a: { step: string; hash: string; approve: boolean; note?: string }): Promise<boolean>;
  showDiff(): void;
}

export function createSignForm({ answer, showDiff }: SignDeps) {
  let shown: FlowSignoff | null = null;
  let changedAt = 0;
  let busy = false;
  /** The state that was answered: until the run goes on, the form stays as it is, without its buttons' use */
  let answered = '';

  const changed = h('p', { class: 'flow-changed', role: 'status' });
  const body = h('div', { class: 'flow-sign-body' });
  const approve = h('button', { type: 'button', class: 'btn sm flow-approve' }, 'Approve');
  const back = h('button', { type: 'button', class: 'btn sm' }, 'Send back…');
  const actions = h('div', { class: 'flow-actions' }, approve, back);
  const note = h('textarea', { rows: 3, 'aria-label': 'What should be different', placeholder: 'What should be different?' });
  const send = h('button', { type: 'submit', class: 'btn sm flow-approve' }, 'Send back');
  const cancel = h('button', { type: 'button', class: 'btn sm' }, 'Cancel');
  const form = h('form', { class: 'flow-back field' }, note, h('div', { class: 'flow-actions' }, send, cancel));
  const error = h('p', { class: 'flow-error', role: 'alert' });
  const el = h('div', { class: 'flow-sign' }, changed, body, form, actions, error);
  form.hidden = error.hidden = changed.hidden = true;

  function sync(): void {
    approve.disabled = back.disabled = busy;
    send.disabled = busy || !note.value.trim();
    note.readOnly = busy;
  }

  async function give(ok: boolean): Promise<void> {
    if (!shown || busy || performance.now() - changedAt < SETTLE_MS) return;
    busy = true;
    error.hidden = true;
    sync();
    const { step, hash } = shown;
    const taken = await answer({ step, hash, approve: ok, ...(ok ? {} : { note: note.value.trim() }) });
    if (taken) answered = hash;
    else busy = false;
    sync();
  }

  function sendingBack(on: boolean, clear = false): void {
    form.hidden = !on;
    actions.hidden = on;
    if (clear) note.value = '';
    sync();
    if (on) note.focus();
  }
  approve.onclick = () => void give(true);
  back.onclick = () => sendingBack(true);
  cancel.onclick = () => {
    sendingBack(false);
    back.focus();
  };
  note.oninput = sync;
  form.onsubmit = (e) => {
    e.preventDefault();
    void give(false);
  };
  form.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !send.disabled) {
      e.preventDefault();
      e.stopPropagation();
      void give(false);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      cancel.click();
    }
  };

  function result(s: FlowSignoff['shows'][number]): HTMLElement {
    const md = h('div', { class: 'md', html: renderMarkdown(s.markdown) });
    const more = h('button', { type: 'button', class: 'flow-text-btn', 'aria-expanded': 'false' }, 'Show all');
    const box = h('section', { class: 'flow-result', 'aria-label': s.title }, h('h4', {}, s.title), md, more);
    more.hidden = true;
    more.onclick = () => {
      const open = !box.classList.toggle('folded');
      more.textContent = open ? 'Show less' : 'Show all';
      more.setAttribute('aria-expanded', String(open));
    };
    return box;
  }

  function files(list: string[]): HTMLElement {
    const line = (f: string): HTMLElement => {
      const dir = dirname(f).replace(/\/$/, '');
      return h('li', { title: f, html: `<span class="change-base">${escapeHtml(basename(f))}</span>${dir ? `<span class="change-dir">${escapeHtml(dir)}</span>` : ''}` });
    };
    const ul = h('ul', {}, ...list.slice(0, FILES_SHOWN).map(line));
    if (list.length > FILES_SHOWN) ul.append(h('li', { class: 'flow-rest' }, `and ${list.length - FILES_SHOWN} more`));
    const link = h('button', { type: 'button', class: 'flow-text-btn', html: `${icon('file-diff', 14)}<span>See the changes</span>` });
    link.onclick = showDiff;
    return h('section', { class: 'flow-files', 'aria-label': 'Changed files' }, h('h4', {}, `${list.length} changed file${list.length === 1 ? '' : 's'}`), ul, link);
  }

  function fold(): void {
    for (const box of body.querySelectorAll<HTMLElement>('.flow-result')) {
      const long = box.querySelector<HTMLElement>('.md')!.scrollHeight > FOLD;
      box.classList.toggle('folded', long);
      box.querySelector<HTMLElement>('.flow-text-btn')!.hidden = !long;
    }
  }

  return {
    el,
    /** The state to sign; the same one again changes nothing (false) */
    show(next: FlowSignoff): boolean {
      if (shown?.hash === next.hash && shown.step === next.step) return false;
      // A new state of what is being read; not one that comes after an answer
      const again = shown?.step === next.step && answered !== shown.hash;
      answered = '';
      busy = false;
      shown = next;
      changedAt = again ? performance.now() : 0;
      changed.hidden = !again;
      changed.textContent = again ? `${next.since ?? 'Something changed'} since you looked, so this is new. Read it before you sign.` : '';
      error.hidden = true;
      body.replaceChildren(
        ...(next.text.trim() ? [h('div', { class: 'md', html: renderMarkdown(next.text) })] : []),
        ...next.shows.map(result),
        ...(next.files?.length ? [files(next.files)] : []),
        ...(next.uncovered ? [h('p', { class: 'flow-uncovered' }, next.uncovered)] : []),
      );
      if (!again) sendingBack(false, true);
      sync();
      return true;
    },
    focus: () => (form.hidden ? approve : note).focus(),
    /** Once it is on screen: what is long is folded */
    fold,
    fail(message: string): void {
      error.textContent = message;
      error.hidden = false;
    },
    /** Nothing waits for a signature any more */
    clear: () => {
      shown = null;
    },
  };
}
