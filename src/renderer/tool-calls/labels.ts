import { escapeHtml, formatCount } from '../dom.js';
import type { IconName } from '../icons.js';
import { artifactIcon } from './artifacts.js';
import { cleanTasks, taskSummary } from './tasks.js';
import { AGENT_TOOLS, agentStatusVerb, agentToolLabel, short } from './tool-labels.js';
import { mcpNames } from '../mcp/index.js';
import { questionsOf } from './questions.js';
import { displayPath, files } from './paths.js';

export type Args = Record<string, unknown>;

export function asArgs(raw: unknown): Args {
  if (typeof raw === 'string') {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === 'object' ? (v as Args) : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === 'object' ? (raw as Args) : {};
}

export const str = (a: Args, k: string): string => (typeof a[k] === 'string' ? (a[k] as string) : '');

/** "example.com/docs", "playground/page.html" (file URLs keep the last two path segments) */
export function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    if (x.protocol === 'file:') return decodeURIComponent(x.pathname.split('/').filter(Boolean).slice(-2).join('/')) || u;
    if (x.protocol === 'http:' || x.protocol === 'https:') return `${x.host}${x.pathname === '/' ? '' : x.pathname}${x.search}`.replace(/\/$/, '');
  } catch {
    /* not a URL */
  }
  return u;
}

const quoted = (s: string, n = 60): string => (s ? `"${short(s, n)}"` : '');

