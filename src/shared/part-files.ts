// The file of a skill or a flow as Settings reads, writes and imports it: its whole text. (An agent has a form of its
// own, agents.ts.) Types only.

import type { AgentOpened } from './agents';
import type { FlowInfo, FlowProblem } from './flows';

/**
 * Where a save goes: over the file of the one named `edit`, or into a new one, for you or the project. A skill's other
 * files come along: those of the one it is a copy of (`like`), or of what Import… read (`brought`: its Brought.id).
 */
export type PartTarget = { edit: string; was: string } | { scope: 'user' | 'project'; like?: string; brought?: string };

/** What Import… read. Nothing is saved yet: the form shows it first */
export interface Brought {
  raw: string;
  /** What comes along with a skill, by its path in the folder */
  files: string[];
  /** What the main process knows that folder by, while the app runs: the window is never told which one it is */
  id?: string;
}

export interface PartFilesRpc {
  /** The text of a skill's file, as it is on disk. `folder`: the project meant, when it may be another than the one on screen */
  'skills.open': (name: string, folder?: string) => string;
  /** Throws, in words for the user, when it cannot be saved. The name it has now. `folder`: the project the form was opened in */
  'skills.save': (raw: string, to: PartTarget, folder?: string) => string;
  /** A file or a skill's folder the user picks; null: they changed their mind */
  'skills.import': () => Brought | null;
  /** Every flow of the folder, those that are off included ('flows.list' has the ones that can start) */
  'flows.all': (sessionId: string) => FlowInfo[];
  'flows.text': (name: string, folder?: string) => string;
  'flows.save': (raw: string, to: PartTarget, folder?: string) => string;
  /** What a text that is not saved says: who does each step, and its mistakes. `file`: the file it is of */
  'flows.look': (raw: string, folder?: string, file?: string) => { who: string; problems: FlowProblem[] };
  /** What decides and is different between two texts of a flow, a line each: signatures, what a step may do, commands, limits. None: only words are */
  'flows.difference': (was: string, now: string) => string[];
  'flows.import': () => Brought | null;
  'agents.import': () => AgentOpened | null;
}
