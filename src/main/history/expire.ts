// Which sessions are old enough to go (`retention.sessionsDays`, docs/records.md): those nothing was written in for that
// long and nothing still needs. A session and its sub-sessions are one: they go together, when the last of them is old.

import type { App, FlowsService, SchedulesService } from '../app';
import type { Session } from '../sessions';

/** Whether something needs this session, however old it is */
export function inUse(app: App): (s: Session) => boolean {
  const ids = new Set([...app.runtime.running(), app.runtime.foregroundId()]);
  for (const s of app.service<SchedulesService>('schedules')?.list() ?? []) if (s.target === 'session' && s.sessionId) ids.add(s.sessionId);
  // A flow that waits for a signature goes on in its sessions, whenever that is
  const flows = new Set<string>();
  for (const r of app.service<FlowsService>('flows')?.unfinished() ?? []) {
    flows.add(r.id);
    if (r.sessionId) ids.add(r.sessionId);
  }
  return (s) => ids.has(s.id) || app.runtime.isHeld(s.id) || Boolean(s.flow && flows.has(s.flow.run)) || Boolean(s.dream?.waiting);
}

export function overdue(all: readonly Session[], before: number, needed: (s: Session) => boolean): Session[] {
  const byId = new Map(all.map((s) => [s.id, s]));
  const rootOf = (s: Session): string => {
    const seen = new Set<string>();
    let at = s;
    while (at.parentId && !seen.has(at.id)) {
      seen.add(at.id);
      const up = byId.get(at.parentId);
      if (!up) break;
      at = up;
    }
    return at.id;
  };
  const roots = new Map(all.map((s) => [s.id, rootOf(s)]));
  const stay = new Set(all.filter((s) => s.updatedAt >= before || needed(s)).map((s) => roots.get(s.id)!));
  return all.filter((s) => !stay.has(roots.get(s.id)!));
}
