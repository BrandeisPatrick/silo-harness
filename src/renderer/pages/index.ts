// Pages in the main column: the host, its route and breadcrumb (pages.ts), Customize (customize-page.ts), Scheduled tasks (scheduled-page.ts),
// Dreaming (dreaming-page.ts), the dreams and their proposal cards (dreaming.ts) and the pages' pure words
// (pages-model.ts).
export { createCustomizePage } from './customize-page.js';
export { PROPOSAL_TOOLS, proposalEnded, setupDreamingView } from './dreaming.js';
export { createDreamingPage } from './dreaming-page.js';
export { createPages, navOf, type PageRoute, type PagesView } from './pages.js';
export { createScheduledPage } from './scheduled-page.js';
