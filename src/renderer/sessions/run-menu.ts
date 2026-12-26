// The menu of a run's row in the sidebar. What a run stops with, and what goes when its sessions are deleted, is the
// main process's (flows.*, sessions.*); here are the questions before it.

import { rpc } from '../rpc.js';
import type { ConfirmOptions } from '../side-pane/index.js';
import type { MenuSection } from '../widgets/index.js';
import type { SideMeta } from './run-rows.js';

export interface RunMenuDeps {
  /** Its session on screen, and the run in the Flow tab */
  open(row: SideMeta): Promise<void>;
  running(sessionId: string): boolean;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  removeAll(ids: string[]): Promise<unknown>;
  /** Beside the row */
  fail(row: SideMeta, message: string): void;
  cleanError(err: unknown): string;
}

export function runMenu(m: SideMeta, d: RunMenuDeps): MenuSection[] {
  const { id, state, steps } = m.run!;
  const sections: MenuSection[] = [{ items: [{ label: 'Show in the Flow tab', icon: 'flow', onSelect: () => void d.open(m) }] }];
  const stop = async (): Promise<void> => {
    const r = await rpc('flows.stop', id).catch((err: unknown) => ({ ok: false, error: d.cleanError(err) }));
    if (!r.ok) d.fail(m, `Couldn't stop it: ${r.error ?? 'try again.'}`);
  };
  const deleteSteps = async (): Promise<void> => {
    const n = `${steps.length} session${steps.length === 1 ? '' : 's'}`;
    const ok = await d.confirm({ title: `Delete the ${n} of "${m.title}"?`, description: 'The conversations of its steps go. The record of the run stays, and so does what it changed in the project.', confirmLabel: 'Delete', icon: 'trash' });
    if (ok) await d.removeAll(steps);
  };
  if (state && state !== 'done' && state !== 'stopped') sections[0].items.push({ label: 'Stop', icon: 'square', onSelect: () => void stop() });
  if (steps.length) sections.push({ items: [{ label: 'Delete its sessions', icon: 'trash', danger: true, disabled: m.status?.running || steps.some((s) => d.running(s)), onSelect: () => void deleteSteps() }] });
  return sections;
}
