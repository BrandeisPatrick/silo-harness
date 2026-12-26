// The commit form of the Diff pane: the files to commit, the message (the session's model writes a first one), the branch,
// and the bar that says what became of it. It takes the place of the list and the diff while it is open.

import type { CommitFile, CommitInfo, CommitRequest, CommitResult, PullRequestResult } from '../../shared/commit';
import { bus } from '../bus.js';
import { basename, dirname, escapeHtml } from '../dom.js';
import { icon } from '../icons.js';
import { statHtml } from '../widgets/index.js';

/** The app's side of it (app/commit.ts): each call names the session and the repository it is about */
export interface CommitSource {
  info(session: string, root?: string): Promise<CommitInfo | null>;
  suggest(session: string, files: string[], root: string): Promise<string>;
  run(req: CommitRequest): Promise<CommitResult>;
  pullRequest(session: string, root: string): Promise<PullRequestResult>;
}

export interface CommitFormOptions {
  source: () => CommitSource;
  /** The session on screen */
  sessionId: () => string;
  /** The form opened or closed */
  onOpen: (open: boolean) => void;
  /** Something was committed: the list is read again */
  onCommitted: () => void;
  openLink: (url: string) => void;
  focusComposer: () => void;
  cleanError: (err: unknown) => string;
}

export interface CommitForm {
  /** The button that stands over the file list; hidden when there is nothing to do */
  button: HTMLButtonElement;
  el: HTMLElement;
  /** "Committed 3 files to main", with what can follow */
  bar: HTMLElement;
  /** Looks at the repository again */
  refresh(): Promise<void>;
  isOpen(): boolean;
  /** Opens it, with this message when there is one, once `ready` has brought the pane on screen. False: there is nothing to commit. */
  start(message: string, ready: () => void): Promise<boolean>;
  close(): void;
  /** Another session: nothing of this one stays */
  reset(): void;
}

