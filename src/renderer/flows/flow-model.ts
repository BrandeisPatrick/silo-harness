// The Flow tab without its window: a run, a flow file or a tree of sub-sessions becomes one Picture (rows of cards and
// the loops between them, every text ready), and a Picture and a width become boxes and lines. Pure, so
// test/flow-panel.js holds it. The drawing is flow-graph.ts: it measures the cards' heights and passes them in.

import type { FlowInfo, FlowLater, FlowLimits, FlowRun, FlowRunState, FlowSession, FlowStep, FlowStepRun, FlowStepState } from '../../shared/flows';
import type { SessionMeta, SessionStatus } from '../../shared/types';
import { formatCount } from '../dom.js';

/** The small mark in front of a name */
export type Mark = 'todo' | 'running' | 'paused' | 'waiting' | 'done' | 'failed' | 'skipped' | 'stopped';

/** One session behind a card, in the small list the card opens */
export interface Entry {
  session: string;
  text: string;
  state: string;
  mark: Mark;
}

export interface Card {
  /** The step's name, or the session's id */
  id: string;
  name: string;
  who: string;
  /** The line a command's step runs */
  code?: string;
  note: string;
  /** The note says what went wrong */
  bad: boolean;
  time: string;
  /** What it used, for the tooltip on the time */
  used: string;
  mark: Mark;
  /** What a click does: opens this session, a small list of sessions first, or the step's own text; sign: goes to what is to be signed */
  opens: { session: string } | { entries: Entry[] } | 'text' | 'sign';
  /** What is to be signed stands open in it */
  signs: boolean;
  /** The whole card in words, for a screen reader */
  label: string;
  /** Its session is the one on screen */
  current: boolean;
}

/** `signs`: what is to be signed of the group as a whole stands open below its cards */
export type Row = { card: Card } | { group: string; title: string; time: string; mark: Mark; cards: Card[]; signs?: boolean };

export interface Loop {
  from: string;
  to: string;
  /** "1/3" */
  label: string;
  used: boolean;
}

export interface Picture {
  rows: Row[];
  loops: Loop[];
  /** Not at an end and not paused: loops in use are in the accent, and the times tick */
  live: boolean;
}

// ---------- Words ----------

const STATE_WORDS: Record<FlowStepState, string> = {
  todo: 'not started',
  running: 'running',
  waiting: 'waiting for you',
  done: 'done',
  refused: 'not approved',
  stuck: 'stuck',
  failed: 'failed',
  skipped: 'skipped',
  stopped: 'stopped',
};

export const RUN_WORDS: Record<FlowRunState, string> = {
  running: 'Running',
  waiting: 'Waiting for you',
  paused: 'Paused',
  done: 'Done',
  stuck: 'Stuck',
  failed: 'Failed',
  stopped: 'Stopped',
};

/** "02:10", as the terminal and the record write it */
const hour = (at: number): string => new Date(at).toTimeString().slice(0, 5);

/** How a run stands, in a few words */
export const runWords = (run: { state: FlowRunState; later?: FlowLater; through?: number }): string =>
  run.state === 'running' && run.later ? `Tries again at ${hour(run.later.until)}` : `${RUN_WORDS[run.state]}${run.state === 'done' && run.through ? `, ${run.through} let through` : ''}`;

/** Why nothing runs just now, though the run goes on by itself */
export const laterWords = ({ until, why }: FlowLater): string => `Waits for the provider, tries again at ${hour(until)}. ${why}`;

/** A run that is stuck or failed is not over: the user decides how it goes on */
export const isOver = (state: FlowRunState): boolean => state === 'done' || state === 'stopped';
export const needsYou = (state?: FlowRunState): boolean => state === 'waiting' || state === 'paused' || state === 'stuck' || state === 'failed';

export function markOf(state: FlowStepState | FlowRunState): Mark {
  if (state === 'refused' || state === 'stuck' || state === 'failed') return 'failed';
  return state;
}

/** "45s", "2m 05s", "1h 12m" */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
}

