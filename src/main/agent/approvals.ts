import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AgentEvent, AppConfig, ApprovalScope, FileChange, FileRules, PermissionMode, PlanInfo, QuestionAnswer, RefusedAction, StoredRules, UserQuestion } from '../../shared/types';
import type { FlowChangeCard } from '../../shared/flows';
import type { McpTools } from '../mcp';
import { localPart, notRun, onMachine, projectFolder, spaceName, spacesOf, tilde, wasNotRun } from '../platform';
import { clip, type Session, type SessionStore } from '../sessions';
import { sitesOf } from '../platform';
import type { CallInfo, CallSource, Usage } from '../providers';
import { cleanAnswers, type ApprovalResult, type ApproveOptions, type BrowserApproval, type DeniedBy, type OneCard, type SandboxPlan } from '../tools';
import { actionKey, actionLine, BASH_TOOLS, cdStays, EDIT_TOOLS, isReadOnlyCall, judgedCommand, leadsOut, offerKey, offersFor, opaqueCommand, probeSandbox, PROTECTED_REASONS, realish, sandboxHostNow, sandboxSettings, SPACE_REASON } from '../permissions';
import { repositoryOf } from '../workspace';
import { policy } from '../config';
import { claudeToolName } from '../hooks';
import { insideOnly } from './sandbox-only';
import { approvalLabels, CHECKED_BROWSER_CARDS, decideApproval, DENIED, NAMED_REASONS, OUTSIDE_REASON, UNATTENDED, type ApprovalDecision, type AutoLevel } from './permissions';
import { type Checker, modelChecker } from './checker';
import { classifierTarget, type ClassifiedAction } from './classifier';
import { type DecisionHost, permissionHooks, safetyChecker } from './decision-hooks';
import { browserActionKey, browserFacts, learnKey, USER_ONLY_CARDS } from './approval-keys';
import type { PermissionPath, PermissionProbe } from './perf';
import type { SkillOffer, SkillUse } from './skill-use';
import type { AgentOptions, AutoState, CallRef } from './agent';
import { accessOf, EDITS_HERE, flowRefuses } from './flow-wall';
import { rulesThatAllow } from './unattended';
import { type Decisions, rulesBehind } from './decided';
import type { Together } from './together';
import type { AnsweredFrom, DecidedBy } from '../../shared/records';

/**
 * What answering an approval card changes besides the pending call: a mode switch, or a rule to save for the project
 * (kind 'site': a site's origin for AppConfig.browser.alwaysAllowed, saved on this Mac rather than for the project).
 */
export interface ApprovalOutcome {
  setMode?: PermissionMode;
  /** The user let the session work in this folder too */
  folder?: string;
  /** (skill: where a skill's agreed rules are kept) */
  rule?: { kind: 'program' | 'reason' | 'edits' | 'mcp' | 'site' | 'skill'; values: string[]; skill?: string };
  /** Takes back what the answer allowed for this run of the session (Undo of a saved rule) */
  forget?: () => void;
}

export interface PendingApproval {
  resolve: (r: ApprovalResult) => void;
  name: string;
  programs: string[];
  /** A command: what a wider answer allows of it (permissions/rule-offer.ts), none for this time alone */
  offers?: string[];
  reason: string | null;
  /** A tool's own question (ApproveOptions.custom): no "always" answers, except its own "for this session" one (sessionKey) */
  custom?: boolean;
  /** ApproveOptions.sessionKey: what "for this session" allows on a custom card */
  sessionKey?: string;
  /** A browser tool's card: what its answer allows (the site, or the sign-in page) */
  browser?: BrowserApproval;
  /** The skill in use whose list the card offers to agree to */
  skill?: SkillOffer;
  /** The repository of the file it asks to write, which the card offers to add to the session */
  folder?: string;
  /** Other calls of the reply the card asks for as well, each with its detail */
  others?: Record<string, string>;
  callId?: string;
  /** What Auto mode learns from the answer (agent/learned.ts): the tool, its target and the card's line */
  learn: { tool: string; key: string; line: string };
}

/** Why a call shows no card of its own: `true` a hook allows it, 'rule' the user answered an ask rule's card, 'card' the one a hook asked for */
export type Allowed = boolean | 'rule' | 'card';

/** What a card shows of a change before anybody agrees to it: to a file, or to a flow */
export interface CardShows {
  change?: FileChange;
  flow?: FlowChangeCard;
}

