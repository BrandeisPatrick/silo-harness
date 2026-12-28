// The window's actions and the command palette, without a window: one list of actions with their keys
// (src/renderer/widgets/actions.ts), which every hint in the page repeats, and what the palette finds for what is typed
// (src/renderer/palette/model.ts).
// Run: npm run build && node test/command-palette.js
const fs = require('node:fs');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');
/** A module of the window that imports nothing at run time */
const load = (rel) => import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(path.join(projectDir, 'dist/renderer', rel), 'utf8'))}`);

(async () => {
  const { ACTIONS, actionOfKeys } = await load('widgets/actions.js');
  const { findEntries, fits } = await load('palette/model.js');

  // ---------- 1. The list ----------
  const ids = ACTIONS.map((a) => a.id).filter(Boolean);
  check('1: an action is there once, and one without a key can still be chosen', new Set(ids).size === ids.length && ACTIONS.every((a) => a.id || a.keys), ids);
  const chords = ACTIONS.filter((a) => a.id && a.keys).map((a) => a.keys.join(''));
  check('1: no two of them have the same key', new Set(chords).size === chords.length, chords);
  const press = (key, more = {}) => actionOfKeys({ key, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, ...more });
  check('1: ⌘K is the palette, ⌘L the chat bar', press('k') === 'palette' && press('l') === 'compose' && press('j') === 'next-waiting');
  check('1: a letter with ⇧ is another key', press('f') === 'search' && press('F', { shiftKey: true }) === 'flow' && press('t') === 'new-terminal' && press('T', { shiftKey: true }) === 'terminal' && press('N', { shiftKey: true }) === undefined);
  check('1: a sign is itself with ⇧ or without, as keyboards differ', press('/') === 'shortcuts' && press('?', { shiftKey: true }) === 'shortcuts' && press('/', { shiftKey: true }) === 'shortcuts' && press(',') === 'settings');
  check('1: Ctrl does for ⌘; a key alone, with ⌥, or one nobody has is none', press('k', { metaKey: false, ctrlKey: true }) === 'palette' && press('k', { metaKey: false }) === undefined && press('k', { altKey: true }) === undefined && press('u') === undefined && press('Enter') === undefined);
  // What the page itself says of keys: the tips of buttons and the rows of the side bar
  const html = fs.readFileSync(path.join(projectDir, 'src/renderer/index.html'), 'utf8');
  const said = [...html.matchAll(/data-tip-kbd="([^"]+)"|class="nav-kbd">([^<]+)</g)].map((m) => (m[1] ?? m[2]).replace(/ /g, ''));
  const known = new Set(ACTIONS.flatMap((a) => [a.keys, a.alt]).filter(Boolean).map((k) => k.join('')));
  const strange = said.filter((k) => !known.has(k) && k !== '↵');
  check('1: a key named in the page is one of the list', said.length > 10 && !strange.length, strange);

  // ---------- 2. What fits ----------
  const at = (label, query, more = {}) => fits({ label, ...more }, query);
  check('2: its whole name, its beginning, the beginnings of its words, a part of it', at('Hooks', 'hooks') === 0 && at('Hooks for the release', 'hooks') === 1 && at('The release hooks', 'hooks') === 2 && at('Webhooks', 'hooks') === 3);
  check('2: words in any order, each has to be there', at('Toggle terminal', 'term tog') === 2 && at('Toggle terminal', 'term nope') === null);
  check('2: the words beside a name count from their beginning, after every name', at('Models', 'provider', { also: 'provider switch' }) === 4 && at('Models', 'witch', { also: 'provider switch' }) === null);
  check("2: accents and capitals are no matter, a command goes by its name or its plugin's", at('Résumé der Woche', 'resume') === 1 && at('/format-tools:review', 'review') === 2 && at('/format-tools:review', '/format') === 1 && at('/review', '/rev') === 1);

  // ---------- 3. The groups ----------
  const e = (label, more = {}) => ({ label, run() {}, ...more });
  const groups = [
    { label: 'Sessions', atFirst: 2, entries: ['Fix the hooks', 'Two', 'Three'].map((l) => e(l)) },
    { label: 'Actions', entries: ['New session', 'Toggle flow'].map((l) => e(l)) },
    { label: 'Settings', atFirst: 0, entries: ['General', 'Hooks'].map((l) => e(l)) },
  ];
  const see = (query, from = groups) => findEntries(from, query).map((g) => `${g.label}: ${g.entries.map((x) => x.label).join(', ')}`);
  check('3: at first the last sessions and every action', see('').join(' | ') === 'Sessions: Fix the hooks, Two | Actions: New session, Toggle flow' && see('  ').length === 2, see(''));
  check('3: the group with the best one comes first', see('hooks').join(' | ') === 'Settings: Hooks | Sessions: Fix the hooks', see('hooks'));
  check('3: what was held back at first is found', see('three').join() === 'Sessions: Three');
  check('3: nothing for what nothing is called', see('zebra').length === 0);
  const many = [{ label: 'Sessions', entries: Array.from({ length: 30 }, (_, i) => e(`Plan ${i}`)).concat(e('Plan')) }];
  check('3: six of a group at most, the best first, others in their order', see('plan', many).join() === 'Sessions: Plan, Plan 0, Plan 1, Plan 2, Plan 3, Plan 4', see('plan', many));
  done();
})();
