// Runs when index.ts loads. Two windows on one data folder would write over each other, so a second start in the same place
// ends here: the first one's window comes to the front, with the folder this start was given (`silo <folder>`,
// spaces/setup.ts). After carry-over.ts, since the lock is a file in the data folder and an older version's is only moved
// to where there is none yet; before reset-at-launch.ts, which moves what an open window works with.
import { app } from 'electron';
import { folderAsked, noteRunning } from '../platform';

if (!app.requestSingleInstanceLock({ folder: folderAsked(process.argv) })) {
  // (seen where it was started from a terminal: a checkout beside the installed app)
  console.log(`Silo Harness is open already, and its window comes to the front. A second one needs a data folder of its own: --user-data-dir=<folder> (this one is ${app.getPath('userData')}).`);
  process.exit(0);
}
noteRunning('its window');
