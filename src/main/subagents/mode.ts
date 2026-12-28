// The permission mode a sub-session works in (docs/agents.md#permission-mode). It starts in that of the session that
// starts it, or in the one the user set for sub-sessions; the call and an agent's file may ask for another. A looser
// one needs the user's word: their own agent file, their setting, or their answer on the card, which always names it.
// In a run nobody watches (`silo run`) there is no such word: the mode of the run is the most any session of it gets.

import type { AgentInfo, PermissionMode } from '../../shared/types';
import type { App } from '../app';
import { policy, subagentMode } from '../config';
import { looser, modeWords, narrower } from '../permissions';

/** What an agent's file asks for, and whose file it is */
export interface FileMode {
  mode: PermissionMode;
  source: AgentInfo['source'];
}

export interface WorkerMode {
  mode: PermissionMode;
  /** What it would be when nothing asked for another: that of the session that starts it, or the user's setting */
  usual: PermissionMode;
  /** `usual` is the user's setting for sub-sessions, not the mode of this session */
  bySetting: boolean;
  /** Who asked for a looser one than `usual`, if anything did */
  looserBy?: 'call' | AgentInfo['source'];
  /** A run nobody watches: the looser one the call or the agent's file asked for, which it does not give */
  wanted?: PermissionMode;
}

/**
 * The mode of a sub-session. Of what the call and the agent's file ask for the narrower one holds, so an agent written
 * to look only is never let loose by the model that starts it. In a session that plans the setting does not count:
 * nothing it starts by itself may change anything.
 */
export function decideMode(from: { parent: PermissionMode; setting?: PermissionMode; call?: PermissionMode; file?: FileMode }): WorkerMode {
  const { parent, setting, call, file } = from;
  const bySetting = !!setting && setting !== parent && parent !== 'plan';
  const usual = bySetting ? setting : parent;
  const mode = file && call ? narrower(call, file.mode) : (file?.mode ?? call ?? usual);
  return { mode, usual, bySetting, ...(looser(mode, usual) ? { looserBy: file ? file.source : 'call' } : {}) };
}

/** The mode a sub-session of `parentId` works in; a wish for one that is not allowed (config/policy.ts) is for the nearest stricter */
export function workerMode(app: App, parentId: string, wish: { call?: PermissionMode; file?: FileMode } = {}): WorkerMode {
  const parent = app.configFor(parentId).permissionMode;
  const may = (m?: PermissionMode) => m && policy.mode(m);
  const file = wish.file && { ...wish.file, mode: policy.mode(wish.file.mode) };
  const works = decideMode({ parent, setting: may(subagentMode(app.config())), call: may(wish.call), file });
  if (!app.unattended || !looser(works.mode, parent)) return works;
  return { mode: parent, usual: parent, bySetting: false, ...(wish.call || wish.file ? { wanted: works.mode } : {}) };
}

/** Looser, and nothing the user wrote says so: only their answer on this card lets it start */
export function needsWord(m: WorkerMode): boolean {
  return !!m.looserBy && m.looserBy !== 'user';
}

const ASKED: Record<NonNullable<WorkerMode['looserBy']>, string> = {
  call: '',
  user: ': your own agent file asks for it',
  project: ": this project's agent file asks for it",
  plugin: ": the plugin's agent file asks for it",
  builtin: '',
};

/** What the model is told when a run nobody watches does not give a sub-session the mode that was asked for, or '' */
export function heldNote(m: WorkerMode): string {
  return m.wanted ? ` Its mode is ${modeWords(m.mode).name}, that of this run: nobody is here to allow a looser one (${modeWords(m.wanted).name}).` : '';
}

/** The card's line: "Mode: Accept edits. Edits in the folder run; commands still ask. Looser than this session (Ask)" */
export function modeLine(m: WorkerMode): string {
  const { name, description } = modeWords(m.mode);
  const than = m.bySetting ? 'your setting for sub-sessions' : 'this session';
  return `Mode: ${name}. ${description}${m.looserBy ? `. Looser than ${than} (${modeWords(m.usual).name})${ASKED[m.looserBy]}` : ''}`;
}
