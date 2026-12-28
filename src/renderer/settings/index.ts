// The Settings dialog: the page around the sections (settings-page.ts), the sections and their parts (the other
// files here), the pure pieces (model.ts), the permission rules panel (rules.ts), the MCP and rules panels' wiring
// (panels.ts), Auto mode's blocked actions (auto-blocked.ts), the word that a project's settings.json waits
// (project-notice.ts), and what a form on another page is made of (form.ts, ui.ts).
export { setupAutoBlocked } from './auto-blocked.js';
export { formField, type FormField, formPanel, type FormPanel, kept } from './form.js';
export { formatWhenAt, landingFor, localToIso, matchesQuery, MODEL_CALLS, type Parsed, PART_SOURCES, SECTIONS, TOOL_ACTIVITY } from './model.js';
export { createPanels } from './panels.js';
export { setupProjectNotice } from './project-notice.js';
export { mockRulesSource } from './rules.js';
export { createSettingsPage } from './settings-page.js';
export { button, note, selectControl, textControl } from './ui.js';
