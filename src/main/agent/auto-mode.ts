import { randomUUID } from 'node:crypto';
import type { AgentEvent, AppConfig, CheckVerdictWord } from '../../shared/types';
import type { AutoBlock } from '../../shared/auto-mode';
import { onMachine, sitesOf } from '../platform';
import { callSource, errorMessage, isConnectionError, type CallInfo, type CallSource, type Usage } from '../providers';
import type { Session, SessionStore } from '../sessions';
import type { ApprovalResult, BrowserApproval } from '../tools';
import { actionDetails, actionKey, actionLine, allowedNote, blockedResult, PAUSE_IN_A_ROW, PAUSE_TOTAL, probeSandbox, realish, sandboxableFolder, sandboxHostNow, sandboxSettings, UNAVAILABLE_REASON } from '../permissions';
import { CLASSIFIER_TIMEOUT_MS, candidateRefused, classifierRequest, classifierTarget, isModelRefusal, parentsOf, parseVerdict, runClassifier, type ClassifiedAction, type ClassifierTarget, type Verdict } from './classifier';
import { answerText, forCheck, type LearnedStore } from './learned';
import { INTERRUPTED } from './approval-keys';
import type { PermissionProbe } from './perf';
import type { AgentOptions, AutoState } from './agent';

export interface AutoModeHost {
  session: Session;
  abortController: AbortController | null;
  allowedSites: Map<string, Set<string>>;
  autoStates: Map<string, AutoState>;
  autoBlocks: Map<string, Map<string, { block: AutoBlock; key: string; learn: { tool: string; key: string; line: string } }>>;
  autoAllowed: Map<string, Set<string>>;
  autoNotes: Map<string, string[]>;
  sandboxOff: Set<string>;
  running: boolean;
  compacting: boolean;
  readonly getConfig: () => AppConfig;
  readonly store: SessionStore;
  readonly emit: (ev: AgentEvent) => void;
  readonly opts: AgentOptions;
  sessionSet(map: Map<string, Set<string>>): Set<string>;
  autoState(): AutoState;
  autoNotice(kind: string, message: string): void;
  learnedStore(): LearnedStore | null;
  learnAnswer(learn: { tool: string; key: string; line: string } | undefined, decision: 'allow' | 'deny'): void;
  learnedLines(cfg: AppConfig): string[];
  autoBlock(action: ClassifiedAction, reason: string, key?: string): ApprovalResult;
  sessionMap<V>(map: Map<string, Map<string, V>>): Map<string, V>;
  sessionList<V>(map: Map<string, V[]>): V[];
  charge(src: CallSource | null, usage: Usage, info: CallInfo): void;
}

// ---------- The shell sandbox ----------

/** bash says it runs in the sandbox (and takes outside: true) while the setting is on and the probe has not failed; 'sites': with websites it may reach; 'there': on another machine, where there is none */
export function sandboxOffered(host: AutoModeHost, cfg: AppConfig): boolean | 'sites' | 'there' {
  if (onMachine(cfg.workingDirectory)) return 'there';
  const box = sandboxSettings(cfg.sandbox);
  if (!box.enabled || process.platform !== 'darwin') return false;
  void probeSandbox();
  return sandboxHostNow() !== null && (sitesOf(box.allowSites).length ? 'sites' : true);
}

/** The sandbox can run this session's bash calls: on in the user's settings, the probe worked, the profile has not failed this session, and the folder can be sandboxed. */
export function sandboxOn(host: AutoModeHost, cfg: AppConfig): boolean {
  if (onMachine(cfg.workingDirectory) || !sandboxSettings(cfg.sandbox).enabled || !sandboxHostNow() || host.sandboxOff.has(host.session.id)) return false;
  return sandboxableFolder(realish(cfg.workingDirectory));
}

// ---------- Auto mode ----------

export function autoState(host: AutoModeHost): AutoState {
  let st = host.autoStates.get(host.session.id);
  if (!st) {
    st = { inARow: 0, total: 0, paused: false, reached: false, unavailable: false, noticed: new Set() };
    host.autoStates.set(host.session.id, st);
  }
  return st;
}

/** A one-line notice, once per session for each kind. */
export function autoNotice(host: AutoModeHost, kind: string, message: string): void {
  const st = host.autoState();
  if (st.noticed.has(kind)) return;
  st.noticed.add(kind);
  host.emit({ type: 'error', kind: 'notice', message });
}

