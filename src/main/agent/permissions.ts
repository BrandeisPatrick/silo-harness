// The permission rules: per mode, whether an action runs, asks the user, or is refused, and the wording of the
// approval card's wider answers. Pure: the agent keeps the pending cards and the per-session allow lists.

import type { PermissionLists, PermissionMode, StoredRules } from '../../shared/types';
import type { AllowedSite } from '../platform';
import { siteCardLabels, type Site } from '../browser';
import { guardCommand, guardWrite, holdsSpaces, isHomeScanRoot, isReadOnlyCall, oneLook, programsOf, reachesSpace, readsUnknown, ruleFileReason, SCAN_REASON, SIGN_REASON, signsForPerson, SPACE_REASON, writesRuleFile } from '../permissions';
import { bashAllow, BASH_TOOLS, compileRules, EDIT_TOOLS, mcpRuleMatches, NOT_READ, pathAllow, type RepoProgram, UNREAD_RULE } from '../permissions';
import type { McpToolRef } from '../mcp';
import type { ApproveOptions } from '../tools';
import { alwaysAskReason, protectedWrite, PROTECTED_REASONS } from '../permissions';
import { type Offer, offerWords, skipsSandbox } from '../permissions';
import type { FlowAccess } from '../../shared/flows';
import { EDITS_HERE, flowRefuses } from './flow-wall';

/** What the model is told when the user denies a card */
export const DENIED = 'Not permitted: the user denied this action. Do not retry it; explain what you would have done and continue or stop.';
/** What the model is told when nobody is there to answer the card (`silo run`) */
export const UNATTENDED =
  "Not permitted: this needs the user's approval, and nobody is here to give it. Do not retry it or look for another way to the same end; do what you can without it, and say in your answer what was left undone.";
const PLAN_EDIT_BLOCKED = 'Not permitted in plan mode: describe this step in your plan instead.';
const PLAN_CMD_BLOCKED = 'Not permitted in plan mode: only read-only commands (ls, cat, grep, git status/log/diff …) run while planning. Describe this step in your plan instead.';
const PLAN_MCP_BLOCKED = 'Not permitted in plan mode: this MCP tool is not marked read-only. Describe this step in your plan instead.';
/** Programs that run whatever they are given: an allow rule for one of them does not skip Auto mode's check. */
const INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'python', 'python3', 'node', 'deno', 'bun', 'bunx', 'npx', 'uvx', 'perl', 'ruby', 'php', 'osascript', 'eval', 'xargs']);
/** The tools that read files: they ask only for a secret path, or grep and glob for a walk of the home folder (tools/fs.ts) */
const READ_TOOLS = new Set(['read_file', 'grep', 'glob', 'list_directory']);
const SECRET_REASON = 'reads secrets';
export const OUTSIDE_REASON = 'writes outside the working directory';
/** Reasons that take in very different commands: a card offers the sub-command (terraform plan) and not "this kind", and such an answer covers them */
export const NAMED_REASONS: ReadonlySet<string> = new Set(['cloud or infrastructure change', 'publishes or merges on GitHub']);
/** The guard's reasons a rule that names the command (Bash(gcloud compute instances list:*)) never covers */
const NEVER_BY_PATTERN: ReadonlySet<string> = new Set([SCAN_REASON]);
const PLAN_RULES_BLOCKED = 'Not permitted in plan mode: this changes the permission settings. Describe this step in your plan instead.';
/** Why a write to a file that holds permission rules asks, in every mode: the agent must not give itself a rule */
export const RULE_FILE_REASON = 'writes a protected file';
/** The browser cards Auto mode's safety check decides (allow, block or ask the user); purchase and account always ask. */
export const CHECKED_BROWSER_CARDS: ReadonlySet<string> = new Set(['site', 'sensitive', 'eval']);
const PLAN_CUSTOM_BLOCKED = 'Not permitted in plan mode: this action needs the user\'s approval, which plan mode does not ask for. Describe this step in your plan instead.';
/** Why a command that hit the shell sandbox's walls goes to the check, or asks (Allow and Deny only: no answer covers the next one) */
export const SANDBOX_REASON = 'reaches outside the sandbox';

/**
 * What the rules decide: run it, refuse it with this message, show a card (`custom`: a tool's own question, Allow and
 * Deny only), or, in Auto mode, let the safety check decide (`reason` and `programs`: what a card would say, should
 * the check be unavailable).
 */