/** "$4.90", "$8" */
export const dollars = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** "a", "a and b", "a, b and c" */
export function listOf(words: string[], last = 'and'): string {
  return words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} ${last} ${words[words.length - 1]}`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Who does a step, in a few words */
export function whoDoes(step: FlowStep): string {
  if (step.kind === 'person') return step.person && step.person !== 'you' ? `${step.person} signs` : 'you sign';
  // (its line stands next to it, in code type)
  if (step.kind === 'command') return step.may === 'outside' ? 'Command, may act outside' : 'Command';
  if (step.kind === 'group') return plural(step.steps?.length ?? 0, 'step');
  const agent = step.agent ?? 'agent';
  const may = step.may === 'files' ? ', may change files' : step.may === 'commands' ? ', may run commands' : step.may === 'outside' ? ', may act outside' : '';
  return step.each ? `one ${agent} for each ${step.each.word}${may}` : agent + may;
}

/** What the file says about a step besides its brief, a sentence each */
export function stepFacts(step: FlowStep): string[] {
  const facts: string[] = [];
  if (step.onlyIf) facts.push(`Runs only if ${step.onlyIf.step} answers "${step.onlyIf.is}".`);
  if (step.each) facts.push(`Runs once for each ${step.each.word} that ${step.each.in} lists, ${step.each.max} at most.`);
  if (step.gets?.length) facts.push(`Gets the result of ${listOf(step.gets)}.`);
  if (step.gives && 'oneOf' in step.gives) facts.push(`Answers ${listOf(step.gives.oneOf.map((w) => `"${w}"`), 'or')}.`);
  else if (step.gives) facts.push(`Gives a list, each with ${listOf(step.gives.list)}.`);
  if (step.back) facts.push(`When it is not approved, the run goes back to ${step.back.to}${step.back.max ? `, ${step.back.max === 1 ? 'once' : `${step.back.max} times`} at most` : ''}.`);
  if (step.model) facts.push(`Model: ${step.model}.`);
  return facts;
}

/** The line on the start page about where the flow stops and asks */
export function limitsText(limits: FlowLimits): string {
  const at: string[] = [];
  if (limits.usd !== undefined) at.push(dollars(limits.usd));
  if (limits.tokens !== undefined) at.push(`${formatCount(limits.tokens)} tokens`);
  if (limits.minutes !== undefined) at.push(plural(limits.minutes, 'minute'));
  return at.length ? `Stops and asks you at ${listOf(at, 'or')}.` : 'Stops and asks you at the limits in Settings.';
}

/** Every step, those in groups included, in the file's order */
export const allSteps = (flow: FlowInfo): FlowStep[] => flow.steps.flatMap((s) => [s, ...(s.steps ?? [])]);

/** The line on the start page that names what acts outside; empty: nothing does */
export function outsideText(flow: FlowInfo): string {
  const names = allSteps(flow).filter((s) => s.may === 'outside').map((s) => s.name);
  return names.length ? `${listOf(names)} may act outside this folder: send, push or use the browser.` : '';
}

/** What a run has used against its limits. `seenAt`: when this state of the run came in; its time goes on since then. */
export function meters(run: FlowRun, seenAt: number, now: number): { name: string; text: string; part: number | null }[] {
  const minutes = run.spent.minutes + (run.state === 'running' && !run.later ? Math.max(0, now - seenAt) / 60_000 : 0);
  const time = (n: number): string => (n < 120 ? `${Math.floor(n)} min` : clock(n * 60_000));
  const part = (used: number, limit?: number): number | null => (limit ? Math.min(1, used / limit) : null);
  const { usd, tokens } = run.spent;
  const lm = run.limits;
  const spent = lm.minutes ? `${time(minutes)} of ${time(lm.minutes)}` : time(minutes);
  // "22 of 90 min": the unit once
  const rows = [{ name: 'Time', text: spent.replace(/ min( of .* min)$/, '$1'), part: part(minutes, lm.minutes) }];
  if (usd !== undefined) rows.push({ name: 'Cost', text: `$${usd.toFixed(2)}${lm.usd ? ` of ${dollars(lm.usd)}` : ''}`, part: part(usd, lm.usd) });
  // Without a price the tokens count; with one they matter only when the flow limits them
  if (usd === undefined || lm.tokens) rows.push({ name: 'Tokens', text: formatCount(tokens) + (lm.tokens ? ` of ${formatCount(lm.tokens)}` : ''), part: part(tokens, lm.tokens) });
  return rows;
}

/** The button of a run that stands still: what it says, and the new limit it sets */
export function goOn(run: FlowRun): { label: string; limits?: FlowLimits } {
  const { usd, tokens, minutes } = run.raise ?? {};
  // (what the limit will be, not what is added: a step can end above its limit, and then the two are not the same)
  const upTo = usd !== undefined ? dollars(usd) : tokens !== undefined ? `${formatCount(tokens)} tokens` : minutes !== undefined ? `${minutes} minutes` : '';
  return upTo ? { label: `Go on up to ${upTo}`, limits: run.raise } : { label: run.state === 'failed' ? 'Try again' : 'Go on' };
}

// ---------- Pictures ----------

/** The small list behind a step: entries in their order, the newest round of each first; else the rounds, newest first */
function entriesOf(sessions: FlowSession[], each: boolean): Entry[] {
  const rounds = new Set(sessions.map((s) => s.round)).size > 1;
  return [...sessions]
    .sort((a, b) => (a.entry ?? 0) - (b.entry ?? 0) || b.round - a.round)
    .map((s) => ({
      session: s.id,
      text: each ? (s.label || `${(s.entry ?? 0) + 1}`) + (rounds ? `, round ${s.round}` : '') : s.label ? `Round ${s.round}: ${s.label}` : `Round ${s.round}`,
      state: s.kept ? 'kept' : STATE_WORDS[s.state],
      mark: markOf(s.state),
    }));
}

function noteOf(st: FlowStepRun): string {
  const { done = 0, of = 0, open = 0 } = st.progress ?? {};
  const progress = !st.progress ? '' : `${done} of ${of}${open ? `, ${open} could not be done` : ''}`;
  switch (st.state) {
    case 'todo':
      return '';
    case 'running':
      if (st.later) return `${progress ? `${progress}, ` : ''}tries again at ${hour(st.later)}`;
      return progress || st.note || (st.round > 1 ? `round ${st.round}` : '');
    case 'waiting':
      return st.waits === 'approval' ? 'needs your approval' : st.waits === 'question' ? 'has a question' : (st.note ?? '');
    case 'done':
      return st.note || progress;
    default:
      return st.note || STATE_WORDS[st.state];
  }
}

/**
 * Where what is to be signed stands: in the card of its step. That of a group (one of its steps is stuck, or did not
 * approve too often) is about all of them, so it stands in the group's box, below its steps.
 */
export const signCard = (run: FlowRun): string | undefined => run.signoff?.step;

/** `asked`: the group it is in has the question of why it is stuck */
function stepCard(step: FlowStep, st: FlowStepRun | undefined, run: FlowRun | null, loops: FlowRun['loops'], now: number, onScreen?: string, asked = false): Card {
  const state = st?.state ?? 'todo';
  /** In the middle of its work, in a run that stands still */
  const paused = run?.state === 'paused' && (state === 'running' || (state === 'waiting' && !st?.waits));
  /** Nothing of it runs: it waits for its provider */
  const later = !!st?.later && !st.sessions.some((s) => s.state === 'running');
  /** It is over, and nothing of it is done */
  const passed = state === 'done' && !!st?.through && st.through >= (st.progress?.of ?? 1);
  /** All of it is of the run before: it took this one no time */
  const whole = state === 'done' && !!st?.kept && st.kept >= (st.progress?.of ?? 1);
  const signs = !!run && signCard(run) === step.name;
  const stateWords = paused ? 'paused' : passed ? 'let through' : STATE_WORDS[state];
  const who = whoDoes(step);
  // (why it is stuck stands in what is to be signed)
  const note = paused ? 'paused' : (signs || asked) && state === 'stuck' ? STATE_WORDS.stuck : st ? noteOf(st) : '';
  const sessions = st?.sessions ?? [];
  // A person's step has no time of its own: it is as long as the person took. One the run only reached has none yet.
  const ran = st?.startedAt !== undefined && step.kind !== 'person' && state !== 'todo' && state !== 'skipped' && !paused && !whole;
  const time = ran ? clock((st.state === 'running' ? now : (st.endedAt ?? now)) - st.startedAt!) : '';
  const used = [st?.tokens ? `${formatCount(st.tokens)} tokens` : '', st?.usd ? `$${st.usd.toFixed(2)}` : ''].filter(Boolean).join(' · ');
  const back = loops.filter((l) => l.from === step.name).map((l) => `goes back to ${l.to} when it is not approved${l.max ? `, ${l.used} of ${l.max} used` : ''}`);
  const words = [step.name, st ? stateWords : '', note, st && st.round > 1 ? `round ${st.round}` : '', who, step.command, time, used, ...back];
  return {
    id: step.name,
    name: step.name,
    who,
    ...(step.command ? { code: step.command } : {}),
    note,
    bad: markOf(state) === 'failed',
    time,
    used,
    mark: paused || later ? 'paused' : passed ? 'skipped' : markOf(state),
    signs,
    opens: !sessions.length ? (signs ? 'sign' : 'text') : sessions.length === 1 && !step.each ? { session: sessions[0].id } : { entries: entriesOf(sessions, !!step.each) },
    label: [...new Set(words.filter(Boolean))].join(', '),
    current: !!onScreen && sessions.some((s) => s.id === onScreen),
  };
}

/** A run, or (without one) the flow file before it runs. `onScreen`: the session the chat shows. */
export function pictureOf(flow: FlowInfo, run: FlowRun | null, now: number, onScreen?: string): Picture {
  const states = new Map((run?.steps ?? []).map((s) => [s.step, s]));
  const loops = run?.loops ?? allSteps(flow).flatMap((s) => (s.back ? [{ from: s.name, to: s.back.to, used: 0, max: s.back.max }] : []));
  const card = (s: FlowStep, asked = false): Card => stepCard(s, states.get(s.name), run, loops, now, onScreen, asked);
  const rows = flow.steps.map((s): Row => {
    if (s.kind !== 'group') return { card: card(s) };
    const st = states.get(s.name);
    const signs = !!run && signCard(run) === s.name;
    const time = signs ? (st?.state === 'waiting' ? STATE_WORDS.waiting : STATE_WORDS.stuck) : st?.startedAt !== undefined && (st.endedAt || run?.state !== 'paused') ? clock((st.state === 'running' ? now : (st.endedAt ?? now)) - st.startedAt) : '';
    return { group: s.name, title: `${s.name}, side by side`, time, mark: markOf(st?.state ?? 'todo'), cards: (s.steps ?? []).map((m) => card(m, signs)), ...(signs ? { signs } : {}) };
  });
  const names = new Set(allSteps(flow).map((s) => s.name));
  return {
    rows,
    loops: loops
      .filter((l) => names.has(l.from) && names.has(l.to))
      .map((l) => ({ from: l.from, to: l.to, used: l.used > 0, label: run ? (l.max ? `${l.used}/${l.max}` : l.used ? `${l.used}×` : '') : l.max ? `max ${l.max}` : '' })),
    live: run?.state === 'running' || run?.state === 'waiting',
  };
}

/** A session's sub-sessions, oldest first (the sidebar's forks are not among them) */
export const childrenOf = (id: string, metas: SessionMeta[]): SessionMeta[] => metas.filter((m) => m.parentId === id && m.origin === 'spawn').sort((a, b) => a.createdAt - b.createdAt);

/** The top of the tree a session is in: itself, or the session its sub-sessions come from */
export function rootOf(id: string, metas: SessionMeta[]): string {
  const seen = new Set([id]);
  for (let at = metas.find((m) => m.id === id); at?.origin === 'spawn' && at.parentId; ) {
    const parent = metas.find((m) => m.id === at!.parentId);
    if (!parent || seen.has(parent.id)) return at.id;
    seen.add(parent.id);
    at = parent;
    id = parent.id;
  }
  return id;
}

/** The tree below a session, itself included */
export function treeOf(root: string, metas: SessionMeta[]): SessionMeta[] {
  const top = metas.find((m) => m.id === root);
  const out = top ? [top] : [];
  for (let i = 0; i < out.length; i++) out.push(...childrenOf(out[i].id, metas).filter((m) => !out.includes(m)));
  return out;
}

/** Sub-sessions without a flow: the session on top, its children side by side, and theirs below them */
export function pictureOfSessions(root: string, metas: SessionMeta[], known: { status(id: string): SessionStatus; tokens(id: string): number | undefined }, onScreen: string): Picture {
  const tree = treeOf(root, metas);
  const card = (m: SessionMeta): Card => {
    const st = known.status(m.id);
    const tokens = known.tokens(m.id);
    const waits = st.attention === 'approval' ? 'needs your approval' : st.attention === 'question' ? 'has a question' : st.attention === 'plan' ? 'has a plan to review' : '';
    const mark: Mark = st.attention ? 'waiting' : st.running ? 'running' : m.messageCount || m.mergedInto ? 'done' : 'todo';
    const note = waits || (st.running ? 'running' : m.mergedInto ? 'merged' : st.unread ? 'new reply' : mark === 'done' ? 'finished' : '');
    const who = m.agent ?? (m.id === root ? 'main session' : 'agent');
    const time = tokens ? `${formatCount(tokens)} tokens` : '';
    return { id: m.id, name: m.title, who, note, bad: false, time, used: '', mark, opens: { session: m.id }, signs: false, label: [m.title, note, who, time].filter(Boolean).join(', '), current: m.id === onScreen };
  };
  const rows: Row[] = tree.length ? [{ card: card(tree[0]) }] : [];
  for (const parent of tree) {
    const children = childrenOf(parent.id, metas).filter((m) => tree.includes(m));
    if (!children.length) continue;
    const title = plural(children.length, 'sub-session') + (parent.id === root ? '' : ` of ${parent.title}`);
    const running = children.some((m) => known.status(m.id).running);
    rows.push({ group: `of ${parent.id}`, title, time: '', mark: running ? 'running' : 'done', cards: children.map(card) });
  }
  return { rows, loops: [], live: tree.some((m) => known.status(m.id).running) };
}

// ---------- Boxes and lines ----------

export const SIDE = 16;
/** From a card's left edge to the middle of its mark: the line down runs there */
const MARK_X = 20;
const DOWN = 22;
const GROUP_HEAD = 32;
const GROUP_PAD = 8;
const GROUP_GAP = 8;
/** A card under this width has its note below, not beside the name */
const TIGHT = 236;
const MEMBER_MIN = 148;
const CARD_MIN = 200;
const CARDS_MAX = 640;
const LANE = 14;

/** beside: the note at the right of the name; under: a long note on a line of its own; tight: a narrow card, all of it in one column */
export type Shape = 'beside' | 'under' | 'tight';

/** Everything about a picture that depends on the width alone; the cards' heights are measured with these */
export interface Columns {
  /** The rows' width, and the whole drawing's (with the loops at the right) */
  rows: number;
  width: number;
  /** By group: how many cards stand side by side */
  across: Map<string, number>;
  /** By card */
  cards: Map<string, { width: number; shape: Shape }>;
  /** By loop: how far out it runs, 0 next to the cards */
  lanes: number[];
}

export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The group's box around these cards */
  group?: boolean;
}

export interface Line {
  d: string;
  /** The arrow's point */
  head: { x: number; y: number };
}

export interface Placed {
  width: number;
  height: number;
  boxes: Map<string, Box>;
  /** From row to row; `reached`: the run came this far */
  downs: (Line & { reached: boolean })[];
  loops: (Line & { used: boolean; label: { text: string; x: number; y: number } })[];
}

/** A loop runs outside every loop it overlaps that is shorter: so the short ones stay next to the cards. */
function lanesOf(pic: Picture): number[] {
  const at = new Map<string, number>();
  for (const r of pic.rows) {
    if ('group' in r) at.set(r.group, at.size);
    for (const c of 'card' in r ? [r.card] : r.cards) at.set(c.id, at.size);
  }
  const span = pic.loops.map((l) => [at.get(l.from) ?? 0, at.get(l.to) ?? 0].sort((a, b) => a - b));
  const lanes: number[] = pic.loops.map(() => -1);
  const order = pic.loops.map((_, i) => i).sort((a, b) => span[a][1] - span[a][0] - (span[b][1] - span[b][0]) || a - b);
  for (const i of order) {
    // One that ends where another begins shares its lane: a card's way out is above its way in
    const near = order.filter((k) => lanes[k] >= 0 && ((span[k][0] < span[i][1] && span[i][0] < span[k][1]) || (span[k][0] === span[i][0] && span[k][1] === span[i][1])));
    lanes[i] = Math.max(-1, ...near.map((k) => lanes[k])) + 1;
  }
  return lanes;
}

const labelWidth = (text: string): number => (text ? text.length * 6.5 + 6 : 0);

/** Where each lane runs, from the cards' right edge; the last number is where the drawing ends */
function laneOffsets(pic: Picture, lanes: number[]): number[] {
  const out = [LANE];
  for (let n = 0; n <= Math.max(-1, ...lanes); n++) out.push(out[n] + Math.max(LANE, ...pic.loops.filter((_, i) => lanes[i] === n).map((l) => labelWidth(l.label) + 5)));
  return lanes.length ? out : [0];
}

/** Side by side when they fit, else in even rows, else under each other */
function across(n: number, room: number): number {
  const fit = Math.max(1, Math.floor((room + GROUP_GAP) / (MEMBER_MIN + GROUP_GAP)));
  if (fit >= n) return Math.max(1, n);
  if (n < 4) return 1;
  let best = 1;
  for (let k = fit; k > 1; k--) if (best === 1 || (k - (n % k)) % k < (best - (n % best)) % best) best = k;
  return best;
}

export function columnsOf(pic: Picture, width: number): Columns {
  const lanes = lanesOf(pic);
  const offsets = laneOffsets(pic, lanes);
  const gutter = offsets[offsets.length - 1];
  const rows = Math.floor(Math.max(CARD_MIN, Math.min(CARDS_MAX, width - SIDE * 2 - gutter)));
  const out: Columns = { rows, width: SIDE * 2 + rows + gutter, across: new Map(), cards: new Map(), lanes };
  const set = (c: Card, w: number): void => {
    // About as wide as the words are: a note goes under the name rather than break it into two lines
    const [room, name, note] = [w - 60, c.name.length * 7.4, c.note.length * 6.6];
    const under = note > room / 2 || (name <= room && name + note > room);
    out.cards.set(c.id, { width: w, shape: w < TIGHT ? 'tight' : under ? 'under' : 'beside' });
  };
  for (const r of pic.rows) {
    if ('card' in r) {
      set(r.card, rows);
      continue;
    }
    const room = rows - GROUP_PAD * 2;
    const n = across(r.cards.length, room);
    out.across.set(r.group, n);
    for (const c of r.cards) set(c, Math.floor((room - GROUP_GAP * (n - 1)) / n));
  }
  return out;
}

/** `height`: of a card, and of what stands open in a group below its cards */
export function place(pic: Picture, cols: Columns, height: (id: string) => number): Placed {
  const boxes = new Map<string, Box>();
  const downs: Placed['downs'] = [];
  /** The box a loop meets: the card, or its whole group when it stands beside others */
  const anchor = new Map<string, string>();
  let y = SIDE;
  pic.rows.forEach((r, i) => {
    if (i) {
      const x = SIDE + MARK_X;
      const reached = 'card' in r ? r.card.mark !== 'todo' : r.mark !== 'todo' || r.cards.some((c) => c.mark !== 'todo');
      downs.push({ d: `M${x} ${y}V${y + DOWN - 6}`, head: { x, y: y + DOWN - 1 }, reached });
      y += DOWN;
    }
    if ('card' in r) {
      const h = height(r.card.id);
      boxes.set(r.card.id, { id: r.card.id, x: SIDE, y, w: cols.rows, h });
      y += h;
      return;
    }
    const n = cols.across.get(r.group) ?? 1;
    let top = y + GROUP_HEAD;
    for (let at = 0; at < r.cards.length; at += n) {
      const line = r.cards.slice(at, at + n);
      // Cards beside each other are as high as the highest
      const h = Math.max(...line.map((c) => height(c.id)));
      line.forEach((c, k) => {
        const w = cols.cards.get(c.id)!.width;
        boxes.set(c.id, { id: c.id, x: SIDE + GROUP_PAD + k * (w + GROUP_GAP), y: top, w, h });
        if (n > 1) anchor.set(c.id, r.group);
      });
      top += h + GROUP_GAP;
    }
    const h = top - GROUP_GAP + GROUP_PAD - y + (r.signs ? height(r.group) : 0);
    boxes.set(r.group, { id: r.group, x: SIDE, y, w: cols.rows, h, group: true });
    y += h;
  });

  // Where the loops leave and enter a box, at its right edge. From the top: the ways out, the inner lane first, then
  // the ways in, the outer lane first. In this order no line crosses another at the box.
  const ports = new Map<string, { loop: number; out: boolean }[]>();
  pic.loops.forEach((l, loop) => {
    for (const [id, out] of [[l.from, true], [l.to, false]] as const) {
      const box = anchor.get(id) ?? id;
      ports.set(box, [...(ports.get(box) ?? []), { loop, out }]);
    }
  });
  const portY = new Map<string, number>();
  for (const [id, list] of ports) {
    const box = boxes.get(id);
    if (!box) continue;
    list.sort((a, b) => Number(b.out) - Number(a.out) || (a.out ? cols.lanes[a.loop] - cols.lanes[b.loop] : cols.lanes[b.loop] - cols.lanes[a.loop]));
    // Around the middle of the card's first lines, also when the card is open and long
    const head = Math.min(box.h, box.group ? GROUP_HEAD : 56);
    const step = list.length > 1 ? Math.min(14, (head - 14) / (list.length - 1)) : 0;
    list.forEach((p, i) => portY.set(`${p.loop} ${p.out}`, Math.round(box.y + head / 2 + (i - (list.length - 1) / 2) * step)));
  }

  const right = SIDE + cols.rows;
  const offsets = laneOffsets(pic, cols.lanes);
  const loops = pic.loops.map((l, i) => {
    const from = portY.get(`${i} true`) ?? 0;
    const to = portY.get(`${i} false`) ?? 0;
    const lane = right + offsets[cols.lanes[i]];
    const way = to < from ? -1 : 1;
    const r = Math.min(6, Math.abs(from - to) / 2);
    const d = `M${right} ${from}H${lane - r}Q${lane} ${from} ${lane} ${from + way * r}V${to - way * r}Q${lane} ${to} ${lane - r} ${to}H${right + 7}`;
    // The count stands beside its line, in the middle, clear of the lines that pass there to a lane further out
    const crossing = pic.loops.flatMap((_, k) => (cols.lanes[k] > cols.lanes[i] ? [portY.get(`${k} true`) ?? 0, portY.get(`${k} false`) ?? 0] : []));
    const middle = (from + to) / 2;
    const free = [0, 14, -14, 28, -28, 42, -42].map((o) => middle + o).find((at) => at > Math.min(from, to) + 6 && at < Math.max(from, to) - 6 && crossing.every((c) => Math.abs(c - at) > 9));
    return { d, head: { x: right + 1, y: to }, used: l.used, label: { text: l.label, x: lane + 5, y: Math.round(free ?? middle) } };
  });
  return { width: cols.width, height: y + SIDE, boxes, downs, loops };
}

/** The card an arrow key goes to; null: there is none that way */
export function neighbour(placed: Placed, from: string, key: string): string | null {
  const cards = [...placed.boxes.values()].filter((b) => !b.group);
  const at = placed.boxes.get(from);
  if (!at || !cards.length) return null;
  if (key === 'Home') return cards[0].id;
  if (key === 'End') return cards[cards.length - 1].id;
  const down = key === 'ArrowDown';
  if (down || key === 'ArrowUp') {
    const there = cards.filter((b) => (down ? b.y >= at.y + at.h : b.y + b.h <= at.y));
    if (!there.length) return null;
    const line = down ? Math.min(...there.map((b) => b.y)) : Math.max(...there.map((b) => b.y));
    const near = (b: Box): number => Math.abs(b.x - at.x);
    return there.filter((b) => b.y === line).sort((a, b) => near(a) - near(b))[0].id;
  }
  const beside = cards.filter((b) => b.y === at.y && (key === 'ArrowRight' ? b.x > at.x : b.x < at.x)).sort((a, b) => Math.abs(a.x - at.x) - Math.abs(b.x - at.x));
  return beside[0]?.id ?? null;
}
