// Flows: several agents working together after a file the user can read and change (docs/flows.md). A flow is one
// Markdown file: each ## heading is a step, the text under it is the brief, and a few "- key: value" lines say who does
// it, what it gets and what happens when it is not approved. The app runs the file, never a model: which step comes
// next, how often a loop turns, what it may cost and whether a person has to sign is decided in code.
//
// Everything the window draws comes from FlowRun, which is worked out from the run's journal, so a run looks the same
// after the app was closed and opened again. Types only.

import type { PermissionMode } from './permissions';

/**
 * What a step may do on top of reading. It only narrows what the app allows: a step that may change files still meets
 * every rule and card. look: read and search; commands: also run commands; files: also change files; outside: also
 * act outside the folder (MCP tools that write, the browser, sending, pushing).
 */
export type FlowAccess = 'look' | 'commands' | 'files' | 'outside';

/** agent: a session does it; person: the run waits for a signature; command: a command decides, with no model; group: its `steps` run side by side */
export type FlowStepKind = 'agent' | 'person' | 'command' | 'group';

export interface FlowStep {
  /** The heading: how other steps, the journal and the window name it. No two steps of a flow share one. */
  name: string;
  /** The heading's line in the file, from 1 */
  line: number;
  kind: FlowStepKind;
  /** The brief, as written (its {words} not filled in) */
  brief: string;
  may: FlowAccess;
  /** kind agent: the custom agent it runs as; none: a plain one */
  agent?: string;
  /** '<provider>:<model>' of its own */
  model?: string;
  /** kind person: who signs, in the file's words ("head of sales") */
  person?: string;
  /** …and the accounts the file names for it, in brackets after that */
  signers?: string[];
  /** kind person: earlier signatures, whose account may not sign this one */
  otherThan?: string[];
  /** kind command: the command line; it is approved when it exits with 0 */
  command?: string;
  /** Steps whose results it gets, whole. None written: the step before it. */
  gets?: string[];
  /** The fixed shape of its result: a list whose entries have these fields, or one of these words */
  gives?: { list: string[] } | { oneOf: string[] };
  /** One agent for each entry of the list another step gave */
  each?: { word: string; in: string; max: number };
  /** Skipped unless that step gave this word */
  onlyIf?: { step: string; is: string };
  /** What makes it a check: when it is not approved the run goes back to `to`, at most `max` times, then a person decides. A person's step has no `max`. */
  back?: { to: string; max?: number };
  /** kind group: the steps under it, side by side */
  steps?: FlowStep[];
}

/** One thing the file asks for before it starts */
export interface FlowAsk {
  name: string;
  question: string;
  /** The answer when none is given */
  default?: string;
  /** What one looks like, for the empty field ("a number, such as 1042"): never the answer */
  example?: string;
}

/** Where a run stops and asks. Whatever a file leaves out is the app's own limit (settings: flows.limits), never "none". */
export interface FlowLimits {
  usd?: number;
  tokens?: number;
  minutes?: number;
}

export interface FlowProblem {
  line: number;
  text: string;
  /** The flow can run, but look at this first */
  warning?: boolean;
}

/** One version of a plugin: as it calls itself ('' when it does not), and exactly which one */
export interface FlowRelease {
  version: string;
  /** The commit it was installed from */
  commit?: string;
  /** Of all its files, as installed */
  hash: string;
}

/** A flow file, as read */
export interface FlowInfo {
  /** From the front matter, or the file's name. Where another flow goes before it under that name, whose it is goes with it: "claims-kit:claim", "yours:claim", "project:claim" */
  name: string;
  description: string;
  /** The file's path */
  file: string;
  source: 'project' | 'user' | 'plugin';
  /** The plugin it is from, and which of its versions that was when the file was read */
  plugin?: string;
  release?: FlowRelease;
  /** Whose it is, where a plugin has a flow of this name too: "yours, instead of the one of claims-kit" */
  instead?: string;
  /** What every agent gets before its brief: the text before the first step */
  background: string;
  steps: FlowStep[];
  limits: FlowLimits;
  /** The whole run works in a git worktree of its own */
  copy: boolean;
  /** Every step's model, unless it names its own */
  model?: string;
  asks: FlowAsk[];
  /** Mistakes by line; one that is not a warning keeps the flow from starting */
  problems: FlowProblem[];
}

