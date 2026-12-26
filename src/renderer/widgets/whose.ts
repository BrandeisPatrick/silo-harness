// The groups of every list of what a person can add (Settings → Agents, Skills, Flows, Mods, MCP servers, Plugins), in
// their order: what is nearest to the work first.

export type Whose = 'project' | 'user' | 'plugin' | 'builtin';

export const WHOSE: readonly { whose: Whose; title: string }[] = [
  { whose: 'project', title: 'This project' },
  { whose: 'user', title: 'Yours' },
  { whose: 'plugin', title: 'Plugins' },
  { whose: 'builtin', title: 'Built in' },
];

/** The group of a thing by where main says it is from */
export const whoseOf = (source: Whose | 'bundled'): Whose => (source === 'bundled' ? 'builtin' : source);
