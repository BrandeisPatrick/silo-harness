// Runs of a flow that were started at once: a page with a line for each.

import type { FlowRunSummary } from '../../shared/flows';
import { h } from '../dom.js';
import { markHtml } from './flow-graph.js';
import { markOf, runWords } from './flow-model.js';

/** The page of them, in the order they were started. A line keeps its place while its run goes on. */
export function createBatchPage(open: (id: string) => void) {
  const list = h('ul', { class: 'flow-entries' });
  const el = h('div', { class: 'flow-many' }, list);
  let drawn = '';

  return {
    el,
    draw(runs: FlowRunSummary[], names: Map<string, string>): void {
      list.setAttribute('aria-label', `Runs of ${runs[0]?.name ?? 'a flow'}`);
      const rows = runs.map((r) => {
        const called = names.get(r.id) ?? r.name;
        const name = r.about && called.startsWith(`${r.name} · `) ? called.slice(r.name.length + 3) : called;
        return { id: r.id, mark: markOf(r.state), name, state: r.at && r.state !== 'done' && r.state !== 'stopped' ? `${runWords(r)}: ${r.at}` : runWords(r) };
      });
      const key = JSON.stringify(rows);
      if (key === drawn) return;
      drawn = key;
      rows.forEach((r, i) => {
        let row = list.children.item(i)?.firstElementChild as HTMLButtonElement | null | undefined;
        if (!row) {
          row = h('button', { type: 'button' }, h('span', { class: 'flow-state' }), h('span', { class: 'flow-entry-name' }), h('span', { class: 'flow-entry-state' }));
          list.append(h('li', {}, row));
        }
        const [mark, name, state] = row.children;
        if (mark.getAttribute('data-mark') !== r.mark) mark.innerHTML = markHtml(r.mark);
        mark.setAttribute('data-mark', r.mark);
        name.textContent = r.name;
        state.textContent = r.state;
        row.title = r.name;
        row.onclick = () => open(r.id);
      });
      while (list.children.length > rows.length) list.lastElementChild!.remove();
    },
  };
}
