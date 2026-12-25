import fs from 'node:fs';
import { protocol } from 'electron';
import type { App } from '../app';
import { policy } from '../config';
import { count, projectSets, tally, whose } from '../parts';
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
    siteAllowed: (url) => !policy.why('web', url),
  });
  registerParts(app, ctl);
  app.onQuit(() => {
    unlock();
    protocol.unhandle(MOD_SCHEME);
  });
  return ctl;
}

const THEMES = { system: 'Follows the system', light: 'Light', dark: 'Dark' };

/** Mods, and how the window looks (its wallpaper is a mod's, or a picture), for the Customize page */
function registerParts(app: App, ctl: ModsController): void {
  app.parts.register({
    id: 'mods',
    name: 'Mods',
    what: 'Panels, looks and tools for this app.',
    group: 'What you can add',
    order: 7,
    opens: { settings: 'mods' },
    held: { feature: 'mods' },
    now() {
      const on = ctl.registry.list().filter((m) => m.state === 'on').map((m) => ({ source: m.scope }));
      return { text: on.length ? `${count(on.length, 'mod')} on` : 'None on', from: tally(on, 'mod').from };
    },
  });
  app.parts.register({
    id: 'window',
    name: 'Window',
    what: 'Theme, wallpaper, chat bar and conversation.',
    group: 'The app',
    order: 1,
    opens: { settings: 'appearance' },
    now(cwd) {
      const cfg = app.configIn(cwd);
      const { background, backgroundImage, looks } = cfg.mods.layout;
      const m = background ? ctl.registry.list().find((x) => background.startsWith(`${x.key}/`)) : undefined;
      const wallpaper = m ? `wallpaper ${m.manifest?.name ?? m.id}` : backgroundImage ? 'a picture of yours as wallpaper' : 'no wallpaper';
      const chosen = background || backgroundImage || looks?.composer || looks?.conversation;
      const from = [...whose(app, cwd, 'theme').filter((s) => s !== 'builtin'), ...(chosen ? ['user' as const] : [])];
      return { text: `${THEMES[cfg.theme] ?? THEMES.system}, ${wallpaper}`, from: from.length ? from : undefined };
    },
    project: () => ({ text: projectSets('theme').length ? 'Sets the theme' : '', opens: { settings: 'file-project' } }),
  });
}
