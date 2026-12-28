// Reusable controls: popover menus and tooltips (popover.ts), the in-app confirmation (confirm.ts), line diffs and the
// diff component (diff.ts; tracked-text.ts: a Word document's changes in it), the compact card of a file (file-card.ts), what is different in a changed flow (flow-change.ts), the welcome screen's folder row (folder-row.ts),
// how the side pane's strip shares its width (strip-fit.ts), the groups of a list by whose a thing is (whose.ts), the
// window's actions with their keys (actions.ts), the keyboard shortcuts sheet (shortcuts.ts) and when a key may answer
// a waiting card (card-keys.ts).
export { type ActionId, ACTIONS, actionOfKeys } from './actions.js';
export { cardRead, cardShown, stillAnswering, yesByKey } from './card-keys.js';
export { createConfirmDialog, DISCARD } from './confirm.js';
export { changeNote, changeRows } from './change-rows.js';
export { type DiffRow, diffRows, diffStats, lineDiff, numberRows, parseEditPreview, renderDiff, setDiffBaseDir, statHtml } from './diff.js';
export { createFileCard, type FileCardParts } from './file-card.js';
export { flowChange } from './flow-change.js';
export { createFolderRow, dirName, folderChoices } from './folder-row.js';
export { openMachineDialog } from './machine-dialog.js';
export { closeMenu, initTooltips, isMenuOpen, menuAnchoredTo, type MenuHandle, type MenuItem, type MenuSection, openMenu } from './popover.js';
export { createShortcutsSheet } from './shortcuts.js';
export { openSpaceDialog, type SpaceDialogDeps } from './space-dialog.js';
export { fitStrip, type FitTab } from './strip-fit.js';
export { openChatGptUsage, usageLink } from './usage-link.js';
export { type Whose, WHOSE, whoseOf } from './whose.js';