/**
 * Auto mode's safety check on one action: allowed, it runs; blocked, the agent reads why (and the window shows the
 * quiet line). Fails closed: an error, a timeout or an answer that is not one blocks. Only when the model cannot be
 * reached before it ever answered does the session fall back to the rule guard (`fallback`) until its next run.
 * A browser action (`on.browser`) has a third answer, ask, which shows its card (`fallback`) without counting toward
 * the pause, and a check that fails shows the card too: it is never allowed because the check could not run. An
 * allowed site card allows the site for the session, as the user's "for this session" does; an act on a sensitive
 * page and page script are checked each time. `on.key` is what the user's Allow on a block lets through once.
 */
export async function autoCheck(host: AutoModeHost, checker: ClassifierTarget, cfg: AppConfig, action: ClassifiedAction, fallback: () => Promise<ApprovalResult>, on: { key: string; browser?: BrowserApproval }, probe?: PermissionProbe): Promise<ApprovalResult> {
  const st = host.autoState();
  const signal = host.abortController?.signal;
  const browser = on.browser;
  let verdict: Verdict | null = null;
  const checkAt = Date.now();
  probe?.checkStarted();
  // The window shows the call as being checked (not as running) until the verdict; the history log keeps the end
  const callId = action.callId;
  host.emit({ type: 'check_status', ...(callId ? { id: callId } : {}), running: true });
  const checked = (said: CheckVerdictWord, timedOut = false) =>
    host.emit({ type: 'check_status', ...(callId ? { id: callId } : {}), running: false, ms: Math.max(0, Date.now() - checkAt), verdict: said, ...(timedOut ? { timedOut: true } : {}) });
  try {
    const ask = (t: ClassifierTarget) => {
      const sent = Date.now();
      return runClassifier(t, classifierRequest(host.session, cfg, action, host.learnedLines(cfg), undefined, parentsOf(host.session, (id) => host.store.get(id))), signal, undefined, (usage) => host.charge(callSource(t.cfg), usage, { for: 'check', ms: Date.now() - sent }));
    };
    let raw: string;
    try {
      raw = await ask(checker);
    } catch (err) {
      // The faster default model is one this key may not use, or is not there: the session's own model checks
      // instead, now and until the app restarts. Nothing is allowed without a verdict either way.
      if (!checker.candidate || !isModelRefusal(err) || signal?.aborted) throw err;
      candidateRefused.add(checker.candidate);
      const own = classifierTarget(cfg);
      if (!own || own.candidate) throw err;
      console.warn(`[auto] ${checker.label} is not available to this key; the check runs on ${own.label}`);
      raw = await ask(own);
    }
    st.reached = true;
    verdict = parseVerdict(raw, { ask: !!browser });
    probe?.checkEnded(verdict?.decision ?? 'error');
    checked(signal?.aborted ? 'stopped' : (verdict?.decision ?? 'error'));
    if (!verdict) console.warn('[auto] the safety check gave no decision:', raw.slice(0, 200));
  } catch (err) {
    const timedOut = !signal?.aborted && ((err as { name?: string })?.name === 'TimeoutError' || Date.now() - checkAt >= CLASSIFIER_TIMEOUT_MS - 250);
    probe?.checkEnded('error', timedOut);
    checked(signal?.aborted ? 'stopped' : 'error', timedOut);
    if (signal?.aborted) return { ok: false, message: INTERRUPTED };
    if (!isConnectionError(err)) st.reached = true;
    else if (!st.reached) {
      st.unavailable = true;
      host.autoNotice('reach', `Auto mode's check could not reach ${checker.label}: risky actions ask instead.`);
      return fallback();
    }
    console.warn('[auto] the safety check failed:', errorMessage(err));
  }
  if (signal?.aborted) return { ok: false, message: INTERRUPTED };
  if (verdict?.decision === 'allow') {
    st.inARow = 0;
    if (browser?.card === 'site' && browser.site.origin) host.sessionSet(host.allowedSites).add(browser.site.origin);
    return { ok: true };
  }
  // A browser action the check left to the user, or could not decide: the card, as without the check
  if (browser && verdict?.decision !== 'block') return fallback();
  return host.autoBlock(action, verdict?.reason || UNAVAILABLE_REASON, on.key);
}

