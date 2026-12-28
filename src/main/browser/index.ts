// The Browser pane's main-process code. A controller owns one session's tabs and does what that session's browser_*
// tools (tools.ts) ask of its active one (session-tabs.ts keeps one per session); policy.ts holds the site rules; the
// rest of the folder is the pieces it is made of (see docs/architecture.md). setup.ts wires it into the app, and has what
// needs Electron for the entry (the controller, the browser's own session, the zoom menu): nothing here may load it, so
// that the agent runs without the window (src/main/run.ts).
export { type BrowserController } from './controller';
export { type BrowserCard, gateSites, READ_ONLY_BROWSER_TOOLS, type Site, siteCardLabels, siteDecision, siteRefused } from './policy';
export { NO_TABS, SessionTabs } from './session-tabs';
export { browserTools } from './tools';