/** "browser_select_option" → "Select option" */
function humanize(name: string): string {
  const s = name.replace(/^browser_/, '').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function firstString(a: Args): string {
  for (const v of Object.values(a)) if (typeof v === 'string' && v.trim()) return v;
  return '';
}

export interface ToolLabel {
  verb: string;
  arg: string;
  icon: IconName;
  mono: boolean;
  /** Full text for the argument's tooltip when `arg` is shortened */
  title?: string;
  /** The verb is a tool's own name (MCP tools), shown in the mono face */
  verbMono?: boolean;
  /** MCP tools: the server's name, shown as a badge after the argument */
  server?: string;
}

// ---------- MCP tools (mcp__<server>__<tool>, as Claude Code names them) ----------

export interface McpToolName {
  server: string;
  tool: string;
  title?: string;
}

/** "mcp__github__search_issues" → { server: "github", tool: "search_issues" } (the real names, see mcp-labels.ts); null for built-in tools. */
export function mcpParts(name: string): McpToolName | null {
  const n = mcpNames(name);
  return n ? { server: n.server, tool: n.tool, ...(n.title ? { title: n.title } : {}) } : null;
}

/** Verb = the tool's own name; argument = its first string argument, else the arguments as compact JSON. */
function mcpLabel(p: McpToolName, a: Args): ToolLabel {
  // The tool's title when its server gives one (interface only), else its name in the mono face
  const base = { verb: p.title || p.tool, verbMono: !p.title, icon: 'plug' as const, server: p.server };
  const first = firstString(a);
  if (first) {
    const line = first.replace(/\s+/g, ' ').trim();
    return { ...base, arg: short(line, 80), title: line.length > 80 || line !== first ? short(first, 2000) : undefined, mono: false };
  }
  if (!Object.keys(a).length) return { ...base, arg: '', mono: true };
  const json = JSON.stringify(a);
  return { ...base, arg: short(json, 80), title: json.length > 80 ? short(JSON.stringify(a, null, 2), 2000) : undefined, mono: true };
}

function browserLabel(name: string, a: Args): ToolLabel | null {
  switch (name) {
    case 'browser_navigate': {
      const url = str(a, 'url').trim();
      if (url === 'back') return { verb: 'Go back', arg: '', icon: 'arrow-left', mono: false };
      if (url === 'forward') return { verb: 'Go forward', arg: '', icon: 'arrow-right', mono: false };
      if (url && (/\s/.test(url) || !/[.:/]/.test(url))) return { verb: 'Search the web', arg: quoted(url, 80), icon: 'search', mono: false, title: url };
      return { verb: 'Open', arg: shortUrl(url), icon: 'globe', mono: true, title: url };
    }
    case 'browser_click': {
      const target = str(a, 'element') || str(a, 'description') || str(a, 'text');
      const where = str(a, 'ref') || (a.x !== undefined && a.y !== undefined ? `at ${a.x}, ${a.y}` : '');
      return { verb: a.double ? 'Double-click' : a.button === 'right' ? 'Right-click' : 'Click', arg: target ? quoted(target) : where, icon: 'mouse-pointer', mono: !target && /^ref_/.test(where) };
    }
    case 'browser_type': {
      const text = str(a, 'text');
      return { verb: a.submit ? 'Type and submit' : 'Type', arg: quoted(text, 80), icon: 'keyboard', mono: false, title: text };
    }
    case 'browser_press_key': return { verb: 'Press', arg: str(a, 'key') || str(a, 'keys'), icon: 'keyboard', mono: true };
    case 'browser_scroll': {
      const dir = str(a, 'direction');
      const amount = Number(a.amount);
      return { verb: 'Scroll', arg: dir ? `${dir}${amount > 0 ? ` ${amount}px` : ''}` : str(a, 'ref'), icon: 'scroll', mono: false };
    }
    case 'browser_wait_for': {
      const text = str(a, 'text');
      const sel = str(a, 'selector') || str(a, 'ref');
      const secs = Number(a.seconds ?? a.time) || Number(a.ms ?? a.timeout_ms ?? a.milliseconds) / 1000;
      const arg = text ? quoted(text) : sel || str(a, 'url') || str(a, 'title') || (secs > 0 ? `${Math.round(secs * 10) / 10}s` : firstString(a));
      return { verb: 'Wait for', arg, icon: 'refresh', mono: Boolean(!text && sel) };
    }
    case 'browser_find': return { verb: 'Find on page', arg: quoted(str(a, 'query')), icon: 'search', mono: false };
    case 'browser_read_page': return { verb: 'Read page outline', arg: str(a, 'filter') === 'all' ? 'all elements' : '', icon: 'eye', mono: false };
    case 'browser_get_text': return { verb: 'Read page text', arg: '', icon: 'eye', mono: false };
    case 'browser_screenshot': return { verb: 'Screenshot', arg: '', icon: 'camera', mono: false };
    case 'browser_eval': return { verb: 'Run JS', arg: short(str(a, 'code').split('\n')[0], 80), icon: 'code', mono: true };
    case 'browser_tabs': {
      const action = str(a, 'action');
      if (action === 'new') return { verb: 'Open a tab', arg: short(str(a, 'url'), 80), icon: 'globe', mono: false };
      if (action === 'select') return { verb: 'Switch tab', arg: str(a, 'tab_id'), icon: 'globe', mono: true };
      if (action === 'close') return { verb: 'Close tab', arg: str(a, 'tab_id'), icon: 'globe', mono: true };
      return { verb: 'List tabs', arg: '', icon: 'globe', mono: false };
    }
    default:
      if (name.startsWith('browser_')) return { verb: humanize(name), arg: short(firstString(a), 80), icon: 'globe', mono: false };
      return null;
  }
}

/** The tools that write a whole file, and those that change one that is there: a document (docx, xlsx) has its own */
export const isWrite = (name: string): boolean => name === 'write_file' || name === 'write_document';
export const isEdit = (name: string): boolean => name === 'edit_file' || name === 'edit_document';

/** An edit's replacements: old_string and new_string, or each of its edits (old, new, replace_all); edit_document says old_text */
export function editPairs(a: Args): [string, string, boolean][] {
  if (typeof a.old_string === 'string' && typeof a.new_string === 'string') return [[a.old_string, a.new_string, !!a.replace_all]];
  const list = Array.isArray(a.edits) ? (a.edits as unknown[]) : [];
  return list.flatMap((e): [string, string, boolean][] => {
    if (!e || typeof e !== 'object') return [];
    const { old_string, new_string, old_text, new_text, replace_all, all } = e as Args;
    const [o, n] = [old_string ?? old_text, new_string ?? new_text];
    return typeof o === 'string' && typeof n === 'string' ? [[o, n, !!(replace_all ?? all)]] : [];
  });
}

/** What a write_document or edit_document call puts into the file, as lines: its text, its rows ("North | 12"), its cells ("Sales!B2: 12") */
export function documentLines(a: Args): string[] {
  const list = (v: unknown): Args[] => (Array.isArray(v) ? v.filter((x): x is Args => !!x && typeof x === 'object') : []);
  const value = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const rows = (v: unknown): string[] => (Array.isArray(v) ? v.map((r) => (Array.isArray(r) ? r.map(value).join(' | ') : value(r))) : []);
  return [
    ...(typeof a.content === 'string' && a.content ? a.content.replace(/\n$/, '').split('\n') : []),
    ...list(a.sheets).flatMap((s, i) => [...(i || s.name ? [value(s.name) || `Sheet${i + 1}`] : []), ...rows(s.rows)]),
    ...(a.values && typeof a.values === 'object' ? Object.entries(a.values).map(([k, v]) => `${k}: ${value(v)}`) : []),
    ...list(a.cells).flatMap((c) => {
      const at = `${c.sheet ? `${value(c.sheet)}!` : ''}${value(c.cell)}`;
      return Array.isArray(c.rows) ? [`${at}:`, ...rows(c.rows)] : [`${at}: ${value(c.value) || '(empty)'}`];
    }),
  ];
}

/** A bash call's command as its row shows it: `cd <folder> && <command>` when it starts in another folder (its path) */
export function bashShown(a: Args): string {
  const where = displayPath(str(a, 'path'), 80);
  return (where && where !== '.' ? `cd ${/\s/.test(where) ? `'${where}'` : where} && ` : '') + str(a, 'command');
}

export function toolLabel(name: string, a: Args): ToolLabel {
  const mcp = mcpParts(name);
  if (mcp) return mcpLabel(mcp, a);
  const browser = browserLabel(name, a);
  if (browser) return browser;
  const agent = agentToolLabel(name, a);
  if (agent) return agent;
  switch (name) {
    case 'read_file': return { verb: 'Read', arg: displayPath(str(a, 'path')), title: str(a, 'path'), icon: 'file-text', mono: true };
    case 'write_document':
    case 'write_file': return { verb: 'Write', arg: displayPath(str(a, 'path')), title: str(a, 'path'), icon: 'file-plus', mono: true };
    case 'edit_document':
    case 'edit_file': return { verb: 'Edit', arg: displayPath(str(a, 'path')), title: str(a, 'path'), icon: 'pencil', mono: true };
    case 'list_directory': return { verb: 'List', arg: displayPath(str(a, 'path') || '.'), title: str(a, 'path') || '.', icon: 'folder', mono: true };
    case 'glob': return { verb: 'Glob', arg: str(a, 'pattern'), icon: 'search', mono: true };
    case 'grep': return { verb: 'Search', arg: str(a, 'pattern'), icon: 'search-code', mono: true };
    case 'bash': return { verb: 'Bash', arg: short(bashShown(a).split('\n')[0], 120), icon: 'terminal', mono: true };
    case 'terminal_run': return { verb: 'Terminal', arg: short(str(a, 'command').split('\n')[0], 120), title: str(a, 'command'), icon: 'terminal', mono: true };
    case 'terminal_read': return { verb: 'Read terminal', arg: tabArg(a) || 'active tab', icon: 'terminal', mono: Boolean(tabArg(a)) };
    case 'terminal_list': return { verb: 'Terminal tabs', arg: '', icon: 'list', mono: false };
    case 'web_fetch': return { verb: 'Fetch', arg: shortUrl(str(a, 'url')), title: str(a, 'url'), icon: 'globe', mono: true };
    case 'web_search': return { verb: 'Search the web', arg: quoted(str(a, 'query'), 80), title: str(a, 'query'), icon: 'search', mono: false };
    case 'terminal_stop': return { verb: 'Stop in terminal', arg: tabArg(a), icon: 'square', mono: true };
    case 'skill': return { verb: 'Skill', arg: '/' + str(a, 'name'), icon: 'sparkles', mono: true };
    case 'create_artifact': {
      const title = str(a, 'title').trim();
      return { verb: 'Artifact', arg: short(title, 80), title: title || undefined, icon: artifactIcon(str(a, 'kind')), mono: false };
    }
    case 'show_image': return { verb: 'Show image', arg: displayPath(str(a, 'path')), title: str(a, 'path'), icon: 'image', mono: true };
    case 'update_tasks': {
      const summary = taskSummary(cleanTasks(a.tasks));
      return { verb: 'Tasks', arg: short(summary, 80), title: summary.length > 80 ? summary : undefined, icon: 'list-checks', mono: false };
    }
    case 'ask_user': {
      // One question: its text; several: their headers
      const qs = questionsOf(a);
      const arg = qs.length === 1 ? qs[0].question || qs[0].header : qs.map((q) => q.header).join(', ');
      return { verb: qs.length > 1 ? 'Questions' : 'Question', arg: short(arg, 80), title: arg.length > 80 ? arg : undefined, icon: 'circle-help', mono: false };
    }
    default: return { verb: name, arg: short(JSON.stringify(a), 80), icon: 'code', mono: true };
  }
}

// ---------- Where the browser ended up (for "→ Sign-up form" metas) ----------

export interface PageInfo {
  title: string;
  url: string;
}

const SCHEME = /^(?:https?|file|about|data|chrome):/i;

/** The page a browser tool result reports, e.g. "Now at: Sign-up form (file:///…/form.html)". */
export function pageFromResult(r: string): PageInfo | null {
  let m = /Now at:\s*([^\n]+)/.exec(r);
  if (m) {
    let t = m[1].trim();
    let url = '';
    const paren = /\s*[(<]((?:https?|file|about|data):[^)>\s]*)[)>]\s*\.?$/i.exec(t);
    const dash = /^(.*?)\s+[—–-]\s+((?:https?|file|about):\S+?)\.?$/i.exec(t);
    const urlFirst = /^((?:https?|file|about):\S+?)\s+[—–-]\s+(.*)$/i.exec(t);
    if (paren) {
      url = paren[1];
      t = t.slice(0, paren.index).trim();
    } else if (urlFirst) {
      url = urlFirst[1];
      t = urlFirst[2];
    } else if (dash) {
      t = dash[1];
      url = dash[2];
    }
    t = t.replace(/^["“](.*)["”]\.?$/, '$1').replace(/\.$/, '').trim();
    if (SCHEME.test(t) && !url) {
      url = t;
      t = '';
    }
    return t || url ? { title: t, url } : null;
  }
  m = /Now at ((?:https?|file|about|data):\S+?)(?: — "([^"\n]*)")?\.?\s*$/im.exec(r);
  if (m) return { url: m[1], title: m[2] ?? '' };
  m = /Page is now (\S+?)\.?\s*$/im.exec(r);
  if (m) return { url: m[1], title: '' };
  return null;
}

