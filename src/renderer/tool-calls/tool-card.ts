// Tool rows: `[chevron] [tool icon] Verb  argument  …  meta`, with per-tool bodies (diffs, commands,
// file views, outputs) and a small cache of known file contents so edit diffs can show real line numbers.

import type { FileChange, SandboxMark } from '../../shared/types';
import { basename, escapeHtml, formatDuration } from '../dom.js';
import { changeNote, changeRows, lineDiff, numberRows, diffStats, statHtml, type DiffRow } from '../widgets/index.js';
import { langFromPath } from '../highlight.js';
import { icon } from '../icons.js';
import { cleanTasks, taskProgress, taskSnapshot } from './tasks.js';
import { argsBlock, clip, cmdBlock, codeView, fileLines, outBlock, rowDiff } from './blocks.js';
import { showPrinted, showPrintedIn, type Printed } from './live-output.js';
import { terminalBody, terminalMeta, terminalRunParts } from './terminal-rows.js';
import { agentApproval, agentArgFromApproval, agentArgFromResult, agentBrief, agentToolMeta, browserApproval, isDeniedResult, plural, short, type BrowserCardRef } from './tool-labels.js';
import { mcpProblem, problemText, type McpProblem } from '../mcp/index.js';
import { type Args, asArgs, bashShown, browserMeta, documentLines, editPairs, isEdit, isGroupable, isWrite, KNOWN_TOOLS, mcpParts, str, toolLabel } from './labels.js';
import { documentRead, fileKey, files, linkPath, PATH_TOOLS, READ_LINE, rememberRead, startLine, stripCwd } from './paths.js';

// ---------- Cards ----------

export interface ToolResult {
  result: string;
  ok: boolean;
  image?: string;
  durationMs?: number;
  /** bash in the shell sandbox: how it went (the row's mark) */
  sandbox?: SandboxMark;
  /** write_file, edit_file: what was written, against the file as it was */
  change?: FileChange;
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
   * user or the mode said no), not-run (it never began), interrupted (the run ended first; the row says "stopped")
   */
  outcome: 'running' | 'ok' | 'failed' | 'denied' | 'not-run' | 'interrupted';
  /** Lines a write or an edit added and removed, once it went through */
  diff?: { added: number; removed: number };
  /** An MCP call that failed because its server needs sign-in or is down */
  problem?: McpProblem;
  /** write_file made a new file */
  created?: boolean;
  /** bash: what the command has printed so far, while it runs */
  printed?: Printed;
  notePrinted?(p: Printed): void;
  finish(res: ToolResult): void;
  /** The run ended before this tool reported back */
  interrupt(): void;
  /** The approval card for this call arrived: its detail may name what the arguments only gave as an id */
  noteApproval(detail: string): void;
  /** What this write or edit does to its file is known: from its approval card, or now that it is written */
  noteChange?(change: FileChange): void;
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

/** What a command printed, and its exit code; or the tab it goes on in, once the user put it in the background */
function bashParts(result: string): { output: string; code: string | null; tab?: string } {
  const left = /\n?\[the user moved it to the background: it goes on in terminal (tab-\d+) [^\n]*\]\s*$/.exec(result);
  if (left) return { output: result.slice(0, left.index), code: null, tab: left[1] };
  const m = /\n?\[exit code: ([^\]]+)\]\s*$/.exec(result);
  const output = m ? result.slice(0, m.index) : result;
  return { output, code: m ? m[1] : null };
}

/** A PreToolUse hook refused the call (its permission said deny, or it blocked with exit code 2) */
function hookDenied(r: string): boolean {
  return /^PreToolUse(?::\S+)? hook (?:denied|error)\b/.test(r);
}

/** The call was refused, not tried: the user or a hook denied it, or the mode does not allow it */
function deniedResult(r: string): boolean {
  return /^Not permitted/.test(r) || isDeniedResult(r) || hookDenied(r);
}

/**
 * A refusal (the user or a hook denied it, or the mode does not allow it) is not a failure, nor is a call that never ran
 * (its words: platform/stopped.ts in the main process); a command that exited non-zero is.
 */
