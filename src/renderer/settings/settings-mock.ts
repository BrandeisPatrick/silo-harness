// Stands in for the main process on the settings page (window.__oc_debug.settings.mock): the tests see a page with data
// that this build or this machine does not have.

import type { HistoryStats, TrashEntry } from '../../shared/history';
import type { RpcMethods } from '../../shared/rpc';
import type { AppInfo, ProjectChanges, SettingsInfo } from '../../shared/settings-info';

/** Fake data for features this build does not have (window.__oc_debug.settings.mock). */
export interface SettingsMock {
  /** settings.info and the rest of the settings.* methods work on this copy */
  info?: SettingsInfo | null;
  /** settings.projectChanges */
  changes?: ProjectChanges;
  app?: AppInfo | null;
  history?: { stats: HistoryStats; trash: TrashEntry[] } | null;
  /** Methods to treat as unknown, to see a section hide itself */
  absent?: string[];
}

export const unknownError = (method: string): Error => new Error(`Unknown RPC method ${method}`);

/** The mocked methods; null for a method the mock does not cover (it goes to the main process). */
export function mockCall(m: SettingsMock, method: keyof RpcMethods, args: unknown[]): { value: unknown } | null {
  const ns = method.split('.')[0];
  if (ns === 'settings' && m.info !== undefined) {
    if (!m.info) throw unknownError(method);
    const info = m.info;
    switch (method) {
      case 'settings.info':
      case 'settings.reload':
        return { value: structuredClone(info) };
      case 'settings.trustProject': {
        const trust = Boolean(args[0]);
        const yes = (args[1] as { addresses?: string[] } | undefined)?.addresses ?? [];
        for (const f of info.files) {
          if (f.scope !== 'project' || !f.exists || f.error) continue;
          f.trusted = trust;
          f.applied = trust;
          f.changed = false;
          for (const a of f.addresses ?? []) a.allowed ||= yes.includes(a.origin);
          for (const k of f.keys) {
            if (trust) info.owned[k] = 'project';
            else if (info.owned[k] === 'project') delete info.owned[k];
          }
        }
        return { value: structuredClone(info) };
      }
      case 'settings.projectChanges':
        return { value: m.changes ?? null };
      case 'settings.open':
        return { value: undefined };
    }
  }
  if (ns === 'app' && m.app !== undefined) {
    if (!m.app) throw unknownError(method);
    if (method === 'app.info') return { value: { ...m.app } };
    if (method === 'app.reveal') return { value: undefined };
  }
  if (ns === 'history' && m.history !== undefined) {
    if (!m.history) throw unknownError(method);
    const hist = m.history;
    switch (method) {
      case 'history.stats':
        return { value: { ...hist.stats, trash: hist.trash.length, trashBytes: hist.trash.reduce((n, e) => n + e.bytes, 0) } };
      case 'history.trash':
        return { value: hist.trash.map((e) => ({ ...e })) };
      case 'history.restore': {
        const e = hist.trash.find((x) => x.id === args[0]);
        if (!e) throw new Error('That session is no longer in the trash.');
        hist.trash = hist.trash.filter((x) => x !== e);
        hist.stats.sessions++;
        return { value: { id: e.id, title: e.title, createdAt: e.deletedAt, updatedAt: e.deletedAt, messageCount: e.messageCount } };
      }
      case 'history.purge':
        hist.trash = args[0] ? hist.trash.filter((x) => x.id !== args[0]) : [];
        return { value: hist.trash.map((e) => ({ ...e })) };
      case 'history.reveal':
        return { value: undefined };
    }
  }
  return null;
}
