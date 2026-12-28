// The agent's tools as Settings → Tools lists them. Types only.
import type { PartSource } from './parts';

export interface ToolInfo {
  /** What the model calls it: "read_file", "mcp__github__create_issue" */
  name: string;
  /** The first sentence of what the model is told of it */
  what: string;
  /** The heading it stands under: "Files", "Browser", or an MCP server's name */
  group: string;
  from: PartSource;
  /** The agent does not have it: you, the project's settings.json, a plugin, a deny rule (one of a plugin's with its name) or your organisation (its list or its rule) took it away */
  off?: { by: 'you' | 'project' | 'plugin' | 'rule' | 'managed'; rule?: string; file?: string; plugin?: string };
  /** How a call goes: 'free' runs by itself, 'mode' by the permission mode; else the rule that counts for every call */
  goes: 'free' | 'mode' | 'allow' | 'ask';
  rule?: string;
  /** Rules that name it for some calls only (a command, a folder, a site) */
  rules?: number;
}

export interface ToolsListRpc {
  /** The tools of the folder on screen */
  'tools.list': () => ToolInfo[];
  /** Those of these names and patterns that no tool goes by */
  'tools.unknown': (names: string[]) => string[];
  /** Turns tools off or on for every session: tools.off in your own settings.json. Answers the new list. */
  'tools.setOff': (names: string[], off: boolean) => ToolInfo[];
}
