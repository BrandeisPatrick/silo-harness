// The parts of the harness a person can change: the list each module registers its own in (registry.ts, app.parts) and
// whose a setting is (whose.ts). setup.ts answers the window; the page is src/renderer/pages/customize-page.ts.
export { count, type Part, Parts, tally } from './registry';
export { projectSays, whose } from './whose';
