// What is different in a flow that changed, as its card shows it wherever it is agreed to: what decides, a line each; the
// changed lines; and all that it runs, behind a click. Main works it out (main/flows/change.ts).

import type { FlowChange } from '../../shared/flows';
import { h } from '../dom.js';
import { diffRows, renderDiff } from './diff.js';

/** `open`: all that it runs stands open, since they never agreed to what it was before */
export function flowChange(c: FlowChange, runs: string[], open = false): HTMLElement[] {
  // (a step inside a group is set in, as the engine wrote it)
  const lines = runs.map((l) => h('li', { class: /^\s/.test(l) ? 'in' : '' }, l.trim().replace(/^- /, '')));
  const all = h('details', { class: 'flow-change-all' }, h('summary', {}, 'All that it runs'), h('ul', {}, ...lines));
  all.open = open;
  return [h('ul', { class: 'flow-change-decides' }, ...c.decides.map((l) => h('li', {}, l))), ...c.lines.map((l) => renderDiff(l.file, diffRows(l.diff))), all];
}