export type ApprovalDecision =
  | { kind: 'allow' }
  /** `by`: the flow whose step it is refuses it; else the mode does */
  | { kind: 'refuse'; message: string; by?: 'flow' | 'rule'; rule?: string }
  | { kind: 'ask'; reason: string | null; programs: string[]; custom: boolean; firm?: boolean; /** Its reason names programs of the repository's: who said yes before did not know of them */ names?: boolean }
  | { kind: 'classify'; reason: string | null; programs: string[]; /** It runs programs of the repository's own too (ApproveOptions.starts) */ starts?: boolean }
  | { kind: 'sandbox'; readOnly: boolean };

/**
 * How Auto mode decides what its rules do not settle: `check` the safety check (classifier.ts), `paused` an approval
 * card (the check blocked too often in this session), `guard` the rule guard alone (no model can run the check):
 * guard reasons ask, the rest runs, as Auto mode did before it had a check.
 */
export type AutoLevel = 'check' | 'paused' | 'guard';

/** What the rules are decided against: the session's mode and folder, the project's saved rules, and what the user allowed this session. */
export interface ApprovalContext {
  mode: PermissionMode;
  /** Auto mode only (default 'guard') */
  auto?: AutoLevel;
  /**
   * The shell sandbox can run this session's bash calls (sandbox.enabled, the probe worked, the profile has not
   * failed this session, the folder can be sandboxed). Absent or false: every decision is as without it.
   */
  sandbox?: boolean;
  /** Local ports are open in the sandbox (sandbox.loopback): curl to localhost runs inside */
  loopback?: boolean;
  /** The websites the sandbox may reach (sandbox.allowSites): a command that needs only those runs inside */
  sites?: readonly AllowedSite[];
  /** What the session may do at most, as a step of a flow; undefined: it is none */
  may?: FlowAccess;
  cwd: string;
  /** The session's other folders: work there is decided as in `cwd` */
  folders?: readonly string[];
  /** The project's saved rules for `cwd` ("Always allow … in this project", Settings → Permissions; the shape before 0.16 too) */
  rules: StoredRules | undefined;
  /** The rules for every project, from the user's settings.json */
  global?: PermissionLists;
  /** The MCP tool the name stands for, when it is one (asked only once the rules reach MCP tools) */
  mcp(): McpToolRef | undefined;
  /** What the user allowed for the rest of this session (each asked only when the rules reach it) */
  allowed: {
    mcp(server: string): boolean;
    reason(reason: string): boolean;
    /** A program (`touch`), or what a card offered of one (`npm test`; permissions/rule-offer.ts) */
    program(program: string): boolean;
    /** A custom action's key (ApproveOptions.sessionKey) the user allowed for this session */
    custom?(key: string): boolean;
  };
}

/**
 * Decides, per permission mode, whether an action runs, asks, or is refused. A browser card asks: the browser policy
 * (browser/policy.ts siteDecision, clickRule) already weighed the mode, the site and the user's lists, and a purchase
 * or an account asks in every mode; in Auto mode with its check running, a site, sensitive or eval card goes to the check. MCP tools: read-only ones run everywhere; the rest ask once per server (auto
 * mode asks only for destructive ones). A read of a secret path (read_file ~/.ssh/id_rsa) asks "reads secrets" in
 * every mode but Bypass, or goes to Auto mode's check. Plan mode refuses edits and commands that change anything, and asks for a read-only one the guard flags ("reads secrets"). Otherwise a protected
 * path asks every time (Allow and Deny only), a guard reason asks unless allowed; auto mode and Accept edits (or a saved rule) run the rest; a command runs when every
 * program in it is allowed. Auto mode with its safety check (ctx.auto 'check' or 'paused') sends what its rules (the
 * `checked` block below) do not settle to the check, MCP calls that are not read-only included.
 *
 * The shell sandbox (ctx.sandbox, bash only): in Auto mode a command that no guard reason, allow rule or the list of
 * commands that skip the sandbox settles runs in the sandbox with no check, read-only ones included ({ kind:
 * 'sandbox' }); one that hits its walls comes back with opts.sandboxBlock and goes to the check (a card, Allow and
 * Deny only, while Auto mode is paused or has no check). Plan mode runs its read-only commands in a read-only sandbox.
 * outside: true decides as without the sandbox. Every other mode, terminal_run, and everything before these steps
 * (browser and custom cards, rule files, Bypass, MCP tools, read tools, protected paths, sudo) is unchanged.
 *
 * Programs the repository names (opts.starts) come on top: see withPrograms.
 */
