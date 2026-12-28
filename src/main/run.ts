// The other entry of src/main: one run without the window, for scripts and CI (`silo run`, bin/silo.js). It builds the
// same App the window does (its providers, tools, skills, MCP servers, hooks and permission rules) without the parts that
// need a window or somebody to answer, sends one message and hands back what came of it. Nothing here may load
// Electron, and nothing of the app's is written: config.json, its sessions and what Auto mode learned stay as they are.
// A run keeps its own conversation in <dataDir>/runs/<run>, for --resume.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AgentEvent, AppConfig, PermissionMode, RefusedAction, RunEndReason, SessionGoal, SiloFlowEvent, SiloFlowOptions, SiloFlowResult, SiloRunEvent, SiloRunOptions, SiloRunResult } from '../shared/types';
import { changesText, checkedBy, limitText, MAX_GOAL_CHARS, newGoal, overLimit, raiseIt, Refusals, unpricedNote } from './agent';
import type { AppHost, SubagentsService } from './app';
import { agreedInCopy, type CopyOf, normalizeConfig, policy, readStoredConfig, rulesAsIn, settingsLayer } from './config';
import { CHANGED, changedOf, commandRuns, commandUser, drive, findCommandRun, FlowError, flowNamed, inApp, KEEP_FLOW_RUNS, lockRun, modeOfRun, newCommandRun, nextStep, pluginOf, readRecord, recordAs, recordedRun, type RecordFormat, type RecordsWritten, removePast, runsIn, signedText, toAgree, toldFiles, writeRecord, writeRecords } from './flows';
import { setupFlows } from './flows/setup';
import { headlessApp, ruleNotices, serverNotices } from './headless';
import { actionLine, EDIT_TOOLS, modeWords, narrower, parseRule, probeSandbox, sandboxSettings } from './permissions';
import { agentSession, hideKnown, scrub, shellWord, siloCommand, tilde } from './platform';
import { mostRuns, sayGone } from './records';
import { tidyRecords } from './records/setup';
import { type AgentFile, agentsOn, findAgent, insteadOf, loadAgents, loadSkills, unknownCommand, withFolder } from './workspace';
import { callSource, errorLine, errorMessage, inTerminal, providerNames, resolveProvider, useChatGptFile, withModel } from './providers';
import { clip, type Session, SessionStore, type Turn } from './sessions';
import { agentNamed } from './subagents/setup';
import { ANSWER_MISSING, ANSWER_NOTE, answerTool, type AnswerTool, keepSecretsFromCommands, savedOutputDir, saveOutput } from './tools';

/** What `--mode` takes */
export const RUN_MODES: PermissionMode[] = ['ask', 'acceptEdits', 'auto', 'plan', 'bypass'];
/** How many runs are kept for --resume, when your settings do not say for how long (retention.runsDays) */
const KEEP_RUNS = 50;
/** The most piped text that goes into the message; the rest is in a file the agent can read */
const MAX_PIPED = 40_000;
/** What a tool's result keeps in the event stream */
const MAX_OUTPUT = 4_000;
/** With a schema: how often the agent is asked for the answer when it ends without one that fits */
const ASK_AGAIN = 2;
/** After a stop, how long the run may take to end by itself */
const STOP_GRACE_MS = 10_000;

/** A run that cannot start: what is wrong, and whether it is how it was asked for (`usage`), what an organisation does not allow (`policy`) or how Silo is set up */
export class SiloRunError extends Error {
  constructor(message: string, readonly usage = false, readonly policy = false) {
    super(message);
  }
}

const refusedBy = (why: string): SiloRunError => new SiloRunError(why, false, true);

/** For a run in a copy of a project that keeps nothing beside the user's own runs (a try of a case: case-try.ts) */
export interface RunHost {
  /** The folder its conversations go into, which is there */
  keep: string;
  of: CopyOf;
  /** The app is built, and nothing is connected yet */
  ready(app: AppHost): void;
  /** Its MCP servers are there or not, and the work begins. Throws an Error when it must not. */
  begin(app: AppHost): void;
  /** A flow goes on past what a person has to sign, which this one approves: "the case claim-1042 (sign: approve)" */
  signs?: string;
}

const isDir = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

function checkedRules(list: 'allow' | 'deny', texts: string[] = []): string[] {
  for (const text of texts) {
    const parsed = parseRule(text, list);
    if ('error' in parsed) throw new SiloRunError(`--${list} "${text}": ${parsed.error}`, true);
  }
  return texts;
}

/** The config the app would use in this folder (config.json with the settings files over it), with what the run asks for */
export function runConfig(o: Omit<SiloRunOptions, 'prompt'>, of?: CopyOf): AppConfig {
  const closed = policy.why('run') ?? policy.why('mode', o.mode) ?? (o.allow?.length ? policy.why('rule') : null);
  if (closed) throw refusedBy(closed);
  checkedRules('allow', o.allow);
  checkedRules('deny', o.deny);
  if (of) settingsLayer.workIn(of);
  // settings.json may name the folder the app opens in; the run works in its own, with that folder's project settings
  const stored = readStoredConfig(path.join(o.dataDir, 'config.json'));
  const layered = settingsLayer.load({ ...(of ? agreedInCopy(stored, of) : stored), workingDirectory: o.cwd });
  const cfg = asSet(onModel(settingsLayer.recompute({ ...layered, workingDirectory: o.cwd }), o), o);
  const provider = resolveProvider(cfg);
  if (provider.refused) throw refusedBy(provider.refused);
  if (provider.error) throw new SiloRunError(`${inTerminal(provider)} "${siloCommand('doctor')}" shows what is set up.`);
  if (!provider.model) throw new SiloRunError(`No model is set for ${provider.label}: give one with --model.`, true);
  return asAsked(cfg, o, of);
}

