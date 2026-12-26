// Custom agents as Settings → Agents reads, writes and tries them (docs/agents.md). AgentInfo, one in the list, is in
// workspace.ts. Types only.

import type { PermissionMode } from './permissions';
import type { AgentInfo } from './workspace';

/** What the form knows of an agent's file */
export interface AgentDraft {
  name: string;
  /** When to use it: all the model is told of it before it starts one */
  description: string;
  instructions: string;
  /** As a file writes them: "Read, Grep, mcp__github"; '' for every tool */
  tools: string;
  /** "haiku", an id, "<provider>:<model>"; '' for that of the session that starts it */
  model: string;
  /** '' for that of the session that starts it */
  mode: PermissionMode | '';
  /** Works in a git worktree of its own */
  worktree: boolean;
}

export interface AgentOpened extends AgentDraft {
  /** The keys of its header that the form does not know: a save and a copy keep them */
  also: string[];
  /** The file as it was read, by which a save sees that somebody else changed it */
  raw: string;
}

/** Where a save goes: the file of the agent `edit`, or a new one, which starts as a copy of `like`, or from the text `raw` that Import… read */
export type AgentTarget = { edit: string; was: string } | { scope: 'user' | 'project'; like?: string; raw?: string };

export interface AgentsRpc {
  /** The custom agents of the folder on screen, those that are off included */
  'agents.list': () => AgentInfo[];
  'agents.open': (name: string) => AgentOpened;
  /**
   * Throws, in words for the user, when it cannot be saved. The name it has now, and the list of the folder on screen.
   * `folder`: the project the form was opened in, where it is written, whichever is on screen by now.
   */
  'agents.save': (draft: AgentDraft, to: AgentTarget, folder?: string) => { name: string; agents: AgentInfo[] };
  /** By name, for each whose model is not to be had: "sonnet not found, uses mock-model". Asks the provider for its models. */
  'agents.missingModels': () => Record<string, string>;
  /** A new session that runs as the agent, in the folder on screen or in `folder`: its id, for the window to open */
  'agents.try': (name: string, folder?: string) => string;
}
