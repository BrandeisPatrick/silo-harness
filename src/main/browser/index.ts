// The Browser pane's main-process code. A controller owns one session's tabs and does what that session's browser_*
// tools (tools.ts) ask of its active one (session-tabs.ts keeps one per session); policy.ts holds the site rules; the
// rest of the folder is the pieces it is made of (see docs/architecture.md). setup.ts wires it into the app.
export { BrowserController } from './controller';
export { type BrowserCard, READ_ONLY_BROWSER_TOOLS, type Site, siteCardLabels, siteDecision } from './policy';
export { browserSession } from './session';
export { NO_TABS, SessionTabs } from './session-tabs';
export { browserTools } from './tools';
export { zoomMenuItems } from './zoom';
