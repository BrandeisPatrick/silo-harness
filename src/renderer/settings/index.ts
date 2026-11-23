// The Settings dialog: the page around the sections (settings-page.ts), the sections and their parts (the other
// files here), the pure pieces (model.ts), the permission rules panel (rules.ts) and Auto mode's blocked actions
// (auto-blocked.ts).
export { setupAutoBlocked } from './auto-blocked.js';
export { formatWhenAt, landingFor, localToIso, matchesQuery, type Parsed } from './model.js';
export { createRulesPanel, mockRulesSource } from './rules.js';
export { createSettingsPage } from './settings-page.js';
