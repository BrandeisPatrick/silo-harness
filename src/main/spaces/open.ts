// Opens the window of a space, or the one outside every space: another process of the app, on a data folder of its own. One
// that is open already comes to the front, since a second start of the same space ends at once (config/one-window.ts).

import { spawn } from 'node:child_process';
import path from 'node:path';
import { configDirOverride, outsideSpaces, SpaceError } from '../platform';

/** What to start, and with what */
export interface Launch {
  file: string;
  args: string[];
}

/**
 * The program that opens the window. `exe`: the app's own (Electron); `root`: the checkout, when it is not a packaged app.
 * A Mac opens an app through `open`, or its windows would count as the terminal's: -n is another process of it.
 */
export function launchOf(space: string | null, o: { exe: string; root?: string; folder?: string; platform?: NodeJS.Platform; flags?: string[] }): Launch {
  const args = [...(space ? [`--space=${space}`] : []), ...(o.folder ? [`--folder=${o.folder}`] : []), ...(o.flags ?? [])];
  const bundle = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(o.exe)?.[1];
  // (`open` hands on no variable: a copy with folders of its own is started by itself)
  if ((o.platform ?? process.platform) === 'darwin' && bundle && !o.root && !configDirOverride()) return { file: '/usr/bin/open', args: ['-n', '-a', bundle, ...(args.length ? ['--args', ...args] : [])] };
  return { file: o.exe, args: [...(o.root ? [o.root] : []), ...args] };
}

/** `folder`: what the window opens with (app/open-folder.ts); an absolute path */
export function openWindow(space: string | null, o: { exe: string; root?: string; folder?: string }): Promise<void> {
  // A machine without user namespaces runs Electron only so
  const { file, args } = launchOf(space, { ...o, flags: process.argv.filter((a) => a === '--no-sandbox') });
  const env = outsideSpaces();
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, detached: true, stdio: 'ignore', cwd: path.parse(process.cwd()).root });
    child.once('error', (err) => reject(new SpaceError(`${file} did not start: ${err.message}`)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
