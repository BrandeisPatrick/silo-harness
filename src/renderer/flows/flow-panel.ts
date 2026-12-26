// The Flow tab: a run of a flow as it goes, a flow before it runs, the list of flows, and without a flow the session's
// sub-sessions, all drawn the same way. This file knows what is on screen and why; what a picture looks like is
// flow-model.ts and flow-graph.ts, the first pages are flow-start.ts, the signature is flow-sign.ts.

import type { FlowConsent, FlowFileChange, FlowGoOn, FlowInfo, FlowRun, FlowRunSummary, FlowStep } from '../../shared/flows';
import type { AgentEvent, SessionMeta, SessionStatus } from '../../shared/types';
import { bus } from '../bus.js';
import { copyWithFeedback, h } from '../dom.js';
import { icon, type IconName } from '../icons.js';
import { renderMarkdown } from '../markdown.js';
import { rpc } from '../rpc.js';
import { openMenu } from '../widgets/index.js';
import { createBatchPage } from './flow-batch.js';
import { createGoOn } from './flow-go-on.js';
import { createGraph, markHtml } from './flow-graph.js';
import { allSteps, type Card, type Entry, goOn, isOver, laterWords, needsYou, type Picture, pictureOf, pictureOfSessions, rootOf, runWords, signCard, stepFacts, treeOf } from './flow-model.js';
import { createMeters } from './flow-meters.js';
import { createSignForm } from './flow-sign.js';
import { appFlows, type FlowMock, type FlowSource, mockFlows, type RecordFormat } from './flow-source.js';
import { createFlowList, createStartPage, type Held, mistakesOf } from './flow-start.js';
import { endAllQuestion, endQuestion, lineOfRun, manyOf, nextOf, runName, runNames } from './run-names.js';

export interface FlowPaneDeps {
  root: HTMLElement;
  tab: HTMLElement;
  sessionId(): string;
  statusOf(id: string): SessionStatus;
  openSession(id: string): void;
  showDiff(): void;
  /** Something began that belongs here: the tab joins the strip, in the back */
  appear(): void;
  confirm(o: { title: string; description?: string; confirmLabel: string; icon?: IconName }): Promise<boolean>;
  cleanError(err: unknown): string;
}

type View = { at: 'list' } | { at: 'tree' } | { at: 'flow'; name: string; /** It goes on from a run (flow-go-on.ts) */ keep?: true } | { at: 'run'; id: string } | { at: 'batch'; id: string };
type Done = { ok: boolean; error?: string };

/** Events after which a session's card may look different */
const TELLING = new Set<AgentEvent['type']>(['run_start', 'run_end', 'approval_request', 'approval_resolved', 'question_request', 'question_resolved', 'context', 'user_message']);