let lastPage = '';

function pageMeta(name: string, r: string): string {
  const page = pageFromResult(r);
  if (!page) return '';
  const key = page.url || page.title;
  const changed = key !== lastPage;
  lastPage = key;
  if (name !== 'browser_navigate' && !changed) return '';
  const label = page.title || shortUrl(page.url);
  return `<span class="meta-page" title="${escapeHtml([page.title, page.url].filter(Boolean).join(' · '))}">→ ${escapeHtml(short(label, 40))}</span>`;
}

export function browserMeta(name: string, a: Args, r: string): string {
  switch (name) {
    case 'browser_find': {
      if (/^No (?:match|element|result)/i.test(r.trim())) return 'no matches';
      const n = r.split('\n').filter((l) => /\[?ref_\w+\]?/.test(l)).length || r.split('\n').filter((l) => l.trim()).length;
      return `${n} match${n === 1 ? '' : 'es'}`;
    }
    case 'browser_read_page': {
      const n = r.split('\n').filter((l) => /\[ref_\w+\]/.test(l)).length;
      return n ? `${n} element${n === 1 ? '' : 's'}` : 'ok';
    }
    case 'browser_get_text': {
      const body = r.replace(/^URL:[^\n]*\nTitle:[^\n]*\n\n?/, '');
      return `${formatCount(body.length)} chars`;
    }
    case 'browser_screenshot': {
      const m = /\((\d+)\s*[x×]\s*(\d+)\)/.exec(r);
      return m ? `${m[1]}×${m[2]}` : 'ok';
    }
    case 'browser_eval': {
      const first = r.trim().split('\n')[0] ?? '';
      return first ? `<span class="meta-value" title="${escapeHtml(short(r.trim(), 400))}">= ${escapeHtml(short(first, 32))}</span>` : 'ok';
    }
    case 'browser_scroll': {
      const m = /y=(\d+) of (\d+)(?: \(viewport (\d+)\))?/.exec(r);
      const page = pageMeta(name, r);
      if (page) return page;
      if (m) {
        const max = Math.max(1, Number(m[2]) - Number(m[3] ?? 0));
        return `${Math.min(100, Math.round((Number(m[1]) / max) * 100))}% down`;
      }
      return 'ok';
    }
    default: {
      const page = pageMeta(name, r);
      if (page) return page;
      return name === 'browser_type' && a.submit ? 'submitted' : 'ok';
    }
  }
}

