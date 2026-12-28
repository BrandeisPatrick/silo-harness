// The elements of the session list's rows (what they say comes from sidebar-model.ts, run-rows.ts and work-rows.ts).

import { escapeHtml } from '../dom.js';
import { icon } from '../icons.js';
import { runLine, runWord, type SideMeta } from './run-rows.js';
import { leadFor, type Indicator, type Row } from './sidebar-model.js';
import type { WorkLine } from './work-rows.js';

/** `text` with [start, end) wrapped in <mark>, escaped. */
export function highlight(text: string, range: [number, number] | null): string {
  if (!range) return escapeHtml(text);
  const [s, e] = range;
  return `${escapeHtml(text.slice(0, s))}<mark>${escapeHtml(text.slice(s, e))}</mark>${escapeHtml(text.slice(e))}`;
}

const SPINNER = '<span class="spinner sm" aria-hidden="true"></span>';

function indicatorHtml(ind: Indicator): string {
  if (!ind) return '';
  switch (ind.kind) {
    case 'running':
      return '<span class="trail-meta"><span class="spinner sm" aria-label="Running"></span></span>';
    case 'attention':
      return `<span class="trail-meta" data-tip="${ind.inside ? 'Something inside waits for you' : ind.reason === 'plan' ? 'Plan waiting for review' : ind.reason === 'question' ? 'Waiting for your answer' : 'Waiting for your approval'}"><span class="status-dot attention" aria-label="Waiting for you"></span></span>`;
    case 'unread':
      return '<span class="trail-meta" data-tip="Finished while you were away"><span class="status-dot unread" aria-label="Unread"></span></span>';
    case 'failed':
      return `<span class="trail-meta failed" data-tip="${escapeHtml(`Stopped on an error${ind.message ? `: ${ind.message.slice(0, 200)}` : ''}`)}"><span class="icon-label" role="img" aria-label="Stopped on an error">${icon('circle-alert', 14)}</span></span>`;
    case 'draft':
      return `<span class="trail-meta draft" data-tip="Has a draft" aria-label="Draft">${icon('pencil', 14)}</span>`;
    case 'family':
      return ind.count
        ? `<span class="trail-meta family ${ind.inside ?? ''}" data-tip="${ind.count} session${ind.count === 1 ? '' : 's'} inside${ind.inside === 'running' ? ', one working' : ind.inside ? ', one finished while you were away' : ''}">${icon('git-branch', 14)}<span class="family-count">${ind.count}</span></span>`
        : `<span class="trail-meta family" data-tip="Has forks or sub-sessions">${icon('git-branch', 14)}</span>`;
    case 'fork':
      return `<span class="trail-meta kind" data-tip="Forked session">${icon('git-branch', 14)}</span>`;
    case 'spawn':
      return `<span class="trail-meta kind" data-tip="${ind.agent ? escapeHtml(`Agent: ${ind.agent}`) : 'Sub-session'}">${icon('sub-session', 14)}</span>`;
    case 'dream':
      return ind.waiting ? '<span class="trail-meta dream" data-tip="Suggestions wait for you"><span class="status-dot attention" aria-label="Waiting for you"></span></span>' : '';
    case 'run': {
      // (the words of one that goes or wants the user are in its second line)
      if (!ind.state) return '';
      const mark = ind.mark === 'running' ? SPINNER : ind.mark ? `<span class="status-dot ${ind.mark}"${ind.mark === 'unread' ? ' aria-label="Unread"' : ' aria-hidden="true"'}></span>` : '';
      return `<span class="trail-meta run${ind.state === 'failed' ? ' failed' : ''}">${runLine(ind) ? '' : `<span class="run-word">${runWord(ind.state)}</span>`}${mark}</span>`;
    }
  }
}

/** The mark in front of a title: a scheduled run's lightning, a dream's moon, a flow's steps */
function leadHtml(m: SideMeta): string {
  const lead = leadFor(m);
  if (lead === 'schedule') return `<span class="lead schedule" data-tip="Scheduled run" aria-label="Scheduled run:">${icon('zap', 14)}</span>`;
  if (lead === 'dream') return `<span class="lead dream" data-tip="Dream" aria-label="Dream:">${icon('moon', 14)}</span>`;
  if (lead === 'flow') return `<span class="lead flow" data-tip="A flow" aria-label="Flow:">${icon('flow', 14)}</span>`;
  return '';
}

export function groupEl(r: Extract<Row, { kind: 'group' }>): HTMLElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'session-group' + (r.collapsed ? ' collapsed' : '');
  el.dataset.group = r.label;
  el.dataset.key = `g:${r.label}`;
  el.setAttribute('aria-expanded', String(!r.collapsed));
  el.setAttribute('aria-label', `${r.label}, ${r.sessions} session${r.sessions === 1 ? '' : 's'}${r.collapsed ? ', collapsed' : ''}`);
  el.innerHTML = `<span class="group-label">${escapeHtml(r.label)}</span><span class="group-chev">${icon('chevron-down', 12)}</span>`;
  return el;
}

/** What a row says in its second line: the work of a sub-session, or of the sub-sessions under it */
export type SubLine = Pick<WorkLine, 'text' | 'facts'> & { state?: WorkLine['state'] };