export interface ApprovalsHost extends DecisionHost {
  session: Session;
  readonly opts: AgentOptions;
  abortController: AbortController | null;
  pendingApprovals: Map<string, PendingApproval>;
  pendingQuestions: Map<string, { resolve: (answers: QuestionAnswer[] | null) => void; questions: UserQuestion[] }>;
  allowedPrograms: Map<string, Set<string>>;
  allowedReasons: Map<string, Set<string>>;
  planSubmitted: boolean;
  mcpAllowed: Map<string, Set<string>>;
  allowedSites: Map<string, Set<string>>;
  signInPages: Map<string, Set<string>>;
  allowedCustom: Map<string, Set<string>>;
  autoAllowed: Map<string, Set<string>>;
  sandboxBy: Map<string, 'check' | 'user'>;
  refusedLast: { callId?: string; action: RefusedAction } | null;
  readonly decisions: Decisions;
  readonly together: Together;
  readonly getConfig: () => AppConfig;
  readonly store: SessionStore;
  readonly emit: (ev: AgentEvent) => void;
  readonly mcp: McpTools | null;
  readonly skillUse: SkillUse;
  sessionConfig(): AppConfig;
  dropQuestions(): void;
  sessionSet(map: Map<string, Set<string>>): Set<string>;
  requestApproval(name: string, detail: string, target?: string, opts?: ApproveOptions, hookAllowed?: Allowed, call?: CallRef): Promise<ApprovalResult>;
  sandboxOn(cfg: AppConfig): boolean;
  sandboxPlan(cfg: AppConfig, readOnly: boolean): Promise<SandboxPlan | null>;
  autoState(): AutoState;
  autoNotice(kind: string, message: string): void;
  autoCheck(checker: Checker, cfg: AppConfig, action: ClassifiedAction, fallback: () => Promise<ApprovalResult>, on: { key: string; browser?: BrowserApproval }, probe?: PermissionProbe): Promise<ApprovalResult>;
  learnAnswer(learn: { tool: string; key: string; line: string } | undefined, decision: 'allow' | 'deny'): void;
  charge(src: CallSource | null, usage: Usage, info: CallInfo): void;
  ask(name: string, detail: string, mode: PermissionMode, reason: string | null, programs: string[], custom?: boolean, browser?: BrowserApproval, session?: { key: string; label: string }, probe?: PermissionProbe, callId?: string, sandboxLine?: string, skill?: SkillOffer, folder?: string, note?: string, together?: OneCard, shows?: CardShows): Promise<ApprovalResult>;
  notifyHook(type: 'permission_prompt' | 'idle_prompt', message: string): void;
  inLane<T>(fn: () => Promise<T>): Promise<T>;
}

/** "~/Code/api"; a long one by its last two names */
function shortFolder(dir: string): string {
  const at = tilde(dir);
  return at.length > 40 ? `…/${at.split('/').slice(-2).join('/')}` : at;
}

/** True while the approval card `id` is waiting for this agent. */
export function hasApproval(host: ApprovalsHost, id: string): boolean {
  return host.pendingApprovals.has(id);
}

export function stop(host: ApprovalsHost, why?: Error): void {
  host.abortController?.abort(why);
  host.dropQuestions();
  const pending = [...host.pendingApprovals.entries()];
  host.pendingApprovals.clear();
  for (const [id, p] of pending) {
    host.decisions.note(p.callId, { ok: false, by: 'stop' });
    p.resolve({ ok: false, message: notRun(host.abortController?.signal, 'card') });
    host.emit({ type: 'approval_resolved', id, ok: false, scope: 'once', interrupted: true });
  }
}

/**
 * Answers an approval card. With `always`, the user does not want to be asked again this session for this kind of
 * action: a flagged reason or a command's programs are allow-listed; for edits in ask mode the caller switches the
 * mode to acceptEdits (returned as `setMode`). Scope 'skill' agrees to what the card's skill lists (the caller saves it).
 */