function onModel(cfg: AppConfig, o: Omit<SiloRunOptions, 'prompt'>): AppConfig {
  const next = o.provider ? { ...cfg, provider: o.provider } : cfg;
  return o.model ? withModel(next, next.provider, o.model) : next;
}

/** `cfg` with what the run asks for beside its model. In a copy of a project, rules that name the project hold there */
function asAsked(cfg: AppConfig, o: Omit<SiloRunOptions, 'prompt'>, of?: CopyOf): AppConfig {
  const rules = of ? rulesAsIn(cfg.permissions ?? {}, of) : (cfg.permissions ?? {});
  const withThese = (list: 'allow' | 'deny') => [...new Set([...(rules[list] ?? []), ...(o[list] ?? [])])];
  return normalizeConfig({
    ...cfg,
    permissionMode: o.mode,
    // (the timing log is the app's file)
    timingLog: false,
    ...(o.maxTurns ? { maxTurns: o.maxTurns } : {}),
    limits: { ...cfg.limits, ...(o.maxUsd ? { usd: o.maxUsd } : {}), ...(o.maxTokens ? { tokens: o.maxTokens } : {}) },
    ...(o.sandbox ? { sandbox: { ...cfg.sandbox, enabled: true } } : {}),
    ...(o.mcp === false ? { mcpServers: {} } : {}),
    permissions: { ...rules, allow: withThese('allow'), deny: withThese('deny') },
  });
}

/** The same when an organisation's file changed under the run. What it sets goes over all of this (App.updateConfig), and is no error now */
const again = (o: Omit<SiloRunOptions, 'prompt'>, of?: CopyOf) => (cfg: AppConfig): AppConfig => asAsked(onModel(settingsLayer.recompute(cfg), o), o, of);

/** `cfg` with what an organisation sets put back; an option that asks for something else is an error, not a run that is unlike what was asked for */
function asSet(cfg: AppConfig, o: Omit<SiloRunOptions, 'prompt'>): AppConfig {
  const held = settingsLayer.hold(cfg);
  const model = (c: AppConfig) => resolveProvider(c).model;
  const kept = (change: Partial<AppConfig>, value: (c: AppConfig) => unknown): boolean => value(settingsLayer.hold({ ...cfg, ...change })) === value({ ...cfg, ...change });
  const limit = (field: 'usd' | 'tokens', n: number | undefined) => !n || kept({ limits: { ...cfg.limits, [field]: n } }, (c) => c.limits?.[field]);
  const other =
    o.provider && held.provider !== o.provider ? '--provider'
    : o.model && model(held) !== model(cfg) ? '--model'
    : o.maxTurns && !kept({ maxTurns: o.maxTurns }, (c) => c.maxTurns) ? '--max-turns'
    : !limit('usd', o.maxUsd) ? '--max-usd'
    : !limit('tokens', o.maxTokens) ? '--max-tokens'
    : o.sandbox && !kept({ sandbox: { ...cfg.sandbox, enabled: true } }, (c) => c.sandbox?.enabled) ? '--sandbox'
    : '';
  if (other) throw refusedBy(`${other}: your organisation sets this. Leave it out.`);
  return held;
}

/** The config, and the parts of the app that look at the machine once */
async function readyConfig(o: Omit<SiloRunOptions, 'prompt'>, of?: CopyOf): Promise<AppConfig> {
  useChatGptFile(path.join(o.dataDir, 'chatgpt.json'));
  const cfg = runConfig(o, of);
  if (o.sandbox && o.mode !== 'auto' && o.mode !== 'plan') throw new SiloRunError('--sandbox works with --mode auto and --mode plan; the other modes run no command they do not already allow.', true);
  if (sandboxSettings(cfg.sandbox).enabled && (o.mode === 'auto' || o.mode === 'plan') && (await probeSandbox()) === null) {
    // Asked for on the command line, a run without it would not be what was asked for
    if (o.sandbox) throw new SiloRunError('The shell sandbox does not work here (it needs macOS).');
  }
  return cfg;
}

// ---------- The runs kept for --resume ----------

const runsDir = (dataDir: string): string => path.join(dataDir, 'runs');
const RUN_NAME = /^\d{8}-\d{6}-[0-9a-f]{4,7}$/;

/** The runs kept, newest first (a name starts with when it began, in UTC) */
function runNames(dataDir: string): string[] {
  try {
    return fs.readdirSync(runsDir(dataDir)).filter((n) => RUN_NAME.test(n)).sort().reverse();
  } catch {
    return [];
  }
}

/** The run's own session (its sub-sessions are kept beside it) */
const mainSession = (store: SessionStore): Session | undefined => store.all().find((s) => s.messages.length > 0 && !s.parentId);
const storedSession = (dir: string): Session | undefined => mainSession(new SessionStore(dir));

/** The run `--resume` names; `last`: the newest one of this folder */
function findRun(o: SiloRunOptions): string {
  const names = runNames(o.dataDir);
  const found = o.resume === 'last' ? names.find((n) => storedSession(path.join(runsDir(o.dataDir), n))?.cwd === o.cwd) : names.find((n) => n === o.resume);
  if (!found || !storedSession(path.join(runsDir(o.dataDir), found))) throw new SiloRunError(o.resume === 'last' ? `No earlier run in ${o.cwd} to go on with.` : `There is no run ${o.resume} to go on with (the newest ${KEEP_RUNS} are kept).`, true);
  return found;
}

function newRun(dataDir: string, most: number): string {
  const old = runNames(dataDir).slice(most - 1);
  for (const name of old) fs.rmSync(path.join(runsDir(dataDir), name), { recursive: true, force: true });
  // To the millisecond: a script's runs may begin in the same second, and `last` is the newest
  const [seconds, ms] = new Date().toISOString().slice(0, 23).split('.');
  return `${seconds.replace(/[-:]/g, '').replace('T', '-')}-${ms}${randomBytes(2).toString('hex')}`;
}

// ---------- What the agent is told and what the caller sees ----------

