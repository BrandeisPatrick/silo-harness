// The session's goal (/goal) above the chat bar: what it works toward, the command that checks it, where that stands and
// why, with Resume while it is paused and × to end it. One that is over stays until the next message, or until × puts it
// away.

import type { SessionGoal } from '../../shared/types';
import { bus } from '../bus.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';

export interface GoalStripDeps {
  /** #goal-strip */
  root: HTMLElement;
  /** The session on screen */
  sessionId(): string | null | undefined;
  /** An action failed: said at its button */
  failed(button: HTMLElement, text: string): void;
}

const TITLES: Record<SessionGoal['state'], string> = {
  active: 'Goal',
  paused: 'Goal paused',
  met: 'Goal met',
  impossible: 'Goal cannot be met',
  limit: 'Goal stopped at its limit',
};

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** How long it took, once it is over */
function took(goal: SessionGoal): string {
  const min = Math.round(((goal.endedAt ?? goal.setAt) - goal.setAt) / 60_000);
  return min < 1 ? '' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** The line under the goal: what it waits for, why it is paused, else what the last check said */
export function goalNews(goal: SessionGoal): string {
  if (goal.state === 'active' && goal.waiting === 'sessions') return 'Waiting for its sub-sessions';
  if (goal.state === 'active' && goal.waiting === 'plan') return 'Waiting for your answer to the plan';
  const last = goal.reason ?? '';
  if (goal.state === 'paused') return [goal.paused, last].filter(Boolean).join(' ');
  return goal.state === 'active' && last ? `Not met yet: ${last}` : last;
}

export function createGoalStrip({ root, sessionId, failed }: GoalStripDeps): { show(goal: SessionGoal | undefined): void } {
  root.innerHTML =
    `<span class="goal-icon"></span><div class="goal-lines"><div class="goal-line"><span class="goal-title"></span><span class="goal-text"></span><code class="goal-check"></code></div><div class="goal-news"></div></div>` +
    `<span class="goal-count"></span><button type="button" class="btn sm goal-resume">Resume</button>` +
    `<button type="button" class="icon-btn sm goal-clear">${icon('x', 14)}</button>`;
  const part = <T extends HTMLElement>(cls: string) => root.querySelector<T>(`.${cls}`)!;
  const resume = part<HTMLButtonElement>('goal-resume');
  const clear = part<HTMLButtonElement>('goal-clear');

  function show(goal: SessionGoal | undefined): void {
    root.hidden = !goal;
    if (!goal) return;
    const over = goal.state !== 'active' && goal.state !== 'paused';
    root.dataset.state = goal.state;
    part('goal-icon').innerHTML = icon(goal.state === 'met' ? 'circle-check' : goal.state === 'impossible' ? 'circle-alert' : 'target', 16);
    part('goal-title').textContent = TITLES[goal.state];
    const text = part('goal-text');
    text.textContent = goal.condition.replace(/\s+/g, ' ');
    text.dataset.tip = goal.condition.length > 1200 ? `${goal.condition.slice(0, 1200)}…` : goal.condition;
    const check = part('goal-check');
    check.textContent = goal.check?.replace(/\s+/g, ' ') ?? '';
    check.dataset.tip = goal.check ? `Met when this command ends with exit code 0: ${goal.check}` : '';
    check.hidden = !goal.check;
    const news = part('goal-news');
    news.textContent = goalNews(goal);
    news.dataset.tip = news.textContent;
    news.hidden = !news.textContent;
    part('goal-count').textContent = goal.checks ? [plural(goal.checks, 'check'), over ? took(goal) : ''].filter(Boolean).join(' · ') : '';
    resume.hidden = goal.state !== 'paused';
    clear.dataset.tip = over ? 'Dismiss' : 'Clear the goal';
    clear.setAttribute('aria-label', clear.dataset.tip);
  }

  const act = (button: HTMLButtonElement, run: (id: string) => Promise<string | undefined>) => {
    button.onclick = async () => {
      const id = sessionId();
      if (!id || button.disabled) return;
      button.disabled = true;
      try {
        const problem = await run(id);
        if (problem) failed(button, problem);
      } catch (err) {
        failed(button, err instanceof Error ? err.message : String(err));
      } finally {
        button.disabled = false;
      }
    };
  };
  act(resume, async (id) => {
    const r = await rpc('goal.resume', id);
    return r.ok ? undefined : (r.error ?? 'It could not go on.');
  });
  act(clear, async (id) => void (await rpc('goal.clear', id)));

  // Every change of a goal comes with the session's meta; a switch brings the other session's from the list
  bus.on('agent-event', (ev, id) => {
    if (ev.type === 'session_changed' && id === sessionId()) show(ev.session.goal);
  });
  bus.on('sessions', (metas) => {
    const own = metas.find((m) => m.id === sessionId());
    if (own) show(own.goal);
  });
  show(undefined);
  return { show };
}
