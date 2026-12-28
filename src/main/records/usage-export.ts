// "Export CSV" in Settings → Usage: the days on screen as `silo usage --csv` writes them, into a file the user picks.

import type { BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { App } from '../app';
import { spaceName } from '../platform';
import { firstDay } from './usage';
import { readUsage, usageBy, usageDir } from './usage-file';
import { USAGE_KEYS, usageCsv } from './usage-print';

/** The save dialog with this name in it; null: the user closed it */
export type ChooseUsage = (name: string) => Promise<string | null>;

function chooseIn(window: () => BrowserWindow | null): ChooseUsage {
  return async (name) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app: electron, dialog } = require('electron') as typeof import('electron');
    const options = { title: 'The usage of these days', defaultPath: path.join(electron.getPath('downloads'), name), filters: [{ name: 'CSV', extensions: ['csv'] }] };
    const win = window();
    const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    return r.canceled || !r.filePath ? null : r.filePath;
  };
}

/** `flush`: writes what was counted a moment ago */
export function exportUsage(app: App, flush: () => void, choose: ChooseUsage = chooseIn(() => app.window())): void {
  app.rpc.handle('usage.export', async (days) => {
    const since = firstDay(Number(days));
    // A file for one customer says whose it is
    const file = await choose(`${['Silo usage', spaceName(), since, 'to', firstDay(1)].filter(Boolean).join(' ')}.csv`);
    if (!file) return null;
    flush();
    fs.writeFileSync(file, `${usageCsv(usageBy(readUsage(usageDir(app.userData), since), USAGE_KEYS), USAGE_KEYS)}\n`);
    return file;
  });
}
