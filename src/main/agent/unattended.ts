// A run nobody watches (`silo run`): an action that would show a card is refused (approvals.ts), and the run tells which
// permission rules would have let it through. The rules offered are the narrowest that read well, each set checked by the
// same decision that refused the action, so what the user is told to add works.
//
// What was refused is told whole, whoever said no: `silo run` is read by a script that has to know what was not done.

import path from 'node:path';
import type { AgentEvent, RefusedAction } from '../../shared/types';
import { commandArgv, EDIT_TOOLS, isReadOnlyCommand, splitCommands } from '../permissions';
import { tilde } from '../platform';
import { clip } from '../sessions';
import { plainReason } from './approval-keys';

/** Programs that run whatever they are given: a rule for the program alone would allow everything, so none is offered */
const RUNS_ANYTHING = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'python', 'python3', 'node', 'deno', 'bun', 'bunx', 'npx', 'uvx', 'perl', 'ruby', 'php', 'osascript', 'env', 'xargs']);
/** Second words that only say "run this": the rule names the word after them too (npm run build) */
const RUN_WORDS = new Set(['run', 'exec', 'x', 'compose', '-m']);
const MAX_RULE = 80;

/** `git push:*` for `git push origin main`: the program and its words up to the first that is no option */
function narrow(argv: string[]): string | null {
  const out = [argv[0]];
  for (const word of argv.slice(1)) {
    out.push(word);
    if (!word.startsWith('-') && !RUN_WORDS.has(word)) break;
  }
  const text = out.join(' ');
  return /^[\w@%+=:,./ -]+$/.test(text) && text.length <= MAX_RULE ? `Bash(${text}:*)` : null;
}

function commandRules(command: string): string[][] {
  const parts = splitCommands(command).filter((c) => !isReadOnlyCommand(c)).map(commandArgv).filter((argv) => argv.length);
  const close = parts.map(narrow);
  const whole = parts.map((argv) => (RUNS_ANYTHING.has(path.basename(argv[0])) ? null : `Bash(${path.basename(argv[0])}:*)`));
  return [close, whole].filter((set): set is string[] => set.length > 0 && set.every(Boolean)).map((set) => [...new Set(set)]);
}

/**
 * The allow rules that would have let the action run without asking, or [] when no rule does (sudo, a protected file, a
 * secret: those are always the user's own answer). `works` decides the action again with the rules given.
 */
export function rulesThatAllow(name: string, detail: string, target: string | undefined, cwd: string, works: (allow: string[]) => boolean): string[] {
  let sets: string[][] = [];
  if (name === 'bash') {
    try {
      sets = commandRules(detail);
    } catch {
      // (what Silo breaks on has no rule to offer; that it is refused is decided elsewhere)
    }
  }
  else if (EDIT_TOOLS.has(name)) sets = [['Edit'], ...(target ? [[`Edit(/${path.resolve(cwd, target)})`]] : [])];
  else if (name.startsWith('mcp__')) sets = [[name]];
  return sets.find(works) ?? [];
}

/** Why a call was refused, in one sentence and without what the model is told to do about it */
export const whyNot = (result: string): string => clip(plainReason(result).replace(/^(?:Not permitted[^:]*|Not \w+|Blocked by [^:]+): (?:a hook denied this action: )?/, '').split(/(?<=[.!?])\s|\n/)[0].replace(/\.$/, ''), 300);

/**
 * Everything a run refuses, each once, in the order it comes. `note` is for what asked and found no one (headlessApp's
 * `unattended`), `heard` for the run's events: a rule, the organisation, a hook, the mode or a check said no there.
 */
export class Refusals {
  readonly all: RefusedAction[] = [];
  /** What each call that has started does, on one line */
  private readonly calls = new Map<string, string>();

  constructor(private readonly o: { cwd: string; line: (name: string, args: unknown) => string; tell: (sid: string, r: RefusedAction, callId?: string) => void }) {}

  readonly note = (sid: string, r: RefusedAction, callId?: string): void => {
    // (an edit's card names the whole path; the caller knows the folder)
    if (EDIT_TOOLS.has(r.tool)) r = { ...r, action: r.action.replace(`${tilde(this.o.cwd)}/`, '') };
    if (!this.all.some((x) => x.tool === r.tool && x.action === r.action && x.by === r.by)) this.all.push(r);
    this.o.tell(sid, r, callId);
  };

  /** To be told before anybody hears that the call ended */
  heard(sid: string, ev: AgentEvent): void {
    if (ev.type === 'tool_start') this.calls.set(`${sid} ${ev.id}`, this.o.line(ev.name, ev.args));
    else if (ev.type === 'auto_blocked') this.note(sid, { tool: ev.block.name, action: ev.block.what, by: 'check', reason: ev.block.reason }, ev.block.id);
    else if (ev.type === 'tool_end' || ev.type === 'call_unseen') {
      const id = ev.type === 'tool_end' ? ev.id : undefined;
      const action = ev.type === 'tool_end' ? this.calls.get(`${sid} ${ev.id}`) : this.o.line(ev.name, ev.args);
      this.calls.delete(`${sid} ${id}`);
      const d = ev.decided;
      // (what nobody answered and what the check blocked is told as it happens)
      if (!d || d.ok || d.by === 'stop' || d.by === 'nobody' || d.by === 'check') return;
      const reason = ev.type === 'tool_end' ? whyNot(ev.result) : '';
      this.note(sid, { tool: ev.name, action: action ?? ev.name, by: d.by, ...(d.rule ? { rule: d.rule } : {}), ...(d.hook ? { hook: d.hook } : {}), ...(reason ? { reason } : {}) }, id);
    }
  }
}
