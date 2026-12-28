// Validation failures carry a stable code at the start of the message, so the model (and the window) can tell
// what to fix without parsing prose.

export type ScheduleErrorCode =
  | 'frequency_too_high'
  | 'not_future'
  | 'bad_time'
  | 'bad_cron'
  | 'too_many'
  | 'not_found'
  /** Run now, while no run can start */
  | 'busy'
  /** The flow it starts: it is not there, has mistakes, or nobody agreed to what it runs */
  | 'flow'
  /** The organisation turned schedules off, or does not allow the flow it starts (config/policy.ts) */
  | 'not_allowed'
  | 'too_long'
  /** A required argument is missing or of the wrong kind (an empty prompt, an unknown target) */
  | 'bad_input';

export class ScheduleError extends Error {
  constructor(
    readonly code: ScheduleErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = 'ScheduleError';
  }
}
