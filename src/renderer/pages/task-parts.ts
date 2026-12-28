// The parts of the Scheduled tasks pages that stand by themselves: a run's row in a task's history, and the fields of
// the New / Edit task dialog that say when it runs. The pages are scheduled-page.ts; the pure words are in pages-model.ts.

import type { SessionMeta, SessionStatus } from '../../shared/types';
import type { ScheduleRun, ScheduleWhen } from '../../shared/schedules';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';
import { formatWhenAt, type Parsed } from '../settings/index.js';
import { DAY_NAMES, RHYTHM_KINDS, RUN_WORDS, fullRhythm, rhythmToWhen, rhythmWords, runState, type Rhythm, type RhythmKind, type RunState } from './pages-model.js';

/** A schedule error from the main process without its code ("bad_time: …" → "…") */
export const plainError = (msg: string): string => {
  const m = msg.replace(/^(?:ScheduleError: )?[a-z_]+: /, '');
  return m.charAt(0).toUpperCase() + m.slice(1);
};

export interface RunRowDeps {
  sessions(): SessionMeta[];
  status(id: string): SessionStatus;
  openSession(id: string): void;
}

/** One run in a task's history: how it stands, and why; opens its session */
export function runRow(d: RunRowDeps, r: ScheduleRun, i: number, latest: boolean): HTMLElement {
  const meta = d.sessions().find((x) => x.id === r.sessionId);
  const state: RunState = runState(r, latest, meta ? d.status(r.sessionId) : undefined);
  const glyph: Record<RunState, string> = {
    running: '<span class="spinner sm" aria-hidden="true"></span>',
    waiting: '<span class="pg-dot attention" aria-hidden="true"></span>',
    done: icon('circle-check', 14),
    failed: icon('circle-alert', 14),
    stopped: icon('circle-dashed', 14),
    'not-approved': '<span class="pg-dot attention" aria-hidden="true"></span>',
    stuck: '<span class="pg-dot attention" aria-hidden="true"></span>',
    limit: '<span class="pg-dot attention" aria-hidden="true"></span>',
    paused: '<span class="pg-dot attention" aria-hidden="true"></span>',
    overtaken: icon('circle-dashed', 14),
  };
  // (a flow that could not start got no session)
  const title = meta?.title ?? (r.sessionId ? 'A deleted session' : 'Did not start');
  const why = r.note ?? r.error;
  const when = `${formatWhenAt(r.at)}${r.continued ? ' · continued' : ''}${why ? ` · ${why.replace(/\.$/, '')}` : ''}`;
  const b = h(
    'button',
    { type: 'button', class: `pg-row run-row ${state}`, 'data-session': r.sessionId, 'data-focus': `run:${i}`, 'data-state': state, disabled: !meta, 'aria-label': `${title}, ${when}, ${RUN_WORDS[state]}${meta || !r.sessionId ? '' : ', its session was deleted'}` },
    h('span', { class: `pg-row-glyph ${state}`, html: glyph[state] }),
    h('span', { class: 'pg-row-text' }, h('span', { class: 'pg-row-title' }, title), h('span', { class: 'pg-row-meta' }, when)),
    h('span', { class: `pg-row-state ${state}` }, RUN_WORDS[state]),
  );
  if (why) b.title = why;
  b.addEventListener('click', () => d.openSession(r.sessionId));
  return b;
}

export interface RhythmField {
  el: HTMLElement;
  /** What it says now, or what is wrong with it */
  when(): Parsed<ScheduleWhen>;
  focus(): void;
  /** Words it again (once the dialog is up) */
  sync(): void;
}

