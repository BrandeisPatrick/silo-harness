// "Save as a case…" in a session's menu: what was asked with its files, or the flow it started, and the one thing the
// session cannot tell, what the answer should have been. It becomes a file, which the Cases page shows then.

import type { CaseDraft } from '../../shared/cases';
import { formKeys, h } from '../dom.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';
import type { ConfirmOptions } from '../side-pane/index.js';
import { closeMenu, DISCARD } from '../widgets/index.js';

export interface CaseDialogDeps {
  cleanError(err: unknown): string;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  /** The native browser view floats above the page; it is hidden while the dialog is open */
  hideBrowser(): void;
  afterClose(): void;
  /** `elsewhere`: the session is of another project than that on screen, and the case with it */
  saved(name: string, elsewhere: boolean): void;
}

const field = (label: string, ...inner: HTMLElement[]): HTMLElement => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), ...inner);

/** What of the session a case cannot hold */
const without = (n: number): string => `${n === 1 ? 'The picture' : `The ${n} pictures`} of this message cannot go into a case.`;

export async function openCaseDialog(sessionId: string, d: CaseDialogDeps): Promise<void> {
  const draft: CaseDraft = await rpc('cases.draft', sessionId);
  if (document.querySelector('dialog[open]')) return;
  closeMenu();
  const { flow } = draft;
  const name = h('input', { id: 'case-name', maxlength: '60', autocomplete: 'off', spellcheck: 'false', required: true });
  name.value = draft.name;
  const asked = h('textarea', { id: 'case-asked', rows: '3', required: true });
  asked.value = draft.asked;
  const files = draft.files.map((f) => {
    const box = h('input', { type: 'checkbox', value: f });
    box.checked = true;
    return h('label', { class: 'case-file' }, box, h('span', {}, f));
  });
  const should = h('textarea', { id: 'case-should', rows: '3', required: true, placeholder: 'It is above the limit, so a person must look at it.' });
  const where = h('select', { id: 'case-where' }, h('option', { value: 'project' }, `${draft.project ?? ''}, for everyone who works in it`), h('option', { value: 'user' }, 'My own cases, for every project'));
  const problem = h('p', { class: 'case-problem', role: 'alert', hidden: true });
  const cancel = h('button', { type: 'button', class: 'btn', id: 'case-cancel' }, 'Cancel');
  const save = h('button', { type: 'submit', class: 'btn primary', id: 'case-save' }, 'Save case');
  const given = Object.entries(flow?.answers ?? {});
  const flowPart = flow
    ? h('div', { class: 'field' }, h('p', { class: 'case-flow' }, `The flow ${flow.name}`), given.length ? h('ul', { class: 'case-given' }, ...given.map(([k, v]) => h('li', {}, h('span', { class: 'pg-row-meta' }, k), h('span', {}, v)))) : null)
    : null;
  const askedPart = h(
    'div',
    { class: 'case-asked' },
    field(draft.agent ? `What the agent ${draft.agent} was asked` : 'What was asked', asked),
    files.length ? h('div', { class: 'field', role: 'group', 'aria-label': 'Its files' }, h('span', { class: 'field-label' }, 'Its files'), ...files) : null,
    draft.pictures ? h('p', { class: 'case-note' }, without(draft.pictures)) : null,
  );
  // A session can have both: a question, and a flow that was started later
  let byFlow = Boolean(flow);
  const sync = (): void => {
    if (flowPart) flowPart.hidden = !byFlow;
    askedPart.hidden = byFlow;
    asked.disabled = byFlow;
  };
  const pick = (value: boolean, label: string): HTMLElement => {
    const r = h('input', { type: 'radio', name: 'case-what', value: value ? 'flow' : 'asked' });
    r.checked = value === byFlow;
    r.addEventListener('change', () => {
      byFlow = value;
      sync();
    });
    return h('label', {}, r, h('span', {}, label));
  };
  const both = flow && draft.asked ? h('div', { class: 'segmented case-what', role: 'radiogroup', 'aria-label': 'What is tried' }, pick(true, 'The flow it started'), pick(false, 'Its first message')) : null;
  sync();
  const body = h(
    'div',
    { class: 'dialog-body' },
    h('h2', { id: 'case-title' }, 'Save as a case'),
    h('p', { class: 'case-note' }, 'Silo asks this again when you run your cases, and holds the answer against yours.'),
    field('Name', name),
    both,
    flowPart,
    askedPart,
    field('What should the answer have been?', should),
    draft.project ? field('Kept in', h('span', { class: 'select' }, where, h('span', { class: 'select-chev', html: icon('chevron-down', 14) }))) : null,
    problem,
  );
  const form = h('form', {}, body, h('footer', { class: 'dialog-foot' }, h('span', { class: 'spacer' }), cancel, save));
  const dlg = h('dialog', { class: 'dialog case-dialog', 'aria-labelledby': 'case-title' }, form);
  let typed = false;
  dlg.addEventListener('input', () => (problem.hidden = typed = true));
  const leave = async (): Promise<void> => {
    if (!typed || (await d.confirm(DISCARD))) dlg.close();
  };
  cancel.addEventListener('click', () => void leave());
  formKeys(form, () => form.requestSubmit(), () => void leave());
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), void leave()));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    void rpc('cases.save', sessionId, {
      name: name.value,
      asked: asked.value,
      files: files.map((f) => f.querySelector('input')!).filter((b) => b.checked).map((b) => b.value),
      should: should.value,
      flow: byFlow,
      where: draft.project && where.value === 'project' ? 'project' : 'user',
    })
      .catch((err: unknown) => ({ ok: false as const, error: d.cleanError(err) }))
      .then((r) => {
        if (r.ok) {
          dlg.close();
          return d.saved(r.name, r.elsewhere === true);
        }
        problem.textContent = r.error;
        problem.hidden = false;
        save.disabled = false;
      });
  });
  dlg.addEventListener('close', () => {
    dlg.remove();
    d.afterClose();
  });
  document.body.append(dlg);
  d.hideBrowser();
  dlg.showModal();
  should.focus();
}
