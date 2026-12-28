// The bars around the conversation: the mode and model chips and applyConfigToUi (header.ts), the permission modes
// (modes.ts), the effort pill (effort.ts), the provider of the app and the session (provider-view.ts), the status line (status-line.ts),
// the connection banner and the welcome screen's folder picking (connection.ts), the setup strip (setup.ts), the ChatGPT
// sign-in (chatgpt.ts), the space the window is in (space-mark.ts), the sidebar's room (sidebar-room.ts), the update line (update-line.ts) and the first start's line for who knows another agent (coming-from.ts).
export { chatGptSignIn, offersChatGpt } from './chatgpt.js';
export { setupComingFrom } from './coming-from.js';
export { createConnection } from './connection.js';
export { createEffortPill } from './effort.js';
export { createHeader } from './header.js';
export { isMode, MODE_ORDER, modeOf, MODES } from './modes.js';
export { activeProvider, allProviders, sessionProvider } from './provider-view.js';
export { type SetupChecks } from './setup.js';
export { createSidebarRoom, sidebarFits } from './sidebar-room.js';
export { setupSpaceMark, spaceTag } from './space-mark.js';
export { createStatusLine } from './status-line.js';
export { setupUpdateLine } from './update-line.js';
