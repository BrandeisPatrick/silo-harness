// What the rest of the app imports from app/: the App contract and its host (app.ts), the service interfaces features
// share through app.service() (services.ts), the update check's wiring (updates.ts), and git worktrees for sessions
// (worktrees.ts), commits from the Diff pane (commit.ts), what closing the window and quitting do (closing.ts), the way to
// the network (network.ts) with the check of every connection (reach.ts), the zoom of the window (text-size.ts), and the tries of an organisation's locks
// (policy-check.ts). The entry takes registerCoreIpc from setup.ts.
export { type App, type AppHost, type Command, createApp, type Disposer } from './app';
export { type AuditService, type AutoBlocksService, type ContextService, type FlowsService, type GoneRun, type HistoryService, type ImagesService, type ModsService, type PrintService, type RemoteService, type SchedulesService, type SettingsFilesService, type SkillUsageService, type SubagentsService, type WorktreeSetupService } from './services';
export { createClosing } from './closing';
export { setupCommit } from './commit';
export { setupFolders } from './folders';
export { setupMachines } from './machines';
export { openFolder } from './open-folder';
export { networkStatus, setupNetwork, windowNetwork } from './network';
export { checkPolicy } from './policy-check';
export { checkReach } from './reach';
export { createTextSize, inWindow, nextTextSize, textSizeOf, windowButtonsAt } from './text-size';
export { setupVoice, windowMayUse } from './voice';
export { setupUpdates } from './updates';
export { dropUntouched, makeWorktree, setupWorktrees, worktreeExtras, worktreeState } from './worktrees';
