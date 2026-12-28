// Runs first, when index.ts loads, before any other module can read the config folder or the data folder: carries
// over the folders an older copy of the app left under its old names (see migrate.ts).
import { app } from 'electron';
import os from 'node:os';
import { configDirOverride, spaceName } from '../platform';
import { carryOverOlderDataFolder, moveConfigDir, moveDataFolder } from './migrate';

const log = (line: string): void => console.log(line);

// (A space never had an older name, and what is yours stays where it is while one is open)
if (!spaceName()) {
  if (!configDirOverride()) moveConfigDir(os.homedir(), log);

  // app.getPath('userData') is named after productName (Silo Harness) unless --user-data-dir says otherwise.
  const userData = app.getPath('userData');
  if (moveDataFolder(userData, log) === 'failed') log(`[migrate] starting with a new, empty data folder at ${userData}`);
  carryOverOlderDataFolder(userData, log);
}