/** Status-line verb while a tool runs. */
export function statusVerb(name: string): string {
  if (name === 'bash') return 'Running bash…';
  if (name === 'read_file') return 'Reading…';
  if (isWrite(name)) return 'Writing…';
  if (isEdit(name)) return 'Editing…';
  if (name === 'grep' || name === 'glob') return 'Searching…';
  if (name === 'list_directory') return 'Listing…';
  if (name === 'skill') return 'Loading skill…';
  if (name === 'terminal_run') return 'Running in the terminal…';
  if (name === 'terminal_read') return 'Reading the terminal…';
  if (name === 'terminal_list') return 'Listing terminals…';
  if (name === 'web_fetch') return 'Fetching…';
  if (name === 'web_search') return 'Searching the web…';
  if (name === 'terminal_stop') return 'Stopping the command…';
  if (name === 'create_artifact') return 'Making the artifact…';
  if (name === 'update_tasks') return 'Updating tasks…';
  if (name === 'show_image') return 'Showing the image…';
  if (name === 'ask_user') return 'Waiting for your answer';
  const agent = agentStatusVerb(name);
  if (agent) return agent;
  if (name.startsWith('browser_')) return 'Browsing…';
  const mcp = mcpParts(name);
  if (mcp) return `Calling ${mcp.server}…`;
  return `Running ${name}…`;
}

