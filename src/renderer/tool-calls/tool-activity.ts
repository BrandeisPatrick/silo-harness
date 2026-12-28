// The words of a folded run of tool calls: "Read 3 files, ran 2 commands, edited a file". One phrase per kind of
// call, in the order the kinds first appear, with counts; a kind names what the single rows say (tool-labels.ts and
// toolLabel in labels.ts) in the past tense, or in the present ("Reading 3 files, running 2 commands") for the heading
// of a live run's opened list. Pure (no DOM, no imports), so test/tool-activity.js loads it headless;
// renderer.ts puts the line together with the diff total and the failed and denied counts.

/** One call in a run, as the summary needs it */
export interface ActivityCall {
  name: string;
  /** The file a read, write or edit was about: the same file twice is one file */
  path?: string;
  /** write_file made a new file (its result says "Created …") rather than replacing one */
  created?: boolean;
  /** browser_navigate's url, which tells a page from a web search */
  url?: string;
  /** A denied call did not happen: it is left out of the words and counted on its own */
  denied?: boolean;
  /** It never ran (the run was stopped or the app closed before the user answered): left out like a denied one */
  notRun?: boolean;
  /** It was tried and failed (a command that exited non-zero) */
  failed?: boolean;
  /** The lines an edit or a write added and removed */
  added?: number;
  removed?: number;
  /** An MCP call's real server name (mcp-labels.ts); else it is parsed from the name */
  server?: string;
  /** It ended with its run: the user stopped it, or the app closed */
  stopped?: boolean;
  /** What its row says: the verb ("Read"), what it is about ("src/cart.js", "npm test"), and how it failed ("exit 1") */
  verb?: string;
  what?: string;
  failure?: string;
}

interface Kind {
  key: string;
  one: string;
  many: (n: number) => string;
  /** Calls on the same target count once (files) */
  target?: string;
}

const files = (verb: string) => ({ one: `${verb} a file`, many: (n: number) => `${verb} ${n} files` });
const times = (phrase: string) => ({ one: phrase, many: (n: number) => `${phrase} ${n} times` });
const counted = (verb: string, a: string, noun: string, nouns = `${noun}s`) => ({ one: `${verb} ${a} ${noun}`, many: (n: number) => `${verb} ${n} ${nouns}` });

/** The kinds of the agent's own tools, by tool name */
const KINDS: Record<string, Omit<Kind, 'key' | 'target'>> = {
  read_file: files('read'),
  edit_file: files('edited'),
  list_directory: counted('listed', 'a', 'directory', 'directories'),
  glob: counted('ran', 'a', 'search', 'searches'),
  grep: counted('ran', 'a', 'search', 'searches'),
  bash: counted('ran', 'a', 'command'),
  terminal_run: counted('ran', 'a', 'command'),
  terminal_read: times('read the terminal'),
  terminal_list: times('listed the terminal tabs'),
  terminal_stop: counted('stopped', 'a', 'command'),
  skill: counted('loaded', 'a', 'skill'),
  create_artifact: counted('made', 'an', 'artifact'),
  show_image: counted('showed', 'an', 'image'),
  update_tasks: times('updated the tasks'),
  ask_user: counted('asked', 'a', 'question'),
  next_step: times('suggested a next step'),
  submit_plan: counted('wrote', 'a', 'plan'),
  session_spawn: counted('started', 'a', 'sub-session'),
  session_send: counted('sent', 'a', 'message'),
  session_list: times('listed sessions'),
  session_read: counted('read', 'a', 'session'),
  session_merge: counted('merged', 'a', 'session'),
  session_rename: times('renamed the session'),
  schedule_create: counted('created', 'a', 'schedule'),
  schedule_list: times('listed schedules'),
  schedule_update: counted('changed', 'a', 'schedule'),
  schedule_delete: counted('deleted', 'a', 'schedule'),
  flow_write: counted('wrote', 'a', 'flow'),
  flow_start: counted('started', 'a', 'flow'),
  finish_step: times('handed over'),
  mod_check: counted('checked', 'a', 'mod'),
  history_read: counted('read', 'a', 'session'),
  history_search: times('searched the sessions'),
  propose_skill: counted('proposed', 'a', 'skill'),
  propose_memory: times('proposed memory'),
  propose_mod: counted('proposed', 'a', 'mod'),
  withdraw_proposal: counted('withdrew', 'a', 'proposal'),
  browser_screenshot: counted('took', 'a', 'screenshot'),
  web_fetch: counted('fetched', 'a', 'page'),
  web_search: times('searched the web'),
};