function callOutcome(name: string, res: ToolResult): ToolCard['outcome'] {
  const r = res.result;
  if (deniedResult(r)) return 'denied';
  if (!res.ok) return /^Not run[.:]/.test(r) ? 'not-run' : /^Tool call was interrupted/.test(r) ? 'interrupted' : 'failed';
  if (name === 'bash') {
    const code = bashParts(r).code;
    // Stopped by the user, or with the app: it did not fail
    if (code?.startsWith('stopped')) return 'interrupted';
    return code !== null && code !== '0' ? 'failed' : 'ok';
  }
  const code = name === 'terminal_run' ? terminalRunParts(r).code : null;
  return code !== null && /^-?\d+$/.test(code) && code !== '0' ? 'failed' : 'ok';
}

/** How a command failed, for its row and the line of its run: "exit 1", "timed out", "could not start (…)" */
const failedAs = (code: string): string => (/^-?\d+$/.test(code) ? `exit ${code}` : /\(timeout/.test(code) ? 'timed out' : short(code, 24));

function metaHtml(name: string, a: Args, res: ToolResult, diff?: { added: number; removed: number }): string {
  const parts: string[] = [];
  const r = res.result;
  const agent = res.ok ? agentToolMeta(name, a, r) : null;
  const how = callOutcome(name, res);
  if (how === 'interrupted') parts.push('<span>stopped</span>');
  else if (how === 'denied' || (!res.ok && how !== 'failed')) parts.push(`<span>${how.replace('-', ' ')}</span>`);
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
        const n = diff?.added ?? fileLines(str(a, 'content')).length;
        // (a file that was there: what changed in it, as for an edit)
        parts.push(diff && res.change?.kind !== 'new' ? statHtml(n, diff.removed) : `<span class="git-add">+${n}</span> line${n === 1 ? '' : 's'}`);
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
        if (diff) parts.push(statHtml(diff.added, diff.removed));
        break;
      }
      case 'bash': {
        const { output, code, tab } = bashParts(r);
        if (tab) {
          parts.push('in the background');
          break;
        }
        const n = output.trim() ? output.replace(/\n$/, '').split('\n').filter((l) => l !== '[stderr]').length : 0;
        if (code !== null && code !== '0') parts.push(`<span class="meta-err">${escapeHtml(failedAs(code))}</span>`);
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

/** What a row says, for the line of a run that has only this call (tool-activity.ts, oneCall) */
export function rowWords(row: HTMLElement): { verb?: string; what?: string; failure?: string } {
  const text = (part: string) => row.querySelector(`:scope > summary > ${part}`)?.textContent || undefined;
  return { verb: text('.tool-verb'), what: text('.tool-arg'), failure: row.dataset.failure };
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
  /** What a write or an edit does to the file, once that is known */
  let change: FileChange | undefined;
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
    // (of an edit_file the main process says how many lines of the file change)
    if (name !== 'edit_file') summary.querySelector('.tool-meta')!.innerHTML = statHtml(st.added, st.removed);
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

  /** The lines of the file that change, in place of those the call named; a new file's are the call's */
  const showChange = (c: FileChange) => {
    if (change || c.unshown) return;
    change = c;
    const lines = body.querySelector(':scope > .diff, :scope > .out-cut');
    if (c.hunks.length) lines?.replaceWith(rowDiff(path, changeRows(c), c));
    else if (c.kind !== 'new' || !c.added) lines?.remove();
    if (card.running) summary.querySelector('.tool-meta')!.innerHTML = statHtml(c.added, c.removed);
  };
  /** What those lines do not say, under them */
  const noteChange = (c: FileChange | undefined) => {
    const text = c && changeNote(change ?? c);
    if (text) body.insertAdjacentHTML('beforeend', `<div class="tool-note">${escapeHtml(text)}</div>`);
  };

  /** What the running command printed: under the row's words while it is shut, in its body while it is open */
  const drawPrinted = () => {
    showPrinted(summary, card.printed, !el.open);
    showPrintedIn(body, el.open ? card.printed : undefined);
  };
  if (name === 'bash') el.addEventListener('toggle', () => card.running && drawPrinted());

  /** The answer to this call's approval card, once given */
  let decided: { text: string; ok: boolean } | null = null;
  const over = () => {
    card.running = false;
    if (!card.printed) return;
    card.printed = undefined;
    drawPrinted();
  };
  const card: ToolCard = {
    el,
    name,
    args: a,
    running: true,
    outcome: 'running',
    noteApproval(detail: string) {
      setArg(agentArgFromApproval(name, detail));
    },
    noteChange: showChange,
    notePrinted(p: Printed) {
      if (!card.running) return;
      card.printed = p;
      drawPrinted();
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
      over();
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
      if (res.change) showChange(res.change);
      card.outcome = callOutcome(name, res);
      el.dataset.outcome = card.outcome;
      const code = card.outcome !== 'failed' || !res.ok ? null : name === 'bash' ? bashParts(res.result).code : name === 'terminal_run' ? terminalRunParts(res.result).code : null;
      if (code) el.dataset.failure = failedAs(code);
      // Refused, or never run, is not failed: the row keeps its own icon, says so and stays closed
      const denied = card.outcome === 'denied';
      const failed = !res.ok && card.outcome === 'failed';
      const status = el.querySelector<HTMLElement>('.tool-status')!;
      status.className = `tool-status ${failed ? 'err' : 'ok'}`;
      if (failed) status.innerHTML = icon('circle-alert');
      el.querySelector('.tool-meta')!.innerHTML = metaHtml(name, a, res, change ?? (editRows && diffStats(editRows)));
      if (res.ok) setArg(agentArgFromResult(name, a, res.result));
      // Where a flow went is known from its result alone
      const flow = name === 'flow_write' ? /^(?:Written|Created): (.+)$/m.exec(res.result)?.[1] : undefined;
      if (flow) el.dataset.path = fileKey(flow);
      if (card.outcome === 'ok' && (isEdit(name) || isWrite(name) || flow)) {
        // (a document that was written has a size, not lines)
        const text = flow ? a.text : name === 'write_document' ? undefined : a.content;
        const st = change ?? (editRows ? diffStats(editRows) : { added: typeof text === 'string' ? fileLines(text).length : 0, removed: 0 });
        card.diff = { added: st.added, removed: st.removed };
        Object.assign(el.dataset, { added: String(st.added), removed: String(st.removed) });
        card.created = !isEdit(name) && /^Created\b/.test(res.result);
        if (card.created) el.dataset.created = 'true';
      }
      if (!res.ok || denied) {
        el.classList.toggle('denied', denied);
        el.classList.toggle('not-run', card.outcome === 'not-run');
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
        noteChange(res.change);
        files.set(fileKey(path), str(a, 'content'));
      } else if (name === 'edit_file') {
        noteChange(res.change);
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
        const { output, tab } = bashParts(res.result);
        const shown = output.trim() ? outBlock(clip(stripCwd(output).replace(/\n$/, ''))) : Object.assign(document.createElement('div'), { className: 'tool-note', textContent: tab ? 'No output yet' : 'No output' });
        if (boxed?.outside && typeof boxed.first === 'string') {
          // Two runs: the one the sandbox blocked, then the one outside
          const label = (text: string) => Object.assign(document.createElement('div'), { className: 'tool-note tool-run-label', textContent: text });
          body.append(label('In the sandbox'), outBlock(clip(stripCwd(bashParts(boxed.first).output).replace(/\n$/, '')), 'note'), label('Outside'), shown);
        } else body.appendChild(shown);
        if (tab) body.insertAdjacentHTML('beforeend', `<div class="tool-note">Goes on in ${tab} of the Terminal pane</div>`);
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
      over();
      // Whoever pressed Stop knows it did not fail: no red, and the row keeps its own icon
      card.outcome = 'interrupted';
      el.dataset.outcome = card.outcome;
      el.hidden = false;
      el.querySelector<HTMLElement>('.tool-status')!.className = 'tool-status ok';
      el.querySelector('.tool-meta')!.innerHTML = '<span>stopped</span>';
    },
  };
  return card;
}

/** Title for the approval card. */
export function approvalTitle(name: string, detail: string, args?: Args, browser?: BrowserCardRef, change?: FileChange): string {
  // A browser card: "Let the agent use example.com?", "Run JavaScript on example.com?", "Make a purchase?" …
  if (browser && typeof browser === 'object') return browserApproval(browser).title;
  const target = (args && str(args, 'path')) || detail.split('\n')[0] || '';
  if (name === 'bash') return 'Run this command?';
  if (name === 'terminal_run') return 'Run this command in the terminal?';
  if (isEdit(name)) return `Edit ${basename(target) || 'this file'}?`;
  if (isWrite(name)) return `${change?.kind === 'overwrite' ? 'Overwrite' : 'Write'} ${basename(target) || 'this file'}?`;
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