/**
 * What was piped in, as the block an @-mentioned file comes in: data beside the message, which Auto mode's check does
 * not take for the user's words. A long one is cut, with the whole of it in a file.
 */
function pipedBlock(piped: string, run: string): string {
  const clean = (s: string) => s.replace(/<\/file>/g, '<\\/file>');
  if (piped.length <= MAX_PIPED) return `<file path="standard input">\n${clean(piped)}\n</file>`;
  const file = saveOutput(piped, { dir: savedOutputDir('piped-input'), sessionId: run, name: 'stdin.txt' });
  return `<file path="standard input" note="first ${MAX_PIPED} of ${piped.length} characters; all of it is in ${file}, use read_file for the rest">\n${clean(piped.slice(0, MAX_PIPED))}\n</file>`;
}

/** A call on one line: "npm test", "edit src/a.ts", "read_file src/a.ts" */
function callLine(name: string, args: unknown): string {
  const line = actionLine(name, args);
  if (line !== name || !args || typeof args !== 'object') return line;
  const a = args as Record<string, unknown>;
  const what = ['path', 'pattern', 'query', 'url', 'name', 'skill', 'title'].map((k) => a[k]).find((v) => typeof v === 'string' && v);
  return what ? `${name} ${clip(String(what).replace(/\s+/g, ' '), 160)}` : name;
}

/** The file of the agent --agent names */
function agentGiven(cwd: string, cfg: AppConfig, name: string): AgentFile {
  const all = loadAgents(cwd);
  if (findAgent(all, name) && !findAgent(agentsOn(all, settingsLayer.info().managed?.lists?.agentsOff), name)) throw refusedBy(`--agent: your organisation has turned off the agent ${name}.`);
  try {
    return agentNamed(cwd, cfg.agentsOff, name);
  } catch (err) {
    throw new SiloRunError(`--agent: ${errorMessage(err)}`, true);
  }
}

/** The mode of a run as the agent of `file`, which may ask for a tighter one and never for a looser; one that is allowed */
const modeAs = (asks: Array<{ mode?: PermissionMode } | undefined>, mode: PermissionMode): PermissionMode => policy.mode(asks.reduce((m, a) => (a?.mode ? narrower(m, a.mode) : m), mode));

const ENDED: Partial<Record<SiloRunResult['reason'], (cfg: AppConfig, o: SiloRunOptions, session: Session) => string>> = {
  max_turns: (cfg) => `Stopped at the turn limit (${cfg.maxTurns}); ${raiseIt('maxTurns', cfg.maxTurns, 'raise it with --max-turns')}.`,
  max_spend: (cfg, _o, session) => {
    const over = overLimit(session, cfg);
    const how = 'raise it with --max-usd or --max-tokens';
    return `Stopped at the spending limit (${limitText(cfg.limits)}); ${over ? raiseIt(over.key, over.of, how) : how}.`;
  },
  loop: () => 'Stopped: the model made the same call again and again with the same result.',
  timeout: (_cfg, o) => `Stopped after ${plural(Math.round((o.timeoutMs ?? 0) / 1000), 'second')} (--timeout).`,
  stopped: () => 'Stopped before it was done.',
  no_answer: () => 'The agent gave no answer that fits the schema.',
};

/** The folders of --add-dir, beside the one it works in */
function otherFolders(given: string[] = [], cwd: string): string[] {
  let folders: string[] = [];
  for (const f of given) {
    const next = withFolder(f, cwd, folders);
    if ('error' in next) throw new SiloRunError(`--add-dir: ${next.error}`, true);
    folders = next.folders;
  }
  return folders;
}

/**
 * One run. Resolves with what came of it, also when it failed on the way (`ok`, `error`); throws SiloRunError when it
 * could not start. `signal` stops it: the agent and what it started end, and the result says `stopped`.
 */
/** Where this ends up (a log, a comment) others may read it: no key the run used is in it */
const shown = <T extends object>(v: T): T => JSON.parse(hideKnown(JSON.stringify(v), 16)) as T;

