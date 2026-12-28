// Who stopped a run's work, for what its command's result says: the user, or the app as it closes. And what a call
// gets back that never began: the user reads it in its row and the model in the conversation, so neither takes it for
// done or for failed. All of it begins with "Not run." (a question's with "Not answered."): FAILED_RESULT in
// src/main/sessions and callOutcome in the window's tool-card.ts go by that.

const CLOSED = 'the app closed';

/** The reason a run is aborted with when the app closes. An AbortError, as the usual one is: what waits on the signal tells it by that name. */
export const appClosed = (): Error => Object.assign(new Error(CLOSED), { name: 'AbortError' });

const byTheApp = (signal?: AbortSignal | null): boolean => signal?.reason instanceof Error && signal.reason.message === CLOSED;

export const stoppedBy = (signal?: AbortSignal): string => (byTheApp(signal) ? `stopped: ${CLOSED}` : 'stopped by the user');

/** The app closed: while the call's card was open, before its turn came, while its questions were open */
export const CLOSED_ON = { card: 'Not run. The app closed before you answered.', call: 'Not run. The app closed first.', questions: 'Not answered. The app closed first.' } as const;

/** What a call gets back that a stop kept from beginning, on its card or before */
export const notRun = (signal?: AbortSignal | null, on: 'card' | 'call' = 'call'): string => (byTheApp(signal) ? CLOSED_ON[on] : 'Not run. The run was stopped first.');
export const notAnswered = (signal?: AbortSignal | null): string => (byTheApp(signal) ? CLOSED_ON.questions : 'Not answered. The run was stopped first.');

/** The result is one of notRun's */
export const wasNotRun = (result: string): boolean => result.startsWith('Not run. ');