export function decideApproval(name: string, detail: string, target: string | undefined, opts: ApproveOptions, ctx: ApprovalContext): ApprovalDecision {
  try {
    return oneLook(() => decide(name, detail, target, opts, ctx));
  } catch (err) {
    // (a line that Silo breaks on runs in no mode, Bypass included)
    if (!BASH_TOOLS.has(name)) throw err;
    return { kind: 'refuse', message: NOT_READ, by: 'rule', rule: UNREAD_RULE };
  }
}

function decide(name: string, detail: string, target: string | undefined, opts: ApproveOptions, ctx: ApprovalContext): ApprovalDecision {
  const decision = byTheRules(name, detail, target, opts, ctx);
  return opts.starts?.length && ctx.mode !== 'bypass' ? withPrograms(decision, opts.starts, name, detail, target, opts, ctx) : decision;
}

/**
 * The decision about a command that would also start programs the repository names (permissions/repo-programs.ts): what let
 * the command through (it only reads, a rule names it) did not know of them. The sandbox holds them as it holds a build; else
 * the user is asked, by name, and the answer is kept by that name. A rule that names the command covers what is usual for it, a
 * project's own git hooks for Bash(git commit:*); in Auto mode the check decides about those.
 */
function withPrograms(d: ApprovalDecision, starts: RepoProgram[], name: string, detail: string, target: string | undefined, opts: ApproveOptions, ctx: ApprovalContext): ApprovalDecision {
  if (d.kind === 'refuse' || d.kind === 'sandbox') return d;
  const rules = compileRules(ctx.rules, ctx.global);
  const allowed = (reason: string) => ctx.allowed.reason(reason) || rules.reasons.includes(reason);
  const covered = (s: RepoProgram) => {
    const by = bashAllow(s.command, rules, (p) => s.by !== 'git' && ctx.allowed.program(p), ctx);
    return s.usual && by.covered && (by.strong || s.by !== 'git');
  };
  const left = starts.filter((s) => !allowed(s.text) && !covered(s));
  const texts = [...new Set(left.map((s) => s.text))];
  if (!texts.length || allowed(listed(texts))) return d;
  if (d.kind === 'allow') {
    // (let through by a rule: without it the sandbox may take it)
    const none = { mcp: () => false, reason: () => false, program: () => false };
    const alone = byTheRules(name, detail, target, opts, { ...ctx, rules: undefined, global: undefined, allowed: none });
    if (alone.kind === 'sandbox') return alone;
  }
  const programs = programsOf(detail);
  if (ctx.mode === 'auto' && ctx.auto === 'check' && d.kind !== 'ask' && left.every((s) => s.usual)) return { kind: 'classify', reason: d.kind === 'classify' ? d.reason : listed(texts), programs, starts: true };
  const why = d.kind === 'allow' ? null : d.reason;
  const reason = listed(why ? [why, ...texts] : texts);
  // (a protected path stays one with a program named beside it: no answer is kept, and no hook says yes)
  const firm = !!why && PROTECTED_REASONS.has(why);
  if (!firm && allowed(reason)) return d.kind === 'classify' ? d : { kind: 'allow' };
  return { ...(d.kind === 'ask' ? d : { kind: 'ask', programs, custom: !!opts.sandboxBlock }), reason, names: true, ...(firm ? { firm } : {}) };
}

/** "runs a, runs b and runs c" */
const listed = (texts: string[]): string => (texts.length > 1 ? `${texts.slice(0, -1).join(', ')} and ${texts[texts.length - 1]}` : texts[0]);

