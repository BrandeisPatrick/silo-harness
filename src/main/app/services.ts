// The services features offer each other through app.provide(name, service) / app.service<T>(name).
// Types only: a feature that is not installed (or not built yet) is simply absent, so callers check for undefined.

import type { ContextBreakdown } from '../../shared/context';
import type { FlowFileChange, FlowInfo, FlowRun } from '../../shared/flows';
import type { HistoryRecord, SearchHit } from '../../shared/history';
import type { ImageInfo } from '../../shared/images';
import type { AuditNote } from '../../shared/records';
import type { RemoteStatus } from '../../shared/remote';
import type { Schedule, ScheduleInput, SchedulePatch } from '../../shared/schedules';
import type { RelatedSessions } from '../../shared/subagents';
import type { PermissionMode, SessionAgent, SessionMeta, SessionModel } from '../../shared/types';
import type { RecentBlock } from '../../shared/auto-mode';

/** app.service<HistoryService>('history') */
export interface HistoryService {
  /** Appends a record to a session's log */
  record(sessionId: string, type: string, data: unknown): void;
  search(query: string, opts?: { limit?: number; includeTrash?: boolean }): SearchHit[];
  /** A session's log, oldest record first (empty when it has none) */
  read(sessionId: string): HistoryRecord[];
  /**
   * For retention (records/retention.ts): moves the sessions nothing was written in since `before` to the trash (none
   * given: no session), but for those something still needs, and removes what has been in the trash long enough. How
   * many of each went.
   */
  expire(before?: number): { sessions: number; trash: number };
}

/** app.service<AuditService>('audit'): the audit log (docs/records.md) */
export interface AuditService {
  /** Adds a line. It never throws, and nothing waits for it */
  note(line: AuditNote): void;
  /** Adds a line before it returns, also while the log is off: for what the log is not whole without. False: it could not be written now */
  noteNow(line: AuditNote): boolean;
}

/** app.service<ImagesService>('images') */
export interface ImagesService {
  /** The images the model showed in a session, oldest first */
  list(sessionId: string): ImageInfo[];
  get(sessionId: string, id: string): ImageInfo | undefined;
}

/** app.service<SchedulesService>('schedules') */
export interface SchedulesService {
  list(): Schedule[];
  /** `by` is who is asking; a schedule the agent creates goes through an approval card before this is called */
  create(input: ScheduleInput, by: 'user' | 'agent'): Schedule;
  update(id: string, patch: SchedulePatch): Schedule;
  remove(id: string): void;
  runNow(id: string): Schedule;
}

/** app.service<WorktreeSetupService>('worktree-setup'): makes a new git worktree ready before a session's first message there */
export interface WorktreeSetupService {
  /** Whether a command is still to run in the worktree `cwd` is in */
  waits(cwd: string | undefined): boolean;
  /** Runs it. `note`: what the model is told of it; `problem`: what the user is, when it failed */
  run(cwd: string, opts: { signal?: AbortSignal; session: string; status: (text: string) => void }): Promise<{ note: string; problem?: string }>;
}

/** app.service<RemoteService>('remote') */
export interface RemoteService {
  status(): RemoteStatus;
  start(): Promise<RemoteStatus>;
  stop(): Promise<RemoteStatus>;
}

/** app.service<SubagentsService>('subagents') */
export interface SubagentsService {
  spawn(parentId: string, input: { title: string; prompt: string }): Promise<SessionMeta>;
  merge(intoId: string, fromId: string): Promise<{ ok: boolean; error?: string }>;
  related(id: string): RelatedSessions;
  /** The custom agent `name` made ready for a session in `cwd` that `parentId` starts ('': no session does); throws an Error that says why it cannot */
  prepare(parentId: string, cwd: string, name: string): Promise<{ agent: SessionAgent; model: SessionModel; mode?: { mode: PermissionMode }; notes: string[]; /** What its instructions were read from */ files: { file: string; as: 'agent' | 'skill' }[] }>;
  /** Adds a line of the app's own ("[…]") to a session, shown as a quiet notice. No run starts. */
  notice(sessionId: string, text: string): void;
  /** Resolves once neither the session nor a sub-session below it is at work, with every report taken in, or when `over` says so */
  settled(id: string, over: () => boolean): Promise<void>;
  /** Stops the session and every sub-session below it; what those report waits for its next run */
  stopFamily(id: string): void;
}

