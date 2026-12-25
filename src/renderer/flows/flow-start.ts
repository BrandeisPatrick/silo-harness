// The Flow tab before anything runs: the list of flows (with this session's runs), and one flow's page above its
// graph: what it is for, its mistakes by line, what it asks for, where it stops and what may act outside.

import type { FlowInfo, FlowRunSummary } from '../../shared/flows';
import { escapeHtml, h } from '../dom.js';
import { icon } from '../icons.js';
import { relativeTime } from '../transcript/index.js';
import { limitsText, markOf, outsideText, RUN_WORDS } from './flow-model.js';
import { markHtml } from './flow-graph.js';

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
  openTree(): void;
}

/** The first page of the tab: what this session has, then the flows it can start */
export function createFlowList({ openFlow, openRun, openTree }: ListDeps) {
  const el = h('div', { class: 'flow-list' });
  const part = parts(el);

  function row(cls: string, lead: string, name: string, line: string, side: string, bad: boolean, run: () => void): HTMLElement {
    const b = h('button', { type: 'button', class: `flow-row ${cls}`, html: `${lead}<span class="flow-row-text"><span class="flow-row-name">${escapeHtml(name)}</span>${line ? `<span class="flow-row-line">${escapeHtml(line)}</span>` : ''}</span><span class="flow-row-side${bad ? ' bad' : ''}">${escapeHtml(side)}</span>${icon('chevron-right', 14, 'flow-row-go')}` });
    b.onclick = run;
    return b;
  }

  return {
    el,
    draw(flows: FlowInfo[], runs: FlowRunSummary[], subSessions: number, now: number): void {
      const rows = [
        ...(subSessions ? [() => row('', icon('sub-session', 16), 'Sub-sessions', '', String(subSessions), false, openTree)] : []),
        ...runs.map((r) => () => row('', markHtml(markOf(r.state)), r.name, r.at && r.state !== 'done' ? `${RUN_WORDS[r.state]} at ${r.at}` : RUN_WORDS[r.state], relativeTime(r.startedAt, now), false, () => openRun(r.id))),
      ];
      const when = runs.map((r) => [r.id, r.name, r.state, r.at, relativeTime(r.startedAt, now)]);
      part('session', JSON.stringify([subSessions, when]), () => (rows.length ? [h('h3', {}, 'In this session'), ...rows.map((make) => make())] : []));
      const from = { project: 'this project', user: 'yours', plugin: 'from a plugin' };
      part('flows', JSON.stringify([rows.length > 0, flows.map((f) => [f.name, f.description, f.source, mistakesOf(f)])]), () => [
        ...(rows.length && flows.length ? [h('h3', {}, 'Start a flow')] : []),
        ...flows.map((f) => {
          const n = mistakesOf(f);
          return row('', icon('flow', 16), f.name, f.description, n ? `${n} mistake${n === 1 ? '' : 's'}` : from[f.source], n > 0, () => openFlow(f.name));
        }),
      ]);
    },
  };
}

/** One flow, before a run: everything but its graph */
export function createStartPage({ start }: { start(): void }) {
  const el = h('div', { class: 'flow-start' });
  const part = parts(el);
  /** By name: what the user typed stays when the file changes under it */
  let answers: Record<string, string> = {};
  let name = '';

  function field(ask: FlowInfo['asks'][number], at: number): HTMLElement {
    const id = `flow-ask-${at}`;
    const input = h('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-ask': ask.name, 'aria-describedby': `${id}-hint` });
    input.value = answers[ask.name] ?? ask.default ?? '';
    input.oninput = () => {
      answers[ask.name] = input.value;
      input.removeAttribute('aria-invalid');
    };
    input.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      start();
    };
    return h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, ask.question), input, h('p', { class: 'flow-ask-hint', id: `${id}-hint` }, 'It needs an answer to start.'));
  }

  function draw(next: FlowInfo): void {
    if (name !== next.name) answers = {};
    name = next.name;
    part('about', next.description, () => (next.description ? [h('p', {}, next.description)] : []));
    part('problems', JSON.stringify(next.problems), () => {
      if (!next.problems.length) return [];
      const line = (p: FlowInfo['problems'][number]): HTMLElement =>
        h('li', { class: p.warning ? 'warning' : '' }, h('span', { class: 'flow-line-no' }, `Line ${p.line}`), h('span', {}, p.text));
      const stops = [...next.problems].sort((a, b) => Number(!!a.warning) - Number(!!b.warning) || a.line - b.line);
      const n = mistakesOf(next);
      return [h('p', { class: n ? 'bad' : '' }, n ? `Fix ${n === 1 ? 'this' : `these ${n}`} in the file, then it can start.` : 'It can start. Look at this first.'), h('ul', {}, ...stops.map(line))];
    });
    part('asks', JSON.stringify([name, next.asks]), () => next.asks.map(field));
    const facts = [limitsText(next.limits), next.copy ? 'Works in a copy of the project, on a branch of its own.' : '', outsideText(next)].filter(Boolean);
    part('facts', facts.join('\n'), () => facts.map((f) => h('p', {}, f)));
  }

  const inputs = (): HTMLInputElement[] => [...el.querySelectorAll<HTMLInputElement>('[data-ask]')];

  return {
    el,
    draw,
    /** Where the cursor goes when the page opens: the first question without an answer */
    first: () => (el.hidden ? undefined : (inputs().find((i) => !i.value) ?? inputs()[0])),
    /** The answers; null when one is missing: its field has the cursor and says so */
    answers(): Record<string, string> | null {
      const missing = inputs().filter((i) => !i.value.trim());
      for (const i of missing) i.setAttribute('aria-invalid', 'true');
      missing[0]?.focus();
      return missing.length ? null : Object.fromEntries(inputs().map((i) => [i.dataset.ask!, i.value.trim()]));
    },
  };
}
