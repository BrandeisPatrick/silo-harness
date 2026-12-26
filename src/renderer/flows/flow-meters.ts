// What a run has used against its limits, under its name in the Flow tab, with what it has of the run before and the
// branch it works on. The numbers are worked out in flow-model.ts.

import type { FlowRun } from '../../shared/flows';
import { h } from '../dom.js';
import { meters } from './flow-model.js';
import { began, keptText } from './run-names.js';

export function createMeters() {
  const el = h('div', { class: 'flow-meters' });
  let drawn = '';
  return {
    el,
    /** `seenAt`: when this state of the run came in */
    draw(r: FlowRun | null, seenAt: number, now: number): void {
      const rows: { name: string; text: string; part: number | null }[] = r ? meters(r, seenAt, now) : [];
      if (r?.after) rows.push({ name: 'Kept', text: `${keptText(r.after.kept) || 'Nothing'}, of the run of ${began(r.after.startedAt, now)}`, part: null });
      if (r?.worktree) rows.push({ name: 'Branch', text: r.worktree.branch, part: null });
      const key = JSON.stringify(rows);
      el.hidden = !rows.length;
      if (key === drawn) return;
      drawn = key;
      // No focus and nothing open is in here: it is written anew
      el.replaceChildren(
        ...rows.flatMap((m) => [
          h('span', {}, m.name),
          m.part === null ? h('span', { class: 'flow-value wide', title: m.text }, m.text) : h('span', { class: 'flow-bar' }, h('i', { style: `width:${(m.part * 100).toFixed(1)}%` })),
          ...(m.part === null ? [] : [h('span', { class: 'flow-value' }, m.text)]),
        ]),
      );
    },
  };
}
