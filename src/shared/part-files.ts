// The file of a skill or a flow as Settings reads, writes and imports it: its whole text. (An agent has a form of its
// own, agents.ts.) Types only.

import type { AgentOpened } from './agents';
import type { FlowInfo } from './flows';

/**
 * Where a save goes: over the file of the one named `edit`, or into a new one, for you or the project. A skill's other
 * files come along: those of the one it is a copy of (`like`), or of what Import… read last (`brought`).
 */
export type PartTarget = { edit: string; was: string } | { scope: 'user' | 'project'; like?: string; brought?: boolean };

/** What Import… read. Nothing is saved yet: the form shows it first */
export interface Brought {
  raw: string;
  /** What comes along with a skill, by its path in the folder */
  files: string[];
}

export interface PartFilesRpc {
  /** The text of a skill's file, as it is on disk */
  'skills.open': (name: string, sessionId?: string) => string;
  /** Throws, in words for the user, when it cannot be saved. The name it has now. `sessionId`: whose project is meant */
  'skills.save': (raw: string, to: PartTarget, sessionId?: string) => string;
  /** A file or a skill's folder the user picks; null: they changed their mind */
  'skills.import': () => Brought | null;
  /** Every flow of the folder, those that are off included ('flows.list' has the ones that can start) */
  'flows.all': (sessionId: string) => FlowInfo[];
  'flows.text': (sessionId: string, name: string) => string;
  'flows.save': (sessionId: string, raw: string, to: PartTarget) => string;
  'flows.import': () => Brought | null;
  'agents.import': () => AgentOpened | null;
}
