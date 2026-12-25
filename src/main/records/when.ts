// A moment as a person writes it in an option (`--from`, `--to`, `--since`): a day, a time, or how long ago.

const DAY_MS = 24 * 60 * 60 * 1000;

/** The local day a moment is on: 2026-12-25 */
export function localDay(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/**
 * 2026-12-01 (that day where you are; `end`: the end of it), 2026-12-01T09:00, or 30d, 12h: that long ago. Null: neither.
 */
export function moment(text: string, end = false, now = new Date()): Date | null {
  const t = text.trim();
  const ago = /^(\d{1,5})\s*([dhw])$/i.exec(t);
  if (ago) return new Date(now.getTime() - Number(ago[1]) * { h: DAY_MS / 24, d: DAY_MS, w: 7 * DAY_MS }[ago[2].toLowerCase() as 'h' | 'd' | 'w']);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (day) {
    const [y, m, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
    const at = new Date(y, m - 1, end ? d + 1 : d);
    const back = new Date(y, m - 1, d);
    return back.getMonth() === m - 1 && back.getDate() === d ? (end ? new Date(at.getTime() - 1) : at) : null;
  }
  const at = /^\d{4}-\d{2}-\d{2}T/.test(t) ? new Date(t) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}