export function resolveApproval(host: ApprovalsHost, id: string, ok: boolean, always = false, scope: ApprovalScope = 'session', from: AnsweredFrom = 'window'): ApprovalOutcome {
  const p = host.pendingApprovals.get(id);
  if (!p) return {};
  host.pendingApprovals.delete(id);
  // The user's own answer (a click in the window or on the phone): Auto mode learns from it. What one step of a flow
  // was allowed stays with that step.
  const step = accessOf(host.session);
  if (!ok || !step) host.learnAnswer(p.learn, ok ? 'allow' : 'deny');
  // (the card had no lasting answer, and an older window's or phone's is taken for the one it had)
  if (policy.why('rule')) always = false;
  const out: ApprovalOutcome = {};
  const answered = (held: 'once' | ApprovalScope): ApprovalOutcome => {
    host.decisions.note(p.callId, { ok, by: 'person', from, scope: held });
    if (p.others) host.together.answered(p.others, { ok, from });
    p.resolve(ok ? { ok: true } : { ok: false, message: DENIED });
    host.emit({ type: 'approval_resolved', id, ok, scope: held });
    return out;
  };
  const allow = (map: Map<string, Set<string>>, key: string) => {
    const set = host.sessionSet(map);
    if (set.has(key)) return;
    const before = out.forget;
    out.forget = () => (before?.(), void set.delete(key));
    set.add(key);
  };
  // A tool's own question has no wider answer, except the "for this session" one its key offers (never a project rule)
  const keep = p.custom && ok && always && !!p.sessionKey;
  if (keep) host.sessionSet(host.allowedCustom).add(p.sessionKey!);
  if (p.custom) always = false;
  if (p.browser) {
    // A site card's "for this session" allows the site for the session; "Always" also saves it for this Mac (the
    // caller adds it to the browser's always-allowed list). An allowed act on a sign-in page stops its password
    // field from asking again this session.
    const b = p.browser;
    if (ok && b.card === 'sensitive' && b.page) host.sessionSet(host.signInPages).add(b.page);
    if (ok && always && b.card === 'site' && b.site.origin) {
      allow(host.allowedSites, b.site.origin);
      if (scope === 'project') out.rule = { kind: 'site', values: [b.site.origin] };
    }
    return answered(ok && always ? scope : 'once');
  }
  // (a card that offered no skill, or nothing wider of its command, has no such answer: this call alone)
  if (scope === 'skill' ? !p.skill : p.offers && !p.offers.length) always = false;
  if (ok && always && scope === 'skill') out.rule = { kind: 'skill', values: p.skill!.tools, skill: p.skill!.key };
  // Its folder joins the session: the "writes outside" question stays for every other folder
  else if (ok && always && p.folder && scope === 'session') out.folder = p.folder;
  else if (ok && always) {
    const isMcp = p.name.startsWith('mcp__') && !!p.programs[0];
    const isEdit = EDIT_TOOLS.has(p.name);
    // The session sets cover the rest of this run either way; a project rule is persisted by the caller as well.
    if (isMcp) allow(host.mcpAllowed, p.programs[0]);
    else if (p.offers) for (const offer of p.offers) allow(host.allowedPrograms, offer);
    else if (p.reason) allow(host.allowedReasons, p.reason);
    if (scope === 'project') {
      if (isMcp) out.rule = { kind: 'mcp', values: [p.programs[0]] };
      else if (p.offers) out.rule = { kind: 'program', values: p.offers };
      else if (p.reason) out.rule = { kind: 'reason', values: [p.reason] };
      else if (isEdit) out.rule = { kind: 'edits', values: [] };
    } else if (isEdit && policy.why('mode', 'acceptEdits')) {
      // (an older window's or phone's answer: the card offered this time alone)
    } else if (isEdit && step) host.sessionSet(host.allowedCustom).add(EDITS_HERE);
    else if (isEdit && host.getConfig().permissionMode === 'ask') out.setMode = 'acceptEdits';
  }
  return answered(keep ? 'session' : ok && always ? scope : 'once');
}

/** True while the question card `id` (ask_user) is waiting for this agent. */
export function hasQuestion(host: ApprovalsHost, id: string): boolean {
  return host.pendingQuestions.has(id);
}

/** Answers a question card, one answer per question; null skips it. False when no such card waits. */
export function resolveQuestion(host: ApprovalsHost, id: string, answers: unknown): boolean {
  const p = host.pendingQuestions.get(id);
  if (!p) return false;
  host.pendingQuestions.delete(id);
  const clean = answers === null ? null : cleanAnswers(p.questions, answers);
  p.resolve(clean);
  host.emit(clean ? { type: 'question_resolved', id, answers: clean } : { type: 'question_resolved', id, skipped: true });
  return true;
}

