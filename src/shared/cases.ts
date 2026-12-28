// Cases: what an agent or a flow must get right, on the examples of the people it works for (docs/cases.md). A case is one
// Markdown file: what is asked, and between the --- lines what a good answer has. `silo cases` runs each in a copy of the
// project, as often as it says, and holds what comes out against it. Types only.

import type { PermissionMode } from './permissions';

export type CaseValue = string | number | boolean | null | CaseValue[];

/** A mistake in a case's file; the case does not run until it is put right */
export interface CaseProblem {
  line: number;
  text: string;
}

/** A case file, as read */
export interface CaseInfo {
  /** The file's name without .md */
  name: string;
  /** The file's path */
  file: string;
  source: 'project' | 'user' | 'plugin';
  /** What is asked: the text under the settings */
  text: string;
  /** The flow or the custom agent that has to do it; neither: a plain run */
  flow?: string;
  agent?: string;
  /** Files it comes with: beside the case's file, or in the project */
  files: string[];
  /** What the flow asks before it starts, by name */
  answers: Record<string, string>;
  /** Of a flow: what a person has to sign is approved, in the copy, and it goes on. Else the case ends there */
  sign?: 'approve';
  tries: number;
  critical: boolean;
  /** What a tool gives instead of being called: a file beside the case, by the tool's name */
  standins: Record<string, string>;
  /** A plain run's answer has the shape of this JSON schema, a file beside the case */
  schema?: string;
  /** Fields the answer must have. For a flow: what a step gave, by the step's name */
  expect?: Record<string, CaseValue>;
  contains: string[];
  notContains: string[];
  /** Tools or permission rules that must not have been used */
  never: string[];
  /** A script beside the case, with what follows it; it must exit with 0 */
  command?: string;
  maxUsd?: number;
  maxSeconds?: number;
  /** What a model says yes or no to */
  judge?: string;
  /** Where the example is from, for people */
  from?: string;
  problems: CaseProblem[];
}

/** Whether one thing the case asks for holds. null: nobody can tell (the model that judges said so) */
export interface CaseCheck {
  /** As the file has it: "contains: policy limit" */
  what: string;
  ok: boolean | null;
  /** Why not, in one sentence; the reason the judge gave, also for a yes */
  why?: string;
  /** A model judged it */
  judged?: true;
}

/** passed; failed: something it asks for does not hold; not run: it could not start, so it says nothing about the agent */
export type CaseTryState = 'passed' | 'failed' | 'not run';

export interface CaseTry {
  state: CaseTryState;
  /** Why it did not pass, in one sentence */
  why?: string;
  checks: CaseCheck[];
  /** The flow waits for a signature: at which step, and which were not tried, in one sentence */
  ended?: string;
  /** The answer, cut at some length */
  answer: string;
  seconds: number;
  /** Only when every call's price is known */
  usd?: number;
  /** What the model that judged cost, apart from the run */
  judgeUsd?: number;
  tokens?: number;
  /** Calls that were not made because they would act outside, and those that a stand-in answered */
  off?: { tool: string; what: string }[];
  stoodIn?: string[];
  /** The user's hooks that did not run, since they would have called or sent to somebody: "Stop (calls hooks.example.com)" */
  leftOut?: string[];
  /** What the run said besides (a server that is not there) */
  notes?: string[];
  /** Where its conversation is, below the folder of the results, and the session to open; gone with old results */
  kept?: string;
  session?: string;
}

/** One case with one model */
export interface CaseOutcome {
  case: string;
  file: string;
  critical: boolean;
  /** What was run: the flow's or the agent's name */
  runs?: string;
  /** Of the file as it was: a change of the case is not a change of the agent */
  hash: string;
  tries: CaseTry[];
}

/** One model, or how things stand without --model */
export interface CaseColumn {
  /** As the table heads it */
  name: string;
  provider?: string;
  model?: string;
  outcomes: CaseOutcome[];
}

/** How a case stands after all of its tries: passed every try, some of them, none; or one could not run and none failed */
export type CaseState = 'passed' | 'some' | 'failed' | 'not run';

/** What is otherwise than in an earlier result */
export interface CaseChange {
  case: string;
  /** Which model, when there is more than one */
  column?: string;
  /** Not there: the case is new */
  was?: CaseState;
  now: CaseState;
  /** The case itself changed since: another question may have another answer */
  edited?: true;
}