/** What a denied call would have been, for a line of denials only: "Denied a command", "Denied 2 edits" */
const DENIED: Record<string, [string, string]> = {
  command: ['a command', 'commands'],
  edit_file: ['an edit', 'edits'],
  write: ['a file write', 'file writes'],
  create: ['a new file', 'new files'],
  session_spawn: ['a sub-session', 'sub-sessions'],
  session_send: ['a message', 'messages'],
  schedule_create: ['a schedule', 'schedules'],
  schedule_update: ['a schedule change', 'schedule changes'],
};

/** Kinds that share a phrase share a key, so "ran 2 searches" counts grep and glob together */
const SHARED: Record<string, string> = { glob: 'search', grep: 'search', bash: 'command', terminal_run: 'command', history_read: 'session_read', web_search: 'web' };

function kindOf(c: ActivityCall): Kind {
  const name = c.name;
  const server = name.startsWith('mcp__') ? c.server || /^mcp__(.+?)__(.+)$/.exec(name)?.[1] : undefined;
  if (server) return { key: `mcp:${server}`, one: `called a tool on ${server}`, many: (n) => `called ${n} tools on ${server}` };
  if (name === 'write_file' || name === 'write_document') return { key: c.created ? 'create' : 'write', ...files(c.created ? 'created' : 'wrote'), target: c.path || undefined };
  if (name === 'read_file') return { key: name, ...KINDS[name], target: c.path || undefined };
  if (name === 'edit_file' || name === 'edit_document') return { key: 'edit_file', ...KINDS.edit_file, target: c.path || undefined };
  if (name === 'browser_navigate') {
    const url = (c.url ?? '').trim();
    if (url === 'back' || url === 'forward') return { key: 'browser', ...times('used the browser') };
    if (url && (/\s/.test(url) || !/[.:/]/.test(url))) return { key: 'web', ...times('searched the web') };
    return { key: 'page', ...counted('opened', 'a', 'page') };
  }
  if (KINDS[name]) return { key: SHARED[name] ?? name, ...KINDS[name] };
  if (name.startsWith('browser_')) return { key: 'browser', ...times('used the browser') };
  return { key: 'other', one: 'used another tool', many: (n) => `used ${n} other tools` };
}

/** More kinds than this: the first MAX_KINDS - 1 are named, then "and N more" */
export const MAX_KINDS = 4;

export interface ActivityWords {
  /** The line: "Read 3 files, ran 2 commands, edited a file" */
  text: string;
  /** Each kind's phrase, in order (all of them, also those the line leaves out) */
  phrases: string[];
  /** Calls that were denied */
  denied: number;
  /** Calls that never ran */
  notRun: number;
}

/** The present form of each phrase's leading verb: "ran a command" → "running a command" */
const PRESENT: Record<string, string> = {
  read: 'reading', edited: 'editing', listed: 'listing', ran: 'running', stopped: 'stopping', loaded: 'loading', made: 'making',
  showed: 'showing', updated: 'updating', asked: 'asking', wrote: 'writing', started: 'starting', sent: 'sending',
  merged: 'merging', renamed: 'renaming', created: 'creating', changed: 'changing', deleted: 'deleting', checked: 'checking',
  searched: 'searching', proposed: 'proposing', withdrew: 'withdrawing', took: 'taking', fetched: 'fetching', opened: 'opening',
  used: 'using', called: 'calling',
};

/** A phrase with its leading verb in the present: "read 2 files" → "reading 2 files" */
export function presentPhrase(phrase: string): string {
  const m = /^(\w+)(.*)$/.exec(phrase);
  const verb = m ? PRESENT[m[1].toLowerCase()] : undefined;
  return verb && m ? verb + m[2] : phrase;
}

export interface ActivityOptions {
  /** 'past' (default): what a run did. 'present': what a live run is doing, every call in it counted */
  tense?: 'past' | 'present';
}

/**
 * What a run of calls did, in words (or, with tense 'present', is doing). Names alone work too (each counts as one
 * call). A line of denials only stays in the past tense: nothing is happening.
 */
