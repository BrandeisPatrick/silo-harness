// The Cases page (docs/cases.md): the customer's own examples, a row each with how it did when it ran last. A row opens
// in place: why a try did not pass, its conversation, and the case as it is written. "Run all" runs them as `silo cases`
// does; what the project's cases run by themselves is shown first. "Save as a case…" is case-dialog.ts.

import type { CaseDetail, CaseListed, CasesView, CaseState } from '../../shared/cases';
import { formatDuration, h } from '../dom.js';
import { icon } from '../icons.js';
import { onPush, rpc } from '../rpc.js';
import { formatWhenAt } from '../settings/index.js';
import type { ConfirmOptions } from '../side-pane/index.js';
import { type CaseDialogDeps, openCaseDialog } from './case-dialog.js';
import { banner, keepFocus, pageHead, type PageHandle, type PageRoute } from './pages.js';

export interface CasesPageDeps extends Omit<CaseDialogDeps, 'saved'> {
  openPage(route: PageRoute): void;
  openSession(id: string): Promise<void>;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  showError(anchor: HTMLElement, message: string): void;
}

export interface CasesPage {
  render(route: PageRoute, root: HTMLElement): PageHandle | null;
  /** "Save as a case…" of a session; the new case is open on the page after it */
  save(sessionId: string): Promise<void>;
}

const GLYPH: Record<CaseState, string> = { passed: icon('circle-check', 14), some: icon('circle-alert', 14), failed: icon('circle-alert', 14), 'not run': icon('circle-dashed', 14) };

const many = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** How a case stands: a word or two at the right of its row */
function standing(c: CaseListed): { text: string; tone: string; glyph: string } {
  if (c.now) return { text: c.now.of > 1 ? `${c.now.done} of ${c.now.of} tries` : 'Running', tone: 'running', glyph: '<span class="spinner sm" aria-hidden="true"></span>' };
  if (c.problems.length) return { text: many(c.problems.length, 'mistake'), tone: 'failed', glyph: icon('circle-alert', 14) };
  if (!c.last) return { text: 'Not run yet', tone: '', glyph: icon('circle', 14) };
  const { state, passed, tries } = c.last;
  const text = state === 'not run' ? 'Did not run' : tries > 1 ? `Passed ${passed} of ${tries}` : state === 'passed' ? 'Passed' : 'Failed';
  return { text, tone: state === 'passed' || state === 'not run' ? '' : 'failed', glyph: GLYPH[state] };
}

/** What it runs, whose it is, when it ran, and that it did less than it would have */
const about = (c: CaseListed): string =>
  [
    c.critical ? 'critical' : '',
    c.runs ?? '',
    c.source === 'user' ? 'yours' : c.source === 'plugin' ? 'from a plugin' : '',
    c.last ? `${formatWhenAt(c.last.at)}${c.last.edited ? ', changed since' : ''}` : many(c.tries, 'try').replace('trys', 'tries'),
    c.last?.off ? `${many(c.last.off, 'call')} switched off` : '',
  ]
    .filter(Boolean)
    .join(' · ');

