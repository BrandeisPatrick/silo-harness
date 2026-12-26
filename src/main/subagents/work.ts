// What a sub-session has done and what it is at, for its row in the sidebar: read from the session and its live state
// when the window asks. While it works the window follows its events itself (src/renderer/sessions/work-rows.ts).

import type { SessionWork } from '../../shared/subagents';
import type { App } from '../app';
import { formatUsd, summarize } from '../providers';
import type { Session } from '../sessions';

/** A row has room for a line; the window shows its first words */
const LINE = 300;
/** More rows than this are never looked at together */
const MOST = 200;

/** The first line that says something, without a list's marks: not the heading over it, when there is more */
export function firstLine(text: string): string {
  let heading = '';
  for (const line of text.split('\n')) {
    const said = line.replace(/^[\s#>*+-]+/, '').replace(/\*\*|__|`/g, '').trim().slice(0, LINE);
    if (!said) continue;
    if (!/^\s*#/.test(line)) return said;
    heading ||= said;
  }
  return heading;
}

function lastReply(s: Session): string {
  for (let i = s.messages.length - 1; i >= (s.seedLength ?? 0); i--) {
    const m = s.messages[i];
    if (m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) return firstLine(m.content);
  }
  return '';
}

export function workOf(app: App, ids: string[]): Record<string, SessionWork> {
  const out: Record<string, SessionWork> = {};
  const { prices } = app.config();
  for (const id of ids.slice(0, MOST)) {
    const s = app.store.get(id);
    if (!s) continue;
    const live = app.runtime.live(id);
    const c = summarize(s.cost, prices);
    const tool = live.running ? live.tools[live.tools.length - 1] : undefined;
    const asks = live.questions?.length ? (live.questions[0].questions[0]?.question ?? '') : live.approvals.length ? '' : undefined;
    const result = lastReply(s);
    out[id] = {
      ms: Object.values(s.turnTimes ?? {}).reduce((n, ms) => n + (Number(ms) || 0), 0),
      ...(live.running && live.startedAt ? { since: live.startedAt } : {}),
      tokens: c.input + c.cacheRead + c.cacheWrite + c.output,
      ...(c.usd === undefined ? {} : { cost: formatUsd(c.usd) }),
      ...(tool ? { tool: { name: tool.name, args: tool.args } } : {}),
      ...(asks === undefined ? {} : { asks }),
      ...(result ? { result } : {}),
      ...(s.lastRun?.reason === 'error' ? { failed: s.lastRun.message ?? '' } : {}),
      ...(s.lastRun ? { endedAt: s.lastRun.at } : {}),
    };
  }
  return out;
}
