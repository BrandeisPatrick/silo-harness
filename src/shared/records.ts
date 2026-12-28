// The records Silo keeps beside the conversations (docs/records.md): the audit log, the usage totals and how long things
// are kept. Types only.

/** From where a person answered (the command line: a flow's signature only). `case`: nobody did, a case of `silo cases` says how it is signed */
export type AnsweredFrom = 'window' | 'phone' | 'editor' | 'command line' | 'case';

/**
 * What let a tool call run or kept it from running. `mode`: the permission mode, when nothing else had a say (a read in
 * the project, an edit in Accept edits). `earlier answer`: what a person allowed for the session, or a blocked action they
 * let through. `nobody`: it would have asked and nobody was there. `stop`: a stop came first.
 */
export type DecidedBy = 'mode' | 'sandbox' | 'rule' | 'organisation' | 'earlier answer' | 'hook' | 'check' | 'person' | 'flow' | 'settings' | 'nobody' | 'stop';

/** One tool call's decision, on its tool_end event; none: it never came to one (bad arguments, an unknown tool) */
export interface ToolDecision {
  ok: boolean;
  by: DecidedBy;
  /** The rule's text; several, for a line of commands that needed several. An organisation's: its key in the managed file, and the entry */
  rule?: string;
  /** The hook, as Settings → Hooks lists it */
  hook?: string;
  /** Where the person answered, and for how long the answer holds */
  from?: AnsweredFrom;
  scope?: 'once' | 'session' | 'project' | 'skill';
}

/** Which part of Silo wrote a line */
export type AuditSource = 'app' | 'silo run' | 'silo cases' | 'silo acp' | 'silo';

export type AuditEvent =
  | 'run.start'
  | 'run.end'
  | 'tool'
  | 'mode'
  | 'setting'
  | 'rule'
  | 'trust'
  | 'key'
  | 'mcp'
  | 'plugin'
  | 'remote'
  | 'flow.sign'
  | 'session.delete'
  /** A space was removed: a line of the log outside every space, with the receipt's SHA-256 as `value` */
  | 'space'
  | 'retention'
  /** Lines that could not be written and were given up: `count` says how many */
  | 'lost';

/** What a line says, beside when and by whom (AuditLine). Never a prompt, an answer or a file's contents. */
export interface AuditNote {
  event: AuditEvent;
  session?: string;
  /** The session that started this one */
  parent?: string;
  run?: string;
  folder?: string;
  /** run.start: who sent the message (user, queue, schedule, remote, session, flow …) */
  origin?: string;
  mode?: string;
  model?: string;
  /** The model provider's host */
  provider?: string;
  tool?: string;
  /** What it is about, short: a path, a host, a command, a setting's name. Secrets are hidden */
  target?: string;
  decision?: 'allowed' | 'refused' | 'not run';
  by?: DecidedBy;
  rule?: string;
  hook?: string;
  from?: AnsweredFrom;
  scope?: ToolDecision['scope'];
  ok?: boolean;
  /** run.end: why it ended */
  reason?: string;
  ms?: number;
  /** A change: what became of the target, and what it was before and is now when that is a word or a number */
  change?: string;
  was?: string;
  value?: string;
  /** Whatever a line counts */
  count?: Record<string, number>;
  /** A flow's signature, step or run that goes: the plugin the flow is from, with the version the run goes by ("contracts-kit 0.1.2") */
  plugin?: string;
  /** retention: the hash of the last line that went, which the first one left carries as its `prev` */
  cut?: string;
}

/** One line of <userData>/audit/<YYYY-MM-DD>.jsonl (days in UTC) */
export interface AuditLine extends AuditNote {
  /** ISO, UTC */
  time: string;
  /** The account on this Mac */
  user: string;
  /** Silo's version */
  app: string;
  source: AuditSource;
  /** The SHA-256 of the line before, as it is in the file; '' for the first line there ever was. That of one that is gone is the `cut` of a later line */
  prev: string;
}

// ---------- Usage ----------

/** Some model calls together: the calls of one day, project, model and purpose, or a sum of such */
export interface UsageSum {
  calls: number;
  /** Those of them whose price was not known: their dollars are missing from `usd` */
  unpriced: number;
  /** Tokens: of the prompt what the cache neither gave nor kept, what it gave and what it kept; and of the answers */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  usd: number;
}

/** What a sum is of. `code`: the project's costCode, when it has one */
export interface UsageKeys {
  /** 2026-12-25, where the computer is */
  day: string;
  /** The project's folder */
  project: string;
  code: string;
  /** As the provider names it */
  model: string;
  /** What the calls were for (CallPurpose) */
  purpose: string;
}

export type UsageRow = UsageSum & UsageKeys;
export type UsageGroup = UsageSum & Partial<UsageKeys>;

export interface UsageTotals {
  /** The first day counted, today included */
  since: string;
  all: UsageSum;
  byProject: UsageGroup[];
  byModel: UsageGroup[];
  /** Files of those days that cannot be read, by name: their calls are in none of the sums */
  unread?: string[];
  /** The space they are of, which `silo usage` has to be told; none outside every space */
  space?: string;
}

export interface RecordsRpc {
  /** What the last `days` days took, over all sessions, deleted ones too */
  'usage.totals': (days: number) => UsageTotals;
  /** The same days as `silo usage --csv` writes them, into a file the user picks: its path, or null when they closed the dialog */
  'usage.export': (days: number) => string | null;
}