export function activityWords(input: (ActivityCall | string)[], opts: ActivityOptions = {}): ActivityWords {
  const present = opts.tense === 'present';
  const calls = input.map((c) => (typeof c === 'string' ? { name: c } : c));
  const kinds = new Map<string, { kind: Kind; n: number; targets: Set<string> }>();
  let denied = 0;
  const notRun = calls.filter((c) => c.notRun && !c.denied);
  /** The kinds of the denied calls, to name them when nothing else happened */
  const deniedKeys = new Set<string>();
  for (const c of calls) {
    if (c.denied) {
      denied++;
      const k = kindOf(c).key;
      deniedKeys.add(k.startsWith('mcp:') ? k : DENIED[k] ? k : 'other');
      continue;
    }
    if (c.notRun) continue;
    const kind = kindOf(c);
    let k = kinds.get(kind.key);
    if (!k) kinds.set(kind.key, (k = { kind, n: 0, targets: new Set() }));
    if (kind.target) {
      if (k.targets.has(kind.target)) continue;
      k.targets.add(kind.target);
    }
    k.n++;
  }
  const phrases = [...kinds.values()].map(({ kind, n }) => (n === 1 ? kind.one : kind.many(n))).map((ph) => (present ? presentPhrase(ph) : ph));
  let text: string;
  if (!phrases.length) text = denied ? `denied ${deniedNoun(deniedKeys, denied)}` : notRun.length ? countOf(notRun, 'not run') : '';
  else if (phrases.length <= MAX_KINDS) text = phrases.join(', ');
  else text = `${phrases.slice(0, MAX_KINDS - 1).join(', ')} and ${phrases.length - (MAX_KINDS - 1)} more`;
  return { text: text.charAt(0).toUpperCase() + text.slice(1), phrases, denied: phrases.length ? denied : 0, notRun: phrases.length || denied ? notRun.length : 0 };
}

/** "a command", "2 edits", "a call to figma"; "N calls" when the denied calls were of different kinds */
function deniedNoun(keys: Set<string>, n: number): string {
  const only = keys.size === 1 ? [...keys][0] : '';
  if (only.startsWith('mcp:')) return n === 1 ? `a call to ${only.slice(4)}` : `${n} calls to ${only.slice(4)}`;
  const noun = DENIED[only];
  if (noun) return n === 1 ? noun[0] : `${n} ${noun[1]}`;
  return n === 1 ? 'a call' : `${n} calls`;
}

// ---------- A change of a file never shares a line with another kind of call ----------

export const CHANGES = new Set(['edit_file', 'write_file', 'edit_document', 'write_document', 'flow_write']);

/**
 * Which calls of a run fold into one line, as lists of indexes: a stretch of calls that change no file, or the changes
 * of one file that follow each other. So "+7" stands on a line that names its file.
 */
export function splitRun(calls: readonly Pick<ActivityCall, 'name' | 'path'>[]): number[][] {
  const out: number[][] = [];
  let last: string | null = null;
  calls.forEach((c, i) => {
    const key = !CHANGES.has(c.name) ? '' : c.path ? `file:${c.path}` : `call:${i}`;
    if (key !== last) out.push([]);
    out[out.length - 1].push(i);
    last = key;
  });
  return out;
}

export const fileName = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

/** "+7 −2"; '' when no line changed */
const lines = (added: number, removed: number): string => [added ? `+${added}` : '', removed ? `−${removed}` : ''].filter(Boolean).join(' ');

export interface ChangedFile {
  path: string;
  created: boolean;
  added: number;
  removed: number;
}

/** The files a turn's calls changed, in order, each once with the lines of all its changes */
export function changedFiles(calls: readonly ActivityCall[]): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const c of calls) {
    if (!CHANGES.has(c.name) || !c.path || c.denied || c.notRun || c.failed) continue;
    const f = files.get(c.path) ?? { path: c.path, created: c.created === true, added: 0, removed: 0 };
    f.added += c.added ?? 0;
    f.removed += c.removed ?? 0;
    files.set(c.path, f);
  }
  return [...files.values()];
}

