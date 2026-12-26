// The generic RPC contract between the window and the main process: oc.rpc(method, …args) calls a handler
// registered with app.rpc.handle, and app.push(channel, payload) reaches oc.onPush(channel, cb). Each feature
// declares its methods and push channels in its own contract file; this file only joins them, so neither preload
// nor index.ts changes when a feature does. Types only.

import type { CommandInfo, CommandResult } from './workspace';
import type { FilesBack, RewindResult, SessionMeta, TranscriptItem } from './session';
import type { LiveState } from './events';
import type { AppConfig } from './config';
import type { PermissionMode } from './permissions';
import type { ModsEvents, ModsRpc } from './mods';
import type { ContextRpc } from './context';
import type { HistoryRpc } from './history';
import type { ImagesRpc } from './images';
import type { PowerEvents, PowerRpc, SchedulesEvents, SchedulesRpc } from './schedules';
import type { SubagentsRpc } from './subagents';
import type { RemoteEvents, RemoteRpc } from './remote';
import type { SettingsEvents, SettingsRpc } from './settings-info';
import type { DreamingEvents, DreamingRpc } from './dreaming';
import type { ProvidersRpc } from './providers';
import type { HooksEvents, HooksRpc } from './hooks';
import type { BrowserEvents, BrowserRpc } from './browser';
import type { ChatCardsEvents, ChatCardsRpc } from './chat-cards';
import type { AutoModeEvents, AutoModeRpc } from './auto-mode';
import type { UpdatesEvents, UpdatesRpc } from './updates';
import type { WorktreesRpc } from './worktrees';
import type { CommitRpc } from './commit';
import type { FoldersRpc } from './folders';
import type { MachinesRpc } from './machines';
import type { VoiceRpc } from './voice';
import type { GoalRpc } from './goal';
import type { PluginsEvents, PluginsRpc } from './plugins';
import type { DraftsEvents, DraftsRpc } from './drafts';
import type { CasesEvents, CasesRpc } from './cases';
import type { FlowsEvents, FlowsRpc } from './flows';
import type { NetworkEvents, NetworkRpc } from './network';
import type { SpacesEvents, SpacesRpc } from './spaces';
import type { RecordsRpc } from './records';
import type { InstructionsRpc } from './instructions';
import type { AgentsRpc } from './agents';
import type { PartFilesRpc } from './part-files';
import type { PartsEvents, PartsRpc } from './parts';
import type { ToolsListRpc } from './tools-list';

export interface CoreRpc {
  'commands.list': () => CommandInfo[];
  /** `session`: the one it was typed in (unset: the one on screen) */
  'commands.run': (name: string, args: string, session?: string) => CommandResult;
  /** What to say of a message that begins with a /word nothing knows, else ''. `names`: the commands the window has itself */
  'commands.unknown': (text: string, names: string[]) => string;
  'sessions.live': (id: string) => LiveState;
  /** A session's transcript without bringing it on screen (sessions.switch does both) */
  'sessions.transcript': (id: string) => TranscriptItem[];
  /** Takes back the rule "Always allow" on an approval card (by its id) saved; false when there is none to take back */
  'approval.undo': (id: string) => boolean;
  /** Lets a running command go on in a tab of the Terminal pane while the agent goes on: the one of this call, or every one of the session; whether any did */
  'sessions.toBackground': (session: string, call?: string) => boolean;
  /**
   * Takes back the file changes of the turn a message (by its checkpoint) started; the conversation stays. Only between
   * runs, and only for the newest turn that changed files, unless `later`: then of every turn from this one on. A file
   * something else changed since stays, unless `agreed` names it
   */
  'sessions.undoTurn': (session: string, turn: number, agreed?: string[], later?: boolean) => Pick<RewindResult, 'restored' | 'deleted' | 'skipped' | 'changed' | 'trashed'> & { undone: boolean };
  /** What a rewind of the session to this checkpoint, or an undo of that turn, would do to the files */
  'sessions.filesBack': (session: string, turn: number) => FilesBack;
  /** Gives a session its own permission mode, from its next step on. The window follows config:changed */
  'sessions.setMode': (id: string, mode: PermissionMode) => void;
  /** New sessions start in this session's mode ("Use for new sessions") */
  'sessions.useModeForNew': (id: string) => void;
  /** The folder a session works in when none was chosen (~/Documents/Silo), made again if it is missing */
  'config.defaultWorkDir': () => string;
}

export interface CoreEvents {
  'config:changed': AppConfig;
  'sessions:changed': SessionMeta[];
  /** Bring this session on screen (a notification was clicked; every session was deleted and this is the fresh one) */
  'sessions:show': string;
}

export type RpcMethods = CoreRpc & DraftsRpc & CommitRpc & FoldersRpc & MachinesRpc & VoiceRpc & ModsRpc & ContextRpc & HistoryRpc & ImagesRpc & SchedulesRpc & PowerRpc & SubagentsRpc & RemoteRpc & SettingsRpc & DreamingRpc & ProvidersRpc & HooksRpc & BrowserRpc & ChatCardsRpc & AutoModeRpc & UpdatesRpc & WorktreesRpc & GoalRpc & PluginsRpc & FlowsRpc & CasesRpc & RecordsRpc & NetworkRpc & SpacesRpc & PartsRpc & ToolsListRpc & InstructionsRpc & AgentsRpc & PartFilesRpc;
export type RpcEvents = CoreEvents & DraftsEvents & ModsEvents & SchedulesEvents & PowerEvents & RemoteEvents & SettingsEvents & DreamingEvents & HooksEvents & BrowserEvents & ChatCardsEvents & UpdatesEvents & AutoModeEvents & PluginsEvents & FlowsEvents & CasesEvents & NetworkEvents & SpacesEvents & PartsEvents;
