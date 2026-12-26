// Tool rows: `[chevron] [tool icon] Verb  argument  …  meta`, with per-tool bodies (diffs, commands,
// file views, outputs) and a small cache of known file contents so edit diffs can show real line numbers.

import type { SandboxMark } from '../../shared/types';
import { basename, escapeHtml, formatDuration } from '../dom.js';
import { lineDiff, numberRows, renderDiff, diffStats, statHtml, type DiffRow } from '../widgets/index.js';
import { highlight, langFromPath } from '../highlight.js';
import { icon } from '../icons.js';
import { cleanTasks, taskProgress, taskSnapshot } from './tasks.js';
import { agentApproval, agentArgFromApproval, agentArgFromResult, agentBrief, agentToolMeta, browserApproval, isDeniedResult, plural, short, type BrowserCardRef } from './tool-labels.js';
import { mcpProblem, problemText, type McpProblem } from '../mcp/index.js';
import { type Args, asArgs, bashShown, browserMeta, documentLines, editPairs, isEdit, isGroupable, isWrite, KNOWN_TOOLS, mcpParts, str, tabArg, toolLabel } from './labels.js';
import { displayPath, documentRead, fileKey, files, linkPath, PATH_TOOLS, READ_LINE, rememberRead, startLine, stripCwd } from './paths.js';

// ---------- Cards ----------

export interface ToolResult {
  result: string;
  ok: boolean;
  image?: string;
  durationMs?: number;
  /** bash in the shell sandbox: how it went (the row's mark) */
  sandbox?: SandboxMark;
}

/** A bash result without the notes the shell sandbox wrote for the model: the row says them in its own words */
function withoutSandboxNotes(result: string): string {
  return result.replace(/^\[sandbox: blocked \([^\n]*\); allowed, ran again outside\]\n/, '').replace(/\n\[sandbox: Plan mode runs commands read-only[^\n]*\]\s*$/, '');
}

/** The row's line about the shell sandbox, under the command: where it ran, and what happened after a block (the output shows the block itself) */
function sandboxNote(m: SandboxMark): HTMLElement {
  const el = document.createElement('div');
  el.className = 'tool-note tool-sandbox-note';
  if (!m.blocked) el.textContent = m.readOnly ? 'Ran in the sandbox, read-only' : 'Ran in the sandbox';
  else el.textContent = [m.blocked.kind === 'site' ? `Sandbox blocked ${m.blocked.line.split(': ')[0]}` : 'Sandbox blocked', ...(m.outside ? [m.by === 'user' ? 'you allowed it' : 'checked', 'ran again outside'] : m.readOnly ? ['Plan mode is read-only'] : [])].join(' · ');
  return el;
}

export interface ToolCard {
  el: HTMLDetailsElement;
  name: string;
  args: Args;
  running: boolean;
  /**
   * How the call ended, for a folded run's summary: failed (an error, or a command that exited non-zero), denied (the
   * user or the mode said no), not-run (it never began), interrupted (the run ended first)
   */
  outcome: 'running' | 'ok' | 'failed' | 'denied' | 'not-run' | 'interrupted';
  /** Lines a write or an edit added and removed, once it went through */
  diff?: { added: number; removed: number };
  /** An MCP call that failed because its server needs sign-in or is down */
  problem?: McpProblem;
  /** write_file made a new file */
  created?: boolean;
  finish(res: ToolResult): void;
  /** The run ended before this tool reported back */
  interrupt(): void;
  /** The approval card for this call arrived: its detail may name what the arguments only gave as an id */
  noteApproval(detail: string): void;
  /** The approval card for this call was answered: the row keeps the answer ("Allowed once", "Denied") at the top of its body */
  noteDecision(text: string, ok: boolean): void;
}

/**
 * "tracker needs sign-in · Sign in" in a failed MCP call's row. The button only asks: it sends an "mcp-action" event
 * that the window answers (sign-in starts on this click, never by itself).
 */
