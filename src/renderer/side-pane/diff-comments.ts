// Comments on the Diff pane's lines: the + beside a line, the box it opens, the comments under their lines, and the bar
// that sends them to the agent as one message. They are kept per session, in memory, until they are sent or removed.

import { escapeHtml } from '../dom.js';
import { icon } from '../icons.js';
import { commentsMessage, placeOf, type DiffComment, type Row } from './diff-comments-model.js';

export interface DiffCommentsOptions {
  /** The session on screen; its comments are the ones shown */
  sessionId: () => string;
  /** Sends the message (it waits in the queue during a run); false: it was not sent, and the comments stay */
  send: (text: string) => Promise<boolean>;
  /** The + went to a line: what else stands beside it follows */
  onLine: (line: HTMLElement) => void;
  /** The set of comments changed: the file list's counts */
  onChange: () => void;
}

/** The file whose diff is on screen */
interface Shown {
  path: string;
  relPath: string;
  rows: Row[];
  el: HTMLElement;
}

export interface DiffComments {
  /** The rows of `path` that hold a comment or the open box: a diff shows them whatever it folds away */
  keep(path: string, rows: Row[]): Set<number>;
  /** Puts the comments and the open box into a diff just rendered with `indexed` rows; `mount` brings the diff on screen (the focus in the old one is kept) */
  attach(shown: Shown, mount: () => void): void;
  /** The pane shows no diff with lines (a binary file, an error, another session) */
  detach(): void;
  /** The files listed now, in order: the bar counts and sends the comments on them */
  setFiles(paths: string[]): void;
  countOf(path: string): number;
  /** The bar with the count, Clear and Send; it follows the diff */
  bar: HTMLElement;
}