/** What `silo cases --json` prints and what is kept: a field may be added, not changed */
export interface CasesResult {
  version: 1;
  /** Its name among the kept ones; when it began */
  id: string;
  at: number;
  project: string;
  /** Silo's version */
  silo: string;
  mode: PermissionMode;
  seconds: number;
  columns: CaseColumn[];
  /** Files with mistakes, which did not run */
  broken: { case: string; file: string; problems: CaseProblem[] }[];
  /** It was stopped before all were run */
  stopped?: true;
  /** Held against an earlier result (--against) */
  against?: { id: string; at: number; changes: CaseChange[] };
}

// ---------- The window ----------

/** A case in a list, with how it did when it ran last */
export interface CaseListed {
  name: string;
  file: string;
  source: CaseInfo['source'];
  tries: number;
  /** What it runs: "flow claim-triage" */
  runs?: string;
  critical: boolean;
  /** It does not run until they are put right */
  problems: CaseProblem[];
  /** `edited`: the case was changed since. `off`: so many calls of its tries were not made, since they act outside */
  last?: { at: number; id: string; state: CaseState; passed: number; tries: number; why?: string; edited?: true; off?: number };
  /** It is one of those that run now: so many of its tries are done */
  now?: { done: number; of: number };
}

/** The cases of the folder on screen */
export interface CasesView {
  cwd: string;
  cases: CaseListed[];
  /** Cases of this project run now */
  running: boolean;
  /** Why none can run here */
  why?: string;
  /** What stopped the last run before its first try */
  problem?: string;
}

/** What is behind a case's row: its file, and its tries the last time it ran */
export interface CaseDetail {
  text: string;
  tries: {
    /** Of which model, when there was more than one */
    column?: string;
    state: CaseTryState;
    why?: string;
    /** It ended at a signature (CaseTry.ended) */
    ended?: string;
    seconds: number;
    usd?: number;
    /** What was switched off, a line each */
    off: string[];
    /** The hooks that did not run */
    leftOut: string[];
    /** Its conversation is kept still: cases.openTry */
    opens: boolean;
  }[];
}

/** What cases of the project or a plugin run by themselves, for the user to agree to before it runs the first time and after each change */
export interface CaseConsent {
  /** Sent back with the start when they agree; it stands for exactly what `shows` says */
  hash: string;
  shows: { case: string; what: string; text: string }[];
}

/** What "Save as a case" knows from the session */
export interface CaseDraft {
  name: string;
  /** Its first message */
  asked: string;
  /** The files of the project it was given */
  files: string[];
  agent?: string;
  /** It started a flow, or does a step of one */
  flow?: { name: string; answers: Record<string, string> };
  /** So many pictures came with the message, which a case cannot have */
  pictures: number;
  /** The project's folder by its name; none: it is on another machine */
  project?: string;
}

export interface CaseSave {
  name: string;
  asked: string;
  files: string[];
  /** The answer it should have been, in the user's words */
  should: string;
  /** The flow is what is tried, not the message */
  flow: boolean;
  where: 'project' | 'user';
}

export interface CasesRpc {
  'cases.list': () => CasesView;
  'cases.look': (name: string) => CaseDetail | null;
  /**
   * Runs these, all without a name. With `consent` nothing started: the user sees what the project's cases run by
   * themselves, and the same call with that hash as `agreed` starts them.
   */
  'cases.run': (names: string[], agreed?: string) => { ok: true } | { ok: false; error?: string; consent?: CaseConsent };
  'cases.stop': () => void;
  /** Brings the conversation of a try (its place in CaseDetail.tries) among the sessions, and says which it is */
  'cases.openTry': (name: string, nth: number) => { ok: true; sessionId: string } | { ok: false; error: string };
  'cases.openFile': (name: string) => { ok: boolean; error?: string };
  'cases.draft': (sessionId: string) => CaseDraft;
  /** Writes the file; the case has `name` from then on. `elsewhere`: it is one of another project than that on screen */
  'cases.save': (sessionId: string, c: CaseSave) => { ok: true; name: string; elsewhere?: true } | { ok: false; error: string };
}

export interface CasesEvents {
  /** A try ended, a run began or is over, or a file changed: ask again */
  'cases:changed': null;
}