/** ask_user: shows the questions on a card and waits, as an approval does, until they are answered or skipped. */
export function askUser(host: ApprovalsHost, questions: UserQuestion[]): Promise<QuestionAnswer[] | null> {
  if (host.opts.unattended) return Promise.resolve(null);
  const id = randomUUID();
  return new Promise((resolve) => {
    host.pendingQuestions.set(id, { resolve, questions });
    host.emit({ type: 'question_request', id, questions });
  });
}

/** A stop ends the questions still waiting, unanswered (the tool reports the interruption). */
export function dropQuestions(host: ApprovalsHost): void {
  const pending = [...host.pendingQuestions.entries()];
  host.pendingQuestions.clear();
  for (const [id, p] of pending) {
    p.resolve(null);
    host.emit({ type: 'question_resolved', id, skipped: true });
  }
}

export function sessionSet(host: ApprovalsHost, map: Map<string, Set<string>>): Set<string> {
  let s = map.get(host.session.id);
  if (!s) {
    s = new Set();
    map.set(host.session.id, s);
  }
  return s;
}

/** True when Plan mode, or the flow whose step this is, refuses the call whatever is answered: an edit, or a command that is not read-only. */
export function planRefuses(host: ApprovalsHost, name: string, args: unknown): boolean {
  const may = accessOf(host.session);
  if (may && (EDIT_TOOLS.has(name) || BASH_TOOLS.has(name)) && flowRefuses(may, name, judgedCommand(name, args, host.sessionConfig().workingDirectory) ?? '', {}, () => undefined)) return true;
  if (host.sessionConfig().permissionMode !== 'plan') return false;
  if (EDIT_TOOLS.has(name)) return true;
  if (!BASH_TOOLS.has(name)) return false;
  // (bash's path is judged as `cd <path> && <command>`, as its card shows it)
  const command = judgedCommand(name, args, host.sessionConfig().workingDirectory);
  return command === null || !isReadOnlyCall(name, command);
}

/** What a hook's yes never settles: money, accounts, a card that is the user's own (ApproveOptions.userOnly, a file of rules) and a protected path */
const mayHookAllow = (d: Exclude<ApprovalDecision, { kind: 'allow' | 'refuse' }>, opts: ApproveOptions): boolean =>
  !opts.userOnly && !USER_ONLY_CARDS.has(opts.browser?.card ?? '') && (d.kind === 'sandbox' || (!(d.kind === 'ask' && d.firm) && !PROTECTED_REASONS.has(d.reason ?? '')));

const WHO: Partial<Record<PermissionPath, DeniedBy>> = { refused: 'mode', card: 'user', check: 'check', hook: 'hook' };

/**
 * Decides, per permission mode, whether an action runs, asks, or is refused (the rules are in agent/permissions.ts).
 * `hookAllowed`: a PreToolUse hook allowed the call, so no card is shown and no check runs (but what the mode refuses
 * outright, plan mode's edits, stays refused, and mayHookAllow has the cards that come up all the same). 'rule', 'card':
 * the user allowed the call on the card of an ask rule or a hook, which stands for this one too; an ask rule's for no browser
 * card. A PermissionRequest hook is asked where a card would come up (decision-hooks.ts). In Auto mode what the rules do not settle goes to the safety check (autoCheck); `call` is the tool
 * call it belongs to.
 */
export function requestApproval(host: ApprovalsHost, name: string, detail: string, target?: string, opts: ApproveOptions = {}, hookAllowed: Allowed = false, call?: CallRef): Promise<ApprovalResult> {
  const cfg = host.sessionConfig();
  const inside = cfg.permissionMode === 'auto' && BASH_TOOLS.has(name) ? policy.why('sandbox') : null;
  const decided = () => decideCall(host, name, detail, target, opts, hookAllowed, call);
  if (!inside) return decided();
  return insideOnly(host, cfg, name, opts, inside, decided).then((r) => {
    if (!r.ok && r.notAllowed) host.decisions.note(call?.id, { ok: false, by: 'organisation', rule: policy.key(r.notAllowed) });
    return r;
  });
}