function mcpProblemLine(p: McpProblem): HTMLElement {
  const line = document.createElement('div');
  line.className = 'tool-mcp-problem';
  const text = document.createElement('span');
  text.textContent = problemText(p);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'link-btn';
  btn.textContent = p.kind === 'sign-in' ? 'Sign in' : 'Open MCP servers';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    btn.dispatchEvent(new CustomEvent('mcp-action', { bubbles: true, detail: { action: p.kind === 'sign-in' ? 'sign-in' : 'open', server: p.server } }));
  });
  line.append(text, btn);
  return line;
}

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

function outBlock(text: string, cls = ''): HTMLElement {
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
function codeView(numbers: string[], code: string, lang: string | null, cls = ''): HTMLElement {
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

function argsBlock(a: Args, raw: unknown): HTMLElement {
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
function cmdBlock(command: string): HTMLElement {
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
function rowDiff(path: string, rows: DiffRow[]): HTMLElement {
  const stat = diffStats(rows);
  const make = (shown: DiffRow[]) => {
    const el = renderDiff(displayPath(path) || 'file', shown, { stat });
    linkPath(el.querySelector<HTMLElement>('.diff-head .path'), path);
    return el;
  };
  if (rows.length <= BODY_LINES) return make(rows);
  return withMore(make(rows.slice(0, BODY_LINES)), rows.length - BODY_LINES, () => make(rows));
}

const clip = (s: string, n = 20_000): string => (s.length > n ? s.slice(0, n) + '\n…' : s);

function bashParts(result: string): { output: string; code: string | null } {
  const m = /\n?\[exit code: ([^\]]+)\]\s*$/.exec(result);
  const output = m ? result.slice(0, m.index) : result;
  return { output, code: m ? m[1] : null };
}

// ---------- Terminal pane tools ----------

interface TerminalRun {
  tab: string;
  output: string;
  /** "0", "1", … or "unknown" once the command finished */
  code: string | null;
  /** "15 s" when the command was still running at the timeout */
  runningAfter: string | null;
  /** The shell itself exited */
  shellExit: string | null;
  /** A shell without integration: output captured once it went quiet, exit code unknown */
  noIntegration: boolean;
}

/** terminal_run's result: "[terminal tab-2 (zsh)]\n<output>\n[exit code: 0]", or one of its other last lines. */
function terminalRunParts(result: string): TerminalRun {
  let rest = result;
  let tab = '';
  const head = /^\[terminal (\S+) \([^)\n]*\)\]\n?/.exec(rest);
  if (head) {
    tab = head[1];
    rest = rest.slice(head[0].length);
  }
  const r: TerminalRun = { tab, output: rest, code: null, runningAfter: null, shellExit: null, noIntegration: false };
  const tail = /(?:^|\n)\[([^\]\n]*)\]\s*$/.exec(rest);
  if (!tail) return r;
  let m: RegExpExecArray | null;
  if ((m = /^exit code: (.+)$/.exec(tail[1]))) r.code = m[1].trim();
  else if ((m = /^still running after ([\d.]+ ?s)\b/.exec(tail[1]))) r.runningAfter = m[1];
  else if ((m = /^the shell exited with code (-?\d+)/.exec(tail[1]))) r.shellExit = m[1];
  else if (/^output stopped; exit code unknown/.test(tail[1])) r.noIntegration = true;
  else return r;
  r.output = rest.slice(0, tail.index);
  return r;
}

/** terminal_read's result: "[terminal tab-2 (zsh) · running: npm run dev · cwd ~/x]\n<lines>". */
function terminalReadParts(result: string): { tab: string; body: string; empty: boolean } {
  const nl = result.indexOf('\n');
  const m = /^\[terminal (\S+) \([^)]*\)(?: · .*)?\]$/.exec(nl < 0 ? result : result.slice(0, nl));
  const body = m ? (nl < 0 ? '' : result.slice(nl + 1)) : result;
  return { tab: m ? m[1] : '', body, empty: !body.trim() || body.trim() === '(the screen is empty)' };
}

