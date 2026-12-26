// A task that starts a flow (docs/flows.md) instead of sending a prompt: the first field of the New / Edit task dialog,
// where the user picks one or the other, and what a task's page says about its flow.

import type { ScheduledFlow, ScheduleFlowChoice, Schedule } from '../../shared/schedules';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';

export type Does = { ok: true; prompt?: string; flow?: ScheduledFlow } | { ok: false; error: string };

export interface DoesField {
  el: HTMLElement;
  /** What a task is called that got no name: as its flow is */
  name(): string;
  /** What each run does as the form says it now, or what is missing */
  read(): Does;
  focus(): void;
  /** Another folder has other flows */
  folder(cwd: string): void;
}

const chevron = () => h('span', { class: 'select-chev', html: icon('chevron-down', 14) });

/** Instructions, or a flow with its answers. `named` hears of the flow picked: a task without a name takes it. */
export function doesField(start: { prompt: string; flow?: ScheduledFlow; cwd: string }, named: (flow: string) => void): DoesField {
  let does: 'prompt' | 'flow' = start.flow ? 'flow' : 'prompt';
  let choices: ScheduleFlowChoice[] | null = null;
  let picked = start.flow?.name ?? '';
  /** By name: what was typed stays when another flow asks for the same */
  const answers: Record<string, string> = { ...start.flow?.answers };
  let asked = 0;

  const prompt = h('textarea', { id: 'task-prompt', rows: '5', placeholder: 'Summarise what changed in the repo since yesterday…', maxlength: '8000', 'aria-label': 'Instructions' }) as HTMLTextAreaElement;
  prompt.value = start.prompt;
  const select = h('select', { id: 'task-flow', 'aria-label': 'Flow' }) as HTMLSelectElement;
  const about = h('div', { class: 'task-flow-about', id: 'task-flow-about' });
  const overtakes = h('input', { type: 'checkbox', class: 'switch', role: 'switch', id: 'task-overtakes' }) as HTMLInputElement;
  overtakes.checked = start.flow?.overtakes === true;
  const older = h('label', { class: 'task-older', for: 'task-overtakes' }, h('span', {}, 'Stop an older run that still waits for me when the next one starts'), overtakes);
  const flowBox = h('div', { class: 'task-flow' }, h('span', { class: 'select' }, select, chevron()), about, older);

  const now = () => choices?.find((c) => c.name === picked);

  function drawAbout(): void {
    const f = now();
    about.replaceChildren();
    older.hidden = !f;
    if (choices && !choices.length) return about.append(h('p', { class: 'hint' }, 'This folder has no flows yet. A flow is a file in .silo-harness/flows/. Ask the agent to write one.'));
    if (!f) return;
    if (f.description) about.append(h('p', { class: 'hint' }, f.description));
    if (f.problem) about.append(h('p', { class: 'hint task-flow-bad' }, `It cannot start. ${f.problem}`));
    if (f.agree) about.append(h('p', { class: 'hint task-flow-agree', id: 'task-flow-agree' }, `${f.agree} Until then the task does not start it.`));
    f.asks.forEach((a, i) => {
      const id = `task-ask-${i}`;
      const input = h('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-ask': a.name, placeholder: a.default ?? a.example ?? '' }) as HTMLInputElement;
      input.value = answers[a.name] ?? '';
      input.addEventListener('input', () => (answers[a.name] = input.value));
      about.append(h('div', { class: 'field task-field' }, h('label', { class: 'field-label', for: id }, a.question), input));
    });
  }

  function drawChoices(): void {
    const names = (choices ?? []).map((c) => c.name);
    // (a flow that is gone stays the one picked, so that saving says so)
    if (!picked || (choices && !names.includes(picked) && picked !== start.flow?.name)) picked = names[0] ?? '';
    const gone = picked && !names.includes(picked);
    select.replaceChildren(...(choices === null ? [h('option', { value: '' }, 'Loading…')] : []), ...(choices && gone ? [h('option', { value: picked }, `${picked} (not in this folder)`)] : []), ...names.map((n) => h('option', { value: n }, n)), ...(choices && !names.length && !gone ? [h('option', { value: '' }, 'No flows here')] : []));
    select.value = picked;
    select.disabled = !names.length;
    drawAbout();
    if (does === 'flow' && picked) named(picked);
  }

  async function load(cwd: string): Promise<void> {
    const my = ++asked;
    choices = null;
    drawChoices();
    const got = await rpc('schedules.flows', cwd).catch(() => []);
    if (my !== asked) return;
    choices = got;
    drawChoices();
  }

  const show = () => {
    prompt.hidden = does !== 'prompt';
    flowBox.hidden = does !== 'flow';
  };
  const radio = (value: 'prompt' | 'flow', label: string) => {
    const r = h('input', { type: 'radio', name: 'task-does', value, id: `task-does-${value}` }) as HTMLInputElement;
    r.checked = does === value;
    r.addEventListener('change', () => {
      does = value;
      show();
      if (does === 'flow' && picked) named(picked);
    });
    return h('label', {}, r, h('span', {}, label));
  };
  select.addEventListener('change', () => {
    picked = select.value;
    drawAbout();
    named(picked);
  });
  show();
  void load(start.cwd);

  return {
    el: h('div', { class: 'task-does' }, h('div', { class: 'field task-field' }, h('span', { class: 'field-label' }, 'What it does'), h('div', { class: 'segmented task-target', role: 'radiogroup', 'aria-label': 'What it does' }, radio('prompt', 'Follows instructions'), radio('flow', 'Starts a flow')), prompt), flowBox),
    name: () => (does === 'flow' ? picked : ''),
    read() {
      if (does === 'prompt') {
        const text = prompt.value.trim();
        return text ? { ok: true, prompt: text } : { ok: false, error: 'Write what each run should do.' };
      }
      if (!picked) return { ok: false, error: 'Pick a flow, or write instructions.' };
      const asks = now()?.asks ?? [];
      const open = asks.find((a) => !answers[a.name]?.trim() && a.default === undefined);
      if (open) return { ok: false, error: `Answer this first: ${open.question}` };
      const said = Object.fromEntries(asks.map((a) => [a.name, answers[a.name]?.trim() ?? '']).filter(([, v]) => v));
      return { ok: true, flow: { name: picked, ...(Object.keys(said).length ? { answers: said } : {}), ...(overtakes.checked ? { overtakes: true } : {}) } };
    },
    focus() {
      if (does === 'prompt') return prompt.focus();
      const empty = [...about.querySelectorAll<HTMLInputElement>('[data-ask]')].find((x) => !x.value.trim() && !x.placeholder);
      (empty ?? select).focus();
    },
    folder: (cwd) => void load(cwd),
  };
}

/** A task's page: the flow it starts, with its answers */
export function flowFacts(s: Schedule): HTMLElement[] {
  if (!s.flow) return [];
  return [
    h('p', { class: 'pg-side-text', id: 'task-flow-name' }, s.flow.name),
    ...Object.entries(s.flow.answers ?? {}).map(([k, v]) => h('p', { class: 'pg-side-note' }, `${k}: ${v.length > 160 ? `${v.slice(0, 160)}…` : v}`)),
    h('p', { class: 'pg-side-note' }, s.flow.overtakes ? 'An older run that still waits for you is stopped when the next one starts.' : 'A run that waits for you does not hold up the next one.'),
  ];
}