/** app.service<FlowsService>('flows'): several agents working after a file (docs/flows.md) */
export interface FlowsService {
  /** The flows of a folder, those with mistakes included */
  list(cwd: string): FlowInfo[];
  /** The one of this name, or of this plugin ("claims-kit:claim") */
  named(cwd: string, name: string): FlowInfo | undefined;
  /**
   * Starts one and returns as soon as it runs; onRest says how it went. Nobody is asked here: a flow of the project
   * the user has not agreed to yet is refused (it is started by hand once), as is one with an open question.
   */
  start(input: { name: string; cwd: string; answers?: Record<string, unknown>; sessionId?: string; mode?: PermissionMode; from?: string }): Promise<{ ok: true; runId: string } | { ok: false; error: string }>;
  /**
   * What it runs, a line each, for those who ask the user before. `error`: why it cannot start with these answers;
   * `agree`: the user has not agreed to a file that came with the project, and how they do. `closed`: the error is an
   * organisation's doing, which may pass by itself.
   */
  look(input: { name: string; cwd: string; answers?: Record<string, unknown>; sessionId?: string }): { runs: string[]; error?: string; agree?: string; closed?: true };
  run(id: string): FlowRun | null;
  stop(id: string): { ok: boolean; error?: string };
  /** The runs in which a person has to sign or decide (`signoff`), newest first */
  waiting(): FlowRun[];
  /** A person gets what waits in this run before them: once this resolves, it names what others changed up to now */
  opened(id: string): Promise<void>;
  /** Every changed file of what waits in this run; null: nothing waits, or the list is gone */
  changed(id: string): FlowFileChange[] | null;
  /** Signs, or sends back with a note, as the window does. `hash`: of what they were shown. `via`: where, for the record. */
  sign(id: string, answer: { step: string; hash: string; approve: boolean; note?: string; via?: 'phone' }): Promise<{ ok: boolean; error?: string }>;
  /** These files, which git ignores, and no others are left out of what is signed. Not ok also when something else changed meanwhile: then that is shown. */
  leaveOut(id: string, answer: { step: string; hash: string; files: string[]; via?: 'phone' }): Promise<{ ok: boolean; error?: string }>;
  /** A run stands otherwise than before: at work, waiting, paused, over … */
  onState(cb: (run: FlowRun) => void): () => void;
  /** Runs of `silo run --flow` began to wait, or wait no longer: waiting() is another now */
  onCommandRuns(cb: () => void): () => void;
  /** A run no longer goes on by itself: it is over, paused, failed, or a person has to sign or decide */
  onRest(cb: (run: FlowRun) => void): () => void;
  /** The runs that are not over, those that wait for a person among them, and the session each was started from */
  unfinished(): { id: string; sessionId?: string }[];
  /** The newest run this session started, or the one it does a step of: the flow as it was, and what it was given. null: none */
  startedFrom(sessionId: string): { flow: FlowInfo; answers: Record<string, string> } | null;
  /** Removes what is kept of runs that were over before `time`, the app's and those of `silo run --flow`; how many. `say` hears of each before it goes */
  expire(time: number, say: (run: GoneRun) => void): number;
}

/** A run of a flow that is no longer kept, as the audit log names it. `flow`: "claim · 1042"; none: its journal said nothing. */
export interface GoneRun {
  id: string;
  flow?: string;
  /** The plugin its flow was from, with the version it went by */
  plugin?: string;
  folder?: string;
  /** Whether a person had a say in it: they approved something, let it go on without something, or only ever sent it back */
  signed: 'signed' | 'let through' | 'sent back' | 'not signed';
}

/** app.service<PrintService>('print'): only with the window; `silo run` has none */
export interface PrintService {
  /** A page of the app's own as a PDF, with page numbers. No script in it runs and nothing is fetched for it. */
  pdf(html: string, opts: { letter: boolean }): Promise<Buffer>;
}

/** app.service<ContextService>('context') */
export interface ContextService {
  /** What fills the context window of a session */
  breakdown(sessionId: string): ContextBreakdown;
}

/** app.service<ModsService>('mods') */
export interface ModsService {
  /** A plugin was installed, updated, turned on or off, or removed: its mods are read again, and what one that is gone was granted is forgotten */
  pluginsChanged(): void;
}

/** app.service<SkillUsageService>('skill-usage') */
export interface SkillUsageService {
  usage(scope: 'session' | 'all', sessionId?: string): { name: string; count: number; lastUsedAt: number }[];
}

/** app.service<SettingsFilesService>('settings-files') */
export interface SettingsFilesService {
  /**
   * Changes your settings.json, or that of a project (`folder`; without it, the one on screen), and takes it in at once.
   * A project's file you approved as it was right before the change, or that the app makes now, stays approved: what is
   * new in it is what you just chose. Any other goes on waiting for your approval (`applied` false).
   */
  edit(scope: 'user' | 'project', mutate: (data: Record<string, unknown>) => void, folder?: string): { file: string; applied: boolean };
}

/** app.service<AutoBlocksService>('auto-blocks') */
export interface AutoBlocksService {
  /** A session's blocks of this app session (all of them, newest first), or the 20 newest of every session */
  list(sessionId?: string): RecentBlock[];
  /** Allows a blocked action once (Agent.allowBlocked) */
  allow(sessionId: string, id: string): { ok: boolean; error?: string };
}
