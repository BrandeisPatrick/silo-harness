// Feature: a session works in other folders too (Session.folders): a second repository, with no question for each edit
// there. The user adds and removes them, with /add-dir or the folder menu; an answer on a card adds one as well
// (agent/approvals.ts). The rules of what can be added are in workspace/folders.ts.

import type { FoldersResult } from '../../shared/folders';
import { onMachine, tilde } from '../platform';
import { withFolder } from '../workspace';
import type { App } from './app';

export function setupFolders(app: App): void {
  const here = (id: string) => {
    const s = app.store.get(id);
    return s && { id, cwd: s.cwd ?? app.config().workingDirectory, folders: s.folders ?? [] };
  };

  const add = async (id: string, dir: string): Promise<FoldersResult> => {
    const s = here(id);
    if (!s) return { ok: false, error: 'There is no session to add a folder to.' };
    if (onMachine(s.cwd)) return { ok: false, error: 'A session on another machine works in one folder. Open the folder that holds both.' };
    if (!dir.trim()) {
      const win = app.window();
      if (!win) return { ok: false, error: 'Which folder?' };
      // (loaded here: the command-line tool, which has no Electron, loads this module too)
      const { dialog } = require('electron') as typeof import('electron');
      const res = await dialog.showOpenDialog(win, { message: 'Another folder this session may work in', buttonLabel: 'Add', properties: ['openDirectory'], defaultPath: s.cwd });
      if (res.canceled || !res.filePaths[0]) return null;
      dir = res.filePaths[0];
    }
    const next = withFolder(dir, s.cwd, s.folders);
    if ('error' in next) return { ok: false, error: next.error };
    app.runtime.setFolders(id, next.folders);
    return { ok: true, folders: next.folders };
  };

  app.rpc.handle('folders.add', (dir) => add(app.runtime.foregroundId(), typeof dir === 'string' ? dir : ''));
  app.rpc.handle('folders.remove', (dir) => {
    const s = here(app.runtime.foregroundId());
    if (!s) return { ok: false, error: 'There is no session on screen.' };
    const folders = s.folders.filter((f) => f !== dir);
    app.runtime.setFolders(s.id, folders);
    return { ok: true, folders };
  });

  app.commands.register({
    name: 'add-dir',
    description: 'Let this session work in another folder too; alone it opens the folder dialog',
    source: 'app',
    argsHint: '<folder>',
    run: async (args, { sessionId }) => {
      const before = here(sessionId)?.folders ?? [];
      const r = await add(sessionId, args);
      if (!r) return {};
      if (!r.ok) return { error: r.error };
      const added = r.folders.find((f) => !before.includes(f))!;
      return { notice: `This session works in ${tilde(added)} too.` };
    },
  });
}
