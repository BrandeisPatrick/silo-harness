// The long parts of an open tool row: an output, a file, a diff, a command, arguments. Each shows its first lines and a
// bar for the rest.

import { diffStats, renderDiff, type DiffRow } from '../widgets/index.js';
import { highlight } from '../highlight.js';
import { icon } from '../icons.js';
import type { Args } from './labels.js';
import { displayPath, linkPath } from './paths.js';

/** Lines of a file's content, without the empty "line" after a trailing newline. */
export function fileLines(content: string): string[] {
  return content.replace(/\n$/, '').split('\n');
}

// Long bodies: a block (output, file view, diff, command, arguments) of more than BODY_LINES lines shows the first
// BODY_LINES and a "Show N more lines" bar under them (.out-more). The bar shows the rest; there is no "show less"
// (the row itself folds). Assistant replies are never cut.

/** How many lines of a tool row's block show before the "Show N more lines" bar */
export const BODY_LINES = 40;

/**
 * `block` shows the first BODY_LINES lines of something `hidden` lines longer: it goes into a wrapper (.out-cut) with
 * the bar under it. Clicking the bar calls `expand`, which shows the rest in `block` or returns a whole new block, and
 * the block takes the wrapper's place.
 */
function withMore(block: HTMLElement, hidden: number, expand: () => HTMLElement | void): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'out-cut';
  const bar = document.createElement('button');
  bar.type = 'button';
  bar.className = 'out-more';
  bar.innerHTML = `${icon('chevron-down', 14)}<span>Show ${hidden} more line${hidden === 1 ? '' : 's'}</span>`;
  bar.addEventListener('click', () => {
    const focused = document.activeElement === bar;
    const full = expand() ?? block;
    full.classList.add('expanded');
    wrap.replaceWith(full);
    // The bar is gone: keyboard focus goes back to the row it belongs to
    if (focused) full.closest('details')?.querySelector<HTMLElement>(':scope > summary')?.focus({ preventScroll: true });
  });
  wrap.append(block, bar);
  return wrap;
}

export function outBlock(text: string, cls = ''): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'out' + (cls ? ` ${cls}` : '');
  wrap.innerHTML = `<button type="button" class="out-copy icon-btn sm" aria-label="Copy output" data-tip="Copy">${icon('copy', 14)}</button>`;
  const pre = document.createElement('pre');
  wrap.appendChild(pre);
  const lines = fileLines(text);
  if (lines.length <= BODY_LINES) {
    pre.textContent = text;
    return wrap;
  }
  // The rest is in the block but not shown, so Copy (the pre's text) still copies the whole output.
  const head = lines.slice(0, BODY_LINES).join('\n');
  pre.textContent = head;
  const rest = document.createElement('span');
  rest.className = 'out-rest';
  rest.hidden = true;
  rest.textContent = text.slice(head.length);
  pre.appendChild(rest);
  return withMore(wrap, lines.length - BODY_LINES, () => {
    rest.hidden = false;
  });
}

/** A file view (line numbers, highlighted code); only the lines on screen are highlighted. */
export function codeView(numbers: string[], code: string, lang: string | null, cls = ''): HTMLElement {
  const el = document.createElement('div');
  el.className = 'code-view' + (cls ? ` ${cls}` : '');
  const fill = (nums: string[], text: string) => {
    el.innerHTML = `<pre class="gutter">${nums.join('\n')}</pre><pre class="code"><code>${highlight(text, lang)}</code></pre>`;
  };
  const lines = fileLines(code);
  if (lines.length <= BODY_LINES) {
    fill(numbers, code);
    return el;
  }
  fill(numbers.slice(0, BODY_LINES), lines.slice(0, BODY_LINES).join('\n'));
  return withMore(el, lines.length - BODY_LINES, () => fill(numbers, code));
}

export function argsBlock(a: Args, raw: unknown): HTMLElement {
  const pre = document.createElement('pre');
  pre.className = 'args';
  const text = typeof raw === 'string' ? raw : JSON.stringify(a, null, 2);
  const lines = fileLines(text);
  if (lines.length <= BODY_LINES) {
    pre.innerHTML = highlight(text, 'json');
    return pre;
  }
  pre.innerHTML = highlight(lines.slice(0, BODY_LINES).join('\n'), 'json');
  return withMore(pre, lines.length - BODY_LINES, () => {
    pre.innerHTML = highlight(text, 'json');
  });
}

/** A command (bash, terminal_run) after its "$" */
export function cmdBlock(command: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'cmd';
  const fill = (text: string) => {
    el.innerHTML = `<span class="cmd-prompt">$</span><code>${highlight(text, 'sh')}</code>`;
  };
  const lines = fileLines(command);
  if (lines.length <= BODY_LINES) {
    fill(command);
    return el;
  }
  fill(lines.slice(0, BODY_LINES).join('\n'));
  return withMore(el, lines.length - BODY_LINES, () => fill(command));
}

/** The diff of a write or edit row: its header's path opens the file; only the rows on screen are rendered. */
export function rowDiff(path: string, rows: DiffRow[], stat = diffStats(rows)): HTMLElement {
  const make = (shown: DiffRow[]) => {
    const el = renderDiff(displayPath(path) || 'file', shown, { stat });
    linkPath(el.querySelector<HTMLElement>('.diff-head .path'), path);
    return el;
  };
  if (rows.length <= BODY_LINES) return make(rows);
  return withMore(make(rows.slice(0, BODY_LINES)), rows.length - BODY_LINES, () => make(rows));
}

export const clip = (s: string, n = 20_000): string => (s.length > n ? s.slice(0, n) + '\n…' : s);
