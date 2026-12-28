// Sub-sessions and messages between sessions. Types only.
//
// A sub-session is a session an agent (or the user, with /spawn) started from another one to do a piece of work in
// the background. It is a real session: it shows under its parent in the sidebar, can be opened and talked to, and
// tells its parent when it has finished a turn. Merging brings a summary of what it did into the parent.

import type { SessionMeta } from './session';

export interface RelatedSessions {
  parent: SessionMeta | null;
  /** Sub-sessions spawned from this one, oldest first */
  children: SessionMeta[];
  /** Sessions forked from this one, oldest first */
  forks: SessionMeta[];
}

/** What a sub-session has done so far, and what it is at (its row in the sidebar) */
export interface SessionWork {
  /** How long its turns worked, without the one at work now */
  ms: number;
  /** At work: since when */
  since?: number;
  /** Every token of its model calls, cached ones included */
  tokens: number;
  /** Its price in words, when every call's is known: "$0.12" */
  cost?: string;
  /** The tool call at work */
  tool?: { name: string; args: unknown };
  /** A card of it waits for the user: the question, or '' for a tool call that asks */
  asks?: string;
  /** The first line of its last reply */
  result?: string;
  /** Its last run ended in an error: what it said */
  failed?: string;
  /** When its last run ended */
  endedAt?: number;
}

export interface SubagentsRpc {
  /** The work of these sessions; one that is gone is left out */
  'sessions.work': (ids: string[]) => Record<string, SessionWork>;
  /** Starts a sub-session of `parentId` with `prompt` as its first message; it runs in the background */
  'sessions.spawn': (parentId: string, input: { title: string; prompt: string }) => SessionMeta;
  /**
   * Brings `fromId` (a sub-session or a fork of `intoId`) into `intoId`: a summary of what it did since it split off is
   * added to `intoId`'s conversation, and `fromId` is marked merged. Fails while either is running.
   */
  'sessions.merge': (intoId: string, fromId: string) => { ok: boolean; error?: string };
  'sessions.related': (id: string) => RelatedSessions;
}