/** "2 commands failed", "1 edit denied", "1 command not run"; calls of different kinds are "calls" */
function countOf(calls: readonly ActivityCall[], what: 'failed' | 'denied' | 'not run'): string {
  const keys = new Set(calls.map((c) => (CHANGES.has(c.name) ? 'edit_file' : kindOf(c).key)));
  const only = keys.size === 1 ? [...keys][0] : '';
  const noun = only.startsWith('mcp:') ? undefined : (DENIED[only] ?? { read_file: ['a read', 'reads'], search: ['a search', 'searches'], page: ['a page', 'pages'] }[only]);
  const n = calls.length;
  const word = noun ? (n === 1 ? noun[0].replace(/^an? /, '') : noun[1]) : n === 1 ? 'call' : 'calls';
  return `${n} ${word}${only.startsWith('mcp:') ? ` to ${only.slice(4)}` : ''} ${what}`;
}

/** Looked at, not done: named last */
const LOOKS = new Set(['read_file', 'search', 'list_directory']);

/**
 * What a finished turn did, a phrase each, the weightiest first: the files it changed, what failed, what was denied,
 * the commands, the rest, and what it only read.
 */
export function turnPhrases(calls: readonly ActivityCall[]): string[] {
  const files = changedFiles(calls);
  const out: string[] = [];
  if (files.length) {
    const made = files.filter((f) => f.created).length;
    const verb = made === files.length ? 'created' : made ? 'changed' : 'edited';
    const what = files.length === 1 ? fileName(files[0].path) : `${files.length} files`;
    out.push([verb, what, lines(files.reduce((n, f) => n + f.added, 0), files.reduce((n, f) => n + f.removed, 0))].filter(Boolean).join(' '));
  }
  const failed = calls.filter((c) => c.failed && !c.denied);
  const denied = calls.filter((c) => c.denied);
  const notRun = calls.filter((c) => c.notRun && !c.denied);
  if (failed.length) out.push(countOf(failed, 'failed'));
  if (denied.length) out.push(countOf(denied, 'denied'));
  if (notRun.length) out.push(countOf(notRun, 'not run'));
  const rest = calls.filter((c) => !c.failed && !c.denied && !c.notRun && !(CHANGES.has(c.name) && c.path));
  const weight = (c: ActivityCall): number => {
    const { key } = kindOf(c);
    return key === 'command' ? 0 : LOOKS.has(key) ? 2 : 1;
  };
  for (const w of [0, 1, 2]) out.push(...activityWords(rest.filter((c) => weight(c) === w)).phrases);
  return out;
}

// ---------- A run of one call says which ----------

export interface OneCall {
  /** "Read", "Searched for"; '' for a command, which says enough itself */
  verb: string;
  /** "src/cart.js", "npm test" */
  what: string;
  /** How it ended, unless it just did what it was for: "exit 1", "failed", "denied", "not run", "stopped" */
  how: string;
}

/** What a call of a kind did to what its row names; the kinds that are not here are said as in a longer run ("Updated the tasks") */
const DID: Record<string, string> = {
  command: '', read_file: 'Read', list_directory: 'Listed', search: 'Searched for', web: 'Searched the web for', page: 'Opened', web_fetch: 'Fetched',
  skill: 'Loaded', session_spawn: 'Started', session_read: 'Read', create_artifact: 'Made', show_image: 'Showed',
};

/**
 * The one call of a run by its name: "npm test · exit 1", "Read src/cart.js", "Called search on docs". Null when the
 * words of a longer run say it as well: a file that was changed has its name and its lines there already.
 */
export function oneCall(c: ActivityCall): OneCall | null {
  const how = c.denied ? 'denied' : c.notRun ? 'not run' : c.stopped ? 'stopped' : c.failed ? c.failure || 'failed' : '';
  const kind = kindOf(c);
  if (kind.key.startsWith('mcp:')) return c.verb ? { verb: how ? '' : 'Called', what: `${c.verb} on ${kind.key.slice(4)}`, how } : null;
  if (!c.what) return null;
  // (what did not happen is said as the row says it: "Edit cart.js · denied")
  const verb = kind.key === 'command' ? '' : how ? c.verb : DID[kind.key];
  return verb === undefined ? null : { verb, what: c.what, how };
}

/** The words alone: "Read 3 files, ran 2 commands, edited a file" */
export function groupSummary(input: (ActivityCall | string)[], opts: ActivityOptions = {}): string {
  return activityWords(input, opts).text;
}