/**
 * todo: not reached yet; running; waiting: for a person (a signature, a card, a question); done; refused: the check did
 * not approve, and the run went back; stuck: the agent said it cannot, or the loop ran out; failed: it ended in an
 * error; skipped: its `only if` did not hold; stopped: the user stopped the run there
 */
export type FlowStepState = 'todo' | 'running' | 'waiting' | 'done' | 'refused' | 'stuck' | 'failed' | 'skipped' | 'stopped';

/** One session a step used: one a round for a check, one an entry for `each` */
export interface FlowSession {
  id: string;
  round: number;
  /** each: which entry, from 0, and a few words of it */
  entry?: number;
  label?: string;
  state: FlowStepState;
  /** It is one of the run before, whose result was kept */
  kept?: true;
}

/** How one step stands in a run */
export interface FlowStepRun {
  /** The step's name */
  step: string;
  state: FlowStepState;
  /** Times it was started: 1 for the first; 0 before */
  round: number;
  /** So many of its parts (entries, or the step itself) were done in the run before this one, and kept */
  kept?: number;
  /** One line for the window: "2 problems", "48 passed", "signed by Ada", why it is stuck */
  note?: string;
  /** Of its last round, as endedAt is: the time between them is how long that round took. Work done between two rounds is not in it. */
  startedAt?: number;
  endedAt?: number;
  /** Of all its rounds, as usd is */
  tokens?: number;
  /** Not there when a price is unknown */
  usd?: number;
  /** Parts of it (entries, or the step itself) that a person let through: they gave nothing, or a check did not approve them. They are not `done`. */
  through?: number;
  /** each: entries done, and how many there are. open: could not be done so far; a person is asked once the others are through */
  progress?: { done: number; of: number; open?: number };
  /** Its provider does not answer: when the step tries again (ms) */
  later?: number;
  /** Newest last; none for a person */
  sessions: FlowSession[];
  /** state waiting: for a signature, for an answer to a card, or for an answer to a question (in the step's last session) */
  waits?: 'signature' | 'approval' | 'question';
}

/** A file that is not as it was when the run began */
export interface FlowFileChange {
  /** From the run's folder; whole when it lies outside of it */
  name: string;
  /** unseen: a folder that was not looked at, so what changed in it is not known (FlowSignoff.uncovered) */
  how: 'changed' | 'new' | 'deleted' | 'unseen';
  /** Git ignores it */
  ignored?: true;
  /** A person left it out of what they sign */
  out?: true;
  /** Another run of a flow, or another session, wrote it: which. It is not signed for (FlowFiles.others) */
  by?: string;
}

/** Files that others changed while the run was at work: whose they are, and the first of them by name */
export interface FlowOthers {
  /** "claim · 1042", or the title of a session */
  by: string;
  files: string[];
  /** So many more */
  more?: number;
}

/** A file git ignores that a person left out of what they sign: a program keeps writing it, a log for instance */
export interface FlowLeftOut {
  name: string;
  at: number;
  by?: string;
  via?: 'phone';
}

/** The changed files as a person is told of them: by name, or by number. The whole list: flows.changed */
export interface FlowFiles {
  /** Those that matter most first: what git follows or would add (changed, new, deleted), then the few of a folder it ignores */
  files?: string[];
  /** Which of `files` are new or deleted; the others changed */
  how?: Record<string, 'new' | 'deleted'>;
  /** Folders in which git ignores many that changed: only their number */
  folders?: { folder: string; files: number }[];
  /** There are so many more, which are not named here */
  more?: number;
  /** So many folders were not looked at that not all of them are named (FlowSignoff.uncovered): the whole list has them */
  left?: number;
  /** Not among all of these, and not signed for */
  out?: FlowLeftOut[];
  /** Files git ignores that changed after somebody was shown them: they may be left out (flows.leaveOut) */
  mayLeave?: string[];
  /**
   * Not among all of these, and not signed for: only what another run or session wrote with its file tools, and nothing
   * else did, this run least of all. As it was when they were asked; a change of these asks nobody again
   */
  others?: FlowOthers[];
}

