// Approval card, as Claude Code draws it: the question as the title in a header band; what the call does (its own
// description) and why it stopped to ask in muted text; the command or the change; Deny and "Allow once ⌘↵" on the
// right, with ⌄ for the wider scopes. ⌘↵ allows once and Esc denies, from the chat bar too; the wider scopes (A, P, S)
// need the focus on the card, so that no letter of a message ever answers it (waitingKeys below). Once decided the card goes
// and the call's own row says what was decided (a call without a row keeps a one-line decided card). A browser card
// shows the action, the model's reason in grey under it, a browser_eval's code, and the amber note of a sensitive site.

import type { AgentEvent, AppConfig, ApprovalScope, PermissionMode, QuestionAnswer, SiloHarnessApi } from '../../shared/types';
import { changeNote, changeRows, lineDiff, numberRows, parseEditPreview, renderDiff } from '../widgets/index.js';
import { basename, cardPlace, chatHasKeys, composerListOpen, composerWords, escapeHtml, h, isTextField } from '../dom.js';
import { highlight } from '../highlight.js';
import { icon } from '../icons.js';
import { cardRead, cardShown, closeMenu, flowChange, isMenuOpen, menuAnchoredTo, openMenu, yesByKey } from '../widgets/index.js';
import { createQuestionCard, unfinishedAnswers } from './questions.js';
import { savedRule } from './saved-rule.js';
import { approvalList } from './approval-list.js';
import { agentApproval, browserApproval, browserDecision } from './tool-labels.js';
import { argsListHtml, argsObject } from '../mcp/index.js';
import { documentLines, isEdit, isWrite, mcpParts } from './labels.js';
import { displayPath, linkPath } from './paths.js';
import { fileLines } from './blocks.js';
import { approvalTitle, editStartLine, type ToolCard } from './tool-card.js';

/** What a card needs of the window, wherever it is shown */
export interface CardDeps {
  input: HTMLTextAreaElement;
  api: Pick<SiloHarnessApi, 'respondApproval' | 'respondQuestion' | 'getConfig'>;
  /** Where an answer's mode switch is kept (the window's config) */
  setConfig(next: AppConfig): void;
  currentMode(): PermissionMode;
  applyConfigToUi(): void;
  announceMode(before: PermissionMode): void;
  /** A project rule was saved: Settings → Permissions shows it */
  refreshRules(): Promise<unknown>;
  dialogOpen(): boolean;
  /** Nothing typed and nothing attached: ↓ moves onto the card */
  composerEmpty(): boolean;
  systemMessage(text: string, kind: 'error'): void;
  cleanError(err: unknown): string;
}

export interface ApprovalsDeps extends CardDeps {
  /** The row of the call the card belongs to, when it is still running */
  lastCard(): ToolCard | null;
  /** The row of a call by its id (calls that run together each get their own card on their own row) */
  cardFor?(id: string): ToolCard | undefined;
  addNode(el: HTMLElement): void;
  endAssistant(): void;
  finishThinking(): void;
  scrollToBottom(force?: boolean): void;
  /** The run of calls around a row settles again once the card is decided (tool-groups.ts) */
  settleRun(anchor: Element): void;
  /** A card came up, or the last one left (null): the status line and the turn's clock follow */
  onWaiting(card: 'approval' | 'question' | null): void;
  /** Sends what stands in the chat bar, as Enter does; settled once it is with the agent */
  send?(): Promise<void>;
  /** The cards of other sessions than the one on screen, beside its own (`ownCard`: one of those waits) */
  aside?: { ownCard(): boolean };
}

