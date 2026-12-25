// Who stopped a run's work, for what its command's result says: the user, or the app as it closes.

const CLOSED = 'the app closed';

/** The reason a run is aborted with when the app closes. An AbortError, as the usual one is: what waits on the signal tells it by that name. */
export const appClosed = (): Error => Object.assign(new Error(CLOSED), { name: 'AbortError' });

export const stoppedBy = (signal?: AbortSignal): string => (signal?.reason instanceof Error && signal.reason.message === CLOSED ? `stopped: ${CLOSED}` : 'stopped by the user');