/** Started at once with others, one for each file or each line of a list: which of how many, from 1. `id` is the same for all of them */
export interface FlowBatch {
  id: string;
  nr: number;
  of: number;
}

/** The provider does not answer, and the run tries again by itself */
export interface FlowLater {
  /** When, in ms */
  until: number;
  /** What the provider said, or why it could not be reached */
  why: string;
}

/** The accounts that may sign something, and who said so */
export interface FlowMaySign {
  who: string[];
  by: 'organisation' | 'settings' | 'flow';
}

/** What a person is asked to sign: the run stands still, on disk, until they do */
export interface FlowSignoff extends FlowFiles {
  step: string;
  person: string;
  /** The question, from the step's text */
  text: string;
  /** Not for a signature: a check that still does not approve after its last round (loop), or a step, or some entries of its `each`, that could not be done (stuck) */
  why?: 'loop' | 'stuck';
  /** What is signed: the results the step gets, as Markdown, and all the files that changed */
  shows: { title: string; markdown: string }[];
  /** What the run went on without before this, a line each: "Let through without a result: Rules: C-050, by ada". It is part of what is signed. */
  through?: string[];
  /** Which changes to files the signature does not cover and why, in words; not there when it covers all of them */
  uncovered?: string;
  /** Another version of its plugin is installed than the run goes by, or its flow's file has changed since: in a sentence. Part of what is signed */
  flowNow?: string;
  /** The account the app runs in may not approve it: who has to, and why, in a sentence or two. It can still be sent back */
  mayNot?: string;
  /** That account gave an earlier signature of this run, as somebody else: in a sentence */
  twice?: string;
  /** What changed after it was shown before, in a few words: "a.csv changed" */
  since?: string;
  /** They were asked in the run this one goes on from, and said yes then: who, when, and which steps after it keep what they gave */
  before?: { by?: string; at: number; done?: string[] };
  /** Of all that is shown: a signature for anything else is refused, and changed files ask again */
  hash: string;
}

/** What a run keeps of a step from the run it goes on from: all of it, or so many of its entries */
export interface FlowKept {
  step: string;
  entries?: { kept: number; of: number };
}

/** A yes of a person to a step of theirs, in a run before */
export interface FlowSigned {
  step: string;
  by?: string;
  at: number;
}

/** What it comes to when a run goes on with its flow as the file is now: a new run, which keeps what is as it was */
export interface FlowGoOn {
  /** What the flow is called now */
  flow: string;
  /** The file is another than the run began with */
  changed: boolean;
  /** The run it goes on from, and when that began */
  run: string;
  startedAt: number;
  /** That one is not over: it ends when the new one starts */
  ends?: true;
  kept: FlowKept[];
  /** The ## steps that are done anew, those of which some entries are kept included */
  anew: string[];
  /** The first step that is not kept whole, and why; `entry`: which one of its entries, by its name */
  first?: { step: string; entry?: string; why: string };
  /** What that run went by and what this one goes by, where that is not the same: "contracts-kit 0.1.1" and "contracts-kit 0.1.2", or a file */
  other?: { was: string; now: string };
  /** Signed there. None of it is kept: they are asked again */
  signed: FlowSigned[];
  /** What the run was started with */
  answers: Record<string, string>;
  /** Of all of this: the start names it, and is refused when it would keep something else by then */
  hash: string;
}

/**
 * running (also while it waits for the provider: FlowRun.later); waiting: for a person; paused: a limit was reached (the run's own, or in a step the user's limit for each
 * request), or the app was closed in the middle of a step that acts outside: it goes on when the user says so; done; stuck: a loop ran out or a step could not go on; failed; stopped
 */
export type FlowRunState = 'running' | 'waiting' | 'paused' | 'done' | 'stuck' | 'failed' | 'stopped';

