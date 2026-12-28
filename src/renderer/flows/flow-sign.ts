// What a person signs, at the step that waits: the question, the results as Markdown (a long one folded), the changed
// files, Approve, and Send back with a note. For what could not be done the two are Go on without it, and Try again with
// or without a note; to end the run stands beside them. The answer names the state it is for (its hash). When that state changed
// in the meantime the new one is shown, a note that was begun stays, and a line says so.

import type { FlowFileChange, FlowSignoff } from '../../shared/flows';
import { basename, dirname, escapeHtml, h } from '../dom.js';
import { icon } from '../icons.js';
import { renderMarkdown } from '../markdown.js';
import { beforeText } from './run-names.js';

/** A result higher than this is folded */
const FOLD = 240;
const FILES_SHOWN = 6;
const FOLDERS_SHOWN = 4;
/** Of what others changed: so many of them, and so many names each */
const OTHERS_SHOWN = 3;
const THEIRS_SHOWN = 4;
/** Of the whole list: so many lines at once, and the next ones when somebody scrolls there */
const LINES = 400;
const HOW = { changed: '', new: 'new', deleted: 'deleted', unseen: 'not looked at' };
/** After the content changed under the pointer, a click meant for what stood there before is not taken */
const SETTLE_MS = 700;

export interface SignDeps {
  /** Sends the answer; false: it was not taken (the caller shows the new state, or an error through `fail`) */
  answer(a: { step: string; hash: string; approve: boolean; note?: string }): Promise<boolean>;
  /** These files, and no others, are left out of what is signed; false as for `answer` */
  leaveOut(a: { step: string; hash: string; files: string[] }): Promise<boolean>;
  showDiff(): void;
  /** Ends the run, which it asks about first */
  end(): void;
  /** Every changed file; null: they are not to be had */
  changed(): Promise<FlowFileChange[] | null>;
}