function byTheRules(name: string, detail: string, target: string | undefined, opts: ApproveOptions, ctx: ApprovalContext): ApprovalDecision {
  const { mode, cwd, folders = [] } = ctx;
  const rules = compileRules(ctx.rules, ctx.global);
  const isEdit = EDIT_TOOLS.has(name);
  const isCmd = name === 'bash' || name === 'terminal_run';
  const allow: ApprovalDecision = { kind: 'allow' };
  const refuse = (message: string): ApprovalDecision => ({ kind: 'refuse', message });
  const ask = (reason: string | null, programs: string[], custom = false): ApprovalDecision => ({ kind: 'ask', reason, programs, custom });
  const checked = mode === 'auto' && (ctx.auto === 'check' || ctx.auto === 'paused');
  // This bash call may run in the shell sandbox (a call after a block, or with outside: true, may not)
  const sandboxed = name === 'bash' && ctx.sandbox === true && !opts.outside && !opts.sandboxBlock;
  const sandbox = (readOnly: boolean): ApprovalDecision | null => (sandboxed && !skipsSandbox(detail, { loopback: ctx.loopback === true, sites: readOnly ? [] : ctx.sites }) ? { kind: 'sandbox', readOnly } : null);
  // After a block in Auto mode: the check decides on a run outside; a card (Allow and Deny only) while it is paused or cannot run
  const afterBlock = (programs: string[]): ApprovalDecision => (ctx.auto === 'check' ? { kind: 'classify', reason: SANDBOX_REASON, programs } : { kind: 'ask', reason: SANDBOX_REASON, programs, custom: true });
  // What the check would decide: an approval card instead while Auto mode is paused
  const check = (reason: string | null, programs: string[]): ApprovalDecision => (ctx.auto === 'paused' ? ask(reason, programs, !!reason && PROTECTED_REASONS.has(reason)) : { kind: 'classify', reason, programs });
  // A step of a flow does no more than its file says, whatever the mode or the rules allow
  const walled = ctx.may && flowRefuses(ctx.may, name, detail, opts, ctx.mcp);
  if (walled) return { kind: 'refuse', message: walled, by: 'flow' };
  // Only the site card has the wider answers; the rest (a sensitive site's act, a browser_eval, a purchase, an account) are Allow and Deny.
  // In Auto mode with its check running, a site, sensitive or eval card goes to the check (which may still ask);
  // purchase and account cards are the user's in every mode, and a paused or unavailable check shows the card.
  // Permission rules do not reach browser cards.
  if (opts.browser) {
    if (mode === 'auto' && ctx.auto === 'check' && CHECKED_BROWSER_CARDS.has(opts.browser.card)) return { kind: 'classify', reason: opts.browser.reason ?? null, programs: [] };
    return ask(opts.browser.reason ?? null, [], opts.browser.card !== 'site');
  }
  if (opts.custom) {
    if (opts.userOnly) return { kind: 'ask', reason: null, programs: [], custom: true, firm: true };
    if (mode === 'plan' && !opts.readOnly) return refuse(PLAN_CUSTOM_BLOCKED);
    if (mode === 'bypass' && !opts.alwaysAsk) return allow;
    if (mode === 'auto' && ctx.auto === 'check' && opts.autoRuns) return allow;
    // The user answered a card for this very action "for this session" already
    if (opts.sessionKey && ctx.allowed.custom?.(opts.sessionKey)) return allow;
    return ask(null, [], true);
  }
  // A write to a file that holds permission rules (the user's settings.json, the app's config.json) asks in every
  // mode, Bypass and Auto included, and nothing covers it: the agent must not give itself a rule
  const ruleFile = isCmd ? ruleFileReason(detail, cwd) : isEdit && target && writesRuleFile(target, cwd) ? RULE_FILE_REASON : null;
  if (ruleFile) {
    if (mode === 'plan') return refuse(ruleFile === RULE_FILE_REASON ? PLAN_RULES_BLOCKED : PLAN_CMD_BLOCKED);
    return { kind: 'ask', reason: ruleFile, programs: isCmd ? programsOf(detail) : [], custom: true, firm: true };
  }
  // Nor does an agent sign for a person where a flow waits for one: what is signed carries the user's name
  if (isCmd && signsForPerson(detail)) return mode === 'plan' ? refuse(PLAN_CMD_BLOCKED) : { kind: 'ask', reason: SIGN_REASON, programs: programsOf(detail), custom: true, firm: true };
  if (mode === 'bypass') return allow;
  const ref = ctx.mcp();
  if (ref) {
    if (mode === 'plan') return ref.readOnly ? allow : refuse(PLAN_MCP_BLOCKED);
    if (ref.readOnly || ctx.allowed.mcp(ref.server) || rules.allow.some((r) => r.kind === 'mcp' && mcpRuleMatches(r, name, ref.server))) return allow;
    if (checked) return check(ref.destructive ? 'destructive MCP tool' : null, [ref.server]);
    if (mode === 'auto') return ref.destructive ? ask('destructive MCP tool', [ref.server]) : allow;
    return ask(null, [ref.server]);
  }
  // A protected path's reason ("writes a protected file", "modifies the .git directory") is never covered by a rule
  const reasonAllowed = (r: string) => !PROTECTED_REASONS.has(r) && (ctx.allowed.reason(r) || rules.reasons.includes(r));
  // A read tool asks only for a secret path, or grep and glob rooted at the home folder, /, /Users … (fs.ts decides
  // that; the reason follows from the root): every mode, Plan included, asks unless that reason is allowed (or, for a
  // secret, a Read rule names the exact path); Auto mode with its check sends it to the check.
  if (READ_TOOLS.has(name)) {
    // (another customer's space is the user's to open, each time: no rule, session answer or check does)
    if (target && (reachesSpace(target, cwd) || ((name === 'grep' || name === 'glob') && holdsSpaces(target, cwd)))) return ask(SPACE_REASON, [], true);
    const why = (name === 'grep' || name === 'glob') && target && isHomeScanRoot(target, cwd) ? SCAN_REASON : SECRET_REASON;
    if (reasonAllowed(why)) return allow;
    if (why === SECRET_REASON && target && pathAllow('Read', target, cwd, rules).exact) return allow;
    return checked ? check(why, []) : ask(why, []);
  }
  if (mode === 'plan') {
    if (isEdit) return refuse(PLAN_EDIT_BLOCKED);
    if (isCmd) {
      if (!isReadOnlyCall(name, detail)) return refuse(PLAN_CMD_BLOCKED);
      // A read-only command the guard flags (cat ~/.aws/credentials: "reads secrets") asks with that reason
      const r = guardCommand(detail, cwd, folders);
      if (r && !reasonAllowed(r)) return ask(r, programsOf(detail), r === SPACE_REASON);
      // With the sandbox, the rest runs in a read-only one (no writes, no network), but a read that needs the network
      const inside = r ? null : sandbox(true);
      if (inside) return inside;
      // A read of a file nobody can tell is asked about as any command is, unless its program is allowed
      return readsUnknown(detail) && !bashAllow(detail, rules, (p) => ctx.allowed.program(p), ctx).covered ? ask(null, programsOf(detail)) : allow;
    }
    return allow;
  }
  if (!isEdit && !isCmd) return allow;
  const reason = isCmd ? guardCommand(detail, cwd, folders) : target ? guardWrite(target, cwd, folders) : null;
  const programs = isCmd ? programsOf(detail) : [];
  // Commands: every command the line runs is covered by an allow rule or a program allowed for this session
  // (a part no rule covers only reads, `npm test | tail`: the guard must have nothing to say about those parts alone)
  const found = isCmd ? bashAllow(detail, rules, (p) => ctx.allowed.program(p), ctx) : null;
  const readsWhy = found?.reads ? guardCommand(found.reads, cwd, folders) : null;
  const cmd = readsWhy && !reasonAllowed(readsWhy) ? null : found;
  const always = isCmd ? alwaysAskReason(detail, cwd, folders) : null;
  // A rule that names the command (two or more words, or the exact command) also covers the guard's soft reasons for
  // it, never sudo or deleting a critical folder, a protected path, a home-folder scan, and "reads secrets" only by an
  // exact command. One a card saved covers the reasons it was asked about by its sub-command
  const cmdCovers = (r: string): boolean => !!cmd && (cmd.strong || (cmd.named && NAMED_REASONS.has(r))) && !always && !PROTECTED_REASONS.has(r) && !NEVER_BY_PATTERN.has(r) && (r !== SECRET_REASON || cmd.exact);
  // Auto mode: rules that cover the command, but never an interpreter, which runs anything, nor bare Bash or a rule that starts with a wildcard
  const autoOk = !!cmd?.covered && !cmd.broad && !programs.some((p) => INTERPRETERS.has(p));
  // Edits: bare Edit or Write, or a path rule, covers edits the guard has nothing to say about; one anchored at //, ~/
  // or / with a literal first folder also covers "writes outside the working directory" for the paths it matches
  const edit = isEdit && target ? pathAllow('Edit', target, cwd, rules) : null;
  const editCovers = (r: string): boolean => r === OUTSIDE_REASON && !!edit?.anchored;
  if (checked) {
    if (reason === SPACE_REASON || (isEdit && target && reachesSpace(target, cwd))) return ask(SPACE_REASON, programs, true);
    // Auto mode with its check. Commands: sudo and deleting a critical folder ask whatever the check would say; read-only
    // commands run; then the user's allow rules: a guard reason they allowed, or rules that cover the command, but
    // never an interpreter, which runs anything, nor bare Bash or a rule that starts with a wildcard (as Claude Code
    // drops such broad rules in Auto mode). The rest goes to the check.
    if (isCmd) {
      // (allowing sudo does not allow what sudo runs: a reason for that still counts below)
      if (always && !reasonAllowed(always)) return ask(always, programs);
      if (opts.sandboxBlock) return afterBlock(programs);
      // A read-only command runs: in the sandbox when it is on, unless an allow rule covers it (it runs outside, as before).
      // One that reads a file nobody can tell is no plain read: the sandbox takes it, or the check looks
      if (!reason && isReadOnlyCall(name, detail) && !readsUnknown(detail)) return (!autoOk && sandbox(false)) || allow;
      if (reason && reasonAllowed(reason)) return allow;
      if (reason && autoOk && cmdCovers(reason)) return allow;
      if (!reason && autoOk) return allow;
      // Nothing the guard flags, no rule covers it: the sandbox, with no check (but the commands that skip it)
      if (!reason) {
        const inside = sandbox(false);
        if (inside) return inside;
      }
      return check(reason, programs);
    }
    // Edits: inside the working directory they run; a protected path goes to the check even when a rule allows it;
    // elsewhere a saved "writes outside the working directory" rule, or an anchored Edit rule, runs it.
    const guarded = target ? protectedWrite(target, cwd, folders) : null;
    if (!reason && !guarded) return allow;
    if (!guarded && reason && (reasonAllowed(reason) || editCovers(reason))) return allow;
    return check(guarded ?? reason, []);
  }
  // A protected path (.vscode/tasks.json, .mcp.json, .git, ~/.zshrc …) asks every time, Allow and Deny only, whatever
  // the mode (but Bypass), the saved rules or the session allowed
  const guarded = isEdit && target ? protectedWrite(target, cwd, folders) : reason && PROTECTED_REASONS.has(reason) ? reason : null;
  if (guarded) return ask(guarded, programs, true);
  if (reason && !reasonAllowed(reason) && !(isCmd ? cmdCovers(reason) && cmd?.covered : editCovers(reason))) return ask(reason, programs);
  // sudo and deleting a critical folder ask unless that reason itself is allowed (the guard may name another reason first)
  if (always && !reasonAllowed(always)) return ask(always, programs);
  if (mode === 'auto') {
    // Auto mode with no check: a command no rule covers runs in the sandbox, and a block asks; the rest runs
    if (isCmd && opts.sandboxBlock) return afterBlock(programs);
    return (isCmd && !reason && !autoOk && sandbox(false)) || allow;
  }
  if (isEdit && (mode === 'acceptEdits' || edit?.any || (ctx.may && ctx.allowed.custom?.(EDITS_HERE)))) return allow;
  if (isCmd && cmd?.covered) return allow;
  return ask(null, programs);
}

/**
 * The card's wider answers: "Allow git, npm for this session", "Always allow this server in this project"; for a
 * browser site card "Allow example.com for this session" and "Always allow example.com" (saved on this Mac, not per project).
 * `server`: what the window calls the call's server. `offers`: what may be allowed of a command; null: it has no wider answer.
 */
export function approvalLabels(name: string, reason: string | null, programs: string[], site?: Site, folder?: string, server?: string, offers?: Offer[] | null): { alwaysLabel: string; projectLabel: string } {
  if (site) return siteCardLabels(site);
  if (offers === null) return { alwaysLabel: '', projectLabel: '' };
  const what = name.startsWith('mcp__')
    ? server ?? programs[0] ?? 'this server'
    : offers
    ? offerWords(offers)
    : reason
    ? 'this kind of action'
    : 'edits';
  return { alwaysLabel: folder ? `Add ${folder} to this session` : `Allow ${what} for this session`, projectLabel: `Always allow ${what} in this project` };
}