export interface FlowRun {
  id: string;
  /** The flow as it was when the run started: the run has a copy of the file */
  flow: FlowInfo;
  /** What it was started with, in a few words ("1042, urgent"): beside the flow's name it tells the run from the others. None: the flow asks for nothing */
  about?: string;
  state: FlowRunState;
  /** Why it is paused, stuck or failed, in a sentence */
  reason?: string;
  /** What a person let through, a line each, as in FlowSignoff */
  through?: string[];
  /** state running, and nothing is at work: it waits for the provider */
  later?: FlowLater;
  batch?: FlowBatch;
  /** A run of `silo run --flow` that waits for a person. Whoever answers it here makes it a run of the app; until then its steps name no sessions */
  command?: true;
  /** The session it was started from (a schedule's run has one of its own); none: from a script */
  sessionId?: string;
  cwd: string;
  /** The permission mode its steps work in: that of the session that started it, at that time. An agent's file can only narrow it. */
  mode?: PermissionMode;
  /** copy: the worktree it works in, and its branch */
  worktree?: { path: string; branch: string };
  startedAt: number;
  endedAt?: number;
  /** One per step of the flow, groups included, in the file's order (a group's own steps right after it) */
  steps: FlowStepRun[];
  /** How often each loop has turned; `max` is not there for a person's step */
  loops: { from: string; to: string; used: number; max?: number }[];
  /** `usd` is not there when the price of a model is unknown: then only tokens and time count */
  spent: { usd?: number; tokens: number; minutes: number };
  limits: FlowLimits;
  /** state waiting for a signature, or stuck: approve (go on as it is) or send back (try again, with a note) */
  signoff?: FlowSignoff;
  /** state paused at one of the run's own limits: which one. Without it, going on needs no higher limit. */
  reached?: keyof FlowLimits;
  /** With `reached`: that limit, as much higher as going on takes. The window's button and the printed command name the same. */
  raise?: FlowLimits;
  /** It goes on from this run, whose flow was changed since, and keeps this of it */
  after?: { run: string; startedAt: number; kept: FlowKept[] };
  /** The run that went on from it with the changed flow */
  next?: string;
}

/** A run in a list: without its flow's text */
export interface FlowRunSummary {
  id: string;
  name: string;
  /** As FlowRun.about */
  about?: string;
  /** The plugin its flow is from, with the version the run goes by: "contracts-kit 0.1.2" */
  plugin?: string;
  state: FlowRunState;
  sessionId?: string;
  cwd: string;
  startedAt: number;
  endedAt?: number;
  /** The step it is at */
  at?: string;
  /** As FlowRun.later */
  later?: FlowLater;
  /** So much of it was let through (FlowStepRun.through) */
  through?: number;
  batch?: FlowBatch;
  /** As FlowRun.command */
  command?: true;
}

/** What is different in a flow from the one they agreed to last, or from the file a change is written over */
export interface FlowChange {
  /** What decides, a line each: signatures first, then what a step may do, commands, limits; last, where words changed */
  decides: string[];
  /** The changed lines, the flow's file first and then the agents it names: "@@ line 4 @@", and lines with " ", "-" or "+" before them */
  lines: { file: string; diff: string }[];
}

/** A card about a flow that changed: what is different first, then all it runs, behind a click */
export interface FlowChangeCard extends FlowChange {
  /** Above it: what the flow is for, and what holds for this change */
  about: string[];
  /** Every step, limit and command, as a new flow's card has them */
  runs: string[];
  /** Under it: which file */
  after: string;
  /** They never agreed to the flow it was: `runs` stands open */
  open?: true;
}

/** What the flow file of a project or a plugin runs, for the user to agree to: before its first start, and after each change of it */
export interface FlowConsent {
  /** Sent back with the start when they agree; it stands for exactly what `runs` shows */
  hash: string;
  /** Steps, commands, agents, models, limits and what acts outside: a line each */
  runs: string[];
  /** They agreed to it as it was before: what is different since */
  changed?: FlowChange;
  /** They agreed to it as it was before, and that text is not there any more: all of it is to be read */
  unknown?: true;
}

