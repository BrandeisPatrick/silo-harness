// The sidebar and the session list: the sidebar's rows, tree, search and footer (sidebar.ts) and its logic without the
// DOM (sidebar-model.ts), and the sessions as the window knows them, the one on screen included (sessions-view.ts).
export { createSessionsView } from './sessions-view.js';
export { createSidebar, type SidebarView } from './sidebar.js';