export async function runSilo(o: SiloRunOptions, tell: (ev: SiloRunEvent) => void = () => {}, signal?: AbortSignal, host?: RunHost): Promise<SiloRunResult> {
  const onEvent = (ev: SiloRunEvent) => tell(shown(ev));
  if (!isDir(o.cwd)) throw new SiloRunError(`There is no folder ${o.cwd}.`, true);
  const cwd = fs.realpathSync(o.cwd);
  const folders = otherFolders(o.folders, cwd);
  o = { ...o, cwd };
  if (o.check !== undefined) {
    if (!o.check.trim()) throw new SiloRunError('--check: give the command that says whether the goal holds, e.g. --check "npm test".', true);
    o = { ...o, check: o.check.trim(), goal: o.goal ?? checkedBy(o.check.trim()) };
    if (!o.prompt.trim()) o = { ...o, prompt: o.goal! };
  }
  if (!o.prompt.trim()) throw new SiloRunError('Nothing to do: give a prompt.', true);
  if (o.goal !== undefined && (!o.goal.trim() || o.goal.length > MAX_GOAL_CHARS)) throw new SiloRunError(`--goal: say what must hold, in at most ${MAX_GOAL_CHARS} characters.`, true);
  const notInPlan = (what: string, instead = '') => {
    if (o.goal) throw new SiloRunError(`${o.check ? '--check' : '--goal'} needs a mode that does the work; ${what} only looks.`, true);
    if (o.schema !== undefined) throw new SiloRunError(`--schema needs a mode that answers; ${what} answers with a plan.${instead}`, true);
  };
  if (o.mode === 'plan') notInPlan('--mode plan', ' --mode ask (the default) only looks too.');
  if (o.agent !== undefined && o.resume) throw new SiloRunError('--agent is for a new run; one that is gone on with stays the agent it was.', true);
  let answer: AnswerTool | null = null;
  try {
    if (o.schema !== undefined) answer = answerTool(o.schema);
  } catch (err) {
    throw new SiloRunError(`--schema: ${errorMessage(err)}`, true);
  }
  let cfg = await readyConfig(o, host?.of);
  // A slip of the keys is not sent to the model; with a space before it, it is text
  const unknown = unknownCommand(o.prompt, loadSkills(cwd, o.appRoot), [], cfg.skillsOff);
  if (unknown) throw new SiloRunError(`${unknown} Put a space before it to send it as text.`, true);
  o = { ...o, prompt: o.prompt.trim() };
  const before = o.resume ? findRun(o) : undefined;
  // The agent it runs as, or ran as before. Its file may ask for a tighter mode than --mode, never for a looser one; what it
  // asked for at the start holds too, since the file may be gone, renamed or another one by now
  const was = before ? storedSession(path.join(runsDir(o.dataDir), before))?.agent : undefined;
  const file = o.agent !== undefined ? agentGiven(cwd, cfg, o.agent) : was ? findAgent(loadAgents(cwd), was.name) : undefined;
  const mode = modeAs([was, file], o.mode);
  if (mode === 'plan' && o.mode !== 'plan') notInPlan(`the agent "${(was ?? file)!.name}" is in Plan mode by its file${was?.mode === 'plan' || file?.mode === 'plan' ? '' : ' and what your organisation allows'}, which`);
  const run = before ?? (host ? path.basename(host.keep) : newRun(o.dataDir, mostRuns(cfg, KEEP_RUNS)));
  const sessionsDir = host?.keep ?? path.join(runsDir(o.dataDir), run);
  fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });

  /** Which sub-session an event is of; nothing for the run's own */
  const below = (sid: string): { session?: string } => (sid === id ? {} : { session: sid });
  const refusals = new Refusals({ cwd, line: callLine, tell: (sid, r, callId) => onEvent({ type: 'refused', ...(callId ? { id: callId } : {}), ...r, ...below(sid) }) });
  if (o.secrets === false) keepSecretsFromCommands();
  const app = headlessApp({ dataDir: o.dataDir, appRoot: o.appRoot, version: o.version, sessionsDir, config: cfg, again: again(o, host?.of), mcp: o.mcp, unattended: refusals.note, of: host?.of, audit: { source: host ? 'silo cases' : 'silo run', run, project: host?.of.dir, copy: o.audit } });
  if (host) host.ready(app);
  else tidyRecords(app);
  cfg = app.config();

  const earlier = o.resume ? mainSession(app.store) : undefined;
  if (earlier) earlier.cwd = cwd;
  const id = (earlier ? app.runtime.setForeground(earlier.id) : app.store.get(app.runtime.foregroundId())!).id;
  const session = app.store.get(id)!;
  if (folders.length) session.folders = folders;
  // A fixed title: no model call to make one up
  if (!session.titleLocked) Object.assign(session, { title: clip(o.prompt.replace(/\s+/g, ' ').trim(), 60), titleLocked: true });

  if (session.mode || mode !== o.mode) app.runtime.setMode(id, mode);
  if (before) app.runtime.tightenBelow(id, mode);
  // Given on the command line, they stand over what the agent of the run came with
  if (o.model || o.provider) delete session.model;
  if (o.maxTurns && session.agent) delete session.agent.maxTurns;
  if (o.goal) session.goal = newGoal(o.goal.trim(), Date.now(), o.check);
  if (answer) {
    // This session's alone: what its sub-sessions find comes back to it as text
    app.runtime.handTool(id, answer.tool);
    app.prompt.add('answer', ({ sessionId }) => (sessionId === id ? ANSWER_NOTE : ''), { perSession: true });
  }

  const subagents = app.service<SubagentsService>('subagents')!;
  let info = { run, folder: cwd, provider: '', model: '', mode };
  const started = Date.now();
  let ended: 'stopped' | 'timeout' | null = null;
  let accepted = false;
  /** Each message's turn (a goal's checks start more), which records what its files were */
  const turns: Turn[] = [];
  let plan = '';
  let lastError = '';
  const unpriced = (sid: string) => unpricedNote(app.configFor(sid), callSource(app.configFor(sid)));
  // A stop ends the wait for MCP servers at once, and the run itself, which gets a moment to end cleanly
  let grace: NodeJS.Timeout | undefined;
  let halted = () => {};
  let gaveUp = () => {};
  let late = false;
  const halt = new Promise<void>((resolve) => (halted = resolve));
  const overdue = new Promise<null>((resolve) => (gaveUp = () => ((late = true), resolve(null))));
  const stop = (why: 'stopped' | 'timeout') => {
    if (ended) return;
    ended = why;
    app.runtime.shutDown();
    halted();
    grace = setTimeout(gaveUp, STOP_GRACE_MS);
  };
  type RunEnd = Extract<AgentEvent, { type: 'run_end' }>;
  /** What the run's parts came to: one, and one more each time the answer had to be asked for */
  const ends: RunEnd[] = [];
  /** And the runs of its sub-sessions, whose calls and cost are the run's too */
  const theirs: RunEnd[] = [];
  let partOver: (ev: RunEnd) => void = () => {};
  /** Something is still to come to the session by itself: what it writes now is not its answer */
  const more = (): boolean => app.runtime.running().some((x) => x !== id) || app.runtime.agentFor(id).queue().length > 0;
  const told = (sid: string, state: 'running' | 'ended', reason?: RunEndReason) => {
    const s = app.store.get(sid);
    const at = app.configFor(sid);
    if (s) onEvent({ type: 'session', session: sid, title: s.title, state, ...(s.agent ? { agent: s.agent.name } : {}), model: resolveProvider(at).model, mode: at.permissionMode, ...(reason ? { reason } : {}) });
  };
  app.events.on((sid, ev) => {
    const own = sid === id;
    refusals.heard(sid, ev);
    switch (ev.type) {
      case 'run_start':
        if (!own) told(sid, 'running');
        break;
      case 'user_message':
        turns.push(...(app.store.get(sid)?.turns?.slice(-1) ?? []));
        if (!own) break;
        accepted = true;
        if (ev.origin === 'goal' && session.goal) onEvent({ type: 'notice', text: `Goal check ${session.goal.checks}, not met yet: ${session.goal.reason}` });
        break;
      case 'assistant_message':
        if (own && ev.text.trim()) onEvent({ type: 'text', text: ev.text, last: ev.toolCalls === 0 && !more() });
        break;
      case 'tool_start':
        onEvent({ type: 'tool', id: ev.id, name: ev.name, action: callLine(ev.name, ev.args), ...below(sid) });
        break;
      case 'tool_end':
        onEvent({ type: 'tool_end', id: ev.id, name: ev.name, ok: ev.ok, ms: ev.durationMs ?? 0, output: clip(ev.result, MAX_OUTPUT), ...below(sid) });
        break;
      case 'plan_proposed':
        if (own) plan = ev.plan.markdown;
        break;
      case 'retry_status':
        if (ev.text) onEvent({ type: 'notice', text: ev.text, ...below(sid) });
        break;
      case 'error':
        if (own) lastError = errorLine(ev);
        if (ev.kind === 'notice') onEvent({ type: 'notice', text: ev.message, ...(ev.message === unpriced(sid) ? { warn: true as const } : {}), ...below(sid) });
        break;
      case 'run_end':
        if (!own) {
          theirs.push(ev);
          told(sid, 'ended', ev.reason);
        } else if (!ev.continued) {
          ends.push(ev);
          partOver(ev);
        }
        break;
    }
  });
  app.store.onSaved((_s, problem) => onEvent({ type: 'notice', text: problem ? `The run could not be saved: ${problem}. --resume may not know all of it.` : 'The run is saved again.' }));
  const onStop = () => stop('stopped');
  if (signal?.aborted) onStop();
  signal?.addEventListener('abort', onStop, { once: true });
  const timer = o.timeoutMs ? setTimeout(() => stop('timeout'), o.timeoutMs) : undefined;

  /** The session becomes the agent of its file; what is not as the file asks, a line each */
  const asAgent = async (a: AgentFile): Promise<string[]> => {
    const ready = await subagents.prepare(id, cwd, a.name);
    session.agent = ready.agent;
    if (o.maxTurns) delete session.agent.maxTurns;
    const ownModel = !!(o.model || o.provider);
    if (!ownModel) app.runtime.setModel(id, ready.model);
    const notes = ownModel ? [] : ready.notes;
    const closed = a.mode && narrower(o.mode, a.mode) === a.mode && policy.dropped(a.mode, 'run');
    if (a.mode && a.mode !== mode && !closed) notes.push(`its mode is ${modeWords(mode).name}, that of the run, and not ${modeWords(a.mode).name} (--mode ${a.mode})`);
    if (a.worktree) notes.push('it works in this folder, since only a sub-session gets a git worktree of its own');
    return [...(closed ? [closed] : []), ...notes.map((n) => `Not as the file of the agent "${a.name}" asks: ${n}.`)];
  };

  let end: RunEnd | null = null;
  let goal: SessionGoal | undefined = session.goal;
  /** Sends one message and waits for what comes of it (null: it did not end in time after a stop) */
  const part = async (text: string, opts: Parameters<typeof app.runtime.send>[3]): Promise<RunEnd | null> => {
    const over = new Promise<RunEnd>((resolve) => (partOver = resolve));
    const sent = app.runtime.send(id, text, [], opts);
    if (!sent.ok) throw new SiloRunError(sent.error ?? 'The run could not start.', false, sent.reason === 'managed');
    if (!(await Promise.race([over, overdue]))) return null;
    // What its sub-sessions report starts the next run. A plan, an error, a limit or a hook ends all of it
    const goesOn = () => ((e) => e?.reason === 'done' && !e.hook)(ends.at(-1));
    // (stopped while only a sub-session was at work: what the session said last is no answer)
    let cut = false;
    await subagents.settled(id, () => (cut = ended !== null) || !goesOn());
    while (cut && !late && app.runtime.running().length) await new Promise((r) => setTimeout(r, 20));
    return cut ? null : ends.at(-1)!;
  };
  try {
    const notes = file && o.agent !== undefined ? await asAgent(file) : [];
    const at = resolveProvider(app.configFor(id));
    info = { ...info, provider: at.label, model: at.model, ...(session.agent ? { agent: session.agent.name } : {}) };
    const instead = file && insteadOf(loadAgents(cwd), file);
    onEvent({ type: 'start', ...info, ...(instead ? { instead } : {}) });
    for (const text of notes) onEvent({ type: 'notice', text });
    for (const text of ruleNotices(settingsLayer)) onEvent({ type: 'notice', text, warn: true });
    if (o.mcp !== false) {
      await Promise.race([app.mcp?.reload().catch((err: unknown) => onEvent({ type: 'notice', text: `MCP servers: ${errorMessage(err)}` })), halt]);
      for (const text of ended ? [] : serverNotices(app)) onEvent({ type: 'notice', text });
    }
    if (!ended) {
      host?.begin(app);
      end = await part(o.prompt, o.piped ? { blocks: pipedBlock(o.piped, run) } : {});
      goal = session.goal;
      for (let i = 0; i < ASK_AGAIN && answer && !answer.given() && !ended && end?.reason === 'done' && !end.hook && accepted && (!goal || goal.state === 'met'); i++) {
        onEvent({ type: 'notice', text: 'The agent ended without the answer; asking for it.' });
        end = await part(ANSWER_MISSING, { origin: 'command', goesOn: true });
      }
    }
  } finally {
    clearTimeout(timer);
    clearTimeout(grace);
    signal?.removeEventListener('abort', onStop);
    app.runtime.shutDown();
    await app.runQuit();
    await Promise.race([app.mcp?.close().catch(() => undefined), new Promise((r) => setTimeout(r, 3000).unref())]);
  }

  const reached = endReason(end, ended, accepted);
  const given = answer?.given() ?? null;
  const reason = reached !== 'done' ? reached : goal && goal.state !== 'met' ? 'goal' : answer && !given ? 'no_answer' : reached;
  const ok = reason === 'done' || reason === 'plan';
  const text = (reason === 'plan' ? plan : answer ? given && JSON.stringify(given.value, null, 2) : end?.text) ?? '';
  const error = ok ? '' : reason === 'hook' ? end?.hook || lastError || 'A hook stopped the run.' : reason === 'goal' ? `The goal was not met. ${goalNews(goal!)}` : ENDED[reason]?.(app.configFor(id), o, app.store.get(id)!) || lastError || 'The run failed.';
  const parts = [...ends, ...theirs].map((e) => e.result);
  // (one that ended before it asked a model, at a limit, has no price and cost nothing)
  const priced = (p: RunEnd['result']): boolean => p !== undefined && (p.usd !== undefined || (!p.modelCalls && !Object.keys(p.byModel).length));
  const sum = (of: (r: NonNullable<RunEnd['result']>) => number): number => parts.reduce((n, p) => n + (p ? of(p) : 0), 0);
  const result: SiloRunResult = shown({
    ok,
    result: text,
    ...(given ? { answer: given.value } : {}),
    ...(error ? { error: scrub(error) } : {}),
    reason,
    ...info,
    changed: changedFiles(turns).map((f) => inFolder(cwd, f)).sort(),
    refused: refusals.all,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    modelCalls: sum((p) => p.modelCalls),
    toolCalls: sum((p) => p.toolCalls),
    tokens: { input: sum((p) => p.tokens.input), output: sum((p) => p.tokens.output), cacheRead: sum((p) => p.tokens.cacheRead), cacheWrite: sum((p) => p.tokens.cacheWrite) },
    ...(parts.length && parts.every(priced) ? { usd: sum((p) => p.usd ?? 0) } : {}),
    ...(goal ? { goal: { condition: goal.condition, ...(goal.check ? { check: goal.check } : {}), met: goal.state === 'met', checks: goal.checks, ...(goal.reason ? { reason: scrub(goal.reason) } : {}) } } : {}),
  });
  onEvent({ type: 'end', ...result });
  return result;
}

