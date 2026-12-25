// Feature: the list of parts for the window (docs/customize.md). parts.list reads them all; once the window has asked, it
// is told when they are not as it was last given them.

import type { PartInfo } from '../../shared/parts';
import type { App, Disposer } from '../app';

/** Changes come in bursts (a folder change is one of the config, the hooks and the servers) */
const QUIET_MS = 200;

export function setupParts(app: App, opts: { quietMs?: number } = {}): Disposer {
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
    app.onConfig(soon),
    app.parts.onChanged(soon),
  ];
  return () => {
    if (timer) clearTimeout(timer);
    for (const d of off) d();
  };
}
