// The names of the system prompt's parts (agent/prompt-parts.ts has their text), and which of them a setting, a file or a
// custom agent may change.

interface PartInfo {
  /** What it says, for `silo doctor`, /prompt and a mistake's line */
  what: string;
  /** Only an organisation's managed settings may change it */
  fixed?: true;
}

/** Every part, in the order it stands in. The last ones are the features' own (App.prompt.add, by their ids). */
export const PROMPT_PARTS: Readonly<Record<string, PartInfo>> = {
  identity: { what: 'who the agent is' },
  place: { what: 'where it runs, and what an approval means there', fixed: true },
  tools: { what: 'the tools it starts with' },
  groups: { what: 'the tools it can load' },
  work: { what: 'how it searches, reads, runs commands and reports what it found' },
  browser: { what: 'the rules for the browser', fixed: true },
  web: { what: 'the rules for text from the web', fixed: true },
  finish: { what: 'when it is done, and how it closes' },
  progress: { what: 'what it says while it works' },
  permissions: { what: 'what to do when an action is not permitted', fixed: true },
  skills: { what: 'what a skill is' },
  mentions: { what: 'what a file named with @ is' },
  tasks: { what: 'the task list' },
  images: { what: 'showing an image' },
  agents: { what: 'the custom agents it can start' },
  schedules: { what: 'scheduled tasks' },
  sessions: { what: 'sub-sessions' },
  flows: { what: 'flows' },
  mods: { what: 'mods' },
  answer: { what: 'how an answer with a schema is given', fixed: true },
};

/** One part takes at most this many characters */
export const MAX_PART = 64_000;

/** Why the part may not be changed, or null. `managed`: an organisation's settings ask, which may change the fixed ones too. */
export function partProblem(id: string, managed = false): string | null {
  if (!Object.hasOwn(PROMPT_PARTS, id)) return `there is no part "${id}" (there are ${Object.keys(PROMPT_PARTS).filter((p) => managed || !PROMPT_PARTS[p].fixed).join(', ')})`;
  return PROMPT_PARTS[id].fixed && !managed ? `the part "${id}" (${PROMPT_PARTS[id].what}) stays as it is` : null;
}

/** Whether a part's text names a file: one line that starts with /, ~/, ./ or ../ */
export const namesFile = (value: string): boolean => /^(~|\.{1,2})?\/[^\n]*$/.test(value.trim());