const countLines = (s: string): number => (s.trim() ? s.replace(/\n$/, '').split('\n').length : 0);

function terminalMeta(name: string, a: Args, r: string): string[] {
  switch (name) {
    case 'terminal_run': {
      const p = terminalRunParts(r);
      const parts = p.tab ? [escapeHtml(p.tab)] : [];
      const n = countLines(p.output);
      if (p.runningAfter) parts.push('still running');
      else if (p.shellExit !== null) parts.push(`shell exited (${escapeHtml(p.shellExit)})`);
      else if (p.noIntegration) parts.push('exit code unknown');
      else if (p.code !== null && /^-?\d+$/.test(p.code) && p.code !== '0') parts.push(`<span class="meta-err">exit ${escapeHtml(short(p.code, 24))}</span>`);
      else if (p.code !== null) parts.push(`${p.code === '0' ? 'exit 0' : 'done'}${n ? ` · ${plural(n, 'line')}` : ''}`);
      else if (n) parts.push(plural(n, 'line'));
      return parts;
    }
    case 'terminal_read': {
      const p = terminalReadParts(r);
      const parts = p.tab && !tabArg(a) ? [escapeHtml(p.tab)] : [];
      parts.push(p.empty ? 'empty screen' : plural(countLines(p.body), 'line'));
      return parts;
    }
    case 'terminal_list': {
      const n = /^No terminal tabs/.test(r.trim()) ? 0 : countLines(r);
      return [n ? plural(n, 'tab') : 'no tabs'];
    }
    case 'terminal_stop':
      return ['sent Ctrl-C'];
    default:
      return [];
  }
}

/** The body of a finished terminal_* row (errors and denials are handled before). */
function terminalBody(name: string, body: HTMLElement, r: string): void {
  const note = (text: string) => body.insertAdjacentHTML('beforeend', `<div class="tool-note">${escapeHtml(text)}</div>`);
  if (name === 'terminal_run') {
    const p = terminalRunParts(r);
    const output = stripCwd(p.output).replace(/\n$/, '');
    if (output.trim()) body.appendChild(outBlock(clip(output)));
    else if (p.shellExit === null) note(p.runningAfter ? 'No output yet' : 'No output');
    const tab = p.tab || 'its tab';
    if (p.runningAfter) note(`Still running in ${tab} after ${p.runningAfter}`);
    else if (p.shellExit !== null) note(`The shell in ${tab} exited with code ${p.shellExit}.`);
    else if (p.noIntegration) note('Exit code unknown: this shell has no shell integration.');
  } else if (name === 'terminal_read') {
    const p = terminalReadParts(r);
    if (p.empty) note('The screen is empty');
    else body.appendChild(outBlock(clip(stripCwd(p.body).replace(/\n$/, ''))));
  } else if (name === 'terminal_list') {
    if (/^No terminal tabs/.test(r.trim()) || !r.trim()) note('No terminal tabs are open');
    else body.appendChild(outBlock(clip(r.replace(/\n$/, ''))));
  } else if (r.trim()) note(r.trim());
}

/** A PreToolUse hook refused the call (its permission said deny, or it blocked with exit code 2) */
function hookDenied(r: string): boolean {
  return /^PreToolUse(?::\S+)? hook (?:denied|error)\b/.test(r);
}

/** The call was refused, not tried: the user or a hook denied it, or the mode does not allow it */
function deniedResult(r: string): boolean {
  return /^Not permitted/.test(r) || isDeniedResult(r) || hookDenied(r);
}

/** The call never ran: the run was stopped, or the app closed, before its card was answered or its turn came (FAILED_RESULT in src/main/sessions) */
function notRunResult(r: string): boolean {
  return /^Not run[.:]/.test(r);
}

