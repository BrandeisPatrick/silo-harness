// The side pane: its one tab strip, toggle, resizer, URL bar and the native browser view's bounds (side-pane.ts), the
// browser's page tabs, popups and zoom chip (browser-pane.ts), its permission and download bars and certificate
// interstitial (browser-bars.ts), find in page (browser-find.ts), a blank tab's page (new-tab-page.ts), the Terminal
// pane (terminal.ts) and the Diff pane (changes.ts) with the comments on its lines (diff-comments.ts).
export { type ConfirmOptions, type ConfirmWords } from './changes.js';
export { type NewTabTool } from './new-tab-page.js';
export { createSidePane, type PaneTab } from './side-pane.js';
export { type createTerminalPane } from './terminal.js';
