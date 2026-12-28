// Feature: the list of parts for the window (docs/customize.md). parts.list reads them all; once the window has asked, it
// is told when they are not as it was last given them.

import type { PartInfo } from '../../shared/parts';
import { shell } from 'electron';
import type { App, Disposer } from '../app';
import { policy } from '../config';

/** Changes come in bursts (a folder change is one of the config, the hooks and the servers) */
const QUIET_MS = 200;

export function setupParts(app: App, opts: { quietMs?: number; openPath?: (file: string) => Promise<string> } = {}): Disposer {
  const here = () => app.config().workingDirectory;
  /** What the window has, as text; '' until it asks: nobody looks, so nothing is read */
  let given = '';
  let timer: NodeJS.Timeout | null = null;
  const look = async (): Promise<void> => {
    timer = null;
    const list: PartInfo[] = await app.parts.list(here());
    const text = JSON.stringify(list);
    if (text === given) return;
    given = text;
    app.push('parts:changed', list);
  };
  const soon = (): void => {
    if (!given) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void look(), opts.quietMs ?? QUIET_MS);
    timer.unref?.();
  };
  const off = [
    app.rpc.handle('parts.list', async (cwd) => {
      const list = await app.parts.list(typeof cwd === 'string' && cwd ? cwd : here());
      if (!cwd || cwd === here()) given = JSON.stringify(list);
      return list;
    }),
    // (the window names the part, never a path)
    app.rpc.handle('parts.openFile', async (id, side) => {
      const part = (await app.parts.list(here())).find((p) => p.id === id);
      const opens = side === 'project' ? part?.project?.opens : part?.opens;
      if (!opens || !('file' in opens)) throw new Error('This part opens no file.');
      const problem = await (opts.openPath ?? shell.openPath)(opens.file);
      if (problem) throw new Error(`Could not open ${opens.file}: ${problem}`);
    }),
    app.onConfig(soon),
    // (what an organisation holds may change with no field of the config)
    policy.onChange(soon),
    app.parts.onChanged(soon),
  ];
  return () => {
    if (timer) clearTimeout(timer);
    for (const d of off) d();
  };
}