/** A refusal (the user or a hook denied it, or the mode does not allow it) is not a failure; a command that exited non-zero is. */
function callOutcome(name: string, res: ToolResult): ToolCard['outcome'] {
  const r = res.result;
  if (deniedResult(r)) return 'denied';
  if (!res.ok && notRunResult(r)) return 'not-run';
  if (!res.ok && /^Tool call was interrupted/.test(r)) return 'interrupted';
  if (!res.ok) return 'failed';
  if (name === 'bash') {
    const code = bashParts(r).code;
    // Stopped by the user, or with the app: it did not fail
    if (code?.startsWith('stopped')) return 'interrupted';
    return code !== null && code !== '0' ? 'failed' : 'ok';
  }
  const code = name === 'terminal_run' ? terminalRunParts(r).code : null;
  return code !== null && /^-?\d+$/.test(code) && code !== '0' ? 'failed' : 'ok';
}

function metaHtml(name: string, a: Args, res: ToolResult, edit?: DiffRow[]): string {
  const parts: string[] = [];
  const r = res.result;
  const agent = res.ok ? agentToolMeta(name, a, r) : null;
  if (deniedResult(r)) parts.push('<span>denied</span>');
  else if (!res.ok && notRunResult(r)) parts.push('<span>not run</span>');
  else if (callOutcome(name, res) === 'interrupted' && !res.ok) parts.push('<span>interrupted</span>');
  else if (!res.ok) parts.push('<span class="meta-err">error</span>');
  else if (agent) parts.push(agent.err ? `<span class="meta-err">${escapeHtml(agent.text)}</span>` : escapeHtml(agent.text));
  else {
    switch (name) {
      case 'read_file': {
        const read = documentRead(r);
        if (read !== null) {
          parts.push(escapeHtml(read));
          break;
        }
        const n = r.split('\n').filter((l) => READ_LINE.test(l)).length;
        parts.push(`${n} line${n === 1 ? '' : 's'}`);
        break;
      }
      case 'write_file': {
        const n = fileLines(str(a, 'content')).length;
        parts.push(`<span class="git-add">+${n}</span> line${n === 1 ? '' : 's'}`);
        break;
      }
      case 'write_document': {
        // "(Word document, 12 KB)": the size alone, the name says what it is
        const size = /\([^()]*, (\d[^,()]*)\)(?:\n|$)/.exec(r)?.[1];
        if (size) parts.push(escapeHtml(size));
        break;
      }
      case 'edit_document':
      case 'edit_file': {
        if (edit) {
          const st = diffStats(edit);
          parts.push(statHtml(st.added, st.removed));
        }
        break;
      }
      case 'bash': {
        const { output, code } = bashParts(r);
        const n = output.trim() ? output.replace(/\n$/, '').split('\n').filter((l) => l !== '[stderr]').length : 0;
        if (code !== null && code !== '0') parts.push(`<span class="meta-err">exit ${escapeHtml(short(code, 24))}</span>`);
        else parts.push(`exit 0${n ? ` · ${n} line${n === 1 ? '' : 's'}` : ''}`);
        break;
      }
      case 'grep':
      case 'glob': {
        let n = 0;
        if (!/^No (?:matches|files matched)/.test(r)) {
          const lines = r.split('\n');
          n = lines.filter((l) => l && !l.startsWith('…(')).length;
          const more = /…\((\d+) more matches/.exec(r);
          if (more) n += Number(more[1]);
        }
        parts.push(`${n} match${n === 1 ? '' : 'es'}`);
        break;
      }
      case 'list_directory': {
        let n = Math.max(0, r.split('\n').filter((l) => l && !l.startsWith('…(')).length - 1);
        const more = /…\((\d+) more entries/.exec(r);
        if (more) n += Number(more[1]);
        parts.push(`${n} item${n === 1 ? '' : 's'}`);
        break;
      }
      case 'skill':
        parts.push('loaded');
        break;
      case 'update_tasks': {
        const tasks = cleanTasks(a.tasks);
        if (tasks.length) parts.push(escapeHtml(taskProgress(tasks)));
        break;
      }
      case 'terminal_run':
      case 'terminal_read':
      case 'terminal_list':
      case 'terminal_stop':
        parts.push(...terminalMeta(name, a, r));
        break;
      default:
        if (name.startsWith('browser_')) {
          const meta = browserMeta(name, a, r);
          if (meta) parts.push(meta);
        } else {
          const n = r.split('\n').length;
          if (n > 1) parts.push(`${n} lines`);
        }
    }
  }
  // A question's time is the user's, not the tool's work
  if (typeof res.durationMs === 'number' && res.durationMs >= 0 && name !== 'ask_user') parts.push(formatDuration(res.durationMs));
  return parts.join('<span class="meta-sep"> · </span>');
}

export function createToolCard(name: string, rawArgs: unknown): ToolCard {
  const a = asArgs(rawArgs);
  const label = toolLabel(name, a);
  const el = document.createElement('details');
  el.className = 'tool' + (isGroupable(name) ? ' groupable' : '') + (label.server ? ' mcp' : '');
  el.dataset.tool = name;
  el.dataset.icon = label.icon;
  if (label.server) el.dataset.server = label.server;
  // What the turn's fold line counts the call by (turn-fold.ts): the same file twice is one file, a URL tells a page
  // from a search
  if (typeof a.path === 'string' && a.path) el.dataset.path = fileKey(a.path);
  if (typeof a.url === 'string' && a.url) el.dataset.url = a.url;
  const summary = document.createElement('summary');
  summary.innerHTML =
    `<span class="tool-chevron">${icon('chevron-right')}</span>` +
    `<span class="tool-status spin">${icon(label.icon)}</span>` +
    `<span class="tool-verb${label.verbMono ? ' mono' : ''}">${escapeHtml(label.verb)}</span>` +
    `<span class="tool-arg${label.mono ? ' mono' : ''}">${escapeHtml(label.arg)}</span>` +
    (label.server ? `<span class="tool-server" title="${escapeHtml(`MCP server: ${label.server}`)}">${escapeHtml(label.server)}</span>` : '') +
    `<span class="tool-meta"></span>`;
  if (label.arg || label.title) summary.querySelector('.tool-arg')!.setAttribute('title', label.title || label.arg);
  // Read / Write / Edit / List: the path opens in the editor (its tooltip says so instead of repeating the path)
  if (PATH_TOOLS.has(name)) linkPath(summary.querySelector<HTMLElement>('.tool-arg'), label.title ?? '');
  const body = document.createElement('div');
  body.className = 'tool-body';
  el.append(summary, body);
  // An MCP call's real server and tool names, once the row is open (the summary shows a title)
  const mcpCall = mcpParts(name);
  if (mcpCall) body.insertAdjacentHTML('beforeend', `<div class="tool-mcp-names">${escapeHtml(`${mcpCall.server} · ${mcpCall.tool}`)}</div>`);
  // show_image has no row: the image itself appears in the reply (images.ts). Only a failure shows the row.
  if (name === 'show_image') el.hidden = true;

  // Bodies that are known before the tool runs
  let editRows: DiffRow[] | undefined;
  const path = str(a, 'path');
  const edits = isEdit(name) ? editPairs(a) : [];
  if (edits.length) {
    // Several replacements (edits): each one's lines, one after another
    editRows = edits.flatMap(([o, n]) => {
      const rows = lineDiff(o, n);
      const at = startLine(path, o);
      return at !== undefined ? numberRows(rows, at) : rows;
    });
    body.appendChild(rowDiff(path, editRows));
    const st = diffStats(editRows);
    summary.querySelector('.tool-meta')!.innerHTML = statHtml(st.added, st.removed);
  } else if (name === 'write_file' && typeof a.content === 'string') {
    const rows = numberRows(fileLines(a.content).map((t) => ({ kind: 'add' as const, text: t })), 1);
    body.appendChild(rowDiff(path, rows));
  } else if ((name === 'write_document' || name === 'edit_document') && documentLines(a).length) {
    body.appendChild(rowDiff(path, documentLines(a).map((t) => ({ kind: 'add' as const, text: t }))));
  } else if ((name === 'bash' || name === 'terminal_run') && str(a, 'command')) {
    body.appendChild(cmdBlock(name === 'bash' ? bashShown(a) : str(a, 'command')));
  } else if (name === 'browser_eval' && str(a, 'code')) {
    body.appendChild(codeView([], str(a, 'code'), 'js', 'no-gutter'));
  } else if (name === 'browser_type' && str(a, 'text').length > 80) {
    body.appendChild(outBlock(str(a, 'text'), 'note'));
  } else if (name === 'update_tasks' && Array.isArray(a.tasks)) {
    // The list as the agent set it at this point (the pinned card shows the latest one)
    body.appendChild(taskSnapshot(cleanTasks(a.tasks)));
  } else if (agentBrief(name, a)) {
    // A sub-session's brief, a message, a schedule's prompt: what was handed over (the result follows it)
    body.appendChild(outBlock(clip(agentBrief(name, a)), 'note'));
  } else if (!KNOWN_TOOLS.has(name)) {
    // Unknown tools (or arguments that were not valid JSON): show what the model sent.
    if (Object.keys(a).length || typeof rawArgs === 'string') body.appendChild(argsBlock(a, typeof rawArgs === 'string' && !Object.keys(a).length ? rawArgs : undefined));
  }

  /** Replaces the row's argument (and its tooltip) */
  const setArg = (text: string | null) => {
    const argEl = summary.querySelector<HTMLElement>('.tool-arg');
    const full = (text ?? '').replace(/\s+/g, ' ').trim();
    if (!argEl || !full || full === (argEl.getAttribute('title') || argEl.textContent)) return;
    argEl.textContent = full.length > 80 ? full.slice(0, 80) + '…' : full;
    argEl.setAttribute('title', full);
  };

  /** The answer to this call's approval card, once given */
  let decided: { text: string; ok: boolean } | null = null;
  const card: ToolCard = {
    el,
    name,
    args: a,
    running: true,
    outcome: 'running',
    noteApproval(detail: string) {
      setArg(agentArgFromApproval(name, detail));
    },
    noteDecision(text: string, ok: boolean) {
      decided = { text, ok };
      body.querySelector(':scope > .tool-decision')?.remove();
      const line = document.createElement('div');
      line.className = `tool-decision ${ok ? 'ok' : 'no'}`;
      line.innerHTML = `${icon(ok ? 'check' : 'x', 14)}<span>${escapeHtml(text)}</span>`;
      body.prepend(line);
    },
    finish(res: ToolResult) {
      if (!card.running) return;
      card.running = false;
      const boxed = name === 'bash' && res.sandbox && typeof res.sandbox === 'object' ? res.sandbox : null;
      if (boxed) {
        res = { ...res, result: withoutSandboxNotes(res.result) };
        summary.querySelector('.tool-meta')!.insertAdjacentHTML('beforebegin', `<span class="tool-sandbox" title="${boxed.blocked ? (boxed.outside ? 'Blocked in the sandbox, then ran outside' : 'Blocked in the sandbox') : 'Ran in the sandbox'}">sandbox</span>`);
      }
      if (name === 'show_image') {
        if (res.ok && /^Shown to the user:/.test(res.result)) {
          el.remove();
          return;
        }
        el.hidden = false;
      }
      // Refused is not failed: the row keeps its own icon, says "denied" and stays closed
      const denied = deniedResult(res.result);
      const notRun = !res.ok && !denied && notRunResult(res.result);
      const failed = !res.ok && !denied && !notRun;
      const status = el.querySelector<HTMLElement>('.tool-status')!;
      status.className = `tool-status ${failed ? 'err' : 'ok'}`;
      if (failed) status.innerHTML = icon('circle-alert');
      el.querySelector('.tool-meta')!.innerHTML = metaHtml(name, a, res, editRows);
      if (res.ok) setArg(agentArgFromResult(name, a, res.result));
      card.outcome = callOutcome(name, res);
      el.dataset.outcome = card.outcome;
      // Where a flow went is known from its result alone
      const flow = name === 'flow_write' ? /^(?:Written|Created): (.+)$/m.exec(res.result)?.[1] : undefined;
      if (flow) el.dataset.path = fileKey(flow);
      if (card.outcome === 'ok' && (isEdit(name) || isWrite(name) || flow)) {
        const text = flow ? a.text : a.content;
        const st = editRows ? diffStats(editRows) : { added: typeof text === 'string' ? fileLines(text).length : 0, removed: 0 };
        card.diff = { added: st.added, removed: st.removed };
        Object.assign(el.dataset, { added: String(st.added), removed: String(st.removed) });
        card.created = !isEdit(name) && /^Created\b/.test(res.result);
        if (card.created) el.dataset.created = 'true';
      }
      if (failed || denied || notRun) {
        el.classList.toggle('denied', denied);
        el.classList.toggle('not-run', notRun);
        // The row already says "Denied" (its approval's answer): the words written for the model would only repeat it
        // An MCP call that failed because of its server: one line with what fixes it (the model's text follows as is)
        const problem = failed && mcpCall ? mcpProblem(res.result) : null;
        if (problem) {
          card.problem = problem;
          // First in the open row, under the real names: before the arguments
          const names = body.querySelector(':scope > .tool-mcp-names');
          if (names) names.after(mcpProblemLine(problem));
          else body.prepend(mcpProblemLine(problem));
        }
        if (!(denied && decided && !decided.ok && /Not permitted: the user denied/.test(res.result))) body.appendChild(outBlock(clip(stripCwd(res.result)), failed ? 'error' : 'note'));
        if (failed) el.open = true;
      } else if (name === 'read_file' && documentRead(res.result) !== null) {
        body.appendChild(outBlock(clip(res.result.replace(/^\[[^\n]*\n/, ''))));
      } else if (name === 'read_file') {
        rememberRead(path, res.result, a);
        const lines = res.result.split('\n');
        const nums: string[] = [];
        const code: string[] = [];
        const rest: string[] = [];
        for (const l of lines) {
          const m = READ_LINE.exec(l);
          if (m && !rest.length) {
            nums.push(m[1]);
            code.push(m[2]);
          } else rest.push(l);
        }
        if (nums.length) body.appendChild(codeView(nums, clip(code.join('\n'), 60_000), langFromPath(path)));
        if (rest.join('').trim()) body.insertAdjacentHTML('beforeend', `<div class="tool-note">${escapeHtml(stripCwd(rest.join('\n')).trim())}</div>`);
      } else if (name === 'write_file') {
        files.set(fileKey(path), str(a, 'content'));
      } else if (name === 'edit_file') {
        const key = fileKey(path);
        const pairs = editPairs(a);
        let content = pairs.length ? files.get(key) : undefined;
        for (const [oldS, newS, all] of pairs) {
          if (content === undefined || !oldS || !content.includes(oldS)) content = undefined;
          else content = all ? content.split(oldS).join(newS) : content.replace(oldS, () => newS);
        }
        if (content !== undefined) files.set(key, content);
        else files.delete(key);
      } else if (name === 'bash') {
        const { output } = bashParts(res.result);
        const shown = output.trim() ? outBlock(clip(stripCwd(output).replace(/\n$/, ''))) : Object.assign(document.createElement('div'), { className: 'tool-note', textContent: 'No output' });
        if (boxed?.outside && typeof boxed.first === 'string') {
          // Two runs: the one the sandbox blocked, then the one outside
          const label = (text: string) => Object.assign(document.createElement('div'), { className: 'tool-note tool-run-label', textContent: text });
          body.append(label('In the sandbox'), outBlock(clip(stripCwd(bashParts(boxed.first).output).replace(/\n$/, '')), 'note'), label('Outside'), shown);
        } else body.appendChild(shown);
      } else if (name.startsWith('terminal_')) {
        terminalBody(name, body, res.result);
      } else if (name === 'update_tasks' && body.querySelector('.task-snapshot')) {
        // the snapshot above says what the result text says
      } else if (res.image && !label.server) {
        // screenshots are shown below (their text only says where the file went); MCP results keep their text too
      } else if (res.result.trim()) {
        body.appendChild(outBlock(clip(stripCwd(res.result))));
      }
      if (res.image) {
        const img = document.createElement('img');
        img.src = res.image;
        const inFile = name === 'read_file';
        img.alt = label.server ? `Image from ${label.server}` : inFile ? 'A picture in the file' : 'Screenshot of the browser pane';
        img.className = 'shot';
        const saved = /Screenshot saved to (\S+?\.png)/.exec(res.result)?.[1];
        if (label.server || inFile) {
          // An image an MCP server returned, or one from a document, opens in the app's lightbox (see renderer.ts)
          img.classList.add('openable');
          img.dataset.lightbox = '1';
          img.title = 'Open the image';
        } else if (saved) {
          img.classList.add('openable');
          img.title = 'Open the screenshot';
          img.addEventListener('click', () => {
            void (window as unknown as { oc: { changes: { openInEditor(p: string): Promise<void> } } }).oc.changes.openInEditor(saved);
          });
        }
        body.appendChild(img);
        el.open = true;
        // A small copy at the right end of the summary line; it opens the lightbox (images.ts) and stays visible collapsed
        const thumb = document.createElement('img');
        thumb.className = 'tool-thumb';
        thumb.src = res.image;
        thumb.alt = img.alt;
        thumb.title = 'Open the image';
        thumb.draggable = false;
        summary.appendChild(thumb);
      }
      if (boxed) {
        const cmd = body.querySelector(':scope > .cmd');
        if (cmd) cmd.after(sandboxNote(boxed));
        else body.prepend(sandboxNote(boxed));
      }
    },
    interrupt() {
      if (!card.running) return;
      card.running = false;
      card.outcome = 'interrupted';
      el.hidden = false;
      const status = el.querySelector<HTMLElement>('.tool-status')!;
      status.className = 'tool-status err';
      status.innerHTML = icon('circle-alert');
      el.querySelector('.tool-meta')!.innerHTML = '<span>interrupted</span>';
    },
  };
  return card;
}

/** Title for the approval card. */
export function approvalTitle(name: string, detail: string, args?: Args, browser?: BrowserCardRef): string {
  // A browser card: "Let the agent use example.com?", "Run JavaScript on example.com?", "Make a purchase?" …
  if (browser && typeof browser === 'object') return browserApproval(browser).title;
  const target = (args && str(args, 'path')) || detail.split('\n')[0] || '';
  if (name === 'bash') return 'Run this command?';
  if (name === 'terminal_run') return 'Run this command in the terminal?';
  if (isEdit(name)) return `Edit ${basename(target) || 'this file'}?`;
  if (isWrite(name)) return `Write ${basename(target) || 'this file'}?`;
  if (name === 'read_file' || name === 'list_directory' || name === 'grep' || name === 'glob') return `Read ${basename(target) || 'this file'}?`;
  const mcp = mcpParts(name);
  if (mcp) return `Call ${mcp.tool} on ${mcp.server}?`;
  const agent = agentApproval(name, detail);
  if (agent) return agent.title;
  return `Use ${name}?`;
}

/** Line number where an edit's old text starts, from known file contents. */
export function editStartLine(path: string, oldText: string): number | undefined {
  return startLine(path, oldText);
}