/** "12 KB", "1.4 MB"; nothing under 1 KB (a call that small is written in a moment) */
export function inputSize(chars: number): string {
  const n = Number(chars) || 0;
  if (n < 1024) return '';
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The status line while the model writes a tool call's input, before the call's row appears (input_progress):
 * "Writing a file… 12 KB". The size counts characters of the call's input.
 */
export function inputProgressText(name: string, chars: number): string {
  const what =
    isWrite(name)
      ? 'Writing a file…'
      : isEdit(name)
        ? 'Writing an edit…'
        : name === 'bash' || name === 'terminal_run'
          ? 'Writing a command…'
          : name === 'create_artifact'
            ? 'Writing an artifact…'
            : name === 'submit_plan'
              ? 'Writing the plan…'
              : name === 'update_tasks'
                ? 'Writing the tasks…'
                : name === 'ask_user'
                  ? 'Writing a question…'
                  : 'Preparing a tool call…';
  const size = inputSize(chars);
  return size ? `${what} ${size}` : what;
}

export const KNOWN_TOOLS = new Set([
  'read_file', 'write_file', 'edit_file', 'write_document', 'edit_document', 'list_directory', 'glob', 'grep', 'bash', 'skill', 'create_artifact', 'update_tasks', 'show_image', 'ask_user',
  'terminal_run', 'terminal_read', 'terminal_list', 'terminal_stop',
  'browser_navigate', 'browser_get_text', 'browser_read_page', 'browser_find', 'browser_click',
  'browser_type', 'browser_press_key', 'browser_scroll', 'browser_screenshot', 'browser_eval', 'browser_wait_for', 'browser_tabs',
  'web_fetch', 'web_search',
  ...AGENT_TOOLS,
]);

/** Tools whose consecutive rows collapse into one "Read 4 files" group when every call is shown (MCP tools join them). */
export const GROUPABLE = new Set(['read_file', 'glob', 'grep', 'list_directory']);

export function isGroupable(name: string): boolean {
  return GROUPABLE.has(name) || mcpParts(name) !== null;
}

export function resetFileCache(): void {
  files.clear();
  lastPage = '';
}

/** tab_id as the model sent it (some models send a number) */
export function tabArg(a: Args): string {
  const v = a.tab_id;
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
}
