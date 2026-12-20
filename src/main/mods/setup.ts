import fs from 'node:fs';
import { protocol } from 'electron';
import type { App } from '../app';
import { MOD_SCHEME, MOD_SCHEME_PRIVILEGES, resolveModUrl, type ServeContext } from './serve';
import { installModLockdown } from './lockdown';
import { createMods, type ModsController } from './mods';

export { MOD_SCHEME, MOD_SCHEME_PRIVILEGES };

/** Serves mod:// from `ctx` (registered with protocol.handle). Exported for the live test. */
export async function serveModRequest(req: Request, ctx: ServeContext): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405 });
  const r = resolveModUrl(req.url, ctx);
  if (r.status !== 200 || !r.file) return new Response('Not found', { status: r.status, headers: r.headers });
  try {
    const body = req.method === 'HEAD' ? null : await fs.promises.readFile(r.file);
    return new Response(body, { status: 200, headers: r.headers });
  } catch {
    return new Response('Not found', { status: 404, headers: r.headers });
  }
}

/** Called once by the core after Electron is ready. */
export function setupMods(app: App): ModsController {
  const ctl = createMods(app);
  protocol.handle(MOD_SCHEME, (req) => serveModRequest(req, ctl.serve));
  const unlock = installModLockdown({
    windows: () => [app.window()],
    networkAllowed: (label) => !!ctl.serve.lookup(label)?.network,
  });
  app.onQuit(() => {
    unlock();
    protocol.unhandle(MOD_SCHEME);
  });
  return ctl;
}