function decideCall(host: ApprovalsHost, name: string, detail: string, target: string | undefined, opts: ApproveOptions, hookAllowed: Allowed, call?: CallRef): Promise<ApprovalResult> {
  const cfg = host.sessionConfig();
  // The shell sandbox's probe runs once per app, before the first bash call it may apply to is decided
  if (name === 'bash' && !onMachine(cfg.workingDirectory) && sandboxSettings(cfg.sandbox).enabled && sandboxHostNow() === undefined) return probeSandbox().then(() => host.requestApproval(name, detail, target, opts, hookAllowed, call));
  const mode = cfg.permissionMode;
  // The rules judge a path as it is on the machine the session works on; what the user agreed to is kept per folder and machine
  const cwd = localPart(cfg.workingDirectory);
  const st = host.autoState();
  // Timing: how the question was settled (agent/perf.ts). `before`: an answer the user gave earlier this session decided it
  const probe = call?.timing?.permission();
  let before = false;
  // Only an organisation's allow rules count (permissions/rules.ts leaves the others out): no lasting yes of the user's does
  const theirs = policy.why('rule') !== null;
  const seen = (yes: boolean) => {
    if (!yes || theirs) return false;
    before = true;
    return true;
  };
  // (sandbox: whether this call may run in the shell sandbox; agent/permissions.ts decides when it does)
  // The project's saved rules, with those the user agreed to for the skills in use (read as they are now: an answer
  // given while this call waited counts)
  const saved = cfg.allowRules?.[projectFolder(cfg.workingDirectory)];
  const agreed = () => (theirs ? [] : host.skillUse.rules(host.getConfig().skillTools));
  const withSkills = (skillRules: string[]): StoredRules | undefined => (skillRules.length ? { ...saved, allow: [...(saved?.allow ?? []), ...skillRules] } : saved);
  const box = sandboxSettings(cfg.sandbox);
  const sites = sitesOf(box.allowSites);
  // (only: with these saved rules and no others, to say which one let the call run)
  const decide = (auto: AutoLevel, sandbox = name === 'bash' && host.sandboxOn(cfg), skillRules = agreed(), only?: { project: StoredRules; files: FileRules }) =>
    decideApproval(name, detail, target, opts, {
      mode,
      auto,
      sandbox,
      loopback: box.loopback,
      sites,
      may: accessOf(host.session),
      cwd,
      folders: cfg.folders,
      rules: only ? only.project : withSkills(skillRules),
      global: only ? only.files : cfg.permissions,
      mcp: () => host.mcp?.lookup(name),
      allowed: {
        mcp: (server) => seen(host.sessionSet(host.mcpAllowed).has(server)),
        reason: (reason) => seen(host.sessionSet(host.allowedReasons).has(reason)),
        program: (program) => seen(host.sessionSet(host.allowedPrograms).has(program)),
        custom: (key) => seen(host.sessionSet(host.allowedCustom).has(key)),
      },
    });
  // `by`: what settled it, for the audit log (a person's answer is noted where it is given)
  const done = (path: PermissionPath, r: ApprovalResult, by?: DecidedBy, rule?: string): ApprovalResult => {
    probe?.settle(path, r.ok);
    const why = !r.ok && wasNotRun(r.message ?? '') ? 'stop' : by;
    if (why) host.decisions.note(call?.id, { ok: r.ok, by: why, ...(rule ? { rule } : {}) });
    return r.ok || r.by ? r : { ...r, by: WHO[path] };
  };
  const allowedPath = (): PermissionPath => (before ? 'allowed_before' : mode !== 'bypass' && (name === 'bash' || name === 'terminal_run') && isReadOnlyCall(name, detail) ? 'read_only' : 'rule');
  const settle = async (d: ApprovalDecision, auto = level()): Promise<ApprovalResult> => {
    if (d.kind === 'refuse') return done('refused', { ok: false, message: d.message }, d.by ?? 'mode', d.rule);
    if (d.kind === 'sandbox') {
      const plan = await host.sandboxPlan(cfg, d.readOnly);
      // (a profile that cannot be built: decided again as without the sandbox)
      return plan ? done('sandbox', { ok: true, sandbox: plan }, 'sandbox') : settle(decide(level(), false));
    }
    if (d.kind !== 'ask') {
      const path = allowedPath();
      const rule = path === 'allowed_before' ? null : rulesBehind(withSkills(agreed()), cfg.permissions, (project, files) => decide(auto, undefined, [], { project, files }).kind === 'allow');
      return done(path, { ok: true }, path === 'allowed_before' ? 'earlier answer' : (rule?.by ?? 'mode'), rule?.rule);
    }
    const said = await permissionHooks(host, { name, args: call?.args, id: call?.id }, { text: detail, reason: d.reason }, mayHookAllow(d, opts));
    if (said) return done('hook', said);
    if (host.opts.unattended && opts.unattendedRuns) return done(allowedPath(), { ok: true }, 'mode');
    if (host.opts.unattended) {
      const rules = d.custom || opts.browser || theirs ? [] : rulesThatAllow(name, detail, target, cwd, (allow) => decide(level(), false, [...agreed(), ...allow]).kind === 'allow', cfg.folders);
      return done('refused', refuseUnattended(host, name, detail, d.reason, call?.id, rules), 'nobody');
    }
    // The card of a call before it in the reply asked for this one too
    const given = d.custom ? host.together.take(call?.id, detail) : null;
    if (given) {
      host.decisions.note(call?.id, { ok: given.ok, by: 'person', from: given.from, scope: 'once' });
      return done('card', given.ok ? { ok: true } : { ok: false, message: DENIED });
    }
    const session = d.custom && opts.sessionKey && opts.sessionLabel ? { key: opts.sessionKey, label: opts.sessionLabel } : undefined;
    // The card also offers the list of a skill in use when it covers this call
    const skill = d.custom || opts.browser || theirs ? null : host.skillUse.offer(host.getConfig().skillTools, (rules) => decide(level(), false, rules).kind === 'allow');
    // A file of another repository: the card offers to work there too, rather than to allow writes anywhere
    const elsewhere = EDIT_TOOLS.has(name) && target ? leadsOut(target, cwd, cfg.folders) : null;
    const folder = !theirs && !d.custom && d.reason === OUTSIDE_REASON && EDIT_TOOLS.has(name) && target && cwd === cfg.workingDirectory ? repositoryOf(elsewhere ?? target, cwd) : null;
    // (from outside every space alone: what one customer's window shows names no other customer)
    const whose = d.reason === SPACE_REASON && !spaceName() && target ? spacesOf(realish(path.resolve(cwd, target))) : [];
    const note = [whose.length ? `The space${whose.length > 1 ? 's' : ''} ${whose.join(' and ')} work${whose.length > 1 ? '' : 's'} there.` : '', elsewhere ? `This is a link to ${tilde(elsewhere)}.` : '', opts.note].filter(Boolean).join(' ');
    const answer = await host.ask(name, detail, mode, d.reason, d.programs, d.custom, opts.browser, session, probe, call?.id, opts.sandboxBlock?.line, skill ?? undefined, folder ?? undefined, note || undefined, d.custom ? opts.together : undefined, { change: opts.change, flow: d.custom ? opts.flow : undefined });
    if (answer.ok && opts.sandboxBlock && call) host.sandboxBy.set(call.id, 'user');
    return done('card', answer);
  };
  const onceKey = opts.browser ? (CHECKED_BROWSER_CARDS.has(opts.browser.card) ? browserActionKey(name, detail, opts.browser) : null) : opts.custom ? null : actionKey(name, detail);
  // What the rules settle at once (run, refuse, a hook's allow, a blocked action the user allowed), or null when a
  // card or the safety check must decide
  const atOnce = (decision: ApprovalDecision): Promise<ApprovalResult> | null => {
    if (decision.kind === 'refuse' || decision.kind === 'allow') return settle(decision);
    // A firm card (a write to the file that holds the permission rules) is the user's alone: no hook, no earlier Allow
    if (decision.kind === 'ask' && decision.firm) return null;
    // (an Allow on an ask rule's card does not answer a browser card: site approvals stay the browser's; nor does any yes
    // given before the repository's programs were named answer for them)
    if (hookAllowed && !(decision.kind === 'ask' && decision.names) && (hookAllowed === true ? mayHookAllow(decision, opts) : !(hookAllowed === 'rule' && opts.browser) && !USER_ONLY_CARDS.has(opts.browser?.card ?? ''))) return Promise.resolve(done('hook', { ok: true }, 'hook'));
    // An action Auto mode blocked and the user then allowed runs once, without the check or a card (a browser action
    // by its card, site and first line, a page script also by its code: the model's reason under it may differ on the retry)
    if (onceKey && host.sessionSet(host.autoAllowed).delete(onceKey)) return Promise.resolve(done('allowed_before', { ok: true }, 'earlier answer'));
    // The shell sandbox needs no card and no check (a hook's allow and an Allow after a block run outside, above)
    if (decision.kind === 'sandbox') return settle(decision);
    return null;
  };
  const level = (): AutoLevel => (mode !== 'auto' ? 'guard' : st.paused ? 'paused' : st.unavailable ? 'guard' : 'check');
  const first = atOnce(decide(level()));
  if (first) return first;
  // A card or the check: one at a time across calls that run together, each decided again when its turn comes, so
  // an answer given meanwhile ("for this session"), a pause or a block count weighs as it would one call at a time
  return host.inLane(async () => {
    if (host.abortController?.signal.aborted) return done('card', { ok: false, message: notRun(host.abortController.signal) });
    before = false;
    const decision = decide(level());
    const now = atOnce(decision);
    if (now) return now;
    if (decision.kind !== 'classify') return settle(decision);
    const action: ClassifiedAction = { name, detail, args: call?.args, callId: call?.id, ...(opts.browser ? { browser: browserFacts(detail, opts.browser) } : {}), ...(opts.sandboxBlock ? { sandbox: { kind: opts.sandboxBlock.kind, ...(sites.length ? { sites: true } : {}) } } : {}), ...(decision.starts ? { starts: true } : {}) };
    const target = classifierTarget(cfg);
    const checker = safetyChecker(host, action, target && modelChecker(target, (src, usage, info) => host.charge(src, usage, info)), mayHookAllow(decision, opts));
    if (!checker) {
      // No model can run the check: the rule guard and its cards, as before Auto mode had a check
      host.autoNotice('model', "No model for Auto mode's check: risky actions ask instead.");
      return settle(decide('guard'), 'guard');
    }
    let asked = false;
    const instead = () => {
      asked = true;
      return settle(decide('guard'), 'guard');
    };
    const r = await host.autoCheck(checker, cfg, action, instead, { key: onceKey ?? actionKey(name, detail), browser: opts.browser }, probe);
    if (r.ok && opts.sandboxBlock && call && !host.sandboxBy.has(call.id)) host.sandboxBy.set(call.id, 'check');
    return done('check', r, asked ? undefined : 'check');
  });
}

