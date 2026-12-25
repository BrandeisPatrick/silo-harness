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