/** When a task runs: the kind of rhythm, what that kind needs, and the first run in words */
export function rhythmField(start: Partial<Rhythm>, cleanError: (err: unknown) => string): RhythmField {
  const rhythm = fullRhythm(start);
  const kind = h('select', { id: 'task-rhythm' }) as HTMLSelectElement;
  for (const k of RHYTHM_KINDS) kind.append(h('option', { value: k.value }, k.label));
  kind.value = rhythm.kind;
  const kindWrap = h('span', { class: 'select' }, kind, h('span', { class: 'select-chev', html: icon('chevron-down', 14) }));
  const detail = h('div', { class: 'task-rhythm-detail', id: 'task-rhythm-detail' });
  const preview = h('p', { class: 'hint task-preview', id: 'task-preview', 'aria-live': 'polite' });
  let previewSeq = 0;
  const input = (attrs: Record<string, string>, value: string | number, on: (v: string) => void) => {
    const el = h('input', attrs) as HTMLInputElement;
    el.value = String(value);
    el.addEventListener('input', () => {
      on(el.value);
      void syncPreview();
    });
    return el;
  };
  const select = (id: string, label: string, choices: [string, string][], value: string, on: (v: string) => void) => {
    const el = h('select', { id, 'aria-label': label }) as HTMLSelectElement;
    for (const [v, l] of choices) el.append(h('option', { value: v }, l));
    el.value = value;
    el.addEventListener('change', () => {
      on(el.value);
      void syncPreview();
    });
    return h('span', { class: 'select' }, el, h('span', { class: 'select-chev', html: icon('chevron-down', 14) }));
  };
  const word = (t: string) => h('span', { class: 'task-word' }, t);
  const time = () => input({ id: 'task-time', type: 'time', 'aria-label': 'Time', class: 'task-time' }, rhythm.time, (v) => (rhythm.time = v));
  function drawDetail(): void {
    detail.innerHTML = '';
    switch (rhythm.kind) {
      case 'once':
        detail.append(word('On'), input({ id: 'task-at', type: 'datetime-local', 'aria-label': 'Date and time', class: 'task-at' }, rhythm.at, (v) => (rhythm.at = v)));
        break;
      case 'hourly':
        detail.append(word('At'), input({ id: 'task-minute', type: 'number', min: '0', max: '59', 'aria-label': 'Minutes past the hour', class: 'task-num' }, rhythm.minute, (v) => (rhythm.minute = Number(v))), word('minutes past the hour'));
        break;
      case 'interval':
        detail.append(
          word('Every'),
          input({ id: 'task-every', type: 'number', min: '1', 'aria-label': 'How many', class: 'task-num' }, rhythm.every, (v) => (rhythm.every = Number(v))),
          select('task-unit', 'Unit', [['minutes', 'minutes'], ['hours', 'hours'], ['days', 'days']], rhythm.unit, (v) => (rhythm.unit = v as 'minutes' | 'hours' | 'days')),
        );
        break;
      case 'daily':
      case 'weekdays':
        detail.append(word('At'), time());
        break;
      case 'weekly':
        detail.append(word('On'), select('task-day', 'Day of the week', DAY_NAMES.map((n, i) => [String(i), n]), String(rhythm.day), (v) => (rhythm.day = Number(v))), word('at'), time());
        break;
      case 'monthly':
        detail.append(word('On day'), input({ id: 'task-date', type: 'number', min: '1', max: '28', 'aria-label': 'Day of the month', class: 'task-num' }, rhythm.date, (v) => (rhythm.date = Number(v))), word('at'), time());
        break;
      case 'cron':
        detail.append(input({ id: 'task-cron', type: 'text', class: 'mono task-cron', spellcheck: 'false', 'aria-label': 'Cron rhythm', placeholder: '0 9 * * 1-5' }, rhythm.cron, (v) => (rhythm.cron = v)), word('minute hour day month weekday, local time'));
        break;
    }
  }
  kind.addEventListener('change', () => {
    rhythm.kind = kind.value as RhythmKind;
    drawDetail();
    void syncPreview();
  });
  async function syncPreview(): Promise<boolean> {
    const my = ++previewSeq;
    const w = rhythmToWhen(rhythm);
    if (!w.ok) {
      preview.textContent = w.error;
      preview.classList.add('bad');
      return false;
    }
    try {
      const p = await rpc('schedules.preview', w.value);
      if (my !== previewSeq) return true;
      preview.classList.remove('bad');
      preview.textContent = `${rhythmWords(p)}${p.nextRunAt ? ` · first run ${formatWhenAt(p.nextRunAt).replace(/^(Today|Tomorrow)/, (m) => m.toLowerCase())}` : ''}`;
      return true;
    } catch (err) {
      if (my !== previewSeq) return false;
      preview.textContent = plainError(cleanError(err));
      preview.classList.add('bad');
      return false;
    }
  }
  drawDetail();
  return {
    el: h('div', { class: 'field task-field' }, h('label', { class: 'field-label', for: 'task-rhythm' }, 'Schedule'), h('div', { class: 'task-rhythm' }, kindWrap, detail), preview),
    when: () => rhythmToWhen(rhythm),
    focus: () => detail.querySelector<HTMLElement>('input, select')?.focus(),
    sync: () => void syncPreview(),
  };
}

/** "Every day at 02:00" for a template's rhythm, without asking the main process */
export function rhythmLine(r: Rhythm): string {
  const f = fullRhythm(r);
  switch (f.kind) {
    case 'daily':
      return `Every day at ${f.time}`;
    case 'weekdays':
      return `Weekdays at ${f.time}`;
    case 'weekly':
      return `${DAY_NAMES[f.day]}s at ${f.time}`;
    case 'monthly':
      return `Monthly on day ${f.date} at ${f.time}`;
    case 'hourly':
      return `Every hour at :${String(f.minute).padStart(2, '0')}`;
    case 'interval':
      return `Every ${f.every} ${f.unit}`;
    case 'once':
      return 'Once';
    default:
      return f.cron;
  }
}
