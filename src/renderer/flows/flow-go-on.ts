// Going on with a flow that was changed, in the Flow tab: the line under a run that is at rest while its file is another
// by now, and what its start page keeps of it. The page is flow-start.ts, what is kept says src/main/flows/reuse.ts.

import type { FlowGoOn, FlowRun } from '../../shared/flows';
import { h } from '../dom.js';

export interface GoOnDeps {
  /** What it comes to when this run goes on now, with these answers in place of its own */
  ask(run: string, answers?: Record<string, string>): Promise<FlowGoOn | null>;
  /** More is known */
  draw(): void;
  openRun(id: string): void;
  openStart(on: FlowGoOn): void;
}

/** Between two letters of an answer nothing is asked */
const TYPING_MS = 250;

export function createGoOn({ ask, draw, openRun, openStart }: GoOnDeps) {
  const words = h('p', { role: 'status' });
  const button = h('button', { type: 'button', class: 'btn sm' });
  const el = h('div', { class: 'flow-notice' }, words, h('div', { class: 'flow-actions' }, button));
  /** Of the run on screen */
  let line: { run: string; key: string; on: FlowGoOn | null } = { run: '', key: '', on: null };
  /** Of the run the start page goes on from */
  let page: { run: string; on: FlowGoOn | null; asked: number } = { run: '', on: null, asked: 0 };
  /** Counts what may have changed it: a file, a model */
  let news = 0;
  let timer = 0;

  async function look(run: FlowRun, key: string): Promise<void> {
    const mine = (line = { run: run.id, key, on: line.run === run.id ? line.on : null });
    const on = await ask(run.id).catch(() => null);
    if (line !== mine) return;
    line.on = on;
    draw();
  }

  /** The start page, once more: another answer, or another file */
  async function again(answers: Record<string, string>): Promise<void> {
    const { run } = page;
    const mine = ++page.asked;
    const on = await ask(run, answers).catch(() => null);
    // (without an answer it stays: the start says why it does not go)
    if (page.run !== run || page.asked !== mine || !on) return;
    page.on = on;
    draw();
  }

  return {
    el,
    /** `run`: the one on screen */
    draw(run: FlowRun | null): void {
      const key = run && !run.next && run.state !== 'running' ? [run.id, run.state, run.signoff?.hash, news].join(' ') : '';
      if (!key) line = { run: '', key, on: null };
      else if (key !== line.key) void look(run!, key);
      const { on } = line;
      const next = run?.next;
      const offer = !!on?.changed && on.kept.length > 0;
      el.hidden = !next && !offer;
      if (el.hidden) return;
      const [say, does] = next ? ['It went on with the changed flow.', 'Open that run'] : ['The flow has changed since this run began.', 'Go on with the changed flow'];
      if (words.textContent !== say) words.textContent = say;
      if (button.textContent !== does) button.textContent = does;
      button.onclick = () => (next ? openRun(next) : openStart(on!));
    },
    /** The start page goes on from this run */
    from(on: FlowGoOn): void {
      page = { run: on.run, on, asked: 0 };
    },
    /** What it keeps, as last heard */
    kept: () => page.on,
    typed(answers: () => Record<string, string>): void {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void again(answers()), TYPING_MS);
    },
    /** A file or a setting is another now */
    stale: () => void news++,
    again,
  };
}
