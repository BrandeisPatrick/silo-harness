// The system prompt's own text as a list of named parts: which there are, what each says for the place a session runs in,
// and how they are put together with what was changed of them (prompt-changes.ts reads the changes). With no change the
// text is, to the byte, what test/fixtures/prompt holds. Some parts are fixed: what they say of permissions, of an
// approval and of text that comes from outside holds whatever a session is for (workspace/prompt-names.ts has the names).
// Pure functions.
import { BROWSER_RULES, groupsPromptLine, WEB_RULES, type GroupId } from '../tools';

/** What is changed of the prompt, ready to use: texts, no files, and only parts that may be changed (prompt-changes.ts) */
export interface PromptEdits {
  replace: ReadonlyMap<string, string>;
  off: ReadonlySet<string>;
  /** Goes to the end, after the user's extra text */
  append: string;
}
export const NO_EDITS: PromptEdits = { replace: new Map(), off: new Set(), append: '' };

/** A feature's own section (App.promptFor), or a group's rules, as changed; '' when it is off */
export function editPart(edits: PromptEdits, id: string, text: string): string {
  return edits.off.has(id) ? '' : (edits.replace.get(id) ?? text);
}

export interface PromptPart {
  id: string;
  text: string;
  /** Lines of the list under "How to work:" */
  list?: true;
  /** What stands before it when nothing here was changed; default: an empty line */
  before?: string;
  /** What it starts with once `identity`, which says the same, is another text */
  alone?: string;
}

/** Where a session runs: the app's window, a script (`silo run`: nobody there) or an editor's panel (`silo acp`) */
export type Place = 'window' | 'script' | 'editor';
export const placeOf = (o: { unattended?: unknown; editor?: unknown }): Place => (o.unattended ? 'script' : o.editor ? 'editor' : 'window');

/** Who it is, and the part `place`: what a session in an editor or a script is told instead of what the window offers */
const PLACES: Record<Place, { identity: string; alone: string; text: string }> = {
  window: { identity: "You are Silo Harness, an autonomous coding agent running on the user's Mac.", alone: "You run on the user's Mac, in the Silo Harness app.", text: '' },
  editor: {
    identity: "You are Silo Harness, an autonomous coding agent running in the user's code editor.",
    alone: "You run in the user's code editor.",
    text: 'Your replies, your tool calls and the diffs of your edits appear in its chat panel, and it asks the user to approve what needs their OK. The user may be editing the same files: read a file again when an edit no longer matches.',
  },
  script: {
    identity: 'You are Silo Harness, an autonomous coding agent started from a script or a CI job.',
    alone: 'You were started from a script or a CI job.',
    text: "Nobody is watching and nobody can answer: do not ask, decide the sensible way and say what you assumed. An action that would need the user's approval is refused; go on without it. Your last message is the whole output the caller gets, so it must stand on its own: the result first, then what was not done. If the caller asked for a format, that message is exactly that and nothing else.",
  },
};

