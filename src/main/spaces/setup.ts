// Feature: spaces in the window. File → New space… and Open space, the Dock menu, and what the window asks to show the
// space it is in. While there is no space, all there is of this is the one entry in the File menu.

import { app as electron, dialog, Menu, type MenuItemConstructorOptions, nativeImage, type NativeImage } from 'electron';
import fs from 'node:fs';
import type { SpaceInfo, SpaceShown } from '../../shared/spaces';
import { type App, openFolder } from '../app';
import { cleanSpaceOutput } from '../tools';
import { createSpace, findSpace, folderAsked, listSpaces, noteWorkedIn, outerConfigDir, SPACE_COLOURS, spaceName, spacesDir, tempDir } from '../platform';
import { openWindow } from './open';
import { sendRemoved } from './remove';

const shown = (s: SpaceInfo): SpaceShown => ({ name: s.name, colour: s.colour, hex: SPACE_COLOURS[s.colour] });

/** Points of the picture a menu shows beside an entry, and of the dot in it */
const [PICTURE, DOT] = [16, 8];

/** A dot in the space's colour, for a menu */
function dot(hex: string): NativeImage {
  const scale = 2;
  const size = PICTURE * scale;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const away = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) - (DOT * scale) / 2;
      const alpha = Math.min(1, Math.max(0, 0.5 - away));
      // (blue first, each times its alpha: what a bitmap is on a Mac)
      pixels.set([b, g, r, 255].map((v) => Math.round(v * alpha)), (y * size + x) * 4);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: scale });
}

/** `setMenu`: the app's menu with this File menu in it, again whenever the spaces changed */
export function setupSpaces(app: App, setMenu: (file: MenuItemConstructorOptions) => void): () => void {
  const here = spaceName();
  const program = { exe: process.execPath, ...(electron.isPackaged ? {} : { root: electron.getAppPath() }) };
  const open = (space: string | null) => openWindow(space, program).catch((err: Error) => dialog.showErrorBox('The window could not be opened', err.message));

  const entry = (space: SpaceInfo | null): MenuItemConstructorOptions => {
    const label = space?.name ?? 'Without a space';
    const icon = space ? { icon: dot(SPACE_COLOURS[space.colour]) } : {};
    if ((space?.name ?? null) !== here) return { label, ...icon, click: () => void open(space?.name ?? null) };
    // (a click on it changes nothing: it stays the one with the mark)
    return { label, ...icon, type: 'checkbox', checked: true, click: (item) => void (item.checked = true) };
  };

  /** The spaces the menus were last made from */
  let before = '';
  const build = (all: SpaceInfo[]): void => {
    const others = [...all.map(entry), { type: 'separator' as const }, entry(null)];
    setMenu({
      label: 'File',
      submenu: [
        { label: 'New space…', click: () => app.push('spaces:new', null) },
        ...(all.length ? [{ label: 'Open space', submenu: others }] : []),
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit' },
      ],
    });
    // The Dock shows a second icon of the app for each window: its menu says which one this is
    const mine = all.find((s) => s.name === here);
    if (all.length || before) electron.dock?.setMenu(Menu.buildFromTemplate(all.length ? [...(mine ? [{ label: mine.name, icon: dot(SPACE_COLOURS[mine.colour]), enabled: false }, { type: 'separator' as const }] : []), { label: 'Open space', submenu: others }] : []));
  };
  const refresh = (): void => {
    const all = listSpaces();
    const now = JSON.stringify(all);
    if (now !== before) build(all);
    before = now;
  };
  refresh();
  void sendRemoved();

  // Another window or the silo command makes and removes spaces too
  let watcher: fs.FSWatcher | undefined;
  let soon: NodeJS.Timeout | undefined;
  const watch = (): void => {
    watcher?.close();
    watcher = undefined;
    const dir = [spacesDir(), outerConfigDir()].find((d) => fs.existsSync(d));
    if (!dir) return;
    try {
      watcher = fs.watch(dir, () => {
        clearTimeout(soon);
        soon = setTimeout(() => {
          refresh();
          void sendRemoved();
          if (dir !== spacesDir() && fs.existsSync(spacesDir())) watch();
        }, 200);
      });
      watcher.on('error', () => watcher?.close());
    } catch (err) {
      console.warn('[spaces] the menu does not follow changes:', err instanceof Error ? err.message : String(err));
    }
  };
  watch();

  electron.on('second-instance', (_e, _argv, _cwd, given) => {
    const folder = folderAsked([`--folder=${String((given as { folder?: unknown } | null)?.folder ?? '')}`]);
    if (folder) openFolder(app, folder);
    const w = app.window();
    // (on a Mac the app stays when its window is closed: a new one, as for a click on its icon)
    if (!w) return void electron.emit('activate');
    if (w.isMinimized()) w.restore();
    w.show();
    electron.focus({ steal: true });
  });
  // In the temp folder the system clears out what is old; a space keeps such files in a folder of its own
  if (here) void cleanSpaceOutput(tempDir());
  // (the sessions from before a space wrote down where it works)
  if (here) noteWorkedIn(app.store.all().filter((s) => s.messages.length > 0).flatMap((s) => [...(s.cwd ? [s.cwd] : []), ...(s.folders ?? [])]));

  const off = [
    app.rpc.handle('spaces.list', () => {
      const all = listSpaces();
      const mine = all.find((s) => s.name === here);
      return { here: mine ? shown(mine) : null, all: all.map(shown), colours: Object.entries(SPACE_COLOURS).map(([colour, hex]) => ({ colour: colour as SpaceInfo['colour'], hex })) };
    }),
    app.rpc.handle('spaces.create', async (o) => {
      const colour = Object.hasOwn(SPACE_COLOURS, String(o?.colour)) ? o.colour : 'grey';
      const made = createSpace({ name: String(o?.name ?? ''), colour, useMine: o?.mine === true ? ['skills', 'agents', 'instructions'] : [] });
      refresh();
      await openWindow(made.name, program);
    }),
    app.rpc.handle('spaces.open', (name) => open(typeof name === 'string' ? findSpace(name).name : null)),
  ];
  const stop = () => {
    watcher?.close();
    clearTimeout(soon);
    for (const f of off) f();
  };
  app.onQuit(stop);
  return stop;
}
