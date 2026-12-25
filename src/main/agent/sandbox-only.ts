// Where an organisation lets Auto mode's commands run only in the shell sandbox (policy.sandboxRequired): whatever would
// let a command run, a rule, a hook, the safety check or an answer, it runs inside or not at all. Bypass mode is no part
// of it; policy.allowedModes closes that one.

import type { AppConfig } from '../../shared/types';
import { probeSandbox, sandboxHostNow } from '../permissions';
import { onMachine } from '../platform';
import type { ApprovalResult, ApproveOptions, SandboxPlan } from '../tools';

export interface InsideHost {
  sandboxOn(cfg: AppConfig): boolean;
  sandboxPlan(cfg: AppConfig, readOnly: boolean): Promise<SandboxPlan | null>;
}

/** `decide`'s answer on a command, with the sandbox it runs in; refused with `why` where there is none for it */
export async function insideOnly(host: InsideHost, cfg: AppConfig, name: string, opts: ApproveOptions, why: string, decide: () => Promise<ApprovalResult>): Promise<ApprovalResult> {
  const no = (reason: string): ApprovalResult => ({ ok: false, message: `Not permitted: ${why} ${reason}`, by: 'mode', notAllowed: why });
  if (name !== 'bash') return no('A terminal tab is outside it; run the command with bash.');
  if (onMachine(cfg.workingDirectory)) return no('There is none for commands on another machine; tell the user.');
  if (opts.outside) return no('Run it without "outside".');
  if (opts.sandboxBlock) return no(`The sandbox stopped this one (${opts.sandboxBlock.line}), so find a way that stays inside its limits, or tell the user.`);
  if (sandboxHostNow() === undefined) await probeSandbox();
  const missing = 'It does not work here, so no command runs in Auto mode; tell the user.';
  if (!host.sandboxOn(cfg)) return no(missing);
  const r = await decide();
  if (!r.ok || r.sandbox) return r;
  const sandbox = await host.sandboxPlan(cfg, false);
  return sandbox ? { ok: true, sandbox } : no(missing);
}
