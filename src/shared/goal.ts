// The RPC of a session's goal (/goal; src/main/agent/setup.ts setupGoal). Types only.

export interface GoalRpc {
  /** Ends the session's goal; false when it has none. A run in progress goes on to the end of its turn. */
  'goal.clear': (sessionId: string) => boolean;
  /** Goes on with a paused goal, with a message of the app's own */
  'goal.resume': (sessionId: string) => { ok: boolean; error?: string };
}