export function createFlowPane({ root, tab, sessionId, statusOf, openSession, showDiff, appear, confirm, cleanError }: FlowPaneDeps) {
  let source: FlowSource = appFlows;
  let mock: FlowMock | null = null;
  let unfollow = (): void => {};

  let visible = false;
  let session = '';
  let view: View = { at: 'list' };
  /** The user went to this page: only a run that starts, or another session, takes them away from it */
  let chosen = false;
  let runs: FlowRunSummary[] = [];
  let run: FlowRun | null = null;
  /** When `run` came in: its time goes on from there */
  let seenAt = 0;
  /** null: not asked for yet; `stale`: a file changed since */
  let flows: FlowInfo[] | null = null;
  let stale = false;
  let metas: SessionMeta[] = [];
  /** How full each session's context is, as last heard */
  const tokens = new Map<string, number>();
  /** The cards that stand open, and what is in them */
  const open = new Set<string>();
  const insides = new Map<string, { key: string; el: HTMLElement }>();
  let picture: Picture | null = null;
  /** What the flow on screen would run: a project's or a plugin's starts only after the user agreed to it */
  let consent: FlowConsent | null = null;
  /** Where it would stop: asked again when its file, the model of the session or the settings changed */
  let held: { of: string; for: FlowInfo | null; limits: Held | null } = { of: '', for: null, limits: null };
  let busy = false;
  let error = '';
  /** What became of the last click, until another page shows */
  let said = '';
  /** Why an organisation has them off: nothing starts then or goes on */
  let off = '';
  let token = 0;

  // ---------- The pane's elements: they stay, only their contents change ----------

  const button = (cls: string, label: string, run: () => void, html?: string): HTMLButtonElement => {
    const b = h('button', html ? { type: 'button', class: cls, html } : { type: 'button', class: cls }, html ? '' : label);
    b.onclick = run;
    return b;
  };
  const back = button('icon-btn sm flow-home', '', () => go(above()), icon('arrow-left', 16));
  const title = h('h2', { class: 'flow-title' });
  const words = h('span', { class: 'flow-words', role: 'status' });
  const openFile = button('btn sm', '', () => void act(() => source.open(session, view.at === 'flow' ? view.name : undefined), "Couldn't open the file"), `${icon('external-link', 14)}<span>Open file</span>`);
  const newFlow = button('btn sm', '', () => void makeFlow(), `${icon('plus', 14)}<span>New flow</span>`);
  const pause = button('btn sm', 'Pause', () => void pauseRun());
  const end = button('btn sm flow-end', 'End run', () => void endRun());
  const exportBtn = button('btn sm', '', () => chooseExport(), `${icon('file-export', 14)}<span>Export</span>`);
  exportBtn.setAttribute('aria-haspopup', 'menu');
  const again = button('btn sm', 'Start again', () => void startAgain());
  const startBtn = button('btn sm flow-approve', 'Start', () => void startFlow());
  const head = h('div', { class: 'flow-head' }, back, title, words, h('span', { class: 'spacer' }), openFile, newFlow, end, pause, exportBtn, again, startBtn);
  const meterBox = createMeters();
  const noticeText = h('p', { role: 'status' });
  const resume = button('btn sm flow-approve', '', () => run && void act(() => source.resume(run!.id, goOn(run!).limits), "Couldn't go on"));
  const nextRun = button('btn sm', 'Next', () => go({ at: 'run', id: nextOf(many, run && view.at === 'run' ? run.id : '')!.next }));
  const notice = h('div', { class: 'flow-notice' }, noticeText, h('div', { class: 'flow-actions' }, resume, nextRun));
  const goingOn = createGoOn({
    ask: (id, answers) => source.goOn(session, id, answers),
    draw: () => draw(),
    openRun: (id) => go({ at: 'run', id }),
    openStart: (on) => {
      goingOn.from(on);
      page.fill(on.flow, on.answers);
      go({ at: 'flow', name: on.flow, keep: true });
    },
  });
  const failed = h('p', { class: 'flow-error', role: 'alert' });
  const list = createFlowList({ openFlow: (name) => go({ at: 'flow', name }), openRun: (id) => go({ at: 'run', id }), openBatch: (id) => go({ at: 'batch', id }), openTree: () => go({ at: 'tree' }) });
  const batchPage = createBatchPage((id) => go({ at: 'run', id }));
  const page = createStartPage({
    start: () => void startFlow(),
    counted: () => draw(),
    typed: () => goingOn.typed(page.given),
    anew: () => {
      view = { at: 'flow', name: (view as { name: string }).name };
      draw();
      goOnFrom(startBtn);
    },
    agree: (hash) => void startFlow(hash),
    cancel: () => {
      consent = null;
      draw();
      startBtn.focus();
    },
  });
  const scroller = h('div', { class: 'flow-scroll' });
  const graph = createGraph({ scroller, open: openCard, more: inside });
  scroller.append(list.el, batchPage.el, page.el, graph.el);
  const emptyNew = button('btn sm', '', () => newFlow.click(), `${icon('plus', 14)}<span>New flow</span>`);
  const emptyText = h('p', {});
  const empty = h('div', { class: 'changes-empty' }, h('span', { class: 'changes-empty-icon', html: icon('flow', 20) }), emptyText, emptyNew);
  root.append(head, meterBox.el, notice, goingOn.el, failed, scroller, empty);
  const dot = tab.querySelector<HTMLElement>('.busy-dot')!;

  const sign = createSignForm({
    showDiff,
    end: () => void endRun(),
    changed: () => source.changed(run!.id).catch(() => null),
    answer: (a) => give(a.hash, (id) => source.sign(id, a)),
    leaveOut: (a) => give(a.hash, (id) => source.leaveOut(id, a)),
  });
  /** The run whose answer was just given: the keyboard goes on from what comes next */
  let answered = '';
  async function give(hash: string, send: (id: string) => Promise<{ ok: boolean; error?: string }>): Promise<boolean> {
    const id = run!.id;
    const r = await settle(() => send(id));
    if (r.ok) {
      answered = id;
      return true;
    }
    // Refused: the run as it is now tells why. A new state shows itself, and says that it is new.
    const now = await source.run(id).catch(() => null);
    if (view.at !== 'run' || view.id !== id) return false;
    if (now) setRun(now);
    if (!now?.signoff || now.signoff.hash === hash) sign.fail(`Couldn't send your answer: ${r.error ?? 'try again.'}`);
    return false;
  }

  // ---------- What to show ----------

  const belongs = (r: FlowRun, id: string): boolean => r.sessionId === id || r.steps.some((s) => s.sessions.some((x) => x.id === id));
  const hasTree = (): boolean => treeOf(rootOf(session, metas), metas).length > 1;

  /** The runs that were started at once: those on screen, or those of the run on screen */
  let many: FlowRunSummary[] = [];
  const batchOf = (): string | undefined => (view.at === 'batch' ? view.id : view.at === 'run' ? run?.batch?.id : undefined);
  async function loadMany(): Promise<void> {
    const id = batchOf();
    const found = id ? await source.together(id).catch(() => []) : [];
    if (id !== batchOf()) return;
    many = found;
    // (they are gone)
    if (view.at === 'batch' && !many.length) return show({ at: 'list' });
    draw();
  }
  /** Where the arrow goes */
  const above = (): View => (view.at === 'run' && run?.batch && many.length > 1 ? { at: 'batch', id: run.batch.id } : { at: 'list' });

  /** Runs of the project's other sessions that wait: nothing else in this session says so */
  let beside: FlowRunSummary[] = [];
  /** The state each run of another session was last seen in: the list is asked for again only when one changes */
  const besideSeen = new Map<string, FlowRun['state']>();
  async function loadBeside(): Promise<void> {
    const id = session;
    const found = id ? await source.waiting(id).catch(() => []) : [];
    if (id !== session || JSON.stringify(found) === JSON.stringify(beside)) return;
    beside = found;
    draw();
  }

  function setRun(next: FlowRun): void {
    const other = next.batch?.id !== run?.batch?.id || run?.id !== next.id;
    run = next;
    if (other) void loadMany();
    seenAt = Date.now();
    if (!next.signoff) sign.clear();
    draw();
  }

  /** The user chose a page */
  function go(to: View): void {
    chosen = true;
    show(to);
    scroller.scrollTop = 0;
    // The button that was used is gone: the keyboard goes on from the first field, or the page's first button
    if (!root.contains(document.activeElement) || (document.activeElement as HTMLElement).offsetParent === null) (page.first() ?? (back.hidden ? root.querySelector<HTMLElement>('.flow-row') : back))?.focus();
  }

  function show(to: View): void {
    const same = (to.at === 'run' || to.at === 'batch') && view.at === to.at && to.id === view.id;
    if (!same) {
      open.clear();
      insides.clear();
      consent = null;
      error = said = '';
    }
    view = to;
    if (!same && to.at === 'batch') {
      many = many.filter((r) => r.batch?.id === to.id);
      void loadMany();
    }
    if (to.at === 'run' && run?.id !== to.id) {
      run = null;
      void source.run(to.id).catch(() => null).then((r) => {
        // An event may have been faster than this answer
        if (view.at !== 'run' || view.id !== to.id || run) return;
        if (r) return setRun(r);
        // Its journal is gone
        runs = runs.filter((x) => x.id !== to.id);
        show({ at: 'list' });
      });
    }
    draw();
  }

  /** One that was started with others is shown among them */
  const placeOf = (r: Pick<FlowRunSummary, 'id' | 'batch'>): View => (r.batch ? { at: 'batch', id: r.batch.id } : { at: 'run', id: r.id });

  /** The page the tab shows by itself: the newest run, else the sub-sessions, else the flows */
  function settleView(): void {
    if (chosen) return draw();
    const to: View = runs.length ? placeOf(runs[0]) : hasTree() ? { at: 'tree' } : { at: 'list' };
    if (JSON.stringify(to) !== JSON.stringify(view)) show(to);
    else draw();
  }

  async function loadRuns(): Promise<void> {
    const mine = ++token;
    void loadBeside();
    if (batchOf()) void loadMany();
    // Without the engine (or without a session) there are none
    const found = session ? await source.runs(session).catch(() => []) : [];
    if (mine !== token) return;
    runs = found;
    // The run on screen belongs to this session, whatever the list says
    if (view.at === 'run' && run && belongs(run, session) && !runs.some((r) => r.id === run!.id)) runs = [lineOfRun(run), ...runs];
    settleView();
  }

  let asking = false;
  async function loadFlows(): Promise<void> {
    if (asking || !session) return;
    asking = true;
    stale = false;
    const id = session;
    const found = await source.list(id).catch(() => []);
    asking = false;
    if (id !== session || stale) return void loadFlows();
    flows = found;
    draw();
  }

  async function loadHeld(flow: FlowInfo): Promise<void> {
    const mine = (held = { of: `${session} ${flow.name}`, for: flow, limits: held.of === `${session} ${flow.name}` ? held.limits : null });
    // (without an answer the file's own word has to do)
    const limits = await source.limits(session, flow.name).catch(() => null) ?? { limits: flow.limits };
    if (held !== mine) return;
    mine.limits = limits;
    draw();
  }

  /** Another session is on screen. One of the same run or the same tree (a click on a card) changes nothing else. */
  function showSession(id: string): void {
    if (id === session) return;
    const stays = (view.at === 'run' && run && belongs(run, id)) || (view.at === 'tree' && rootOf(id, metas) === rootOf(session, metas));
    session = id;
    flows = null;
    started = null;
    if (!stays) {
      chosen = false;
      runs = [];
      beside = [];
      show({ at: 'list' });
    } else draw();
    void loadRuns();
  }

  function onRun(next: FlowRun): void {
    if (next.batch && next.batch.id === batchOf()) many = many.map((r) => (r.id === next.id ? lineOfRun(next) : r));
    if (!belongs(next, session)) {
      if (besideSeen.get(next.id) !== next.state) void loadBeside();
      besideSeen.set(next.id, next.state);
      // (opened from the list of those that wait)
      if (view.at === 'run' && view.id === next.id) setRun(next);
      else if (view.at === 'batch') draw();
      return;
    }
    const before = runs.find((r) => r.id === next.id);
    const line = lineOfRun(next);
    runs = before ? runs.map((r) => (r.id === next.id ? line : r)) : [line, ...runs];
    // It starts, or it needs the user and the tab was closed
    if ((!before && !isOver(next.state)) || (needsYou(next.state) && !needsYou(before?.state))) appear();
    if (!before && !isOver(next.state)) {
      chosen = false;
      show(placeOf(next));
    }
    if (view.at === 'run' && view.id === next.id) setRun(next);
    else draw();
  }

  /** How many sub-sessions the session on screen had: the first one brings the tab */
  let started: number | null = null;
  function onSessions(next: SessionMeta[]): void {
    metas = next;
    const now = session ? treeOf(session, metas).length - 1 : 0;
    if (started === 0 && now > 0) appear();
    started = Math.max(0, now);
    settleView();
  }

  // ---------- Actions ----------

  async function settle(call: () => Promise<Done>): Promise<Done> {
    try {
      return await call();
    } catch (err) {
      return { ok: false, error: cleanError(err) };
    }
  }

  async function act(call: () => Promise<Done>, otherwise: string): Promise<boolean> {
    if (busy) return false;
    busy = true;
    error = '';
    draw();
    const r = await settle(call);
    busy = false;
    error = r.ok ? '' : `${otherwise}: ${r.error ?? 'try again.'}`;
    draw();
    return r.ok;
  }

  /** The button that was used is gone: the keyboard goes on from the one that has come */
  function goOnFrom(b: HTMLButtonElement): void {
    const at = document.activeElement as HTMLElement | null;
    if ((!at || at === document.body || at.offsetParent === null) && b.offsetParent !== null) b.focus();
  }

  async function pauseRun(): Promise<void> {
    const id = run?.id;
    if (id && (await act(() => source.pause(id), "Couldn't pause it"))) goOnFrom(resume);
  }

  /** For good, so it is asked once */
  async function endRun(): Promise<void> {
    if (view.at === 'batch') return endAll();
    const r = run;
    if (!r || !(await confirm(endQuestion(runName({ name: r.flow.name, about: r.about }))))) return;
    if (await act(() => source.stop(r.id), "Couldn't end it")) goOnFrom(again);
  }

  async function endAll(): Promise<void> {
    const left = many.filter((r) => !isOver(r.state));
    if (!left.length || !(await confirm(endAllQuestion(left[0].name, left.length)))) return;
    await act(async () => {
      let first: Done | undefined;
      for (const r of left) {
        const done = await settle(() => source.stop(r.id));
        if (!done.ok) first ??= done;
      }
      return first ?? { ok: true };
    }, "Couldn't end all of them");
  }

  /** The flow's page, with what this run was started with */
  async function startAgain(): Promise<void> {
    const r = run;
    if (!r) return;
    const answers = await source.answers(r.id).catch(() => null);
    if (view.at !== 'run' || view.id !== r.id) return;
    page.fill(r.flow.name, answers ?? {});
    go({ at: 'flow', name: r.flow.name });
  }

  /** A new flow opens at once, with where its file is */
  async function makeFlow(): Promise<void> {
    let made: { name: string; file: string } | undefined;
    const ok = await act(async () => {
      const r = await source.open(session);
      made = r.made;
      if (r.made) flows = await source.list(session);
      return r;
    }, "Couldn't make a flow");
    if (!ok || !made) return;
    go({ at: 'flow', name: made.name });
    said = `Made ${made.file}.`;
    draw();
  }

  function chooseExport(): void {
    // (where the focus goes back to when the menu closes)
    exportBtn.focus();
    openMenu([{ items: [{ label: 'Markdown', description: 'To read, or to send', onSelect: () => void exportRun('markdown') }, { label: 'JSON', description: 'The same, for a program', onSelect: () => void exportRun('json') }] }], { anchor: exportBtn, placement: 'bottom-end', minWidth: 210 });
  }

  /** The run whose record was just saved: that is said in place of its state for a moment */
  let exported = '';
  async function exportRun(as: RecordFormat): Promise<void> {
    exportBtn.focus();
    const id = run?.id;
    if (!id) return;
    let file: string | undefined;
    await act(async () => {
      const r = await source.record(id, as);
      file = r.file;
      return r;
    }, "Couldn't export it");
    if (!file) return;
    exported = id;
    draw();
    setTimeout(() => {
      exported = '';
      draw();
    }, 2500);
  }

  /** What the start page keeps of the run it goes on from */
  const kept = (): FlowGoOn | null => (view.at === 'flow' && view.keep ? goingOn.kept() : null);

  /** `agreed`: the hash of what the user was shown */
  async function startFlow(agreed?: string): Promise<void> {
    const flow = view.at === 'flow' ? flows?.find((f) => f.name === (view as { name: string }).name) : undefined;
    if (!flow || mistakesOf(flow) || busy) return;
    const each = page.starts();
    if (!each) return;
    const keep = kept();
    let to: View | undefined;
    let missed = '';
    let asks: FlowConsent | undefined;
    const ok = await act(async () => {
      const r = each.length > 1 ? await source.startEach(session, flow.name, each, agreed) : await source.start(session, flow.name, each[0], agreed, keep ? { run: keep.run, hash: keep.hash } : undefined);
      if (!r.ok) asks = r.consent;
      else if ('runId' in r) to = { at: 'run', id: r.runId };
      else {
        to = r.batch ? { at: 'batch', id: r.batch } : { at: 'run', id: r.runs[0] };
        missed = r.missed ?? '';
      }
      // It asks: that is no error
      return asks ? { ok: true } : r;
    }, "Couldn't start it");
    if (asks && view.at === 'flow' && view.name === flow.name) {
      consent = asks;
      draw();
      scroller.scrollTop = 0;
      page.showConsent();
      return;
    }
    // (what is kept may be something else by now: they see that, and start it again)
    if (!ok && keep) return goingOn.again(each[0]);
    if (!ok || !to) return;
    chosen = false;
    show(to);
    if (missed) error = missed;
    draw();
  }

  const cards = (): Card[] => picture?.rows.flatMap((r) => ('card' in r ? [r.card] : r.cards)) ?? [];
  const cardOf = (id: string): Card | undefined => cards().find((c) => c.id === id);

  function openCard(id: string): void {
    const card = cardOf(id);
    if (!card) return;
    if (card.opens === 'sign') return sign.focus();
    if (typeof card.opens === 'object' && 'session' in card.opens) return openSession(card.opens.session);
    if (!open.delete(id)) open.add(id);
    draw();
  }

  // ---------- What stands open in a card ----------

  function inside(id: string): { els: HTMLElement[]; open: boolean } {
    const opened = openedIn(id);
    const signs = view.at === 'run' && !!run && signCard(run) === id;
    return { els: [...(opened ? [opened] : []), ...(signs ? [sign.el] : [])], open: !!opened };
  }

  function openedIn(id: string): HTMLElement | null {
    const card = open.has(id) ? cardOf(id) : undefined;
    if (!card) return null;
    if (typeof card.opens === 'object' && 'entries' in card.opens) return entriesOf(id, card.opens.entries);
    const flow = view.at === 'run' ? run?.flow : flows?.find((f) => view.at === 'flow' && f.name === view.name);
    const step = flow && allSteps(flow).find((s) => s.name === id);
    return step ? textOf(step) : null;
  }

  /** The rounds or entries of a step: rows that keep their place while their states change */
  function entriesOf(id: string, entries: Entry[]): HTMLElement {
    const at = insides.get(id) ?? { key: '', el: h('ul', { class: 'flow-entries', 'aria-label': `Sessions of ${id}` }) };
    insides.set(id, at);
    const key = JSON.stringify([entries, session]);
    if (at.key === key) return at.el;
    at.key = key;
    entries.forEach((e, i) => {
      let row = at.el.children.item(i)?.firstElementChild as HTMLButtonElement | null | undefined;
      if (!row) {
        row = h('button', { type: 'button' }, h('span', { class: 'flow-state' }), h('span', { class: 'flow-entry-name' }), h('span', { class: 'flow-entry-state' }));
        at.el.append(h('li', {}, row));
      }
      const [mark, name, state] = row.children;
      if (mark.getAttribute('data-mark') !== e.mark) mark.innerHTML = markHtml(e.mark);
      mark.setAttribute('data-mark', e.mark);
      if (name.textContent !== e.text) name.textContent = e.text;
      if (state.textContent !== e.state) state.textContent = e.state;
      if (e.session === session) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
      row.title = e.text;
      row.onclick = () => openSession(e.session);
    });
    while (at.el.children.length > entries.length) at.el.lastElementChild!.remove();
    return at.el;
  }

  /** A step without a session (it did not run yet), in its own words: the command, or the brief */
  function textOf(step: FlowStep): HTMLElement {
    const st = view.at === 'run' ? run?.steps.find((s) => s.step === step.name) : undefined;
    const key = JSON.stringify([step, st?.note]);
    const before = insides.get(step.name);
    if (before?.key === key) return before.el;
    const facts = stepFacts(step);
    const el = h(
      'div',
      { class: 'flow-text' },
      // The card has the note on one line; a long one is whole here
      st?.note && st.note.length > 40 ? h('p', {}, st.note) : null,
      step.command ? h('pre', {}, `$ ${step.command}`) : null,
      step.brief.trim() ? h('div', { class: 'md', html: renderMarkdown(step.brief) }) : null,
      facts.length ? h('p', { class: 'flow-facts' }, facts.join(' ')) : null,
    );
    if (!el.childNodes.length) el.append(h('p', { class: 'flow-facts' }, 'This step has no text.'));
    insides.set(step.name, { key, el });
    return el;
  }

  scroller.addEventListener('click', (e) => {
    const copy = (e.target as HTMLElement).closest<HTMLElement>('.code-copy');
    const code = copy?.closest('.code-block')?.querySelector('code');
    if (copy && code) void copyWithFeedback(copy, code.textContent ?? '');
  });

  // ---------- Drawing ----------

  const text = (el: HTMLElement, value: string): void => {
    if (el.textContent !== value) el.textContent = value;
  };

  /** The run (and the step in it) that was scrolled to: later the scroll position is the user's */
  let revealed = '';

  function draw(): void {
    const waits = runs.some((r) => needsYou(r.state)) || (!runs.length && treeOf(rootOf(session, metas), metas).some((m) => m.id !== session && statusOf(m.id).attention));
    const waitsHere = waits || beside.length > 0;
    if (dot.hidden === waitsHere) dot.hidden = !waitsHere;
    const label = waits ? 'Flow, waiting for you' : beside.length ? 'Flow, one of another session waits for you' : 'Flow';
    if (tab.getAttribute('aria-label') !== label) tab.setAttribute('aria-label', label);
    if (!visible) return clocks();

    if ((view.at === 'list' || view.at === 'flow') && (!flows || stale)) void loadFlows();
    const flow = view.at === 'flow' ? flows?.find((f) => f.name === (view as { name: string }).name) : undefined;
    // Its file is gone
    if (view.at === 'flow' && flows && !flow) view = { at: 'list' };
    const at = view.at;
    const now = Date.now();
    const shown = at === 'run' ? run : null;
    const over = !!shown && isOver(shown.state);
    const treeSize = at === 'list' ? treeOf(rootOf(session, metas), metas).length - 1 : 0;
    const nothing = at === 'list' && !!flows && !flows.length && !runs.length && !beside.length && treeSize < 1;

    if (shown) picture = pictureOf(shown.flow, shown, now, session);
    else if (flow) picture = pictureOf(flow, null, now);
    else if (at === 'tree') picture = pictureOfSessions(rootOf(session, metas), metas, { status: statusOf, tokens: tokensOf }, session);
    else picture = null;

    const batch = at === 'batch' && many.length ? manyOf(many) : null;
    back.hidden = at === 'list';
    const up = above().at === 'batch' ? `All ${many.length} runs` : 'All flows';
    if (back.dataset.tip !== up) {
      back.dataset.tip = up;
      back.setAttribute('aria-label', up);
    }
    text(title, shown ? runName({ name: shown.flow.name, about: shown.about }) : at === 'flow' ? (flow?.name ?? '') : at === 'tree' ? 'Sub-sessions' : at === 'list' ? 'Flows' : (batch?.name ?? ''));
    const of = shown?.flow ?? flow;
    const whole = [title.textContent, of?.plugin && [`From ${of.plugin}`, of.release?.version].filter(Boolean).join(' ')].filter(Boolean).join('\n');
    if (title.title !== whole) title.title = whole;
    const working = at === 'tree' ? cards().filter((c) => c.mark === 'running').length : 0;
    text(words, shown ? (exported === shown.id ? 'Exported' : runWords({ state: shown.state, later: shown.later })) : working ? `${working} running` : '');
    openFile.hidden = !flow;
    newFlow.hidden = at !== 'list' || !flows || nothing || !!off;
    emptyNew.hidden = !!off;
    text(emptyText, off ? 'Turned off by your organisation.' : 'A flow is a file that says which agents work together, in which order, and where you sign. Start one here and watch each step as it runs.');
    // It stands still and has nothing to sign: what it goes on with is under its name
    const still = !!shown && !shown.signoff && needsYou(shown.state) && shown.state !== 'waiting';
    pause.hidden = shown?.state !== 'running';
    // (where something could not be done, to end it is one of the answers)
    end.hidden = batch ? many.every((r) => isOver(r.state)) : !shown || over || !pause.hidden || shown.signoff?.why === 'stuck';
    text(end, batch ? 'End all' : 'End run');
    again.hidden = exportBtn.hidden = !over;
    startBtn.hidden = !flow || !!consent;
    text(startBtn, kept()?.kept.length ? 'Go on' : flow && page.count() > 1 ? `Start ${page.count()} runs` : 'Start');
    startBtn.disabled = busy || !!off || !flow || mistakesOf(flow) > 0;
    pause.disabled = end.disabled = busy;
    resume.disabled = busy || !!off;

    meterBox.draw(shown, seenAt, now);
    goingOn.draw(shown);
    // (what is to be signed says it itself)
    const later = shown?.state === 'running' ? shown.later : undefined;
    const next = batch || (shown && !shown.signoff && !still && shown.batch) ? nextOf(many, shown?.id) : null;
    const typed = shown?.command ? 'Started on the command line. Once you answer it, it goes on here, with the settings of the app.' : '';
    const reason = batch ? `${batch.line}.` : typed ? typed : later ? laterWords(later) : shown && over && shown.through ? `${shown.through.join('. ')}.` : !shown ? (at === 'tree' || nothing ? '' : off || said) : shown.state === 'running' || shown.state === 'waiting' || shown.signoff ? '' : (shown.reason ?? (still ? 'It waits for you to go on.' : ''));
    const more = next && shown ? `${next.more} more ${next.more === 1 ? 'waits' : 'wait'} for you.` : '';
    notice.hidden = !reason && !more;
    text(noticeText, [reason, more].filter(Boolean).join(' '));
    notice.classList.toggle('bad', shown?.state === 'failed' || shown?.state === 'stuck');
    (resume.parentElement as HTMLElement).hidden = !still && !later && !next;
    resume.hidden = !still && !later;
    nextRun.hidden = !next;
    if (still || later) text(resume, later ? 'Try now' : goOn(shown!).label);
    failed.hidden = !error;
    text(failed, error);

    empty.hidden = !nothing;
    scroller.hidden = nothing;
    list.el.hidden = at !== 'list';
    if (at === 'list') list.draw(flows ?? [], { own: runs, beside }, treeSize, now);
    batchPage.el.hidden = !batch;
    if (batch) batchPage.draw(many, runNames(many, now));
    page.el.hidden = !flow;
    if (flow && held.for !== flow) void loadHeld(flow);
    if (flow) page.draw(flow, consent, busy, held.limits, kept());
    graph.el.hidden = !picture;
    if (picture) {
      const signed = shown?.signoff && sign.show(shown.signoff, shown.id);
      graph.draw(picture, shown || flow ? `Steps of ${(shown?.flow ?? flow)!.name}` : 'Sub-sessions');
      if (signed) {
        sign.fold();
        graph.layout();
      }
    }
    if (shown) reveal(shown);
    if (answered && next && shown?.id === answered) {
      answered = '';
      goOnFrom(nextRun);
    }
    clocks();
  }

  /** The step at work is brought into view once, and again when one begins to wait for the user */
  function reveal(r: FlowRun): void {
    const step = r.signoff ? signCard(r) : (cards().find((c) => c.mark === 'waiting') ?? cards().find((c) => c.mark === 'running') ?? cards().find((c) => c.mark === 'failed'))?.id;
    const waits = needsYou(r.state);
    const key = `${r.id} ${waits ? step : ''}`;
    if (!step || key === revealed) return;
    const first = !revealed.startsWith(`${r.id} `);
    revealed = key;
    if (first || (waits && !scroller.contains(document.activeElement))) graph.reveal(step);
  }

  const asked = new Set<string>();
  function tokensOf(id: string): number | undefined {
    if (!tokens.has(id) && !asked.has(id)) {
      asked.add(id);
      rpc('context.breakdown', id).then((b) => {
        if (tokens.has(id) || !b?.tokens) return;
        tokens.set(id, b.tokens);
        soon();
      }, () => {});
    }
    return tokens.get(id);
  }

  let queued = false;
  /** After this event's other listeners, and once for many events */
  function soon(): void {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      draw();
    }, 60);
  }

  // Times tick once a second and the arcs turn in steps, both only while the tab shows something at work
  let ticking = 0;
  let turning = 0;
  let turn = 0;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  function clocks(): void {
    const live = visible && !!picture?.live && view.at === 'run';
    if (live && !ticking) ticking = window.setInterval(draw, 1000);
    else if (!live && ticking) ticking = (window.clearInterval(ticking), 0);
    const turns = visible && !still.matches && !!root.querySelector('.flow-mark.running');
    if (turns && !turning) turning = window.setInterval(() => root.style.setProperty('--flow-spin', `${(turn = (turn + 30) % 360)}deg`), 125);
    else if (!turns && turning) turning = (window.clearInterval(turning), 0);
  }

  // ---------- Following ----------

  let changing = 0;
  function follow(next: FlowSource): void {
    unfollow();
    source = next;
    unfollow = source.follow(onRun, () => {
      window.clearTimeout(changing);
      changing = window.setTimeout(() => {
        stale = true;
        goingOn.stale();
        if (kept()) void goingOn.again(page.given());
        void loadRuns();
      }, 150);
    });
  }
  follow(appFlows);
  bus.on('config', (cfg) => {
    // (a price that was set, another model)
    held.for = null;
    goingOn.stale();
    const now = cfg.managed?.features.flows ?? '';
    if (now === off) return visible ? soon() : undefined;
    off = now;
    draw();
  });
  bus.on('session-shown', showSession);
  bus.on('sessions', onSessions);
  bus.on('agent-event', (ev, id) => {
    if (!TELLING.has(ev.type)) return;
    if (ev.type === 'context') tokens.set(id, ev.context.tokens);
    if (!runs.length && metas.some((m) => m.id === id)) soon();
  });

  return {
    setVisible(on: boolean): void {
      if (on && !session) showSession(sessionId());
      if (visible === on) return;
      visible = on;
      draw();
    },
    /** The run in front of the user */
    onScreen: (): string => (visible && view.at === 'run' ? view.id : ''),
    /** The user asked for this run (its row in the sidebar), or for those that were started at once */
    showRun(id: string, several = false): void {
      if (!session) showSession(sessionId());
      chosen = true;
      show({ at: several ? 'batch' : 'run', id });
    },
    debug: {
      /** Flows and runs from memory; null: the app's again */
      mock(files: FlowInfo[] | null, started: FlowRun[] = []): void {
        mock = files && mockFlows(files, started);
        follow(mock?.source ?? appFlows);
        const id = session || sessionId();
        session = '';
        view = { at: 'list' };
        run = null;
        revealed = '';
        showSession(id);
      },
      push: (r: FlowRun, quiet?: boolean) => mock?.push(r, quiet),
      files: (next: FlowInfo[]) => mock?.files(next),
      refuse: (why: string) => mock?.refuse(why),
      consent: (c: FlowConsent) => mock?.consent(c),
      held: (h: Held | null) => mock?.held(h),
      changed: (all: FlowFileChange[] | null) => mock?.changed(all),
      calls: () => mock?.calls(),
      state: () => ({ view, session, runs: runs.map((r) => [r.id, r.state]), run: run?.state, open: [...open], graph: graph.debug(), ticking: ticking > 0, turning: turning > 0 }),
    },
  };
}