export function createDiffComments(o: DiffCommentsOptions): DiffComments {
  const bySession = new Map<string, DiffComment[]>();
  let files: string[] = [];
  let shown: Shown | null = null;
  let sending = false;
  let seq = 0;
  /** The open box: a new comment's (id null) or an existing one's. Its element lives on when the diff is drawn again. */
  let draft: { session: string; id: string | null; at: Omit<DiffComment, 'id' | 'text'>; el: HTMLElement; input: HTMLTextAreaElement } | null = null;

  const list = (): DiffComment[] => bySession.get(o.sessionId()) ?? [];
  const setList = (next: DiffComment[], session = o.sessionId()): void => {
    if (next.length) bySession.set(session, next);
    else bySession.delete(session);
  };
  /** The comments the bar speaks of: those on a file in the list, file by file, each file's in line order */
  const ready = (): DiffComment[] =>
    files.flatMap((f) =>
      list()
        .filter((c) => c.path === f)
        .sort((a, b) => a.no - b.no),
    );

  // ---------- The bar ----------

  const bar = document.createElement('div');
  bar.className = 'dc-bar';
  bar.hidden = true;
  bar.innerHTML =
    `<span class="dc-count" role="status"></span>` +
    `<button type="button" class="btn sm dc-clear">Clear</button>` +
    `<button type="button" class="btn sm primary dc-send" data-tip="Sends them as one message">Send to agent</button>`;
  const countEl = bar.querySelector<HTMLElement>('.dc-count')!;
  const sendBtn = bar.querySelector<HTMLButtonElement>('.dc-send')!;
  bar.querySelector<HTMLButtonElement>('.dc-clear')!.onclick = () => {
    const gone = new Set(ready().map((c) => c.id));
    setList(list().filter((c) => !gone.has(c.id)));
    changed();
  };
  sendBtn.onclick = () => void sendAll();

  async function sendAll(): Promise<void> {
    if (sending) return;
    closeDraft(true);
    const all = ready();
    if (!all.length) return;
    const session = o.sessionId();
    sending = true;
    sendBtn.disabled = true;
    try {
      if (!(await o.send(commentsMessage(all)))) return;
      const sent = new Set(all.map((c) => c.id));
      setList((bySession.get(session) ?? []).filter((c) => !sent.has(c.id)), session);
      changed();
    } finally {
      sending = false;
      sendBtn.disabled = false;
    }
  }

  function syncBar(): void {
    const n = ready().length;
    bar.hidden = n === 0;
    countEl.textContent = `${n} comment${n === 1 ? '' : 's'}`;
  }

  function changed(): void {
    draw();
    syncBar();
    o.onChange();
  }

  // ---------- The box ----------

  /** Closes the box; `keep`: what was typed becomes a comment (an emptied one is removed) */
  function closeDraft(keep: boolean): void {
    if (!draft) return;
    const d = draft;
    draft = null;
    d.el.remove();
    if (!keep) return;
    const text = d.input.value.trim();
    const all = bySession.get(d.session) ?? [];
    if (d.id === null) {
      if (text) setList([...all, { ...d.at, id: `c${++seq}`, text }], d.session);
    } else setList(text ? all.map((c) => (c.id === d.id ? { ...c, text } : c)) : all.filter((c) => c.id !== d.id), d.session);
  }

  function openDraft(at: Omit<DiffComment, 'id' | 'text'>, existing?: DiffComment): void {
    closeDraft(true);
    const el = document.createElement('div');
    el.className = 'dc-box';
    el.innerHTML =
      `<div class="field"><textarea rows="2" placeholder="What should change here?" aria-label="${escapeHtml(`Comment on ${at.kind === 'del' ? 'removed line' : 'line'} ${at.no}`)}"></textarea></div>` +
      `<div class="dc-actions"><button type="button" class="btn sm dc-cancel">Cancel</button><button type="button" class="btn sm primary dc-save">${existing ? 'Save' : 'Comment'}</button></div>`;
    const input = el.querySelector('textarea')!;
    const save = el.querySelector<HTMLButtonElement>('.dc-save')!;
    input.value = existing?.text ?? '';
    const sync = () => (save.disabled = !existing && !input.value.trim());
    sync();
    input.addEventListener('input', sync);
    const done = (keep: boolean) => {
      const { path, no, kind } = at;
      closeDraft(keep);
      changed();
      // The focus goes back to the line, so the keys go on from there
      const i = shown?.path === path ? shown.rows.findIndex((r) => r.no === no && (r.kind === 'del') === (kind === 'del')) : -1;
      moveTo(i >= 0 ? lineAt(i) : null, true);
    };
    save.onclick = () => done(true);
    el.querySelector<HTMLButtonElement>('.dc-cancel')!.onclick = () => done(false);
    el.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        done(false);
      } else if (e.key === 'Enter' && !e.shiftKey && e.target === input) {
        e.preventDefault();
        if (save.disabled) return;
        done(true);
        if (e.metaKey || e.ctrlKey) void sendAll();
      }
    });
    draft = { session: o.sessionId(), id: existing?.id ?? null, at, el, input };
    changed();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    el.scrollIntoView({ block: 'nearest' });
  }

  // ---------- The comments under their lines ----------

  const lineAt = (i: number): HTMLElement | null => shown?.el.querySelector<HTMLElement>(`.line[data-i="${i}"]`) ?? null;

  function card(c: DiffComment, gone: boolean): HTMLElement {
    const el = document.createElement('div');
    el.className = 'dc-card';
    el.dataset.id = c.id;
    el.innerHTML =
      (gone ? `<div class="dc-gone">The line changed: <code>${escapeHtml(c.line.trim() || `line ${c.no}`)}</code></div>` : '') +
      `<div class="dc-text">${escapeHtml(c.text)}</div>` +
      `<div class="dc-tools"><button type="button" class="icon-btn sm dc-edit" aria-label="Edit comment" data-tip="Edit">${icon('pencil', 14)}</button>` +
      `<button type="button" class="icon-btn sm dc-remove" aria-label="Remove comment" data-tip="Remove">${icon('x', 14)}</button></div>`;
    el.querySelector<HTMLButtonElement>('.dc-edit')!.onclick = () => openDraft({ path: c.path, relPath: c.relPath, kind: c.kind, no: c.no, line: c.line }, c);
    el.querySelector<HTMLButtonElement>('.dc-remove')!.onclick = () => {
      setList(list().filter((x) => x.id !== c.id));
      changed();
    };
    return el;
  }

  function draw(): void {
    if (!shown) return;
    const s = shown;
    const body = s.el.querySelector<HTMLElement>('.diff-body')!;
    const focused = draft && draft.el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    body.querySelectorAll('.dc-card').forEach((n) => n.remove());
    draft?.el.remove();
    /** Under a line, after what is there already; without a line, above the diff */
    const put = (el: HTMLElement, i: number) => {
      let after: Element | null = i >= 0 ? lineAt(i) : null;
      if (!after) {
        const first = [...body.children].find((n) => !n.matches('.dc-card'));
        body.insertBefore(el, first ?? null);
        return;
      }
      while (after.nextElementSibling?.matches('.dc-card, .dc-box')) after = after.nextElementSibling;
      after.after(el);
    };
    for (const c of list()) {
      if (c.path !== s.path || c.id === draft?.id) continue;
      const i = placeOf(s.rows, c);
      put(card(c, i < 0), i);
    }
    if (draft && draft.at.path === s.path && draft.session === o.sessionId()) {
      put(draft.el, placeOf(s.rows, draft.at));
      focused?.focus({ preventScroll: true });
    }
  }

  // ---------- The + beside a line ----------

  // One button for the whole diff: it goes to the line under the pointer, and with the keyboard ↑ and ↓ move it
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'dc-add';
  add.innerHTML = icon('plus', 12);

  let pointer = { x: -1, y: -1 };

  const rowOf = (line: HTMLElement): Row | undefined => shown?.rows[Number(line.dataset.i)];

  function moveTo(line: HTMLElement | null, focus = false): void {
    const r = line ? rowOf(line) : undefined;
    if (!line || !r) return;
    if (add.parentElement !== line) line.prepend(add);
    o.onLine(line);
    add.setAttribute('aria-label', `Comment on ${r.kind === 'del' ? 'removed line' : 'line'} ${r.no}: ${r.text.trim().slice(0, 80)}`);
    if (focus) {
      add.focus({ preventScroll: true });
      line.scrollIntoView({ block: 'nearest' });
    }
  }

  function commentOn(line: HTMLElement): void {
    const r = rowOf(line);
    if (!shown || !r || r.no === undefined) return;
    openDraft({ path: shown.path, relPath: shown.relPath, kind: r.kind, no: r.no, line: r.text });
  }

  add.onclick = () => {
    const line = add.closest<HTMLElement>('.line');
    if (line) commentOn(line);
  };
  add.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const lines = [...(shown?.el.querySelectorAll<HTMLElement>('.line[data-i]') ?? [])];
    const next = lines[lines.indexOf(add.closest<HTMLElement>('.line')!) + (e.key === 'ArrowDown' ? 1 : -1)];
    e.preventDefault();
    if (next) moveTo(next, true);
  });

  return {
    keep(path, rows) {
      const at = new Set<number>();
      for (const c of list()) if (c.path === path) at.add(placeOf(rows, c));
      if (draft?.at.path === path) at.add(placeOf(rows, draft.at));
      at.delete(-1);
      return at;
    },
    attach(next, mount) {
      const typing = !!draft && draft.el.contains(document.activeElement);
      const hadFocus = document.activeElement === add;
      const was = hadFocus ? Number(add.closest<HTMLElement>('.line')?.dataset.i) : -1;
      // A box left open in another session, or on another file, becomes a comment there
      if (draft && (draft.session !== o.sessionId() || draft.at.path !== next.path)) {
        closeDraft(true);
        syncBar();
        o.onChange();
      }
      shown = next;
      mount();
      const body = next.el.querySelector<HTMLElement>('.diff-body')!;
      body.addEventListener('mouseover', (e) => {
        // A line that scrolled under a resting pointer does not take the button from the keyboard; a moved pointer does
        const still = e.clientX === pointer.x && e.clientY === pointer.y;
        pointer = { x: e.clientX, y: e.clientY };
        if (still && document.activeElement === add) return;
        moveTo((e.target as HTMLElement).closest<HTMLElement>('.line[data-i]'));
      });
      body.addEventListener('click', (e) => {
        const ln = (e.target as HTMLElement).closest<HTMLElement>('.line[data-i] > .ln');
        if (ln) commentOn(ln.parentElement!);
      });
      const first = next.rows.findIndex((r) => r.kind !== 'ctx');
      moveTo(lineAt(Math.max(0, was >= 0 ? was : first)) ?? body.querySelector<HTMLElement>('.line[data-i]'), hadFocus);
      draw();
      if (typing) draft?.input.focus({ preventScroll: true });
      syncBar();
    },
    detach() {
      if (draft) {
        closeDraft(true);
        o.onChange();
      }
      shown = null;
      syncBar();
    },
    setFiles(paths) {
      files = paths;
      syncBar();
    },
    countOf: (path) => list().filter((c) => c.path === path).length,
    bar,
  };
}
