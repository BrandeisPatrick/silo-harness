// A provider that does not answer does not end a run: nobody may be there to say "try again", and most of it passes
// by itself. After the tries of one request (providers/retry.ts) the step waits a minute, then ten, then thirty, then
// an hour at a time, for a night in all; only then a person is asked. The time is read from the clock on the wall, a
// few times a minute: a timer stands still while the Mac sleeps, and what was due by then is tried as soon as it wakes.
// A try counts, not the hours, so a closed lid uses none of them up.

import type { FlowLater } from '../../shared/flows';

const MINUTE = 60_000;
/** Tests take shorter ones */
export const patience = {
  waits: [1, 10, 30, ...Array<number>(11).fill(60)].map((m) => m * MINUTE),
  /** How often the clock is looked at */
  lookMs: 15_000,
};

/** A service that wants more than this is one to ask about */
const LONGEST = 12 * 60 * MINUTE;

/** When it is tried again after the `nth` failure in a row, or null: a person is asked. `asked`: the wait the service named */
export function triesAgainAt(nth: number, now: number, asked = 0): number | null {
  const wait = patience.waits[nth - 1];
  return wait === undefined || asked > LONGEST ? null : now + Math.max(wait, asked);
}

/** "02:10" */
export function clockAt(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Wherever a run is shown in words */
export const laterText = (later: FlowLater): string => `waits for the provider, tries again at ${clockAt(later.until)}`;
