// What the rest of the app imports from spaces/, one closed place per customer (docs/spaces.md): what one holds
// (contents.ts), removing one (remove.ts), opening its window (open.ts). Where a space's things are, and which one a
// process is in, is platform/space.ts. The entry takes setupSpaces from setup.ts. Loads without Electron: the silo command uses it.
export { pluginsOf, spaceContents, type SpaceContents } from './contents';
export { launchOf, openWindow } from './open';
export { flowRunsText, type Receipt, receiptText, removeProblem, removeSpace } from './remove';