/**
 * A card nobody would answer (`silo run`): the action is refused at once and told to the run, with the rules that would
 * let it through. Auto mode learns nothing from it: the user said neither yes nor no.
 */
function refuseUnattended(host: ApprovalsHost, name: string, detail: string, reason: string | null, callId?: string, allow: string[] = []): ApprovalResult {
  const action: RefusedAction = { tool: name, action: actionLine(name, undefined, detail), by: 'nobody', ...(reason ? { reason } : {}), ...(allow.length ? { allow } : {}) };
  host.refusedLast = { ...(callId ? { callId } : {}), action };
  host.opts.unattended?.(action, callId);
  return { ok: false, message: UNATTENDED, by: 'unattended' };
}

/**
 * Shows an approval card and waits for its answer. A custom card has Allow once and Deny, plus `session.label` when
 * the tool offers a "for this session" answer for its key.
 */
export function ask(host: ApprovalsHost, name: string, detail: string, mode: PermissionMode, reason: string | null, programs: string[], custom = false, browser?: BrowserApproval, session?: { key: string; label: string }, probe?: PermissionProbe, callId?: string, sandboxLine?: string, skill?: SkillOffer, folder?: string, note = browser?.note, together?: OneCard, shows?: CardShows): Promise<ApprovalResult> {
  if (host.opts.unattended) {
    host.decisions.note(callId, { ok: false, by: 'nobody' });
    return Promise.resolve(refuseUnattended(host, name, detail, reason, callId));
  }
  const id = randomUUID();
  const learn = { tool: name, key: learnKey(name, programs, browser, session?.key), line: actionLine(name, undefined, detail) };
  host.notifyHook('permission_prompt', `Silo Harness needs your permission to use ${claudeToolName(name)}`);
  // A browser card names its kind and site for the renderer's wording; its note, or the tool's, is the card's amber line
  const extra = { ...(note ? { note } : {}), ...(browser ? { browser: { card: browser.card, site: browser.site.display } } : {}), ...(shows?.change ? { change: shows.change } : {}), ...(shows?.flow ? { flow: shows.flow } : {}) };
  // The call the card belongs to, so the window puts it on that call's row when several run; after a sandbox block,
  // the line of the command's output that showed it (plain text, for the person only)
  const owner = { ...(callId ? { callId } : {}), ...(sandboxLine ? { sandboxLine } : {}) };
  probe?.cardShown();
  // Only an organisation's rules count, or edits "for this session" are a mode it does not allow: the card has no
  // lasting answer, and says why
  const once = policy.why('rule') ?? (EDIT_TOOLS.has(name) && !reason && mode === 'ask' ? policy.why('mode', 'acceptEdits') : null);
  const answered = (resolve: (r: ApprovalResult) => void) => (r: ApprovalResult) => {
    probe?.cardAnswered();
    resolve(r);
  };
  if (custom) {
    // Allow and Deny (and the tool's own "for this session" answer): the renderer hides the buttons whose label is empty.
    return new Promise((resolve) => {
      host.pendingApprovals.set(id, { resolve: answered(resolve), callId, name, programs, reason, custom: true, browser, learn, ...(session ? { sessionKey: session.key } : {}), ...(together ? { others: together.calls } : {}) });
      host.emit({ type: 'approval_request', id, name, detail: together?.detail ?? detail, ...(together ? { list: together.list } : {}), mode, ...(reason ? { reason } : {}), alwaysLabel: (!once && session?.label) || '', projectLabel: '', ...(once && session ? { once } : {}), ...extra, ...owner });
    });
  }
  // What may be allowed of a command: `npm test`, not all of npm (permissions/rule-offer.ts)
  const cfg = host.sessionConfig();
  const cwd = localPart(cfg.workingDirectory);
  const offers = BASH_TOOLS.has(name) && (!reason || NAMED_REASONS.has(reason)) ? offersFor(detail, cdStays(detail, cwd, cfg.folders)) : undefined;
  const labels = once ? { alwaysLabel: '', projectLabel: '' } : approvalLabels(name, reason, programs, browser?.card === 'site' ? browser.site : undefined, folder && shortFolder(folder), host.mcp?.names(name)?.server, offers);
  const { alwaysLabel } = labels;
  // (no saved rule covers a line with $(…) or a here-document in it: that answer would not hold)
  const projectLabel = offers && opaqueCommand(detail) ? '' : labels.projectLabel;
  return new Promise((resolve) => {
    host.pendingApprovals.set(id, { resolve: answered(resolve), callId, name, programs, reason, browser, learn, ...(offers !== undefined ? { offers: offers?.map(offerKey) ?? [] } : {}), ...(skill ? { skill } : {}), ...(folder ? { folder } : {}) });
    host.emit({ type: 'approval_request', id, name, detail, mode, reason: reason ?? undefined, alwaysLabel, projectLabel, ...(once ? { once } : {}), ...extra, ...owner, ...(skill ? { skill: { name: skill.name, tools: skill.tools } } : {}) });
  });
}