export function createCasesPage(d: CasesPageDeps): CasesPage {
  let view: CasesView | null = null;
  /** The rows that are open, with what is behind them once it is read */
  const open = new Map<string, CaseDetail | null>();
  let draw: (() => void) | null = null;

  async function load(): Promise<void> {
    const now = await rpc('cases.list');
    const behind = await Promise.all([...open.keys()].map(async (name) => [name, await rpc('cases.look', name)] as const));
    // (a row can have been closed meanwhile)
    for (const [name, x] of behind) if (open.has(name)) open.set(name, x);
    view = now;
    draw?.();
  }
  const reload = (): void => void load().catch(() => {});
  onPush('cases:changed', () => draw && reload());

  async function run(names: string[], anchor: HTMLElement, agreed?: string): Promise<void> {
    const r = await rpc('cases.run', names, agreed);
    if (r.ok) return;
    if (!r.consent) return d.showError(anchor, r.error ?? 'The cases could not run.');
    const { hash, shows } = r.consent;
    const one = shows.length === 1;
    const ok = await d.confirm({
      title: one ? `Run the case ${shows[0].case}?` : `Run ${many(names.length || (view?.cases.length ?? 0), 'case')}?`,
      description: `Somebody else may have written ${one ? 'this' : 'these'}, so look first. You are asked again when ${one ? 'it changes' : 'one changes'}.`,
      quote: { label: one ? `It ${shows[0].what}` : 'What they run', text: shows.map((s) => (one ? s.text : `# ${s.case} ${s.what}\n${s.text}`).trim()).join('\n\n'), mono: true },
      confirmLabel: 'Run',
    });
    if (ok) await run(names, anchor, hash);
  }
  const guarded = (anchor: HTMLElement, work: () => Promise<void>): void => void work().catch((err) => d.showError(anchor, d.cleanError(err)));

  function button(label: string, focus: string, on: (b: HTMLElement) => Promise<void>, disabled = false, cls = 'btn sm'): HTMLElement {
    const b = h('button', { type: 'button', class: cls, 'data-focus': focus, disabled }, label);
    b.addEventListener('click', () => guarded(b, () => on(b)));
    return b;
  }

  function tryRow(c: CaseListed, t: CaseDetail['tries'][number], i: number, of: number): HTMLElement {
    const word = t.state === 'passed' ? 'Passed' : t.state === 'failed' ? 'Failed' : 'Did not run';
    const facts = [t.column ?? '', formatDuration(t.seconds * 1000), t.usd === undefined ? '' : `$${t.usd.toFixed(t.usd < 0.1 ? 4 : 2)}`].filter(Boolean).join(' · ');
    const opens = t.opens
      ? button('Open session', `try:${c.name}:${i}`, async (b) => {
          const r = await rpc('cases.openTry', c.name, i);
          if (r.ok) await d.openSession(r.sessionId);
          else d.showError(b, r.error);
        }, false, 'link-btn')
      : null;
    return h(
      'li',
      { class: `case-try ${t.state === 'failed' ? 'failed' : ''}` },
      h('div', { class: 'case-try-head' }, h('span', { class: 'case-try-state' }, of > 1 ? `Try ${i + 1}: ${word.toLowerCase()}` : word), h('span', { class: 'pg-row-meta' }, facts), h('span', { class: 'spacer' }), opens),
      t.why ? h('p', { class: 'case-why' }, t.why) : null,
      t.ended ? h('p', { class: 'pg-row-meta' }, t.ended) : null,
      t.off.length ? h('p', { class: 'pg-row-meta' }, `Switched off for the try: ${t.off.join(', ')}`) : null,
      t.leftOut.length ? h('p', { class: 'pg-row-meta' }, `Hooks that did not run: ${t.leftOut.join(', ')}`) : null,
    );
  }

  function detailOf(c: CaseListed): HTMLElement {
    const x = open.get(c.name);
    const el = h('div', { class: 'case-detail' });
    if (!x) return el;
    if (c.problems.length) el.append(h('ul', { class: 'case-problems' }, ...c.problems.map((p) => h('li', {}, h('span', { class: 'pg-row-meta' }, `Line ${p.line}`), h('span', {}, p.text)))));
    if (x.tries.length) el.append(h('ul', { class: 'case-tries' }, ...x.tries.map((t, i) => tryRow(c, t, i, x.tries.length))));
    el.append(
      h('pre', { class: 'case-text', tabindex: '0', 'aria-label': `The file of ${c.name}` }, x.text.trim()),
      h(
        'div',
        { class: 'case-actions' },
        button('Run', `run:${c.name}`, (b) => run([c.name], b), Boolean(view?.running || view?.why || c.problems.length)),
        button('Open file', `file:${c.name}`, async (b) => {
          const r = await rpc('cases.openFile', c.name);
          if (!r.ok) d.showError(b, r.error ?? 'The file could not be opened.');
        }),
      ),
    );
    return el;
  }

  function rowOf(c: CaseListed): HTMLElement {
    const s = standing(c);
    const isOpen = open.has(c.name);
    const b = h(
      'button',
      { type: 'button', class: 'pg-row case-row', 'data-case': c.name, 'data-focus': `case:${c.name}`, 'aria-expanded': String(isOpen) },
      h('span', { class: `pg-row-glyph ${s.tone}`, html: s.glyph }),
      h('span', { class: 'pg-row-text' }, h('span', { class: 'pg-row-title' }, c.name), h('span', { class: 'pg-row-meta' }, about(c))),
      h('span', { class: `pg-row-state ${s.tone}` }, s.text),
    );
    b.addEventListener('click', () => {
      if (open.delete(c.name)) return draw?.();
      guarded(b, async () => {
        open.set(c.name, await rpc('cases.look', c.name));
        draw?.();
      });
    });
    return h('li', {}, b, isOpen ? detailOf(c) : null);
  }

  /** "3 of 4 cases passed every try": one that did not run did not pass */
  const sum = (cases: CaseListed[]): string =>
    cases.some((c) => c.last) ? `${cases.filter((c) => c.last?.state === 'passed' && !c.problems.length).length} of ${many(cases.length, 'case')} passed every try.` : 'Your own examples, and whether the agent gets them right.';

  function render(route: PageRoute, root: HTMLElement): PageHandle | null {
    if (route.page !== 'cases') return null;
    if (route.name) open.set(route.name, null);
    const col = h('div', { class: 'pg-col' });
    root.append(col);
    draw = () => {
      const v = view;
      if (!v) return;
      keepFocus(col, () => {
        const all = v.running ? button('Stop', 'all', () => rpc('cases.stop'), false, 'btn') : button('Run all', 'all', (b) => run([], b), Boolean(v.why), 'btn');
        col.replaceChildren(pageHead('Cases', { sub: sum(v.cases), actions: v.cases.length ? h('div', { class: 'pg-head-actions' }, all) : null }));
        if (v.why || v.problem) col.append(banner(v.why ?? v.problem!, { icon: 'circle-alert' }));
        if (v.cases.length) col.append(h('ul', { class: 'pg-rows', id: 'cases' }, ...v.cases.map(rowOf)));
        else {
          col.append(
            h(
              'div',
              { class: 'pg-empty', id: 'cases-empty' },
              h('span', { class: 'pg-empty-icon', html: icon('list-checks', 20) }),
              h('h2', { class: 'pg-empty-title' }, 'No cases yet'),
              h('p', { class: 'pg-empty-text' }, 'A case is an example with the answer it should have. When a session got something wrong, open its menu in the sidebar and choose Save as a case. Silo then tells you whether the next change puts it right.'),
            ),
          );
        }
      });
    };
    draw();
    void load().catch((err) => col.replaceChildren(pageHead('Cases'), h('p', { class: 'pg-none' }, d.cleanError(err))));
    return { crumbs: { parent: { label: 'Customize', route: { page: 'customize' } }, title: 'Cases' }, route: () => ({ page: 'cases' }), dispose: () => (draw = null) };
  }

  return {
    render,
    save: (sessionId) =>
      openCaseDialog(sessionId, {
        ...d,
        saved: async (name, elsewhere) => {
          if (elsewhere) await d.openSession(sessionId);
          open.clear();
          d.openPage({ page: 'cases', name });
        },
      }),
  };
}