const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`;

/** "silo/say-three" from "Say three": the branch a pull request from the main one needs */
export function branchFor(message: string): string {
  const words = message.split('\n')[0].normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let out = '';
  for (const w of words) {
    if (out && out.length + w.length > 40) break;
    out = out ? `${out}-${w}` : w.slice(0, 40);
  }
  return `silo/${out || 'changes'}`;
}

export function createCommitForm(o: CommitFormOptions): CommitForm {
  let info: CommitInfo | null = null;
  /** The session `info` is about, and a number that each switch of session bumps: what an answer still belongs to */
  let owner = '';
  let shown = 0;
  let open = false;
  let busy = false;
  /** The form was opened with its button, not from the chat: who leaves it without a commit goes back there */
  let byButton = false;
  /** Files the user unticked (or, for one that looks like it holds secrets, did not tick) */
  let off = new Set<string>();
  let on = new Set<string>();
  /** The message box holds the user's own words: a suggestion does not replace them */
  let typed = false;
  let asked = 0;
  let token = 0;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn sm commit-open';
  button.hidden = true;

  const el = document.createElement('form');
  el.className = 'commit-form';
  el.hidden = true;
  el.setAttribute('aria-label', 'Commit');
  el.innerHTML =
    `<div class="commit-head"><h3>Commit changes</h3><button type="button" class="icon-btn sm commit-close" aria-label="Close" data-tip="Close" data-tip-kbd="esc">${icon('x', 16)}</button></div>` +
    `<div class="commit-body">` +
    `<div class="commit-note commit-stop" role="alert" hidden></div>` +
    `<div class="field commit-repository" hidden><label class="field-label" for="commit-repository">Repository</label><span class="select"><select id="commit-repository"></select><span class="select-chev">${icon('chevron-down', 14)}</span></span></div>` +
    `<div class="field commit-message"><label class="field-label" for="commit-message">Message</label><textarea id="commit-message" rows="5" spellcheck="true"></textarea>` +
    `<button type="button" class="btn sm commit-suggest">${icon('sparkles', 14)}<span>Write it for me</span></button></div>` +
    `<div class="field"><label class="field-label" for="commit-branch">Branch</label><input id="commit-branch" type="text" spellcheck="false" autocomplete="off"><p class="commit-hint" id="commit-branch-hint"></p></div>` +
    `<div class="field"><div class="commit-files-head"><span class="field-label commit-count"></span><button type="button" class="link-btn commit-all"></button></div><div class="commit-files" role="group" aria-label="Files to commit"></div></div>` +
    `<div class="commit-note commit-hooks" hidden></div>` +
    `</div>` +
    `<div class="commit-error" role="alert" hidden><div class="commit-error-text"></div><pre class="commit-output" hidden></pre></div>` +
    `<div class="commit-foot"><button type="submit" class="btn primary commit-go">Commit</button><button type="button" class="btn commit-pr">${icon('git-pull-request', 14)}<span>Commit and open pull request</span></button></div>`;
  const $ = <T extends HTMLElement>(sel: string): T => el.querySelector<T>(sel)!;
  const messageEl = $<HTMLTextAreaElement>('#commit-message');
  const branchEl = $<HTMLInputElement>('#commit-branch');
  const repoEl = $<HTMLSelectElement>('#commit-repository');
  const goBtn = $<HTMLButtonElement>('.commit-go');
  const prBtn = $<HTMLButtonElement>('.commit-pr');
  const suggestBtn = $<HTMLButtonElement>('.commit-suggest');

  const bar = document.createElement('div');
  bar.className = 'du-bar commit-bar';
  bar.hidden = true;
  bar.innerHTML = `<span class="du-said" role="status"></span><button type="button" class="btn sm commit-bar-go"></button><button type="button" class="icon-btn sm commit-bar-close" aria-label="Dismiss" data-tip="Dismiss">${icon('x', 14)}</button>`;
  bar.querySelector<HTMLButtonElement>('.commit-bar-close')!.onclick = () => (bar.hidden = true);
  const barGo = bar.querySelector<HTMLButtonElement>('.commit-bar-go')!;

  const ticked = (f: CommitFile): boolean => (f.secret ? on.has(f.path) : !off.has(f.path));
  const chosen = (): CommitFile[] => (info?.files ?? []).filter(ticked);
  const branch = (): string => branchEl.value.trim();
  const isNew = (): boolean => !!branch() && branch() !== info?.branch;
  /** A pull request goes from a branch of its own */
  const needsBranch = (): boolean => !branch() || branch() === info?.main;

  /** A line at the bottom of the pane, with one thing to do next */
  function say(html: string, next?: { label: string; run: () => void }): void {
    bar.querySelector('.du-said')!.innerHTML = html;
    barGo.hidden = !next;
    barGo.disabled = false;
    if (next) {
      barGo.textContent = next.label;
      barGo.onclick = next.run;
    }
    bar.hidden = false;
  }

  function showError(error: string | null, output?: string): void {
    $('.commit-error').hidden = error === null;
    $('.commit-error-text').textContent = error ?? '';
    const pre = $('.commit-output');
    pre.hidden = !output;
    pre.textContent = output ?? '';
    pre.scrollTop = pre.scrollHeight;
  }

  function syncFoot(): void {
    const n = chosen().length;
    const ready = !busy && !info?.unfinished && n > 0 && !!messageEl.value.trim();
    goBtn.disabled = !ready;
    prBtn.disabled = !ready;
    prBtn.hidden = !info?.github || !info.main;
    suggestBtn.hidden = !!messageEl.value.trim() || asked > 0;
    suggestBtn.disabled = busy || !n;
    messageEl.placeholder = asked ? 'Writing a message…' : 'What does this change do?';
    messageEl.classList.toggle('is-asking', asked > 0);
    $('.commit-count').textContent = `${n} of ${files(info?.files.length ?? 0)}`;
    const all = (info?.files ?? []).filter((f) => !f.secret);
    $('.commit-all').textContent = all.every(ticked) ? 'None' : 'All';
    $('#commit-branch-hint').textContent = isNew() ? `A new branch${info?.branch ? `, from ${info.branch}` : ''}.` : info?.branch ? 'The branch you are on.' : 'You are on no branch. Name one to keep the commit on it.';
  }

  function draw(): void {
    if (!info) return;
    const box = $('.commit-files');
    const scroll = box.scrollTop;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.file;
    box.innerHTML = info.files
      .map((f) => {
        const dir = dirname(f.path).replace(/\/$/, '');
        const stat = f.additions || f.deletions ? statHtml(f.additions, f.deletions) : '';
        return (
          `<label class="commit-file ${f.status}" title="${escapeHtml(f.path)}"><input type="checkbox" data-file="${escapeHtml(f.path)}"${ticked(f) ? ' checked' : ''}${busy ? ' disabled' : ''}>` +
          `<span class="change-name"><span class="change-base">${escapeHtml(basename(f.path))}</span>${dir ? `<span class="change-dir">${escapeHtml(dir)}</span>` : ''}</span>` +
          (f.secret ? `<span class="commit-secret">may hold secrets</span>` : '') +
          `<span class="change-stat">${stat}</span></label>`
        );
      })
      .join('');
    box.scrollTop = scroll;
    if (focused) box.querySelector<HTMLElement>(`[data-file="${CSS.escape(focused)}"]`)?.focus();
    $('.commit-repository').hidden = !info.repositories.length;
    repoEl.innerHTML = info.repositories.map((r) => `<option value="${escapeHtml(r.root)}"${r.root === info!.root ? ' selected' : ''}${r.files ? '' : ' disabled'}>${escapeHtml(basename(r.root))} (${files(r.files)})</option>`).join('');
    repoEl.disabled = busy;
    const stop = $('.commit-stop');
    stop.hidden = !info.unfinished;
    stop.textContent = info.unfinished ? `Git is in the middle of ${info.unfinished} here. Finish it first.` : '';
    const hooks = $('.commit-hooks');
    hooks.hidden = !info.hooks.length;
    hooks.textContent = info.hooks.length ? `${info.hooks.join(', ')} changed and runs when you commit. Read it first.` : '';
    syncFoot();
  }

  function setBusy(v: boolean, label?: string): void {
    busy = v;
    messageEl.readOnly = v;
    branchEl.readOnly = v;
    for (const b of [goBtn, prBtn]) b.classList.toggle('is-busy', v);
    goBtn.textContent = v ? (label ?? 'Committing…') : 'Commit';
    draw();
  }

  async function suggest(): Promise<void> {
    const mine = ++token;
    const root = info!.root;
    asked = mine;
    syncFoot();
    let text = '';
    let failed = '';
    try {
      text = await o.source().suggest(owner, chosen().map((f) => f.path), root);
      if (!text) failed = 'The model wrote no message. Write one yourself.';
    } catch (err) {
      failed = `No message from the model: ${o.cleanError(err)}`;
    }
    if (mine !== asked) return;
    asked = 0;
    if (open && !typed && !messageEl.value.trim()) {
      if (text) messageEl.value = text;
      else showError(failed);
    }
    syncFoot();
  }

  /** Another repository's files: nothing of the one before stays, but the user's own message */
  function begin(): void {
    if (!info) return;
    asked = 0;
    showError(null);
    off = new Set();
    on = new Set();
    if (!typed) messageEl.value = '';
    branchEl.value = info.branch ?? '';
    draw();
    if (!typed && info.suggests && chosen().length && !info.unfinished) void suggest();
  }

  function show(message = '', fromButton = false): void {
    if (!info?.files.length) return;
    open = true;
    byButton = fromButton;
    bar.hidden = true;
    typed = !!message;
    messageEl.value = message;
    begin();
    el.hidden = false;
    o.onOpen(true);
    messageEl.focus();
  }

  /** `next`: where whoever was in the form goes on, 'back' where it was opened from; not said, the focus is no matter of ours */
  function close(next?: 'chat' | 'back'): void {
    if (!open) return;
    open = false;
    asked = 0;
    // (a commit that took a while: its form was off, and the user may be somewhere else by now)
    const here = el.contains(document.activeElement) || document.activeElement === document.body;
    el.hidden = true;
    o.onOpen(false);
    if (!next || !here) return;
    if (next === 'back' && byButton) button.focus();
    else o.focusComposer();
  }

  /** `mine`: what was shown when the user asked for it (a commit before it may have taken a while) */
  async function openPullRequest(session: string, root: string, mine = shown): Promise<void> {
    if (mine === shown) barGo.disabled = true;
    let r: PullRequestResult;
    try {
      r = await o.source().pullRequest(session, root);
    } catch (err) {
      r = { ok: false, error: o.cleanError(err) };
    }
    if (mine !== shown) {
      // The user went on to another session: its own transcript says it
      bus.emit('notice', session, r.ok ? `${r.existed ? 'Pushed to' : 'Opened'} pull request #${basename(r.url)}: ${r.url}` : `No pull request: ${r.error}`, r.ok ? 'notice' : 'error');
      return;
    }
    void refresh();
    if (!r.ok) {
      say(`<span class="commit-bad" title="${escapeHtml(r.output ?? r.error)}">${escapeHtml(r.error)}</span>`, { label: 'Try again', run: () => void openPullRequest(session, root) });
      return;
    }
    const url = r.url;
    say(r.existed ? `Pushed to pull request #${escapeHtml(basename(url))}` : `Opened pull request #${escapeHtml(basename(url))}`, { label: 'View', run: () => o.openLink(url) });
  }

  async function commit(thenPullRequest: boolean): Promise<void> {
    if (busy || goBtn.disabled || !info) return;
    if (thenPullRequest && needsBranch()) {
      branchEl.value = branchFor(messageEl.value);
      syncFoot();
      $('#commit-branch-hint').textContent = `A pull request needs a branch of its own. Change the name if you like, then press again.`;
      branchEl.focus();
      branchEl.select();
      return;
    }
    showError(null);
    // Read now: a hook can take a while, and the pane may show another session's repository by the time it is done
    const session = owner;
    const mine = shown;
    const { github, main, root } = info;
    setBusy(true);
    let r: CommitResult;
    try {
      r = await o.source().run({ session, root, files: chosen().map((f) => f.path), message: messageEl.value, branch: branch() });
    } catch (err) {
      r = { ok: false, error: o.cleanError(err) };
    }
    if (mine !== shown) {
      bus.emit('notice', session, r.ok ? `Committed ${files(r.files)}${r.branch ? ` to ${r.branch}` : ''} (${r.hash}).` : `Not committed: ${r.error}`, r.ok ? 'notice' : 'error');
      if (r.ok && thenPullRequest) await openPullRequest(session, root, mine);
      return;
    }
    setBusy(false);
    if (!r.ok) {
      showError(r.error, r.output);
      void refresh();
      return;
    }
    const said = `Committed ${files(r.files)}${r.branch ? ` to ${escapeHtml(r.branch)}` : ''} <span class="commit-hash">${escapeHtml(r.hash)}</span>`;
    close('chat');
    o.onCommitted();
    if (thenPullRequest) {
      say(`${said}. Opening the pull request…`);
      await openPullRequest(session, root, mine);
    } else say(said, github && r.branch && r.branch !== main ? { label: 'Open pull request', run: () => void openPullRequest(session, root) } : undefined);
  }

  async function refresh(): Promise<void> {
    const session = o.sessionId();
    const mine = shown;
    // (an open form stays with its repository)
    const next = await o.source().info(session, open ? info?.root : undefined).catch(() => null);
    if (mine !== shown || session !== o.sessionId()) return;
    info = next;
    owner = session;
    const n = next?.files.length ?? 0;
    // Nothing left to commit, but commits that no pull request has yet
    const waiting = !n && !!next?.github && next.ahead > 0 && !!next.branch && next.branch !== next.main;
    button.hidden = !n && !waiting;
    button.innerHTML = waiting ? `${icon('git-pull-request', 14)}<span>Open pull request</span>` : `<span>Commit…</span>`;
    button.onclick = waiting ? () => (say('Opening the pull request…'), void openPullRequest(session, next!.root)) : () => show('', true);
    if (!open || busy) return;
    if (n) draw();
    else close('chat');
  }

  el.addEventListener('submit', (e) => {
    e.preventDefault();
    void commit(false);
  });
  prBtn.onclick = () => void commit(true);
  suggestBtn.onclick = () => {
    typed = false;
    void suggest();
  };
  $<HTMLButtonElement>('.commit-close').onclick = () => close('back');
  $<HTMLButtonElement>('.commit-all').onclick = () => {
    const all = (info?.files ?? []).filter((f) => !f.secret);
    off = all.every(ticked) ? new Set(all.map((f) => f.path)) : new Set();
    if (off.size) on = new Set();
    draw();
  };
  $('.commit-files').addEventListener('change', (e) => {
    const box = e.target as HTMLInputElement;
    const f = info?.files.find((x) => x.path === box.dataset.file);
    if (!f) return;
    if (f.secret) box.checked ? on.add(f.path) : on.delete(f.path);
    else box.checked ? off.delete(f.path) : off.add(f.path);
    syncFoot();
  });
  messageEl.addEventListener('input', () => {
    typed = true;
    asked = 0;
    syncFoot();
  });
  branchEl.addEventListener('input', syncFoot);
  repoEl.addEventListener('change', async () => {
    const root = repoEl.value;
    const mine = shown;
    const next = await o.source().info(owner, root).catch(() => null);
    if (!open || busy || mine !== shown || next?.root !== root) return draw();
    info = next;
    begin();
  });
  el.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) close('back');
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void commit(false);
    }
  });

  return {
    button,
    el,
    bar,
    refresh,
    isOpen: () => open,
    async start(message, ready) {
      const mine = shown;
      await refresh();
      if (mine !== shown || !info?.files.length) return false;
      ready();
      if (!open) show(message);
      else messageEl.focus();
      return true;
    },
    close: () => close(),
    reset() {
      shown++;
      // (a commit under way goes on; its session's transcript says how it went)
      if (busy) setBusy(false);
      close();
      bar.hidden = true;
      button.hidden = true;
      info = null;
    },
  };
}