/** submit_plan: store the plan on the session, tell the renderer, and end the run after this turn. */
export function submitPlan(host: ApprovalsHost, title: string, markdown: string): PlanInfo {
  const plan: PlanInfo = { id: randomUUID(), title: clip(title.trim() || 'Plan', 80), markdown: markdown.trim(), status: 'proposed', createdAt: Date.now() };
  host.session.plans ??= {};
  host.session.plans[plan.id] = plan;
  host.planSubmitted = true;
  host.emit({ type: 'plan_proposed', plan });
  return plan;
}

/** Marks the current session's plan approved (build, with the text as the user `edited` it) or rejected (keep planning). The caller changes the mode and starts the build. */
export function respondPlan(host: ApprovalsHost, id: string, decision: 'build-ask' | 'build-acceptEdits' | 'keep', edited = ''): PlanInfo {
  const plan = host.session.plans?.[id];
  if (!plan) throw new Error('No such plan in this conversation.');
  if (plan.status !== 'proposed') throw new Error('This plan was already decided.');
  plan.status = decision === 'keep' ? 'rejected' : 'approved';
  plan.decidedAt = Date.now();
  // Built as the user changed it: the model reads that text with the go-ahead (runtime.ts)
  if (decision !== 'keep' && edited.trim() && edited.trim() !== plan.markdown) Object.assign(plan, { proposed: plan.markdown, markdown: edited.trim() });
  host.store.save(host.session, false);
  return plan;
}