/**
 * The system prompt a run with these options sends, and the note that goes with its first message; no model is asked.
 * `changes`: what is changed of it and what could not be, a line each.
 */
export async function runPrompt(o: Omit<SiloRunOptions, 'prompt'>): Promise<{ prompt: string; note: string; changes: string }> {
  if (!isDir(o.cwd)) throw new SiloRunError(`There is no folder ${o.cwd}.`, true);
  const cwd = fs.realpathSync(o.cwd);
  const folders = otherFolders(o.folders, cwd);
  const config = await readyConfig({ ...o, cwd });
  const file = o.agent === undefined ? undefined : agentGiven(cwd, config, o.agent);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-prompt-'));
  const app = headlessApp({ dataDir: o.dataDir, appRoot: o.appRoot, version: o.version, sessionsDir: dir, config, again: again({ ...o, cwd }), mcp: o.mcp, unattended: () => {}, audit: { source: 'silo run' } });
  try {
    if (o.schema !== undefined) app.prompt.add('answer', () => ANSWER_NOTE);
    if (o.mcp !== false) await app.mcp?.reload().catch(() => undefined);
    const id = app.runtime.foregroundId();
    if (folders.length) app.store.get(id)!.folders = folders;
    if (file) {
      const ready = await app.service<SubagentsService>('subagents')!.prepare(id, cwd, file.name);
      app.store.get(id)!.agent = ready.agent;
      if (!o.model && !o.provider) app.runtime.setModel(id, ready.model);
      if (file.mode) app.runtime.setMode(id, modeAs([file], o.mode));
    }
    const { prompt } = app.runtime.agentFor(id);
    const cfg = app.configFor(id);
    return shown({ prompt: prompt.text(cfg), note: prompt.contextState(cfg), changes: changesText(prompt.resolved(cfg)) });
  } finally {
    await app.runQuit();
    await Promise.race([app.mcp?.close().catch(() => undefined), new Promise((r) => setTimeout(r, 3000).unref())]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function endReason(end: { reason: RunEndReason; hook?: string } | null, ended: 'stopped' | 'timeout' | null, accepted: boolean): SiloRunResult['reason'] {
  if (ended && (!end || end.reason === 'aborted')) return ended;
  if (!end || end.reason === 'aborted') return 'stopped';
  if (end.hook || !accepted) return 'hook';
  return end.reason;
}

/** Why the goal is not met: what paused it, then what the last check said */
const goalNews = (goal: SessionGoal): string => [goal.paused, goal.reason].filter(Boolean).join(' ');

/** The files the turns changed, compared with what they held before the first change */
function changedFiles(turns: Turn[]): string[] {
  const before = new Map<string, string | null | undefined>();
  for (const t of turns) for (const f of [...Object.keys(t.files), ...(t.skipped ?? [])]) if (!before.has(f)) before.set(f, t.files[f]);
  return [...before].filter(([f, was]) => changedNow(f, was)).map(([f]) => f);
}

/** The turn kept what the file held before the first change (null: it was not there; undefined: too large or not text) */
function changedNow(file: string, before: string | null | undefined): boolean {
  if (before === undefined) return true;
  try {
    return fs.readFileSync(file, 'utf8') !== before;
  } catch {
    return before !== null;
  }
}

function inFolder(cwd: string, file: string): string {
  const rel = path.relative(cwd, file);
  return rel.startsWith('..') ? file : rel;
}

// ---------- A flow (docs/flows.md) ----------

/** Whether --resume names the run of a flow */
export const isFlowRun = (dataDir: string, run: string): boolean => RUN_NAME.test(run) && (fs.existsSync(path.join(commandRuns(dataDir), run, 'journal.jsonl')) || inApp(dataDir, run));

/**
 * A flow from its start, or from where a run of one stands, to its end or to where a person is needed. As with runSilo,
 * nobody is there to answer: what asks is refused, and the step says what it could not do.
 */
export async function runFlow(o: SiloFlowOptions, tell: (ev: SiloFlowEvent) => void = () => {}, signal?: AbortSignal, host?: RunHost): Promise<SiloFlowResult> {
  const onEvent = (ev: SiloFlowEvent) => tell(shown(ev));
  // (looked at before a project's env block is in force)
  const who = host?.signs ?? commandUser();
  if ((o.sign || o.end) && agentSession()) throw new SiloRunError(`${o.end ? 'A person ends a run' : 'A person signs'}. Run this in a terminal of your own.`, true);
  if (!isDir(o.cwd)) throw new SiloRunError(`There is no folder ${o.cwd}.`, true);
  const cwd = fs.realpathSync(o.cwd);
  // Known before the work is done, not after it
  if (o.record !== undefined && (!o.record || isDir(o.record) || !isDir(path.dirname(o.record)))) throw new SiloRunError(`--record: ${!o.record ? 'name a file' : isDir(o.record) ? `${o.record} is a folder; name a file in it` : `there is no folder ${path.dirname(o.record)}`}.`, true);
  const root = host?.keep ?? commandRuns(o.dataDir);
  const off = policy.why('run') ?? policy.why('feature', 'flows');
  if (off) throw refusedBy(off);
  // Who goes on with a run and names no mode goes on in the one it is in, or in the nearest that is allowed
  const was = o.mode || !o.resume ? undefined : modeOfRun(root, o.resume, cwd);
  const mode = o.mode ?? (was ? policy.mode(was) : 'ask');
  o = { ...o, cwd, mode };
  const cfg = await readyConfig({ ...o, mode }, host?.of);
  let unlock = () => {};
  let dir = '';
  let app: ReturnType<typeof headlessApp> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let onStop = () => {};
  const refusals = new Refusals({
    cwd,
    line: callLine,
    tell: (sid, r) => {
      const step = app?.store.get(sid)?.flow?.step;
      onEvent({ type: 'refused', ...(step ? { step } : {}), ...r });
    },
  });
  try {
    const run = o.resume ? findCommandRun(root, o.resume, cwd, (id) => !host && inApp(o.dataDir, id)) : newCommandRun(root);
    dir = path.join(root, run);
    unlock = lockRun(dir);
    if (o.secrets === false) keepSecretsFromCommands();
    app = headlessApp({
      dataDir: o.dataDir,
      appRoot: o.appRoot,
      version: o.version,
      sessionsDir: path.join(dir, 'sessions'),
      config: cfg,
      again: again({ ...o, mode }, host?.of),
      mcp: o.mcp,
      of: host?.of,
      audit: { source: host ? 'silo cases' : 'silo run', run, project: host?.of.dir, copy: o.audit },
      unattended: refusals.note,
    });
    app.events.on((sid, ev) => refusals.heard(sid, ev));
    const flows = setupFlows(app, { root, who: () => who, patient: !host });
    if (host) host.ready(app);
    else tidyRecords(app);
    let start: Parameters<typeof drive>[0]['start'];
    if (!o.resume) {
      const file = flowNamed(app, flows, cwd, o.flow ?? '');
      const no = flows.runs.notAllowed(file.info, cwd);
      if (no) throw refusedBy(no);
      const ask = o.agree ? '' : await toAgree(app, flows, cwd, file, mode);
      if (ask) throw new SiloRunError(ask, true);
      start = { file, answers: o.answers ?? {}, ...(o.batch ? { batch: o.batch } : {}), ...(o.keep === undefined ? {} : { keep: o.keep }) };
    }

    let ended: 'stopped' | 'timeout' | undefined;
    let halted = () => {};
    const halt = new Promise<void>((resolve) => (halted = resolve));
    const stop = (why: 'stopped' | 'timeout') => {
      if (ended) return;
      ended = why;
      app!.runtime.stopAll();
      halted();
    };
    onStop = () => stop('stopped');
    signal?.addEventListener('abort', onStop, { once: true });
    if (o.timeoutMs) timer = setTimeout(() => stop('timeout'), o.timeoutMs);
    for (const text of ruleNotices(settingsLayer)) onEvent({ type: 'notice', text, warn: true });
    if (o.mcp !== false) {
      await Promise.race([app.mcp?.reload().catch((err: unknown) => onEvent({ type: 'notice', text: `MCP servers: ${errorMessage(err)}` })), halt]);
      for (const text of ended ? [] : serverNotices(app)) onEvent({ type: 'notice', text });
    }
    if (signal?.aborted) onStop();
    if (ended) throw new SiloRunError('Stopped before it began.');
    host?.begin(app);
    const provider = resolveProvider(cfg);
    const how = { run, folder: cwd, provider: provider.label, model: provider.model, mode };
    const dropped = was && policy.dropped(was, 'run');
    const begun = () => {
      // (only now: this one may go on from the oldest there is. And the runs that were started together stay together)
      const most = Math.max(KEEP_FLOW_RUNS, o.batch?.of ?? 0);
      if (!host) removePast(root, mostRuns(cfg, most), sayGone(app!, `past the newest ${most}`));
      const instead = start?.file.info.instead;
      const { name = '', about, plugin } = flows.runs.named(run) ?? {};
      const limits = flows.runs.peek(run)?.limits;
      onEvent({ type: 'start', flow: name, ...(about ? { about } : {}), ...(plugin ? { plugin } : {}), ...how, resumed: !start, ...(limits ? { limits } : {}), ...(instead ? { instead } : {}) });
      if (dropped) onEvent({ type: 'notice', text: dropped });
    };
    const warnings: string[] = [];
    const came = await drive({
      app,
      flows,
      id: run,
      cwd,
      mode,
      start,
      ...(host?.signs ? { signs: true } : {}),
      ...(o.resume ? { resume: { sign: o.sign, limits: o.limits, end: o.end } } : {}),
      begun,
      step: (s) => onEvent({ type: 'step', step: s.step, state: s.state, round: s.round, ...(s.note ? { note: s.note } : {}), ...(s.through ? { through: s.through } : {}), ...(s.endedAt && s.startedAt ? { seconds: Math.round((s.endedAt - s.startedAt) / 1000) } : {}) }),
      notice: (text) => onEvent({ type: 'notice', text }),
      warn: (text) => (warnings.push(text), onEvent({ type: 'notice', text, warn: true })),
      halt,
    });
    const now = came.run;
    const cut = ended !== undefined && now.state === 'running';
    const { signoff } = now;
    let unwritten = '';
    if (o.record) {
      try {
        writeRecord(dir, o.record, undefined, { now: Date.now(), by: who });
      } catch (err) {
        unwritten = errorMessage(err);
      }
    }
    const why = now.state === 'done' || (o.end && now.state === 'stopped') ? '' : cut ? `${ended === 'timeout' ? `Stopped after ${plural(Math.round((o.timeoutMs ?? 0) / 1000), 'second')} (--timeout).` : 'Stopped before it was done.'}\nTo go on: ${siloCommand(`run --resume ${run}`)}` : nextStep(now);
    // (whoever changed the flow after this run began would not have to start from nothing)
    const on = why && !host ? await flows.goOn(run) : null;
    const changed = on?.changed && on.kept.length ? `The flow has changed since. To go on with it as it is now, and keep what did not change: ${siloCommand(`run --flow ${shellWord(on.flow)} --keep ${run}`)}` : '';
    const error = [why, changed, unwritten && `${unwritten} The run is kept: ${siloCommand(`flow record ${run} <file>`)}`].filter(Boolean).join('\n');
    const result: SiloFlowResult = shown({
      ok: !error,
      result: came.text,
      ...(error ? { error } : {}),
      state: cut ? 'paused' : now.state,
      ...(cut ? { reason: ended } : {}),
      run,
      flow: now.flow.name,
      ...(now.flow.plugin ? { plugin: pluginOf(now.flow) } : {}),
      ...(now.about ? { about: now.about } : {}),
      ...(now.flow.instead ? { instead: now.flow.instead } : {}),
      folder: cwd,
      ...(signoff ? { waits: { step: signoff.step, person: signoff.person, text: signoff.text, ...(signoff.why ? { why: signoff.why } : {}), ...toldFiles(signoff), ...(signoff.before ? { before: signedText(signoff.before) } : {}), ...(signoff.uncovered ? { uncovered: signoff.uncovered } : {}), ...(signoff.flowNow ? { flowNow: signoff.flowNow } : {}), ...(signoff.mayNot ? { mayNot: signoff.mayNot } : {}), ...(signoff.twice ? { twice: signoff.twice } : {}), ...(changedOf(dir, signoff.hash)?.length ? { all: path.join(dir, CHANGED) } : {}) } } : {}),
      steps: now.steps.map((s) => ({ step: s.step, state: s.state, round: s.round, ...(s.note ? { note: s.note } : {}), ...(s.through ? { through: s.through } : {}) })),
      ...(now.through ? { through: now.through } : {}),
      spent: now.spent,
      ...(now.worktree ? { worktree: now.worktree } : {}),
      refused: refusals.all,
      results: path.join(dir, 'results'),
      ...(o.record && !unwritten ? { record: o.record } : {}),
      ...(warnings.length ? { warnings } : {}),
    });
    onEvent({ type: 'end', ...result });
    return result;
  } catch (err) {
    throw err instanceof FlowError ? new SiloRunError(err.message, err.usage) : err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onStop);
    if (app) {
      app.runtime.stopAll();
      await app.runQuit();
      await Promise.race([app.mcp?.close().catch(() => undefined), new Promise((r) => setTimeout(r, 3000).unref())]);
    }
    unlock();
    // (it did not start: nothing of it stays)
    if (dir && !fs.existsSync(path.join(dir, 'journal.jsonl'))) fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The keys of the user's providers are looked up before a record is written: what the run said may quote one */
function knowKeys(dataDir: string, cwd: string): void {
  useChatGptFile(path.join(dataDir, 'chatgpt.json'));
  const cfg = settingsLayer.load({ ...readStoredConfig(path.join(dataDir, 'config.json')), workingDirectory: cwd });
  for (const provider of providerNames(cfg)) resolveProvider({ ...cfg, provider });
}

/** The record of a run, of the app's or a command's, as text (`silo flow record`) */
export function flowRecord(o: { dataDir: string; cwd: string; run: string; format: RecordFormat }): string {
  if (!isDir(o.cwd)) throw new SiloRunError(`There is no folder ${o.cwd}.`, true);
  const cwd = fs.realpathSync(o.cwd);
  const by = commandUser();
  try {
    const dir = recordedRun(o.dataDir, o.run, cwd);
    knowKeys(o.dataDir, cwd);
    return recordAs(readRecord(dir, { now: Date.now(), by }), o.format);
  } catch (err) {
    throw err instanceof FlowError ? new SiloRunError(err.message, err.usage) : err;
  }
}

/** The records of every run there is, as files in a folder (`silo flow record --all`) */
export function flowRecords(o: { dataDir: string; folder: string }): RecordsWritten {
  // (a project's settings may name a key of their own)
  for (const cwd of new Set(runsIn(o.dataDir).map((r) => r.cwd))) if (isDir(cwd)) knowKeys(o.dataDir, cwd);
  return writeRecords(o.dataDir, o.folder, { now: Date.now(), by: commandUser() });
}
