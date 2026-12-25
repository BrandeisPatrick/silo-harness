import type { PermissionMode } from '../../shared/types';
import type { Tool } from '../tools';
import { LOAD_TOOLS } from '../tools';
import { readFile, writeFile, editFile, listDirectory, glob, grep } from '../tools';
import { bash, bashThere, sandboxBash, sitesBash } from '../tools';
import { browserTools } from '../browser';
import { READ_ONLY_BROWSER_TOOLS } from '../browser';
import { skillTool } from '../workspace';
import { submitPlan } from '../tools';
import { terminalTools } from '../tools';
import { createArtifact } from '../outputs';
import { updateTasks } from '../tools';
import { askUser } from '../tools';
import { nextStep } from '../tools';
import { documentTools } from '../tools';
import { webTools } from '../web';

/** Plan mode's browser: the tools that read the page or the pane (browser_tabs new is a navigation, with its site card). */
const planBrowserTools = browserTools.filter((t) => READ_ONLY_BROWSER_TOOLS.has(t.name));

/**
 * The tools offered to the model. Plan mode swaps the file-changing tools for submit_plan and keeps only the browser
 * tools that read; ask_user and next_step are in every mode (next_step for top-level sessions only: Agent.toolPool). `sandbox`: the shell sandbox is on, and bash says so (and takes outside); 'sites': it reaches the websites the user listed.
 */
export function allTools(mode: PermissionMode = 'ask', sandbox: boolean | 'sites' | 'there' = false): Tool[] {
  const sh = sandbox === 'there' ? bashThere : sandbox === 'sites' ? sitesBash : sandbox ? sandboxBash : bash;
  if (mode === 'plan') return [readFile, listDirectory, glob, grep, sh, skillTool, ...planBrowserTools, ...terminalTools, createArtifact, updateTasks, askUser, nextStep, submitPlan, ...webTools];
  return [readFile, writeFile, editFile, listDirectory, glob, grep, sh, skillTool, ...browserTools, ...terminalTools, createArtifact, updateTasks, askUser, nextStep, ...documentTools, ...webTools];
}

/**
 * The tools that need the window or an answer: a run without a window (AgentOptions.unattended, .editor) is not offered them. Its
 * long-running commands go through bash too, since a Terminal tab would outlive the reader.
 */
const WINDOW_TOOLS: ReadonlySet<Tool> = new Set([...browserTools, ...terminalTools, createArtifact, askUser, nextStep]);

/** The tools of `allTools` that work without the window. `questions`: somebody is there whom ask_user can reach. */
export function windowlessTools(tools: Tool[], questions = false): Tool[] {
  return tools.filter((t) => !WINDOW_TOOLS.has(t) || (questions && t === askUser));
}

/**
 * The names of the tools built into the app, in every mode, and load_tools: the names a timing record and the session
 * report keep as they are (agent/perf.ts toolLabel); any other tool is "mcp" or "other" there.
 */
export function builtInToolNames(): string[] {
  return [...new Set([...allTools('ask'), ...allTools('plan')].map((t) => t.name).concat(LOAD_TOOLS))];
}
