// The menu of a run's row in the sidebar. What a run ends with, and what goes when its sessions are deleted, is the
// main process's (flows.*, sessions.*); here are the questions before it.

import { endAllQuestion, endQuestion, runName } from '../flows/index.js';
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
  const { id, name, state, steps, many } = m.run!;
  const sections: MenuSection[] = [{ items: [{ label: 'Show in the Flow tab', icon: 'flow', onSelect: () => void d.open(m) }] }];
  const call = async (method: 'flows.pause' | 'flows.stop', otherwise: string, run = id): Promise<void> => {
    const r = await rpc(method, run).catch((err: unknown) => ({ ok: false, error: d.cleanError(err) }));
    if (!r.ok) d.fail(m, `${otherwise}: ${r.error ?? 'try again.'}`);
  };
  const end = async (): Promise<void> => {
    if (await d.confirm(endQuestion(runName(m.run!)))) await call('flows.stop', "Couldn't end it");
  };
  const deleteSteps = async (): Promise<void> => {
    const n = `${steps.length} session${steps.length === 1 ? '' : 's'}`;
    const ok = await d.confirm({ title: `Delete the ${n} of "${m.title}"?`, description: 'The conversations of its steps go. The record of the run stays, and so does what it changed in the project.', confirmLabel: 'Delete', icon: 'trash' });
    if (ok) await d.removeAll(steps);
  };
  if (many) {
    const endAll = async (): Promise<void> => {
      if (await d.confirm(endAllQuestion(name, many.runs.length))) for (const one of many.runs) await call('flows.stop', "Couldn't end one of them", one);
    };
    if (many.runs.length) sections[0].items.push({ label: 'End all', icon: 'square', onSelect: () => void endAll() });
    return sections;
  }
  if (state === 'running') sections[0].items.push({ label: 'Pause', icon: 'circle-pause', onSelect: () => void call('flows.pause', "Couldn't pause it") });
  else if (state && state !== 'done' && state !== 'stopped') sections[0].items.push({ label: 'End run', icon: 'square', onSelect: () => void end() });
  if (steps.length) sections.push({ items: [{ label: 'Delete its sessions', icon: 'trash', danger: true, disabled: m.status?.running || steps.some((s) => d.running(s)), onSelect: () => void deleteSteps() }] });
  return sections;
}