export function createApprovals({ input: inputEl, api, setConfig, currentMode, lastCard, cardFor, addNode, endAssistant, finishThinking, scrollToBottom, settleRun, onWaiting, applyConfigToUi, announceMode, refreshRules, dialogOpen, composerEmpty, systemMessage, cleanError, aside, send: sendBar }: ApprovalsDeps) {
  /** The approval card waiting for an answer, if any */
  let pendingApproval: {
    id: string;
    el: HTMLElement;
    name: string;
    cancel: (reason: string) => void;
    allow: () => void;
    resolved: (ok: boolean, scope: 'once' | ApprovalScope) => void;
    dispose: () => void;
    /** A browser purchase or account card: the user answers it, in every mode */
    userOnly: boolean;
  } | null = null;
  /** The ask_user card waiting for an answer, if any */
  let pendingQuestion: { id: string; el: HTMLElement; cancel: () => void; dispose: () => void } | null = null;
  let promptSeq = 0;
  const waitChanged = () => onWaiting(pendingApproval ? 'approval' : pendingQuestion ? 'question' : null);

  /** What had the focus goes, the card or the menu that was open from it: the chat bar takes it back */
  const focusBar = () => {
    if (!dialogOpen()) inputEl.focus();
  };
  const unfocused = () => !document.activeElement || document.activeElement === document.body;

  /**
   * What a key may do to a waiting card. Only a card the user can see is answered: behind a page or a dialog it takes no
   * key, and one scrolled out of view is shown first. ⌘↵ and Esc work with the chat bar focused, whatever is typed in it;
   * ↓ (in an empty one) and Tab move the focus from there onto the card, and every other key needs the focus on the
   * card. In any other text field all keys are that field's, on another card that card's, and in the side bar and the
   * side pane theirs. The chat bar answers no card from aside: ↓ and Tab only move onto one, when the session on screen
   * has none. A key that says yes, or picks an answer, does so only once the card was in view for a moment, and never
   * while it is held (card-keys.ts); one that is held denies nothing either.
   */
  function cardKey(e: KeyboardEvent, el: HTMLElement): 'yes' | 'esc' | 'move' | 'show' | 'nothing' | 'on-card' | null {
    if (e.isComposing || e.altKey || dialogOpen()) return null;
    const t = e.target as HTMLElement;
    const inCard = el.contains(t);
    const inBar = t === inputEl;
    if (!inCard && !inBar && (!chatHasKeys(t) || isTextField(t) || t.closest?.('.prompt-card'))) return null;
    const plain = !e.metaKey && !e.ctrlKey;
    let key: 'yes' | 'esc' | 'move' | null = null;
    if (e.key === 'Enter' && !plain && !e.shiftKey) key = 'yes';
    else if (e.key === 'Escape' && plain && !(inBar && composerListOpen())) key = 'esc';
    else if (!inCard && plain && !e.shiftKey && !(inBar && composerListOpen()) && ((e.key === 'Tab' && inBar) || (e.key === 'ArrowDown' && (inBar ? composerEmpty() : t === document.body)))) key = 'move';
    // (letters, digits, Enter and Space on the card's own buttons and options; in a field of it only Enter goes on)
    const picks = inCard && plain && (e.key === 'Enter' || (e.key.length === 1 && !isTextField(t)));
    if (picks) return yesByKey(e, el) === 'yes' ? 'on-card' : 'nothing';
    if (!key) return inCard && plain ? 'on-card' : null;
    if (aside && !inCard && (key !== 'move' || aside.ownCard())) return null;
    const place = cardPlace(el);
    if (place === 'hidden') return null;
    if (place === 'scrolled') {
      el.scrollIntoView({ block: 'nearest' });
      cardShown(el);
      return 'show';
    }
    return key === 'yes' ? yes(e, el) : key === 'esc' && e.repeat ? 'nothing' : key;
  }

  /** ⌘↵: a card that came up just as it was pressed leaves it to the chat bar */
  const yes = (e: KeyboardEvent, el: HTMLElement): 'yes' | 'nothing' | null => {
    const what = yesByKey(e, el);
    return what === 'pass' ? (e.target === inputEl ? null : 'nothing') : what;
  };

  /**
   * Why a card asks although the mode would have run it: "Auto mode stopped to ask: it pushes to a remote." A card
   * without wider scopes (a tool's own question, a PreToolUse hook's "ask") says its reason as it was written.
   */
  function stopNote(mode: PermissionMode, reason: string, custom = false): string {
    if (custom) return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}${/[.!?]$/.test(reason) ? '' : '.'}`;
    const why = reason === 'destructive MCP tool' ? 'it can change or delete data' : /^[a-z-]+s\b/.test(reason) ? `it ${reason}` : reason;
    return `${mode === 'auto' ? 'Auto mode stopped to ask' : 'Flagged as risky'}: ${why}.`;
  }

  /** The words a call's row shows for an approval's answer */
  function decisionWords(ok: boolean, kind: 'once' | ApprovalScope, alwaysLabel: string, projectLabel: string, skillLabel: string): string {
    if (!ok) return 'Denied';
    if (kind === 'session') return alwaysLabel.replace(/^Allow\b/, 'Allowed').replace(/^Add\b/, 'Added');
    if (kind === 'project' || kind === 'skill') return (kind === 'skill' ? skillLabel : projectLabel).replace(/^Always allow\b/, 'Always allowed');
    return 'Allowed once';
  }

  function addApprovalCard(ev: Extract<AgentEvent, { type: 'approval_request' }>, synthetic = false): void {
    endAssistant();
    finishThinking();
    pendingApproval?.cancel('Superseded');
    const lastToolCard = lastCard();
    // The card's own call when the main process names it (several may run at once), else the row added last
    const owned = typeof ev.callId === 'string' && cardFor ? (cardFor(ev.callId) ?? null) : undefined;
    const card = owned !== undefined ? (owned?.running ? owned : null) : lastToolCard && lastToolCard.running && lastToolCard.name === ev.name ? lastToolCard : null;
    const el = document.createElement('div');
    const reason = typeof ev.reason === 'string' ? ev.reason.trim() : '';
    el.className = 'approval prompt-card' + (reason ? ' flagged' : '');
    const uid = `prompt-${++promptSeq}`;
    el.setAttribute('role', 'group');
    el.setAttribute('aria-labelledby', `${uid}-title`);
    const mcp = mcpParts(ev.name);
    // A browser tool's card: the site, a sensitive site's act, a browser_eval, a purchase or an account
    const browser = ev.browser && typeof ev.browser === 'object' && typeof ev.browser.card === 'string' ? ev.browser : null;
    // A tool's own question (sub-sessions, messages, schedules): its wording comes from the detail the main process sent
    const agent = mcp ? null : browser ? browserApproval(browser) : agentApproval(ev.name, ev.detail);
    if (agent && !browser) card?.noteApproval(ev.detail);
    if (ev.change) card?.noteChange?.(ev.change);
    if (mcp) el.classList.add('mcp');
    el.innerHTML = `<div class="prompt-head"><div class="title" id="${uid}-title">${escapeHtml(approvalTitle(ev.name, ev.detail, card?.args, browser ?? undefined, ev.change))}${mcp?.title ? ` <span class="prompt-sub">${escapeHtml(mcp.title)}</span>` : ''}</div></div>`;
    const body = document.createElement('div');
    body.className = 'approval-body prompt-body';
    body.id = `${uid}-body`;
    // Why it asks when the mode would not have, the first thing to read; then what the call does in its own words (a
    // command's description)
    const said = typeof card?.args.description === 'string' ? card.args.description.replace(/\s+/g, ' ').trim() : '';
    // A purchase or an account card says what it saw as written; a browser_eval's reason reads like a guard's
    const custom = browser ? browser.card === 'purchase' || browser.card === 'account' : !ev.once && typeof ev.alwaysLabel === 'string' && !ev.alwaysLabel.trim() && typeof ev.projectLabel === 'string' && !ev.projectLabel.trim();
    // After a shell sandbox block: Allow and Deny only, but in Auto mode's words, with the line that showed the block
    const sandboxLine = typeof ev.sandboxLine === 'string' ? ev.sandboxLine.trim() : '';
    if (reason) body.insertAdjacentHTML('beforeend', `<p class="prompt-text prompt-note prompt-why">${icon('triangle-alert')}<span>${escapeHtml(stopNote(ev.mode, reason, custom && !sandboxLine))}</span></p>`);
    if (said) body.insertAdjacentHTML('beforeend', `<p class="prompt-text">${escapeHtml(said)}</p>`);
    if (said || reason || browser) el.setAttribute('aria-describedby', body.id);
    let subject = ev.name;
    /** The decided line (a call without a row) names the action in words rather than a tool name or a path */
    let prose = false;
    if (browser && agent) {
      // The detail: the action, the model's reason on the next line (grey, under it), browser_eval's code after a blank line
      subject = agent.subject;
      prose = true;
      const detail = typeof ev.detail === 'string' ? ev.detail : '';
      const gap = detail.indexOf('\n\n');
      const [line, ...rest] = (gap < 0 ? detail : detail.slice(0, gap)).split('\n');
      const pre = document.createElement('pre');
      pre.className = 'args prose';
      pre.textContent = line;
      body.appendChild(pre);
      const why = rest.join(' ').trim();
      if (why) body.insertAdjacentHTML('beforeend', `<p class="prompt-text">${escapeHtml(why)}</p>`);
      const code = gap < 0 ? '' : detail.slice(gap + 2);
      if (code.trim()) body.insertAdjacentHTML('beforeend', `<div class="cmd"><code>${highlight(code, 'js')}</code></div>`);
    } else if (agent) {
      subject = agent.subject;
      prose = true;
      if (Array.isArray(ev.list) && ev.list.length) body.append(...approvalList(ev.list));
      else if (ev.flow) body.append(...ev.flow.about.map((t) => h('p', { class: 'prompt-text' }, t)), ...flowChange(ev.flow, ev.flow.runs, ev.flow.open), h('p', { class: 'prompt-text' }, ev.flow.after));
      else {
        const pre = document.createElement('pre');
        pre.className = 'args prose';
        pre.textContent = ev.detail;
        body.appendChild(pre);
      }
    } else if (mcp) {
      // The arguments, pretty-printed by the main process, in the same mono block as a command.
      subject = `${mcp.tool} · ${mcp.server}`;
      const json = typeof ev.detail === 'string' ? ev.detail.trim() : '';
      const list = argsListHtml(argsObject(card?.args, json) ?? {});
      body.insertAdjacentHTML('beforeend', list ?? (json && json !== '{}' ? `<div class="cmd json"><code>${highlight(json, 'json')}</code></div>` : '<div class="tool-note">No arguments</div>'));
    } else if (ev.name === 'bash' || ev.name === 'terminal_run') {
      subject = ev.detail.split('\n')[0];
      body.insertAdjacentHTML('beforeend', `<div class="cmd"><span class="cmd-prompt">$</span><code>${highlight(ev.detail, 'sh')}</code></div>`);
    } else if (ev.change && !ev.change.unshown) {
      // The file on the disk against what will be written there, from the main process, which writes that or nothing
      const file = ev.detail.split('\n')[0];
      subject = basename(file);
      const diff = renderDiff(displayPath(file), changeRows(ev.change), { stat: ev.change });
      linkPath(diff.querySelector<HTMLElement>('.diff-head .path'), file);
      if (ev.change.hunks.length) body.appendChild(diff);
    } else if (isEdit(ev.name) && parseEditPreview(ev.detail)) {
      const p = parseEditPreview(ev.detail)!;
      subject = basename(p.path);
      let rows = lineDiff(p.oldText, p.newText);
      const at = editStartLine(p.path, p.oldText);
      if (at !== undefined) rows = numberRows(rows, at);
      const diff = renderDiff(displayPath(p.path), rows);
      // The file's path opens it in the editor, as in the tool rows
      linkPath(diff.querySelector<HTMLElement>('.diff-head .path'), p.path);
      body.appendChild(diff);
      // Of a Word document (of a workbook the card shows cells)
      if (ev.name === 'edit_document' && Array.isArray(card?.args.edits)) body.insertAdjacentHTML('beforeend', `<p class="prompt-text prompt-note">${card.args.track === false ? 'Changed at once, not as tracked changes.' : 'As tracked changes in your name, to accept or reject in Word.'}</p>`);
    } else if (ev.name === 'write_document' && card) {
      const [file, what] = ev.detail.split('\n');
      subject = basename(file);
      const diff = renderDiff(displayPath(file), documentLines(card.args).map((t) => ({ kind: 'add' as const, text: t })));
      linkPath(diff.querySelector<HTMLElement>('.diff-head .path'), file);
      body.appendChild(diff);
      // "Word document, 12 KB, from ~/letters/template.docx"
      if (what) body.insertAdjacentHTML('beforeend', `<p class="prompt-text prompt-note">${escapeHtml(what.replace(/^\(|\)$/g, '').replace(/(, from )(.+)$/, (_, from, p) => from + displayPath(p)))}</p>`);
    } else if (ev.name === 'write_file' && card && typeof card.args.content === 'string') {
      const path = typeof card.args.path === 'string' ? card.args.path : ev.detail.split('\n')[0];
      subject = basename(path);
      const file = ev.detail.split('\n')[0] || path;
      const diff = renderDiff(displayPath(file), numberRows(fileLines(card.args.content).map((t) => ({ kind: 'add' as const, text: t })), 1));
      linkPath(diff.querySelector<HTMLElement>('.diff-head .path'), file);
      body.appendChild(diff);
    } else {
      if (isWrite(ev.name)) subject = basename(ev.detail.split('\n')[0]);
      const pre = document.createElement('pre');
      pre.className = 'args';
      pre.textContent = isWrite(ev.name) || isEdit(ev.name) ? ev.detail.replace(/^[^\n]+/, (line) => displayPath(line)) : ev.detail;
      body.appendChild(pre);
    }
    const about = ev.change ? changeNote(ev.change, true) : '';
    if (about) body.insertAdjacentHTML('beforeend', `<p class="prompt-text prompt-note">${escapeHtml(about)}</p>`);
    if (sandboxLine) body.insertAdjacentHTML('beforeend', `<p class="prompt-text prompt-note">It ran once in the sandbox and was blocked: <code class="prompt-line">${escapeHtml(sandboxLine)}</code> Allowed, it runs again outside.</p>`);
    // The amber line under the rest: "This looks like a sign-in site"
    const note = typeof ev.note === 'string' ? ev.note.trim() : '';
    if (note) body.insertAdjacentHTML('beforeend', `<p class="prompt-text prompt-note warn">${escapeHtml(note)}</p>`);

    // Why there is no lasting yes: only an organisation's rules count
    if (typeof ev.once === 'string' && ev.once) body.insertAdjacentHTML('beforeend', `<p class="prompt-text prompt-note">${escapeHtml(ev.once)}</p>`);

    // An empty label (a tool's own question) means the card has no such answer: only Allow once and Deny.
    const noAlways = typeof ev.alwaysLabel === 'string' && !ev.alwaysLabel.trim();
    const noProject = typeof ev.projectLabel === 'string' && !ev.projectLabel.trim();
    const alwaysLabel = typeof ev.alwaysLabel === 'string' && ev.alwaysLabel.trim() ? ev.alwaysLabel.trim() : 'Allow for this session';
    const projectLabel = typeof ev.projectLabel === 'string' && ev.projectLabel.trim() ? ev.projectLabel.trim() : 'Always allow in this project';
    // A skill in use lists tools that cover this call: the card names them all, and can agree to them for good
    const skill = ev.skill && typeof ev.skill.name === 'string' && Array.isArray(ev.skill.tools) && ev.skill.tools.length ? ev.skill : null;
    if (skill) body.insertAdjacentHTML('beforeend', `<p class="prompt-text prompt-note prompt-skill">The skill ${escapeHtml(skill.name)} asks for ${skill.tools.map((t) => `<code class="prompt-line">${escapeHtml(t)}</code>`).join(' ')}</p>`);
    const skillLabel = skill ? `Always allow what ${skill.name} asks for` : '';
    /** once: this action only; session: "allow … for this session"; project: saved for the working directory; skill: what the skill lists, whenever it is in use */
    type Answer = 'once' | ApprovalScope;
    const scopes: { label: string; key: string; kind: Answer }[] = [];
    if (!noAlways) scopes.push({ label: alwaysLabel, key: 'A', kind: 'session' });
    if (!noProject) scopes.push({ label: projectLabel, key: 'P', kind: 'project' });
    if (skill) scopes.push({ label: skillLabel, key: 'S', kind: 'skill' });
    /** What the answer reads as on the row (a browser card names its site) */
    const words = (ok: boolean, kind: Answer): string => (browser ? browserDecision(browser, ok, kind) : decisionWords(ok, kind, alwaysLabel, projectLabel, skillLabel));

    const foot = document.createElement('div');
    foot.className = 'row prompt-foot';
    const deny = document.createElement('button');
    deny.type = 'button';
    deny.className = 'btn deny';
    deny.textContent = 'Deny';
    deny.setAttribute('aria-keyshortcuts', 'Escape');
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.className = 'btn primary allow';
    allow.innerHTML = '<span>Allow once</span><span class="keys" aria-hidden="true"><kbd>⌘</kbd><kbd>↵</kbd></span>';
    allow.setAttribute('aria-label', 'Allow once');
    allow.setAttribute('aria-keyshortcuts', 'Meta+Enter');
    const split = document.createElement('div');
    split.className = 'split-btn';
    split.append(allow);
    let more: HTMLButtonElement | null = null;
    if (scopes.length) {
      more = document.createElement('button');
      more.type = 'button';
      more.className = 'btn primary more';
      more.innerHTML = icon('chevron-down', 14);
      more.setAttribute('aria-label', 'More ways to allow');
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      split.append(more);
    }
    const main = document.createElement('div');
    main.className = 'row-main';
    main.append(deny, split);
    foot.append(main);
    el.append(body, foot);

    let settled = false;
    /** The card goes; the call's row keeps the outcome. Without a row the card folds to a decided line instead. */
    const settle = (text: string, ok: boolean, note = true) => {
      document.removeEventListener('keydown', onKey, true);
      if (unfocused() || el.contains(document.activeElement) || (more && menuAnchoredTo(more))) focusBar();
      if (more && menuAnchoredTo(more)) closeMenu();
      if (pendingApproval?.el === el) pendingApproval = null;
      waitChanged();
      const row = card && card.el.isConnected ? card : null;
      if (row) {
        if (note) row.noteDecision(text, ok);
        el.remove();
        settleRun(row.el);
        return;
      }
      el.classList.add('done');
      el.removeAttribute('role');
      el.innerHTML = `<div class="decided"><span class="${ok ? 'ok' : 'no'}">${icon(ok ? 'check' : 'x')}</span><span>${escapeHtml(text)}</span>${
        subject ? `<span>·</span>${prose ? `<span class="subject">${escapeHtml(subject)}</span>` : `<code>${escapeHtml(subject)}</code>`}` : ''
      }</div>`;
      // The decided line belongs with the call it answered: it folds into the run with it
      settleRun(el);
    };
    /** The rule that was saved, in a line under the call, with Undo */
    const sayRule = (what: string) => {
      const at = (card?.el.isConnected ? card.el : el).closest('#messages > *');
      at?.after(
        savedRule(ev.id, what, async () => {
          if (unfocused()) focusBar();
          setConfig(await api.getConfig());
          await refreshRules();
        }),
      );
      scrollToBottom();
    };
    /** `saying`: with what stands in the chat bar. It is sent first, so the agent reads it right after the refusal */
    const decide = async (ok: boolean, answer: Answer = 'once', saying = false) => {
      if (settled) return;
      settled = true;
      const kind: Answer = ok ? answer : 'once';
      settle(words(ok, kind), ok);
      if (synthetic) return;
      const before = currentMode();
      if (saying) await sendBar?.();
      try {
        const next = kind === 'project' || kind === 'skill' ? await api.respondApproval(ev.id, true, true, kind) : await api.respondApproval(ev.id, ok, kind === 'session');
        if (next && typeof next === 'object' && 'permissionMode' in next) setConfig(next);
        else if (kind !== 'once') setConfig(await api.getConfig());
        if (kind === 'project' || kind === 'skill') sayRule(words(ok, kind));
      } catch (err) {
        systemMessage(`Couldn't send your answer: ${cleanError(err)}`, 'error');
        return;
      }
      applyConfigToUi();
      announceMode(before);
      // The new rule shows in Settings → Permissions.
      if (kind === 'project') void refreshRules();
    };
    const openScopes = () => {
      if (!more || settled) return;
      if (menuAnchoredTo(more)) return closeMenu();
      openMenu([{ items: scopes.map((sc) => ({ label: sc.label, hint: sc.key, onSelect: () => void decide(true, sc.kind) })) }], {
        anchor: more,
        placement: 'bottom-end',
        className: 'scope-menu',
        minWidth: 240,
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (settled) return;
      const menu = more !== null && menuAnchoredTo(more);
      if (isMenuOpen() && !menu) return;
      const what = menu ? (e.key === 'Enter' && (e.metaKey || e.ctrlKey) ? yes(e, el) : e.metaKey || e.ctrlKey || e.altKey ? null : 'on-card') : cardKey(e, el);
      let action: (() => void) | null = null;
      if (what === 'yes') action = () => void decide(true);
      // (not into a card that just came up: whoever was writing has not read it yet, and the words stay)
      else if (what === 'esc') action = () => void decide(false, 'once', e.target === inputEl && composerWords() && cardRead(el));
      else if (what === 'move') action = () => allow.focus();
      else if (what === 'show' || what === 'nothing') action = () => {};
      else if (what === 'on-card') {
        // The focus is on the card or its menu: a letter picks a scope, ↓ opens the menu, ← → move over the buttons
        const scope = scopes.find((sc) => sc.key === e.key.toUpperCase());
        if (scope) action = () => void decide(true, scope.kind);
        else if (!menu && e.key === 'ArrowDown' && more) action = openScopes;
        else if (!menu && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          const row = [deny, allow, more].filter((b): b is HTMLButtonElement => b !== null);
          const at = row.indexOf(document.activeElement as HTMLButtonElement);
          const next = row[at + (e.key === 'ArrowLeft' ? -1 : 1)];
          if (at >= 0 && next) action = () => next.focus();
        }
      }
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      action();
    };
    document.addEventListener('keydown', onKey, true);
    pendingApproval = {
      id: ev.id,
      el,
      name: ev.name,
      userOnly: browser?.card === 'purchase' || browser?.card === 'account',
      cancel: (why: string) => {
        if (settled) return;
        settled = true;
        // The row says it itself (interrupted); only a call without a row keeps the word
        settle(why, false, false);
      },
      allow: () => void decide(true),
      // Answered elsewhere (the phone): the card goes the same way, nothing is sent back
      resolved: (ok: boolean, scope: Answer) => {
        if (settled) return;
        settled = true;
        settle(words(ok, ok ? scope : 'once'), ok);
      },
      // The card left the screen with its session (a switch): it stays unanswered for when the session comes back.
      dispose: () => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        if (pendingApproval?.el === el) pendingApproval = null;
        waitChanged();
      },
    };
    allow.onclick = () => void decide(true);
    deny.onclick = () => void decide(false);
    if (more) more.onclick = openScopes;
    waitChanged();
    addNode(el);
    scrollToBottom(true);
    cardShown(el);
  }

  // Question card (ask_user): the approval card's frame around the questions. The run waits for it like an approval:
  // ⌘↵ goes on (Next, then Submit), Esc skips, and with the focus on the card 1–4 pick an option. Answered, it goes, and
  // the questions with their answers stand in its place (answers.ts).
  function addQuestionCard(ev: Extract<AgentEvent, { type: 'question_request' }>, synthetic = false): void {
    const questions = Array.isArray(ev.questions) ? ev.questions.filter((q) => q && typeof q === 'object' && Array.isArray(q.options)) : [];
    if (!questions.length) return;
    endAssistant();
    finishThinking();
    pendingQuestion?.dispose();
    let settled = false;
    const close = () => {
      if (settled) return;
      settled = true;
      unfinishedAnswers.set(ev.id, null);
      document.removeEventListener('keydown', onKey, true);
      if (pendingQuestion?.el === card.el) pendingQuestion = null;
      waitChanged();
      const hadFocus = card.el.contains(document.activeElement);
      card.el.remove();
      if (hadFocus) focusBar();
    };
    const send = (answers: QuestionAnswer[] | null) => {
      if (settled) return;
      close();
      if (synthetic) return;
      api.respondQuestion(ev.id, answers).catch((err: unknown) => systemMessage(`Couldn't send your answer: ${cleanError(err)}`, 'error'));
    };
    const card = createQuestionCard({ uid: `prompt-${++promptSeq}`, questions, kept: unfinishedAnswers.get(ev.id), onChange: (a) => unfinishedAnswers.set(ev.id, a), onSubmit: (a) => send(a), onSkip: () => send(null) });
    const onKey = (e: KeyboardEvent) => {
      if (settled || isMenuOpen()) return;
      const what = cardKey(e, card.el);
      // ⌘↵: the next question, or send the answers. The card's own keys (digits, arrows) are in questions.ts.
      const action = what === 'yes' ? () => card.next() : what === 'esc' ? () => card.skip() : what === 'move' ? () => card.focus() : what === 'show' || what === 'nothing' ? () => {} : null;
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      action();
    };
    document.addEventListener('keydown', onKey, true);
    pendingQuestion = {
      id: ev.id,
      el: card.el,
      cancel: close,
      // The card left the screen with its session (a switch): it stays unanswered for when the session comes back.
      dispose: () => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey, true);
        if (pendingQuestion?.el === card.el) pendingQuestion = null;
        waitChanged();
      },
    };
    waitChanged();
    addNode(card.el);
    scrollToBottom(true);
    cardShown(card.el);
    // The keyboard moves into the card only from nowhere: in the chat bar the user may be about to type, and what is
    // typed there never answers a card (↓ or Tab moves onto it)
    if (!synthetic && (document.activeElement === document.body || document.activeElement === null) && cardPlace(card.el) === 'seen') card.focus();
  }

  return {
    addApprovalCard,
    addQuestionCard,
    /** The approval card waiting for an answer */
    pending: () => pendingApproval,
    /** A card (approval or question) waits for the user */
    waiting: () => Boolean(pendingApproval || pendingQuestion),
    /** The mode became Bypass: the waiting approval goes through (not a purchase or an account, which bypass asks for too) */
    allowPending: () => {
      if (pendingApproval && !pendingApproval.userOnly) pendingApproval.allow();
    },
    /** Answered here, on the phone, or ended by a stop: the question card goes */
    questionResolved: (id: string) => {
      if (pendingQuestion?.id === id) pendingQuestion.cancel();
    },
    /** Answered on the phone (or ended by a stop): the approval card goes as if it had been answered here */
    approvalResolved: (ev: Extract<AgentEvent, { type: 'approval_resolved' }>) => {
      if (pendingApproval?.id === ev.id) {
        if (ev.interrupted) pendingApproval.cancel('Interrupted');
        else pendingApproval.resolved(ev.ok, ev.scope);
      }
    },
    /** The run ended: the cards still waiting are cancelled */
    interrupt: () => {
      pendingApproval?.cancel('Interrupted');
      pendingQuestion?.cancel();
    },
    /** The transcript is being cleared (a switch): the cards leave the screen but stay unanswered */
    dispose: () => {
      pendingApproval?.dispose();
      pendingQuestion?.dispose();
    },
  };
}