/** The second line of a row, written, changed in place or taken away: nothing else of the row is touched */
export function setSubLine(row: HTMLElement, line: SubLine | null): void {
  let el = row.querySelector<HTMLElement>(':scope > .sub-line');
  row.classList.toggle('two', !!line);
  if (!line) return el?.remove();
  if (!el) {
    el = document.createElement('span');
    el.className = 'sub-line';
    el.innerHTML = '<span class="sub-text"></span><span class="sub-facts"></span>';
    row.append(el);
  }
  el.classList.toggle('failed', line.state === 'failed');
  const [text, facts] = el.children as unknown as [HTMLElement, HTMLElement];
  if (text.textContent !== line.text) {
    text.textContent = line.text;
    text.title = line.text;
  }
  if (facts.textContent !== line.facts) facts.textContent = line.facts;
}

export interface SessionRowState {
  /** It is on screen (for a folded run: one of its steps is) */
  active: boolean;
  running: boolean;
  menuOpen: boolean;
  line: SubLine | null;
}

export function sessionEl(r: Extract<Row, { kind: 'session' }>, { active, running, menuOpen, line }: SessionRowState): HTMLElement {
  const m = r.meta;
  const el = document.createElement('div');
  el.className =
    'session-item' +
    (m.run ? ' flow-run' : '') +
    (active ? ' active' : '') +
    (running ? ' running' : '') +
    (r.depth > 0 ? ' nested' : '') +
    (r.children ? ' has-children' : '') +
    (r.collapsed ? ' collapsed' : '') +
    (r.merged ? ' merged' : '') +
    (menuOpen ? ' menu-open' : '');
  el.dataset.id = m.id;
  el.dataset.key = `s:${m.id}`;
  el.dataset.depth = String(r.depth);
  if (r.parentId) el.dataset.parent = r.parentId;
  el.style.setProperty('--indent', String(r.indent));
  el.setAttribute('role', 'button');
  if (active) el.setAttribute('aria-current', 'true');
  if (r.children) el.setAttribute('aria-expanded', String(!r.collapsed));
  let lines = '';
  for (const level of r.rails) lines += `<span class="tree-line rail" style="--level:${level}" aria-hidden="true"></span>`;
  if (r.depth > 0) lines += `<span class="tree-line elbow${r.last ? '' : ' more'}" style="--level:${r.indent}" aria-hidden="true"></span>`;
  const toggle = r.children
    ? `<button type="button" class="tree-toggle" tabindex="-1" aria-label="${r.collapsed ? 'Expand' : 'Collapse'}" data-tip="${r.collapsed ? 'Show' : 'Hide'} ${m.run?.many ? 'its runs' : `${r.descendants} session${r.descendants === 1 ? '' : 's'}`}">${icon('chevron-down', 12)}</button>`
    : '';
  el.innerHTML =
    lines +
    leadHtml(m) +
    `<span class="label">${escapeHtml(m.title)}</span>${toggle}` +
    (r.merged ? '<span class="merged-tag" data-tip="Merged into its parent">merged</span>' : '') +
    `<span class="trail">${indicatorHtml(r.indicator)}<button type="button" class="icon-btn sm row-more" tabindex="-1" aria-label="${m.run ? 'Flow actions' : 'Session actions'}" aria-haspopup="menu" data-tip="More">${icon('more')}</button></span>`;
  setSubLine(el, line);
  return el;
}

/** For the debug hook (__oc_debug.sidebar.state): what the list shows, row by row */
export function describeRows(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLElement>('.session-group, .session-item, .search-result, .session-empty')].map((el) => {
    if (el.classList.contains('session-group')) return { kind: 'group', label: el.dataset.group, collapsed: el.classList.contains('collapsed') };
    if (el.classList.contains('session-empty')) return { kind: 'empty', text: el.textContent };
    if (el.classList.contains('search-result'))
      return { kind: 'result', id: el.dataset.id, title: el.querySelector('.result-title')?.textContent, snippet: el.querySelector('.result-snippet')?.textContent ?? null, mark: el.querySelector('mark')?.textContent ?? null };
    return {
      kind: 'session',
      id: el.dataset.id,
      title: el.querySelector('.label')?.textContent,
      depth: Number(el.dataset.depth),
      parent: el.dataset.parent ?? null,
      collapsed: el.classList.contains('collapsed'),
      merged: el.classList.contains('merged'),
      lead: el.querySelector('.lead.schedule') ? 'schedule' : el.querySelector('.lead.dream') ? 'dream' : el.querySelector('.lead.flow') ? 'flow' : null,
      word: el.querySelector('.run-word')?.textContent ?? null,
      line: el.querySelector('.sub-text')?.textContent ?? null,
      facts: el.querySelector('.sub-facts')?.textContent ?? null,
      indicator: el.querySelector('.trail-meta .spinner') ? 'running' : el.querySelector('.status-dot.attention') ? 'attention' : el.querySelector('.status-dot.unread') ? 'unread' : el.querySelector('.trail-meta.family') ? 'family' : el.querySelector('.trail-meta.kind') ? 'kind' : null,
      count: el.querySelector('.family-count')?.textContent ?? null,
    };
  });
}
