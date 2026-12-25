// The records Silo keeps beside the conversations (docs/records.md): the audit log, the usage totals and how long things
// are kept. Types only.

/** From where a person answered */
export type AnsweredFrom = 'window' | 'phone' | 'editor';

/**
 * What let a tool call run or kept it from running. `mode`: the permission mode, when nothing else had a say (a read in
 * the project, an edit in Accept edits). `earlier answer`: what a person allowed for the session, or a blocked action they
 * let through. `nobody`: it would have asked and nobody was there. `stop`: a stop came first.
 */
export type DecidedBy = 'mode' | 'sandbox' | 'rule' | 'earlier answer' | 'hook' | 'check' | 'person' | 'flow' | 'settings' | 'nobody' | 'stop';

/** One tool call's decision, on its tool_end event; none: it never came to one (bad arguments, an unknown tool) */
export interface ToolDecision {
  ok: boolean;
  by: DecidedBy;
  /** The rule's text; several, for a line of commands that needed several */
  rule?: string;
  /** The hook, as Settings → Hooks lists it */
  hook?: string;
  /** Where the person answered, and for how long the answer holds */
  from?: AnsweredFrom;
  scope?: 'once' | 'session' | 'project' | 'skill';
}

/** Which part of Silo wrote a line */
export type AuditSource = 'app' | 'silo run' | 'silo acp' | 'silo';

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
  /** The SHA-256 of the line before, as it is in the file; '' for the first line there ever was */
  prev: string;
}
