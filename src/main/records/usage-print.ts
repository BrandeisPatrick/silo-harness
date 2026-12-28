// The usage totals for `silo usage`: from which day, and rows for a spreadsheet.

import type { UsageGroup, UsageKeys } from '../../shared/records';
import { csvRow } from './csv';
import { firstDay } from './usage';
import { localDay, moment } from './when';

/** The day `--since` names: a day, or 30d and 4w, which count today as one of them. Null: neither */
export function usageSince(text: string, now = new Date()): string | null {
  const ago = /^\s*(\d{1,4})\s*([dw])\s*$/i.exec(text);
  if (ago) return firstDay(Number(ago[1]) * (ago[2].toLowerCase() === 'w' ? 7 : 1), now);
  const at = moment(text, false, now);
  return at && localDay(at);
}

const HEADS: Record<keyof UsageKeys, string> = { day: 'day', project: 'project', code: 'costCode', model: 'model', purpose: 'purpose' };

/** Everything a group can be by: the rows of an export that says nothing else */
export const USAGE_KEYS: readonly (keyof UsageKeys)[] = ['day', 'project', 'code', 'model', 'purpose'];

export function usageCsv(groups: readonly UsageGroup[], keys: readonly (keyof UsageKeys)[]): string {
  const head = [...keys.map((k) => HEADS[k]), 'calls', 'inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'usd', 'callsWithoutPrice'];
  // (a sum of many small prices has a tail of digits that means nothing)
  return [csvRow(head), ...groups.map((g) => csvRow([...keys.map((k) => g[k] ?? ''), g.calls, g.input, g.cacheRead, g.cacheWrite, g.output, Number(g.usd.toFixed(6)), g.unpriced]))].join('\n');
}