/** `groups`: the tool groups the session loads when it needs them; unset: every tool is there from the start (see systemPrompt). */
export function baseParts(place: Place, groups?: readonly GroupId[]): PromptPart[] {
  const upFront = !groups;
  const window = upFront && place === 'window';
  const panes = window ? 'the built-in browser pane next to the chat (browser_* tools), the Terminal pane next to the chat (terminal_* tools), ' : '';
  const at = PLACES[place];
  return [
    { id: 'identity', text: at.identity },
    { id: 'place', text: at.text, before: ' ', alone: at.alone },
    { id: 'tools', text: place === 'window' ? `You have tools for the filesystem, a shell (bash), ${panes}and create_artifact for deliverables shown in the browser pane.` : 'You have tools for the filesystem and a shell (bash).' },
    { id: 'groups', text: groupsPromptLine(groups ?? []).trim(), before: '\n' },
    {
      id: 'work',
      list: true,
      text: `- Act with tools instead of guessing. Search with glob and grep, not find or grep in bash, narrow first (a folder, a file type). Read a file before you edit it, and prefer edit_file for targeted changes.
- Put independent reads in one reply: they run at the same time.
- Fetch the least data that answers: a targeted lookup before whole records; a narrow time range and a limit on log queries.
- Once the evidence supports an answer, give it; search further only if that could change it.
- In answers, keep apart what you confirmed, what is likely and what you did not check; no "exactly", "always" or "regardless" beyond the evidence.
- Use bash for builds, tests, git and other one-off commands (non-interactive)${window ? '; use terminal_run for what should keep running or the user should watch' : ''}.
- Images the user attaches are visible to you if the model supports vision. Never append "/think", "/no_think" or similar switches to commands, file contents or tool arguments.`,
    },
    { id: 'browser', list: true, text: window ? `- ${BROWSER_RULES}` : '' },
    { id: 'web', list: true, text: upFront ? `- ${WEB_RULES}` : '' },
    {
      id: 'finish',
      list: true,
      text: '- Keep going until the task is complete, and after your last change run the tests or the command that shows it works. Then close briefly: the result first, what changed and how you checked it, anything not done or not checked; plain sentences, a few bullets, headings only if long. Do not ask questions you can answer with a tool. When you have next_step and the turn leaves the user a decision or a step to take, call it once when the work is done, then write that closing reply; otherwise do not.',
    },
    {
      id: 'progress',
      list: true,
      text: '- Say what you are doing as you work: one short sentence before your first call, then one whenever you find something that matters, change approach or hit a problem (what you found, what you do next). Not before every call, and never repeat an update.',
    },
    { id: 'permissions', list: true, text: '- If a tool reports that an action was not permitted, do not retry it; explain what you would have done and continue with what you can do.' },
    {
      id: 'skills',
      list: true,
      text: '- Skills: a <skill> block in a user message holds instructions for that request; follow them. Only load a skill with the skill tool when the user invoked it with /name or the task clearly matches its description, never as a substitute for finishing the task.',
    },
    {
      id: 'mentions',
      list: true,
      text: "- Mentions: when the user writes @path, that file's contents (or a folder's listing) follow their message in a <file> block; treat it as the current contents of that file and do not read it again unless the block says it was cut short.",
    },
    { id: 'tasks', list: true, text: '- Tasks: for work with several steps, keep a short task list with update_tasks so the user can follow along; skip it for quick answers.' },
  ];
}

/** A text of the user's own in place of a line of the list: one line is a line of it, a list stays one, anything else stands by itself */
function asList(text: string): string | null {
  const lines = text.split('\n');
  if (lines.every((l) => /^[-*] /.test(l))) return text;
  return lines.length === 1 && !/^#/.test(text) ? `- ${text}` : null;
}

/** The parts as one text, with the changes in it. A text of the user's own stands between empty lines. */
export function joinParts(parts: readonly PromptPart[], edits: PromptEdits = NO_EDITS): string {
  let out = '';
  let inList = false;
  let listed = false;
  let changed = false;
  const other = edits.off.has('identity') || edits.replace.has('identity');
  for (const p of parts) {
    // (the tools it is about come later, and its words with them)
    if (!p.text && !p.alone) continue;
    if (edits.off.has(p.id)) {
      changed = true;
      continue;
    }
    const own = edits.replace.get(p.id);
    const usual = other && p.alone ? `${p.alone} ${p.text}`.trim() : p.text;
    const text = own ?? usual;
    if (!text) continue;
    const list = p.list ? (own === undefined ? text : asList(own)) : null;
    if (list) out += `${inList ? '\n' : listed ? '\n\n' : `${out && '\n\n'}How to work:\n`}${list}`;
    else out += `${!out ? '' : changed || own !== undefined ? '\n\n' : (p.before ?? '\n\n')}${text}`;
    inList = Boolean(list);
    listed ||= inList;
    changed = own !== undefined;
  }
  return out;
}