export function createSignForm({ answer, leaveOut, showDiff, end: endRun, changed: allChanged }: SignDeps) {
  let shown: FlowSignoff | null = null;
  /** The run it is of: two runs may ask with the same hash, where nothing but their question tells them apart */
  let run = '';
  let changedAt = 0;
  let busy = false;
  /** Who may sign, as it is said now */
  let whoKey = '';
  /** The state that was answered: until the run goes on, the form stays as it is, without its buttons' use */
  let answered = '';

  const changed = h('p', { class: 'flow-changed', role: 'status' });
  const body = h('div', { class: 'flow-sign-body' });
  const approve = h('button', { type: 'button', class: 'btn sm flow-approve' }, 'Approve');
  const back = h('button', { type: 'button', class: 'btn sm' }, 'Send back…');
  const end = h('button', { type: 'button', class: 'btn sm flow-end' }, 'End run');
  end.onclick = endRun;
  const actions = h('div', { class: 'flow-actions' }, approve, back, end);
  const note = h('textarea', { rows: 3, 'aria-label': 'What should be different', placeholder: 'What should be different?' });
  const send = h('button', { type: 'submit', class: 'btn sm flow-approve' }, 'Send back');
  const cancel = h('button', { type: 'button', class: 'btn sm' }, 'Cancel');
  const form = h('form', { class: 'flow-back field' }, note, h('div', { class: 'flow-actions' }, send, cancel));
  const error = h('p', { class: 'flow-error', role: 'alert' });
  /** They signed this in the run before, which does not count here */
  const before = h('p', { class: 'flow-before' });
  /** What the run went on without: above every signature after that */
  const through = h('div', { class: 'flow-through' });
  /** Above the buttons: the last thing to read before a signature */
  const uncovered = h('p', { class: 'flow-uncovered' });
  /** Files a program keeps writing: under the line that says they changed, a button for each to sign without it */
  const may = h('div', { class: 'flow-may-leave' });
  const outWords = h('span', {});
  const takeBack = h('button', { type: 'button', class: 'flow-text-btn' }, 'Sign with it after all');
  const out = h('p', { class: 'flow-left-out' }, outWords, ' ', takeBack);
  /** What others changed meanwhile. It may grow while one reads, and is nothing they sign for */
  const others = h('div', { class: 'flow-others' });
  let othersKey = '';
  const el = h('div', { class: 'flow-sign' }, changed, may, body, others, out, before, through, uncovered, form, actions, error);
  form.hidden = error.hidden = changed.hidden = may.hidden = others.hidden = out.hidden = uncovered.hidden = true;

  /** The question is what becomes of a step that could not be done */
  const undone = (): boolean => shown?.why === 'stuck';

  /** The same two answers, by what they do here */
  function name(): void {
    const them = (shown?.shows.length ?? 0) > 1;
    approve.textContent = undone() ? `Go on without ${them ? 'them' : 'it'}` : 'Approve';
    back.textContent = undone() ? `Try ${them ? 'these ' : ''}again…` : 'Send back…';
    send.textContent = undone() ? 'Try again' : 'Send back';
    note.placeholder = undone() ? `What ${them ? 'they need' : 'it needs'} to know, if anything` : 'What should be different?';
    note.setAttribute('aria-label', note.placeholder);
    // Trying again is what one wants first: it stands first, and has the accent
    if (undone()) actions.prepend(back);
    else actions.prepend(approve);
    back.classList.toggle('flow-approve', undone());
    approve.classList.toggle('flow-approve', !undone());
    end.hidden = !undone();
  }

  function sync(): void {
    for (const b of [approve, back, end, takeBack, ...may.querySelectorAll('button')]) b.disabled = busy;
    send.disabled = busy || (!undone() && !note.value.trim());
    note.readOnly = busy;
  }

  async function give(ok: boolean): Promise<void> {
    if (!shown || busy || performance.now() - changedAt < SETTLE_MS) return;
    busy = true;
    error.hidden = true;
    sync();
    const { step, hash } = shown;
    const of = run;
    const taken = await answer({ step, hash, approve: ok, ...(ok ? {} : { note: note.value.trim() }) });
    // (they went on to another run meanwhile)
    if (of !== run) return;
    if (taken) answered = hash;
    else busy = false;
    sync();
  }

  const outOf = (s: FlowSignoff | null): string[] => (s?.out ?? []).map((x) => x.name);

  /** All that is to be left out from now on */
  async function leave(names: string[]): Promise<void> {
    if (!shown || busy || performance.now() - changedAt < SETTLE_MS) return;
    busy = true;
    error.hidden = true;
    sync();
    const { step, hash } = shown;
    const of = run;
    await leaveOut({ step, hash, files: names });
    if (of !== run) return;
    // (what there is to sign now may be on the page already, or come in a moment)
    busy = false;
    sync();
    if (el.contains(document.activeElement) || document.activeElement === document.body) (!out.hidden && !takeBack.hidden ? takeBack : approve.hidden ? back : approve).focus();
  }
  takeBack.onclick = () => void leave([]);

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

  function files(s: FlowSignoff): HTMLElement | null {
    const { files: named = [], how = {}, folders = [], more = 0, left = 0 } = s;
    const total = named.length + folders.reduce((n, x) => n + x.files, 0) + more;
    if (!total && !left) return null;
    const line = (f: string, ...words: string[]): HTMLElement => {
      const dir = dirname(f).replace(/\/$/, '');
      const said = words.filter(Boolean).join(', ');
      return h('li', { title: f, html: `<span class="change-base">${escapeHtml(basename(f))}</span>${dir ? `<span class="change-dir">${escapeHtml(dir)}</span>` : ''}${said ? `<span class="flow-how">${escapeHtml(said)}</span>` : ''}` });
    };
    const number = (n: number): string => n.toLocaleString('en-US');
    const some = folders.slice(0, FOLDERS_SHOWN);
    const rest = total - Math.min(named.length, FILES_SHOWN) - some.reduce((n, x) => n + x.files, 0);
    const ul = h(
      'ul',
      {},
      ...named.slice(0, FILES_SHOWN).map((f) => line(f, how[f] ?? '')),
      ...some.map((x) => h('li', { class: 'flow-folder', title: x.folder, html: `<span class="change-base">${escapeHtml(x.folder)}</span><span class="flow-how">${number(x.files)} files git ignores, changed</span>` })),
      ...(rest ? [h('li', { class: 'flow-rest' }, `and ${number(rest)} more`)] : []),
    );
    const link = h('button', { type: 'button', class: 'flow-text-btn', html: `${icon('file-diff', 14)}<span>See the changes</span>` });
    link.onclick = showDiff;
    const SHOW = total ? `Show all ${number(total)} files` : 'Show the folders';
    const whole = h('button', { type: 'button', class: 'flow-text-btn', 'aria-expanded': 'false' }, SHOW);
    whole.hidden = !rest && !folders.length && !left;
    const all = h('ul', { class: 'flow-all', tabindex: 0, role: 'list', 'aria-label': 'All changed files' });
    all.hidden = true;
    let list: FlowFileChange[] = [];
    const next = (): void => {
      if (all.children.length < list.length) all.append(...list.slice(all.children.length, all.children.length + LINES).map((f) => line(f.name, HOW[f.how], f.out ? 'left out' : f.by ? `by ${f.by}` : f.ignored ? 'git ignores it' : '')));
    };
    all.onscroll = () => {
      if (all.scrollTop + all.clientHeight * 2 > all.scrollHeight) next();
    };
    whole.onclick = async () => {
      if (!list.length) list = (await allChanged()) ?? [];
      if (!list.length) {
        error.textContent = "The whole list can't be read any more. Send it back, and the next signature has one.";
        error.hidden = false;
        return;
      }
      if (!all.children.length) next();
      const open = all.hidden;
      all.hidden = !open;
      ul.hidden = open;
      whole.textContent = open ? 'Show fewer' : SHOW;
      whole.setAttribute('aria-expanded', String(open));
    };
    return h('section', { class: 'flow-files', 'aria-label': 'Changed files' }, h('h4', {}, `${number(total)} changed file${total === 1 ? '' : 's'}`), ul, all, h('div', { class: 'flow-files-more' }, whole, link));
  }

  /** Two facts and who signs, a line each; without Approve for whoever may not */
  function drawWho(s: FlowSignoff): void {
    const lines = [s.flowNow, s.uncovered, s.twice, s.mayNot].filter((x): x is string => !!x);
    const key = lines.join('\n');
    if (key === whoKey) return;
    whoKey = key;
    uncovered.replaceChildren(...lines.map((x) => h('span', {}, x)));
    uncovered.hidden = !lines.length;
    approve.hidden = !!s.mayNot;
    // (what is left out is for whoever signs to say)
    may.hidden = !!s.mayNot || !s.mayLeave;
    takeBack.hidden = !!s.mayNot;
  }

  function drawOthers(all: FlowSignoff['others'] = []): void {
    const key = JSON.stringify(all);
    if (key === othersKey) return;
    othersKey = key;
    others.hidden = !all.length;
    const rest = all.length - OTHERS_SHOWN;
    others.replaceChildren(
      ...all.slice(0, OTHERS_SHOWN).map(({ by, files: theirs, more = 0 }) => {
        const left = theirs.length - THEIRS_SHOWN + more;
        const names = `${theirs.slice(0, THEIRS_SHOWN).join(', ')}${left > 0 ? ` and ${left.toLocaleString('en-US')} more` : ''}`;
        return h('p', { title: theirs.join('\n') }, h('span', {}, `Changed meanwhile by ${by}: `), names);
      }),
      ...(all.length ? [h('p', {}, h('span', {}, `${rest > 0 ? `${rest} other${rest === 1 ? '' : 's'} changed files too. ` : ''}You don't sign for these.`))] : []),
    );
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
    /** The state to sign of the run `of`; the same one again changes nothing (false) */
    show(next: FlowSignoff, of: string): boolean {
      drawOthers(next.others);
      drawWho(next);
      const other = run !== of;
      if (!other && shown?.hash === next.hash && shown.step === next.step) return false;
      // A new state of what is being read; not one that comes after an answer
      const again = !other && shown?.step === next.step && answered !== shown.hash;
      // …and nothing but what they left out themselves is new in it
      const own = again && !next.since && outOf(shown).join('\0') !== outOf(next).join('\0');
      answered = '';
      busy = false;
      shown = next;
      // (nor does a click that was meant for the run before sign this one)
      changedAt = again || (other && run) ? performance.now() : 0;
      run = of;
      const mayLeave = next.mayLeave ?? [];
      changed.hidden = (!again || own) && !mayLeave.length;
      changed.textContent = changed.hidden ? '' : `${next.since ?? 'Something changed'} since you looked, so this is new. Read it before you sign.`;
      may.hidden = !mayLeave.length || !!next.mayNot;
      may.replaceChildren(
        h('span', {}, `Git ignores ${mayLeave.length === 1 ? 'this file' : 'these files'}. If a program keeps writing there, sign without it:`),
        ...mayLeave.map((f) => {
          const b = h('button', { type: 'button', class: 'flow-text-btn', title: f }, `Leave out ${f}`);
          b.onclick = () => void leave([...outOf(next), f]);
          return b;
        }),
      );
      out.hidden = !next.out;
      outWords.textContent = next.out ? `Left out: ${outOf(next).join(', ')}. You don't sign for what is in ${next.out.length === 1 ? 'it' : 'them'}, and the record says so.` : '';
      takeBack.textContent = `Sign with ${(next.out?.length ?? 0) > 1 ? 'them' : 'it'} after all`;
      error.hidden = true;
      const list = files(next);
      body.replaceChildren(
        ...(next.text.trim() ? [h('div', { class: 'md', html: renderMarkdown(next.text) })] : []),
        ...next.shows.map(result),
        ...(list ? [list] : []),
      );
      through.replaceChildren(...(next.through ?? []).map((line) => h('p', {}, line)));
      through.hidden = !next.through;
      before.textContent = next.before ? beforeText(next.before, Date.now()) : '';
      before.hidden = !next.before;
      name();
      if (!again) sendingBack(false, true);
      sync();
      return true;
    },
    focus: () => (!form.hidden ? note : undone() || approve.hidden ? back : approve).focus(),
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