export interface FlowsRpc {
  /** The flows a session can start: its project's, the user's, and plugins' (those with mistakes included) */
  'flows.list': (sessionId: string) => FlowInfo[];
  /** Runs a session started, and runs it works in as the session of a step, newest first; without an id, every run */
  'flows.runs': (sessionId?: string) => FlowRunSummary[];
  /** Runs other sessions of the same project started that stand still until the user does something, newest first */
  'flows.waiting': (sessionId: string) => FlowRunSummary[];
  /**
   * Where a run that starts now would stop. The limit in dollars is not among them when no price is known; `unheld` says
   * so, or which models do not count toward it. null: there is no such flow.
   */
  'flows.limits': (sessionId: string, name: string) => { limits: FlowLimits; unheld?: string } | null;
  'flows.run': (runId: string) => FlowRun | null;
  /**
   * Starts one: `answers` are for its `asks`. With `consent` it did not start: the file came with the project or a plugin, so the
   * user sees what it runs first, and the same call with that hash as `agreed` starts it.
   */
  'flows.start': (sessionId: string, name: string, answers: Record<string, string>, agreed?: string, keep?: { run: string; hash: string }) => { ok: true; runId: string } | { ok: false; error: string; consent?: FlowConsent };
  /** The same for several at once: a run for each of these answers (1 to 200). `missed`: not all of them could be written down, and why */
  'flows.startEach': (sessionId: string, name: string, each: Record<string, string>[], agreed?: string) => { ok: true; runs: string[]; batch?: string; missed?: string } | { ok: false; error: string; consent?: FlowConsent };
  /** What is at work stops, and goes on where it was with flows.resume */
  'flows.pause': (runId: string) => { ok: boolean; error?: string };
  /**
   * What it comes to when this run goes on with its flow as the file is now, with these answers in place of its own.
   * flows.start with its run and hash as `keep` does it. null: the run is at work, or the flow is not there or has mistakes.
   */
  'flows.goOn': (sessionId: string, runId: string, answers?: Record<string, string>) => FlowGoOn | null;
  /** What the run was started with, to start the flow once more; null: it is not there any more */
  'flows.answers': (runId: string) => Record<string, string> | null;
  /** Ends the run: it cannot go on */
  'flows.stop': (runId: string) => { ok: boolean; error?: string };
  /** Goes on after a pause, or at once where it waits for the provider; `limits` are the new limits for the ones named (not what is added), the others stay */
  'flows.resume': (runId: string, limits?: FlowLimits) => { ok: boolean; error?: string };
  /**
   * Signs, or sends back with a note. `hash` is the one that was shown: refused when something changed since. `entries`:
   * sent back to an `each` step, only these of its entries go back (from 0); without it, all.
   */
  'flows.sign': (runId: string, answer: { step: string; hash: string; approve: boolean; note?: string; entries?: number[] }) => { ok: boolean; error?: string };
  /**
   * These files, and no others, are left out of what is signed: only ones git ignores. `hash` as in flows.sign. Not ok also
   * when something else changed since they were shown it: then it is asked again, and `error` names it.
   */
  'flows.leaveOut': (runId: string, answer: { step: string; hash: string; files: string[] }) => { ok: boolean; error?: string };
  /** Every changed file of what waits for a signature now, in the same order; null: nothing waits, or the list could not be kept */
  'flows.changed': (runId: string) => FlowFileChange[] | null;
  /**
   * Writes the record of a run into a file the user picks: the flow file as it was, each step, signature, refused action
   * and act outside this computer. JSON holds the same as Markdown (the default). No `file`: they closed the dialog.
   */
  'flows.record': (runId: string, format?: 'markdown' | 'json') => { ok: boolean; file?: string; error?: string };
  /** Reveals the flow's file; without a name it makes a new flow in the project, and says which and where (from the project's folder) */
  'flows.open': (sessionId: string, name?: string) => { ok: boolean; error?: string; made?: { name: string; file: string } };
}

export interface FlowsEvents {
  /** A run changed (at most a few times a second) */
  'flows:run': FlowRun;
  /** A file of the flows folders changed, or a run came or went */
  'flows:changed': null;
}
