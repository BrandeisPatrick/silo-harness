// The Flow tab before anything runs: the list of flows (with this session's runs), and one flow's page above its
// graph: what it is for, its mistakes by line, what it asks for, where it stops and what may act outside.

import type { FlowConsent, FlowGoOn, FlowInfo, FlowRunSummary, FlowsRpc } from '../../shared/flows';
import { escapeHtml, h } from '../dom.js';
import { icon } from '../icons.js';
import { relativeTime } from '../transcript/index.js';
import { flowChange } from '../widgets/index.js';
import { limitsText, markOf, outsideText, runWords } from './flow-model.js';
import { markHtml } from './flow-graph.js';
import { began, goOnRows, manyOf, runNames } from './run-names.js';

export const mistakesOf = (f: FlowInfo): number => f.problems.filter((p) => !p.warning).length;

/** Elements that keep their place while their text changes: only a part whose key is new is written again. */
function parts(root: HTMLElement) {
  const drawn = new Map<string, string>();
  return (name: string, key: string, make: () => (Node | string)[]): void => {
    if (drawn.get(name) === key) return;
    drawn.set(name, key);
    let el = root.querySelector<HTMLElement>(`:scope > [data-part="${name}"]`);
    if (!el) root.append((el = h('div', { 'data-part': name, class: `flow-part-${name}` })));
    el.replaceChildren(...make());
    el.hidden = !el.childNodes.length;
  };
}

export interface ListDeps {
  openFlow(name: string): void;
  openRun(id: string): void;
  /** Runs that were started at once */
  openBatch(id: string): void;
  openTree(): void;
}

/** The first page of the tab: what this session has, then the flows it can start */
export function createFlowList({ openFlow, openRun, openBatch, openTree }: ListDeps) {
  const el = h('div', { class: 'flow-list' });
  const part = parts(el);

  function row(cls: string, lead: string, name: string, line: string, side: string, bad: boolean, run: () => void): HTMLElement {
    const b = h('button', { type: 'button', class: `flow-row ${cls}`, html: `${lead}<span class="flow-row-text"><span class="flow-row-name">${escapeHtml(name)}</span>${line ? `<span class="flow-row-line">${escapeHtml(line)}</span>` : ''}</span><span class="flow-row-side${bad ? ' bad' : ''}">${escapeHtml(side)}</span>${icon('chevron-right', 14, 'flow-row-go')}` });
    b.onclick = run;
    return b;
  }
  const runRow = (r: FlowRunSummary, name: string, now: number): HTMLElement =>
    row('', markHtml(markOf(r.state)), name, r.later ? `${runWords(r)}${r.at ? `: ${r.at}` : ''}` : r.at && r.state !== 'done' ? `${runWords(r)} at ${r.at}` : runWords(r), relativeTime(r.startedAt, now), false, () => openRun(r.id));
  /** Those that were started at once are one row, in the place of the newest of them */
  const runRows = (runs: FlowRunSummary[], name: (r: FlowRunSummary) => string, now: number): (() => HTMLElement)[] =>
    runs.flatMap((r, i) => {
      const all = r.batch ? runs.filter((x) => x.batch?.id === r.batch!.id) : [];
      if (all.length < 2) return [() => runRow(r, name(r), now)];
      const { name: called, state, line } = manyOf(all);
      return runs.indexOf(all[0]) === i ? [() => row('', markHtml(markOf(state)), called, line, relativeTime(r.startedAt, now), false, () => openBatch(r.batch!.id))] : [];
    });

  return {
    el,
    /** `beside`: runs of the project's other sessions that wait for the user */
    draw(flows: FlowInfo[], { own: runs, beside }: { own: FlowRunSummary[]; beside: FlowRunSummary[] }, subSessions: number, now: number): void {
      const names = runNames([...runs, ...beside], now);
      const name = (r: FlowRunSummary): string => names.get(r.id) ?? r.name;
      const rows = [
        ...(subSessions ? [() => row('', icon('sub-session', 16), 'Sub-sessions', '', String(subSessions), false, openTree)] : []),
        ...runRows(runs, name, now),
      ];
      const facts = (of: FlowRunSummary[]) => of.map((r) => [r.id, name(r), r.state, r.later?.until, r.through, r.at, relativeTime(r.startedAt, now)]);
      const when = facts(runs);
      const [typed, others] = [beside.filter((r) => r.command), beside.filter((r) => !r.command)];
      part('beside', others.length ? JSON.stringify(facts(others)) : '', () => (others.length ? [h('h3', {}, `Waiting for you in ${others.length > 1 ? 'other sessions' : 'another session'}`), ...runRows(others, name, now).map((make) => make())] : []));
      part('typed', typed.length ? JSON.stringify(facts(typed)) : '', () => (typed.length ? [h('h3', {}, 'Waiting for you, started on the command line'), ...runRows(typed, name, now).map((make) => make())] : []));
      part('session', JSON.stringify([subSessions, when]), () => (rows.length ? [h('h3', {}, 'In this session'), ...rows.map((make) => make())] : []));
      const from = { project: 'this project', user: 'yours', plugin: 'from a plugin' };
      part('flows', JSON.stringify([rows.length + beside.length > 0, flows.map((f) => [f.name, f.description, f.source, mistakesOf(f)])]), () => [
        ...(rows.length + beside.length && flows.length ? [h('h3', {}, 'Start a flow')] : []),
        ...flows.map((f) => {
          const n = mistakesOf(f);
          return row('', icon('flow', 16), f.name, f.description, n ? `${n} mistake${n === 1 ? '' : 's'}` : from[f.source], n > 0, () => openFlow(f.name));
        }),
      ]);
    },
  };
}

