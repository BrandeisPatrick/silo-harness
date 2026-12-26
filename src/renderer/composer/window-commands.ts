// The slash commands of the window itself, each once: the "/" menu, /help, what Enter runs (command-runs.ts) and
// docs/coming-from.md all go by this list. Most are what people type from habit who know another coding agent, and do
// here what they do there: each runs an action, a page of Settings or a form that is there under its own name. A mod's
// command and a skill of the same name win.

import type { SkillInfo } from '../../shared/types';

export interface WindowCommand {
  name: string;
  /** What can be written after it, as the menu shows it. Without it the command stands alone. */
  words?: string;
  /** What it does, in a few words */
  does: string;
  /** The command palette has the same as an action or a page: it does not list the command too */
  twin?: true;
}

export const WINDOW_COMMANDS = [
  { name: 'agents', does: 'Your agents, in Settings', twin: true },
  { name: 'clear', does: 'Start a new session; this one stays in the list', twin: true },
  { name: 'commit', words: '[message]', does: 'Commit what changed' },
  { name: 'compact', words: '[focus]', does: 'Summarise the conversation' },
  { name: 'config', does: 'Settings', twin: true },
  { name: 'context', does: 'What fills the context' },
  { name: 'diff', does: 'What changed in the files', twin: true },
  { name: 'help', does: 'Every command, and where the keys are' },
  { name: 'hooks', does: 'Your hooks, in Settings', twin: true },
  { name: 'mcp', does: 'Show MCP servers' },
  { name: 'memory', does: 'The instructions every session starts with, in Settings', twin: true },
  { name: 'model', words: '[name]', does: 'Choose the model of this session', twin: true },
  { name: 'new', does: 'Start a new session', twin: true },
  { name: 'permissions', does: 'What runs, asks or is refused, in Settings', twin: true },
  { name: 'plan', words: '[task]', does: 'Plan mode: it only reads until you agree to a plan' },
  { name: 'plugins', does: 'Add and manage plugins', twin: true },
  { name: 'resume', words: '[words]', does: 'Find a session and go on with it', twin: true },
  { name: 'rewind', does: 'Go back to a message you sent', twin: true },
  { name: 'skills', does: 'List skills' },
  { name: 'status', does: 'The model, mode, folder and context of this session' },
  { name: 'usage', does: 'Tokens and cost by day, in Settings', twin: true },
] as const satisfies readonly WindowCommand[];

export type WindowCommandName = (typeof WINDOW_COMMANDS)[number]['name'];

/** A skill or a command that a message can begin with */
export interface SlashItem extends SkillInfo {
  /** What it is, for one that is no skill */
  tag?: string;
  /** The command palette has it under another name */
  twin?: boolean;
}

/** The window's command a message is, with the words after it; null for any other message */
export function windowCommand(text: string): { command: WindowCommand & { name: WindowCommandName }; words: string } | null {
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text);
  const command = m && WINDOW_COMMANDS.find((c) => c.name === m[1].toLowerCase());
  return command ? { command, words: (m[2] ?? '').trim() } : null;
}

/** Every command as the menu lists them: a mod's first, then the app's and the window's by name */
export function orderedCommands(registered: SlashItem[], skills: Pick<SkillInfo, 'name' | 'off' | 'userInvocable'>[]): SlashItem[] {
  const byName = (a: SlashItem, b: SlashItem): number => a.name.localeCompare(b.name);
  const taken = new Set([...registered.map((c) => c.name), ...skills.filter((sk) => !sk.off && sk.userInvocable !== false).map((sk) => sk.name.toLowerCase())]);
  const own = (WINDOW_COMMANDS as readonly WindowCommand[]).filter((c) => !taken.has(c.name)).map((c): SlashItem => ({ name: c.name, description: c.does, argumentHint: c.words, path: '', source: 'bundled', tag: 'command', twin: c.twin }));
  return [...registered.filter((c) => c.tag === 'mod').sort(byName), ...[...registered.filter((c) => c.tag !== 'mod'), ...own].sort(byName)];
}

/** What /help shows (Markdown) */
export function helpText(commands: SlashItem[]): string {
  const list = commands.map((c) => `- \`/${c.name}\`${c.argumentHint ? ` ${c.argumentHint}` : ''} · ${c.description}`);
  return `**Commands**\n\n${list.join('\n')}\n\nSkills are commands too: a \`/\` in the chat bar lists them first. **⌘K** finds sessions, actions and settings by name, **⌘/** shows the keys.`;
}
