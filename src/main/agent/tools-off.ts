// The tools the user's settings take from the agent: those `tools.off` names, and those a deny rule covers whole
// ("Bash", "mcp__github"), whose every call would be refused. The model is not offered them, so it spends no tokens on
// their definitions and no turns on finding out. Everything here reads the config a run began with, so what is off is
// decided once per run and the cached prompt stays the same.

import type { ToolDecision } from '../../shared/records';
import type { AppConfig } from '../../shared/types';
import { policy, toolsTaken } from '../config';
import type { McpTools } from '../mcp';
import { compileRules, deniedByRule, refusesWhole } from '../permissions';
import { projectFolder } from '../platform';
import { allowsTool, readTools } from '../workspace';
import { ruleNamed } from './decided';
import { builtInToolNames } from './tool-set';

/** `tools.off` in this app's names ("WebSearch" is web_search), read once per list */
const read = new WeakMap<string[], string[]>();
function offNames(cfg: AppConfig): string[] {
  const off = cfg.tools?.off;
  if (!Array.isArray(off) || !off.length) return [];
  let names = read.get(off);
  if (!names) read.set(off, (names = readTools('disallowedTools', off, []) ?? []));
  return names;
}

const turnedOff = (cfg: AppConfig, name: string): boolean => !allowsTool({ disallowedTools: offNames(cfg) }, name);

/** Why the agent has no such tool, in the words the model reads should it call it all the same; null when the settings leave it. */
export function toolOff(cfg: AppConfig, name: string, mcp?: Pick<McpTools, 'lookup'> | null): string | null {
  // (submit_plan ends Plan mode: it stays, whatever a list or a rule says)
  if (name === 'submit_plan') return null;
  if (turnedOff(cfg, name)) return `Not available: ${name} is turned off in the settings (tools.off). Do without it, or ask the user.`;
  const rule = deniedWhole(cfg, name, mcp);
  return rule && deniedByRule(rule.rule, rule.file);
}

/** The deny rule that takes the whole tool */
export const deniedWhole = (cfg: AppConfig, name: string, mcp?: Pick<McpTools, 'lookup'> | null): ReturnType<typeof refusesWhole> =>
  refusesWhole(compileRules(cfg.allowRules?.[projectFolder(cfg.workingDirectory)], cfg.permissions), name, name.startsWith('mcp__') ? mcp?.lookup(name)?.server : undefined);

/** The audit log's word on a call of such a tool: whose setting or rule took it away */
export function offBy(cfg: AppConfig, name: string, mcp?: Pick<McpTools, 'lookup'> | null): ToolDecision {
  const denied = deniedWhole(cfg, name, mcp);
  if (turnedOff(cfg, name) && !policy.owns(denied?.file)) {
    const theirs = toolsTaken().find(({ tool }) => !allowsTool({ disallowedTools: readTools('disallowedTools', [tool], []) ?? [] }, name));
    return theirs ? { ok: false, by: 'organisation', rule: theirs.key } : { ok: false, by: 'settings' };
  }
  return denied ? refusedByRule(denied.rule, denied.file) : { ok: false, by: 'settings' };
}

/** A deny rule refused it: yours, or one of the organisation's */
export const refusedByRule = (rule: string, file?: string): ToolDecision => ({ ok: false, ...(policy.owns(file) ? { by: 'organisation', rule: `permissions.deny: ${rule}` } : { by: 'rule', rule: ruleNamed(rule, file) }) });

/** What the system prompt says of them, since the rest of it speaks of the usual tools; '' when none is off. */
export function toolsOffNote(cfg: AppConfig): string {
  const listed = offNames(cfg);
  const denied = builtInToolNames().filter((t) => !turnedOff(cfg, t) && toolOff(cfg, t));
  const names = [...listed, ...denied];
  return names.length ? `The user turned these tools off: ${names.join(', ')}. You do not have them, and what is said here about them does not apply.` : '';
}