/** After what a flow runs came on screen, a click meant for what stood there before does not agree to it */
const SETTLE_MS = 700;

export interface StartDeps {
  start(): void;
  /** How many runs would start is another number now */
  counted(): void;
  /** The answers are others now, on a page that goes on from a run: what is kept may be too */
  typed(): void;
  /** Not from that run after all */
  anew(): void;
  /** The user has read what it runs: the hash of that */
  agree(hash: string): void;
  cancel(): void;
}

/** The most the app starts at once (src/main/flows/runs.ts) */
const MOST = 200;

/** Without the empty ones before the first and after the last: a list that was pasted ends in one */
const linesOf = (text: string): string[] => text.replace(/^\s*\n|\n\s*$/g, '').split('\n').map((l) => l.trim());

/** Where a run that starts now would stop, and why its limit in dollars cannot hold */
export type Held = NonNullable<ReturnType<FlowsRpc['flows.limits']>>;

/** One flow, before a run: everything but its graph */
export function createStartPage({ start, counted, typed, anew, agree, cancel }: StartDeps) {
  const el = h('div', { class: 'flow-start' });
  const part = parts(el);
  let asked = '';
  let askedAt = 0;
  /** By name: what the user typed stays when the file changes under it */
  let answers: Record<string, string> = {};
  let name = '';
  /** Counts the times the fields were filled in from outside */
  let filled = 0;
  /** A run for each line of the fields, instead of one */
  let several = false;
  /** How many runs the page says would start */
  let said = 1;
  /** What is kept of the run it goes on from */
  let from: FlowGoOn | null = null;

  function field(ask: FlowInfo['asks'][number], at: number): HTMLElement {
    const id = `flow-ask-${at}`;
    const facts = { id, spellcheck: 'false', 'data-ask': ask.name, 'aria-describedby': `${id}-hint` };
    // (an example of one line says how each is written)
    const input = several ? h('textarea', { ...facts, rows: '4', placeholder: ask.example ? `${ask.example}\n…` : '' }) : h('input', { ...facts, type: 'text', autocomplete: 'off', placeholder: ask.example ?? '' });
    const had = answers[ask.name] ?? ask.default ?? '';
    input.value = several ? had : linesOf(had)[0];
    input.oninput = () => {
      answers[ask.name] = input.value;
      for (const i of inputs()) i.removeAttribute('aria-invalid');
      if (count() !== said) counted();
      if (from) typed();
    };
    input.onkeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing || (several && !(e.metaKey || e.ctrlKey))) return;
      e.preventDefault();
      start();
    };
    return h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, ask.question), input, h('p', { class: 'flow-ask-hint', id: `${id}-hint` }, 'It needs an answer to start.'));
  }

  /** What the fields say, a line for each run. A field with one line holds for all of them. */
  const table = (): string[][] => inputs().map((i) => (several ? linesOf(i.value) : [i.value.trim()]));
  const count = (): number => Math.max(1, ...table().map((lines) => lines.length));

  function wrong(input: HTMLElement, why: string): void {
    input.setAttribute('aria-invalid', 'true');
    input.nextElementSibling!.textContent = why;
  }

  /** What it runs, when the file is not the user's own: a line each, then Start and Cancel */
  function agreement(flow: FlowInfo, c: FlowConsent, again: boolean): Node[] {
    const from = flow.source === 'plugin' ? 'a plugin' : 'the project';
    const news = c.changed && `This flow came with ${from}, and it changed since you agreed to it. Read what is different, then start it.`;
    const why = again ? `The flow changed since you looked. ${c.changed ? 'This is what is different from the one you agreed to.' : 'This is what it runs now.'}` : (news ?? `This flow came with ${from}, so somebody else may have written it. ${c.unknown ? 'It changed since you agreed to it, and what it was then is not there any more. ' : ''}Read what it runs, then start it.`);
    const go = h('button', { type: 'button', class: 'btn sm flow-approve' }, 'Start');
    const no = h('button', { type: 'button', class: 'btn sm' }, 'Cancel');
    go.onclick = () => performance.now() - askedAt >= SETTLE_MS && agree(c.hash);
    no.onclick = cancel;
    // A step inside a group is set in, as the engine wrote it (flowChange does the same)
    const lines = c.runs.map((l) => h('li', { class: /^\s/.test(l) ? 'in' : '' }, l.trim().replace(/^- /, '')));
    return [h('p', { id: 'flow-consent-why' }, why), ...(c.changed ? flowChange(c.changed, c.runs) : [h('ul', { class: 'flow-consent-runs' }, ...lines)]), h('div', { class: 'flow-actions' }, go, no)];
  }

  /** It goes on from a run: what of that is kept, what is not and why, and who is asked again */
  function kept(on: FlowGoOn): Node[] {
    const now = Date.now();
    const b = h('button', { type: 'button', class: 'flow-text-btn' }, 'Start from the beginning instead');
    b.onclick = anew;
    return [
      h('p', {}, `Goes on from the run of ${began(on.startedAt, now)}${on.ends ? ', which ends with that' : ''}.${on.other ? ` That one went by ${on.other.was}, and this one goes by ${on.other.now}.` : ''}`),
      h('dl', {}, ...goOnRows(on, now).flatMap((r) => [h('dt', {}, r.name), h('dd', {}, r.text, r.why ? h('span', {}, r.why) : null)])),
      b,
    ];
  }

  /** `held`: not known yet when it is null, and then nothing is said of the limits. `on`: what it keeps of the run it goes on from */
  function draw(next: FlowInfo, consent: FlowConsent | null, busy: boolean, held: Held | null, on: FlowGoOn | null): void {
    from = on;
    if (name !== next.name) {
      answers = {};
      several = false;
    }
    // (Cancel and another flow forget what was shown; a start under way does not)
    const again = !!asked && name === next.name && asked !== consent?.hash;
    if (consent && consent.hash !== asked) askedAt = performance.now();
    name = next.name;
    part('consent', consent ? JSON.stringify([next.source, consent]) : '', () => (consent ? agreement(next, consent, again) : []));
    asked = consent?.hash ?? '';
    const box = el.firstElementChild as HTMLElement;
    for (const b of box.querySelectorAll('button')) b.disabled = busy;
    part('about', next.description, () => (next.description ? [h('p', {}, next.description)] : []));
    part('kept', on ? on.hash : '', () => (on ? kept(on) : []));
    part('problems', JSON.stringify(next.problems), () => {
      if (!next.problems.length) return [];
      const line = (p: FlowInfo['problems'][number]): HTMLElement =>
        h('li', { class: p.warning ? 'warning' : '' }, h('span', { class: 'flow-line-no' }, `Line ${p.line}`), h('span', {}, p.text));
      const stops = [...next.problems].sort((a, b) => Number(!!a.warning) - Number(!!b.warning) || a.line - b.line);
      const n = mistakesOf(next);
      return [h('p', { class: n ? 'bad' : '' }, n ? `Fix ${n === 1 ? 'this' : `these ${n}`} in the file, then it can start.` : 'It can start. Look at this first.'), h('ul', {}, ...stops.map(line))];
    });
    part('asks', JSON.stringify([name, filled, several, next.asks]), () => next.asks.map(field));
    const one = !next.asks.length || !!consent || !!on;
    part('several', one ? '' : String(several), () => {
      if (one) return [];
      const b = h('button', { type: 'button', class: 'flow-text-btn' }, several ? 'Start one run' : 'Start several at once');
      b.onclick = () => {
        several = !several;
        counted();
        inputs()[0]?.focus();
      };
      return several ? [h('p', {}, `A run for each line, ${MOST} at most.${next.asks.length > 1 ? ' A field with one line holds for all of them.' : ''}`), b] : [b];
    });
    const runs = (said = count());
    const usd = held && !held.unheld ? held.limits.usd : undefined;
    const facts = [held ? limitsText(held.limits) : '', runs > 1 && usd !== undefined ? `Each run by itself: $${Math.round(usd * runs * 100) / 100} at most for all ${runs}.` : '', held?.unheld ?? '', next.copy ? 'Works in a copy of the project, on a branch of its own.' : '', outsideText(next)].filter(Boolean);
    // What it runs says these too
    part('facts', consent ? '-' : facts.join('\n'), () => (consent ? [] : facts.map((f) => h('p', {}, f))));
  }

  function inputs(): (HTMLInputElement | HTMLTextAreaElement)[] {
    return [...el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-ask]')];
  }

  return {
    el,
    draw,
    /** The flow of this name is to be started once more, with these answers */
    fill(flow: string, given: Record<string, string>): void {
      name = flow;
      several = false;
      answers = { ...given };
      filled++;
    },
    /** What the fields say now, those left empty as well */
    given: (): Record<string, string> => Object.fromEntries(inputs().map((i) => [i.dataset.ask!, i.value.trim()])),
    /** What it runs came on screen: the keyboard, and a screen reader, go there and not to its button */
    showConsent(): void {
      const box = el.firstElementChild as HTMLElement;
      box.tabIndex = -1;
      box.setAttribute('role', 'group');
      box.setAttribute('aria-labelledby', 'flow-consent-why');
      box.focus();
    },
    /** Where the cursor goes when the page opens: the first question without an answer */
    first: () => (el.hidden ? undefined : (inputs().find((i) => !i.value) ?? inputs()[0])),
    count,
    /** The answers of each run that is to start; null when one is missing: its field has the cursor and says so */
    starts(): Record<string, string>[] | null {
      const fields = inputs();
      const columns = table();
      const runs = count();
      for (const i of fields) i.removeAttribute('aria-invalid');
      fields.forEach((input, i) => {
        const empty = columns[i].indexOf('');
        if (columns[i].length > 1 && columns[i].length !== runs) wrong(input, `It has ${columns[i].length} lines, and another field has ${runs}. Give each run its line.`);
        else if (empty >= 0) wrong(input, columns[i].length > 1 ? `Line ${empty + 1} is empty.` : 'It needs an answer to start.');
      });
      const first = fields.find((i) => i.hasAttribute('aria-invalid'));
      first?.focus();
      return first ? null : Array.from({ length: runs }, (_, n) => Object.fromEntries(fields.map((input, i) => [input.dataset.ask!, columns[i][n] ?? columns[i][0]])));
    },
  };
}