/** Where Auto mode's answers are kept: the option, else the app's service (none in bare tests). */
export function learnedStore(host: AutoModeHost): LearnedStore | null {
  if (host.opts.learned !== undefined) return host.opts.learned;
  return host.opts.app?.service<LearnedStore>('auto-learned') ?? null;
}

/** Records the user's answer, unless learning is off (Settings → Permissions → Auto mode). Only the user's clicks reach here. */
export function learnAnswer(host: AutoModeHost, learn: { tool: string; key: string; line: string } | undefined, decision: 'allow' | 'deny'): void {
  if (!learn || host.getConfig().autoMode?.learn === false) return;
  try {
    host.learnedStore()?.record({ ...learn, decision });
  } catch (err) {
    console.warn('[auto] could not record the answer:', errorMessage(err));
  }
}

/** The user's earlier answers the check is given, one line each (none while learning is off). */
export function learnedLines(host: AutoModeHost, cfg: AppConfig): string[] {
  if (cfg.autoMode?.learn === false) return [];
  try {
    return forCheck(host.learnedStore()?.all() ?? []).map(answerText);
  } catch {
    return [];
  }
}

/** Records a block, tells the window, pauses Auto mode after too many, and returns what the agent reads. */
export function autoBlock(host: AutoModeHost, action: ClassifiedAction, reason: string, key = actionKey(action.name, action.detail)): ApprovalResult {
  const st = host.autoState();
  st.inARow++;
  st.total++;
  const id = action.callId || `block_${randomUUID()}`;
  const block: AutoBlock = { id, sessionId: host.session.id, name: action.name, what: actionLine(action.name, action.args, action.detail), ...actionDetails(action.name, action.args), reason, at: Date.now() };
  host.sessionMap(host.autoBlocks).set(id, { block, key, learn: { tool: action.name, key: action.browser ? action.browser.siteKey ?? action.browser.site : '', line: block.what } });
  host.emit({ type: 'auto_blocked', block: { ...block } });
  if (!st.paused && (st.inARow >= PAUSE_IN_A_ROW || st.total >= PAUSE_TOTAL)) {
    st.paused = true;
    host.autoNotice('paused', st.inARow >= PAUSE_IN_A_ROW ? `Auto mode paused after ${PAUSE_IN_A_ROW} blocks in a row: actions ask again.` : `Auto mode paused after ${PAUSE_TOTAL} blocks: actions ask again.`);
  }
  return { ok: false, message: blockedResult(reason) };
}

/**
 * Allows an action Auto mode blocked in this session: it runs once, without the check, when the agent tries it again,
 * and the agent is told it may (before its next model call, or at the start of the next run). False when the block
 * is not one of this app session's.
 */
export function allowBlocked(host: AutoModeHost, id: string): { ok: boolean; error?: string } {
  const rec = host.autoBlocks.get(host.session.id)?.get(id);
  if (!rec) return { ok: false, error: 'This block is from before the app started; ask the agent to try again.' };
  if (rec.block.allowed) return { ok: true };
  rec.block.allowed = true;
  host.sessionSet(host.autoAllowed).add(rec.key);
  host.learnAnswer(rec.learn, 'allow');
  // The user's Allow ends a run of blocks, as an action the check allows does
  host.autoState().inARow = 0;
  const note = allowedNote(rec.block.what);
  if (host.running || host.compacting) host.sessionList(host.autoNotes).push(note);
  else {
    host.store.append(host.session, { role: 'user', content: note });
    host.store.save(host.session, false);
  }
  host.emit({ type: 'auto_allowed', id });
  return { ok: true };
}

/** The notes about allowed blocks, into the conversation before the next model call. */
export function flushAutoNotes(host: AutoModeHost): void {
  const notes = host.autoNotes.get(host.session.id);
  if (!notes?.length) return;
  host.autoNotes.delete(host.session.id);
  for (const content of notes) host.store.append(host.session, { role: 'user', content });
}

export function sessionMap<V>(host: AutoModeHost, map: Map<string, Map<string, V>>): Map<string, V> {
  let m = map.get(host.session.id);
  if (!m) {
    m = new Map();
    map.set(host.session.id, m);
  }
  return m;
}

export function sessionList<V>(host: AutoModeHost, map: Map<string, V[]>): V[] {
  let l = map.get(host.session.id);
  if (!l) {
    l = [];
    map.set(host.session.id, l);
  }
  return l;
}
