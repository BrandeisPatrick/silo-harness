// Runs first of all when index.ts loads: puts the app into the space it was started for (--space=<name>, or SILO_SPACE)
// before any other module reads a path. Without a space nothing changes, but that what another space's settings put into
// the environment is dropped.
import { app, dialog } from 'electron';
import { dataDir, dropSettingsEnv, enterSpace, spaceAsked, SpaceError } from '../platform';

/** Never on without the space that was asked for: what is the customer's would go to your own folders */
function stop(message: string): never {
  dialog.showErrorBox('This space cannot be opened', message);
  process.exit(1);
}

const asked = spaceAsked(process.argv) ?? process.env.SILO_SPACE;
if (asked !== undefined && (asked.trim() || spaceAsked(process.argv) !== undefined)) {
  try {
    enterSpace(asked);
  } catch (err) {
    stop(err instanceof SpaceError ? err.message : String(err));
  }
  app.setPath('userData', dataDir());
} else dropSettingsEnv();
