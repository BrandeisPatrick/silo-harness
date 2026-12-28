// Feature: a session works on another machine, over the Mac's own ssh (src/main/machines): the dialog's list of machines and
// its Connect, and /ssh. The folder it moves to is one string (platform/machine-path.ts), switched to as any other folder.

import { policy } from '../config';
import { closeMachines, hostNames, openFolder, parsePlace } from '../machines';
import { shownPath } from '../platform';
import type { App } from './app';

export function setupMachines(app: App): void {
  const go = async (sessionId: string, host: string, folder: string): Promise<string> => {
    const no = policy.why('feature', 'machines');
    if (no) throw new Error(no);
    if (app.runtime.isRunning(sessionId)) throw new Error('Wait for the run to finish, then change the folder.');
    const dir = await openFolder(host, folder);
    // The folder of the session on screen is the app's (app.ts): the connection took a moment, and another may be there now
    if (app.runtime.foregroundId() !== sessionId) throw new Error('Another session came on screen meanwhile. Open the folder again from the one it is for.');
    app.updateConfig({ workingDirectory: dir });
    // (its other folders are this Mac's)
    if (app.store.get(sessionId)?.folders?.length) app.runtime.setFolders(sessionId, []);
    return dir;
  };

  app.onQuit(() => closeMachines());
  policy.onChange(() => policy.why('feature', 'machines') && closeMachines());
  app.rpc.handle('machines.hosts', () => hostNames());
  app.rpc.handle('machines.open', async (host, folder) => ({ dir: await go(app.runtime.foregroundId(), String(host ?? ''), String(folder ?? '')) }));

  app.commands.register({
    name: 'ssh',
    description: 'Work in a folder on another machine, over SSH',
    source: 'app',
    argsHint: '<machine>:<folder>',
    run: async (args, { sessionId }) => {
      const at = parsePlace(args);
      if (!at) return { error: 'Which machine? For example /ssh box:~/project' };
      try {
        return { notice: `Working directory set to ${shownPath(await go(sessionId, at.host, at.folder))}` };
      } catch (err) {
        return { error: (err as Error).message };
      }
    },
  });
}
