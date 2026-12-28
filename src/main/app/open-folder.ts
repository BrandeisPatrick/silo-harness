// `silo <folder>` while the window is open: the second start of the app hands its folder over and ends
// (config/one-window.ts, spaces/setup.ts), and the session on screen works there from then on, or a new one does.

import type { App } from './app';

/** Nothing changes for a session that works there already. One with nothing in it yet moves there, as when its folder is chosen above the chat bar; what it has typed stays */
export function openFolder(app: App, dir: string): void {
  const now = app.store.get(app.runtime.foregroundId());
  let id = now?.id;
  if (!now || now.cwd !== dir) {
    if (now && !now.messages.length && !app.runtime.isRunning(now.id) && now.origin === 'user') app.updateConfig({ workingDirectory: dir });
    else id = app.runtime.create({ foreground: true, cwd: dir, origin: 'user' }).id;
  }
  // (a page that is open over the chat closes)
  if (id) app.push('sessions:show', id);
}
