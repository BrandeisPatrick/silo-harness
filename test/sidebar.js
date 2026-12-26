// The sidebar's pure logic (src/renderer/sessions/sidebar-model.ts): day groups around midnight and across a month, "Older",
// families placed by their newest member, nesting by forkedFrom and parentId, depth, orphans, a cycle in bad data,
// ordering stability, the indicator priority, a flow's run as one row, a sub-session's line of work, and search-result shaping. Run: node test/sidebar.js
//
// The renderer compiles to ES modules in dist/renderer. sidebar-model.js imports types only, so its source is loaded
// as a data: module (an import() of the .js path works too, but Node then warns about the package having no "type").
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');

(async () => {
  const load = (name) => import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(projectDir, `dist/renderer/sessions/${name}.js`), 'utf8')));
  const M = await load('sidebar-model');
  const { dayGroup, shortDate, buildTree, groupFamilies, visibleRows, indicatorFor, leadFor, shapeResults, cleanSnippet, matchRange, ancestorsOf, groupOf, titleMatches } = M;

  const at = (y, mo, d, h = 12, mi = 0) => new Date(y, mo, d, h, mi).getTime();

  // ---------- Day groups ----------
  const now = at(2026, 10, 5, 0, 5); // Nov 5, 00:05
  check('a minute after midnight is Today', dayGroup(at(2026, 10, 5, 0, 1), now) === 'Today');
  check('a minute before midnight is yesterday, labelled by its date', dayGroup(at(2026, 10, 4, 23, 59), now) === 'Nov 4');
  check('midnight itself is Today', dayGroup(at(2026, 10, 5, 0, 0), now) === 'Today');
  check('six days before is its own day', dayGroup(at(2026, 9, 30, 9), now) === 'Oct 30', dayGroup(at(2026, 9, 30, 9), now));
  check('seven days before is Older', dayGroup(at(2026, 9, 29, 23, 59), now) === 'Older');
  check('the future counts as Today', dayGroup(at(2026, 10, 6, 10), now) === 'Today');
  const march = at(2026, 2, 2, 8); // Mar 2 (across a month boundary, and February is short)
  check('across a month boundary: Mar 1 and Feb 28', dayGroup(at(2026, 2, 1, 1), march) === 'Mar 1' && dayGroup(at(2026, 1, 28, 23), march) === 'Feb 28');
  check('across a month boundary: Feb 24 is the sixth day before', dayGroup(at(2026, 1, 24, 0, 0), march) === 'Feb 24' && dayGroup(at(2026, 1, 23, 23, 59), march) === 'Older');
  const jan = at(2027, 0, 2, 9);
  check('across a year: Dec 31 is labelled with its year', dayGroup(at(2026, 11, 31, 22), jan) === 'Dec 31, 2026', dayGroup(at(2026, 11, 31, 22), jan));
  check('shortDate in the same year has no year', shortDate(at(2026, 10, 3), now) === 'Nov 3');

  // ---------- The tree ----------
  let t = 0;
  const meta = (id, o = {}) => ({ id, title: o.title ?? id, createdAt: o.createdAt ?? ++t, updatedAt: o.updatedAt ?? o.createdAt ?? t, messageCount: 1, ...o });
  const today = (h) => at(2026, 10, 5, h);
  const N = at(2026, 10, 5, 23); // Nov 5, 23:00
  const list = [
    meta('p', { createdAt: at(2026, 10, 1, 9), updatedAt: at(2026, 10, 1, 9) }), // old parent ...
    meta('f1', { forkedFrom: 'p', origin: 'fork', createdAt: at(2026, 10, 1, 10), updatedAt: at(2026, 10, 2, 10) }),
    meta('f2', { forkedFrom: 'p', origin: 'fork', createdAt: at(2026, 10, 1, 11), updatedAt: today(15) }), // ... whose newest member is today
    meta('f1a', { forkedFrom: 'f1', origin: 'fork', createdAt: at(2026, 10, 2, 11), updatedAt: at(2026, 10, 2, 11) }),
    meta('q', { createdAt: at(2026, 10, 3, 9), updatedAt: at(2026, 10, 3, 9) }),
    meta('s1', { parentId: 'q', origin: 'spawn', createdAt: at(2026, 10, 3, 10), updatedAt: at(2026, 10, 3, 10) }),
    meta('s2', { parentId: 'q', origin: 'spawn', mergedInto: 'q', createdAt: at(2026, 10, 3, 11), updatedAt: at(2026, 10, 3, 12) }),
    meta('orphan', { forkedFrom: 'gone', origin: 'fork', createdAt: at(2026, 10, 4, 9), updatedAt: at(2026, 10, 4, 9) }),
    meta('solo', { createdAt: today(9), updatedAt: today(9) }),
    meta('old', { createdAt: at(2026, 8, 1), updatedAt: at(2026, 8, 1) }),
  ];
  const roots = buildTree(list);
  const ids = (nodes) => nodes.map((n) => n.meta.id);
  check('roots: families newest activity first, orphan is a root', JSON.stringify(ids(roots)) === JSON.stringify(['p', 'solo', 'orphan', 'q', 'old']), ids(roots));
  const p = roots[0];
  check('forks nest under their source, oldest first', JSON.stringify(ids(p.children)) === '["f1","f2"]');
  check('a fork of a fork nests one deeper', p.children[0].children[0]?.meta.id === 'f1a' && p.children[0].children[0].depth === 2);
  check('sub-sessions nest by parentId', JSON.stringify(ids(roots.find((r) => r.meta.id === 'q').children)) === '["s1","s2"]');
  check('descendants count the whole family', p.descendants === 3);
  check('family activity is its newest member', p.activity === today(15));

  const groups = groupFamilies(roots, N);
  check('groups: Today, the days before newest first, Older last', JSON.stringify(groups.map((g) => g.label)) === JSON.stringify(['Today', 'Nov 4', 'Nov 3', 'Older']), groups.map((g) => g.label));
  check('a family is placed by its newest member (the Nov 1 parent shows under Today)', groups[0].families.some((f) => f.meta.id === 'p'));
  check('Older collects what is a week or more old', groups[3].families.length === 1 && groups[3].families[0].meta.id === 'old');

  // Stability: the order does not depend on the order of the input, and children do not jump when they get busy
  const shuffled = [...list].reverse();
  check('the tree does not depend on the input order', JSON.stringify(ids(buildTree(shuffled))) === JSON.stringify(ids(roots)));
  const busier = list.map((m) => (m.id === 'f1' ? { ...m, updatedAt: today(22) } : m));
  check('a child that becomes the newest keeps its place among its siblings', JSON.stringify(ids(buildTree(busier)[0].children)) === '["f1","f2"]');

  // Depth and a long chain
  const chain = [meta('c0', { createdAt: 1 })];
  for (let i = 1; i <= 6; i++) chain.push(meta(`c${i}`, { createdAt: 1 + i, forkedFrom: `c${i - 1}` }));
  const rowsChain = visibleRows(chain, { now: N, groupCollapsed: () => false, parentCollapsed: () => false }).filter((r) => r.kind === 'session');
  check('deep chains keep their depth', rowsChain.map((r) => r.depth).join() === '0,1,2,3,4,5,6');
  check('indent stops growing after three levels', rowsChain.map((r) => r.indent).join() === '0,1,2,3,3,3,3');

  // A cycle in bad data does not hang and leaves every session on screen exactly once
  const cyc = [meta('x', { forkedFrom: 'z', createdAt: 1 }), meta('y', { forkedFrom: 'x', createdAt: 2 }), meta('z', { forkedFrom: 'y', createdAt: 3 }), meta('self', { forkedFrom: 'self', createdAt: 4 })];
  const cycRows = visibleRows(cyc, { now: N, groupCollapsed: () => false, parentCollapsed: () => false }).filter((r) => r.kind === 'session');
  check('a cycle ends: every session appears once', cycRows.map((r) => r.meta.id).sort().join() === 'self,x,y,z', cycRows.map((r) => r.meta.id));
  check('a cycle is cut where it closes (z, the newest of the loop, becomes the root)', cycRows.find((r) => r.meta.id === 'z').depth === 0 && cycRows.find((r) => r.meta.id === 'y').depth === 2);
  check('a session that names itself as parent is a root', cycRows.find((r) => r.meta.id === 'self').depth === 0);
  check('ancestorsOf, nearest first', JSON.stringify(ancestorsOf(list, 'f1a')) === '["f1","p"]');
  check('groupOf follows the family', groupOf(list, 'f1a', N) === 'Today' && groupOf(list, 's1', N) === 'Nov 3');

  // ---------- Visible rows ----------
  const opts = (o = {}) => ({ now: N, currentId: 'solo', groupCollapsed: (l) => l === 'Older', parentCollapsed: () => false, ...o });
  const rows = visibleRows(list, opts());
  const shape = rows.map((r) => (r.kind === 'group' ? `[${r.label}]` : `${'  '.repeat(r.depth)}${r.meta.id}`));
  check('rows: groups and the tree in order, Older collapsed', JSON.stringify(shape) === JSON.stringify(['[Today]', 'p', '  f1', '    f1a', '  f2', 'solo', '[Nov 4]', 'orphan', '[Nov 3]', 'q', '  s1', '  s2', '[Older]']), shape);
  const row = (id, rs = rows) => rs.find((r) => r.kind === 'session' && r.meta.id === id);
  check('connector: f1 is not last (its line runs on), f2 is last', row('f1').last === false && row('f2').last === true);
  check('rails: f1a gets the line of f1 running past it to f2', JSON.stringify(row('f1a').rails) === '[1]', row('f1a').rails);
  check('the merged sub-session is marked merged', row('s2').merged === true && row('s1').merged === false);
  const collapsedP = visibleRows(list, opts({ parentCollapsed: (id) => id === 'p' }));
  check('a collapsed parent hides its family and shows the count', !row('f1', collapsedP) && row('p', collapsedP).collapsed && row('p', collapsedP).indicator.kind === 'family' && row('p', collapsedP).indicator.count === 3);
  check('a collapsed group shows only its label', visibleRows(list, opts({ groupCollapsed: (l) => l === 'Today' || l === 'Older' }))[1].kind === 'group');
  const hotRows = visibleRows(list, opts({ parentCollapsed: (id) => id === 'p', status: (id) => (id === 'f1a' ? { running: true } : undefined) }));
  check('a collapsed parent says that a session inside works', row('p', hotRows).indicator.kind === 'family' && row('p', hotRows).indicator.inside === 'running');
  const insideWaits = (o = {}) => visibleRows(list, opts({ parentCollapsed: (id) => id === 'p', status: (id) => (id === 'f1a' ? { running: true, attention: 'approval' } : id === 'f2' ? { running: true } : undefined), ...o }));
  check('… and has the dot when one inside waits, whatever else goes on there', JSON.stringify(row('p', insideWaits()).indicator) === '{"kind":"attention","reason":"approval","inside":true}', row('p', insideWaits()).indicator);
  check('… also while it works itself', row('p', insideWaits({ status: (id) => (id === 'f1a' ? { running: true, attention: 'approval' } : { running: true }) })).indicator.kind === 'attention');

  // ---------- Waiting for you ----------
  const shapeOf = (rs) => rs.map((r) => (r.kind === 'group' ? `[${r.label}]` : r.meta.id));
  const waitS1 = { status: (id) => (id === 's1' ? { running: true, attention: 'question' } : undefined) };
  check('a family with a session that waits is in a group of its own, on top', JSON.stringify(shapeOf(visibleRows(list, opts(waitS1)))) === JSON.stringify(['[Waiting for you]', 'q', 's1', 's2', '[Today]', 'p', 'f1', 'f1a', 'f2', 'solo', '[Nov 4]', 'orphan', '[Older]']), shapeOf(visibleRows(list, opts(waitS1))));
  check('the session on screen stays where it is: its card is in front of the user', shapeOf(visibleRows(list, opts({ ...waitS1, currentId: 's1' })))[0] === '[Today]');
  check('no group when nothing waits', !shapeOf(rows).includes('[Waiting for you]'));
  check('groupOf knows the group', groupOf(list, 's2', N, (m) => m.id === 's1') === 'Waiting for you' && groupOf(list, 'solo', N, (m) => m.id === 's1') === 'Today');


  // ---------- What wants the user, for ⌘K and ⌘J ----------
  {
    const st = { s1: { running: true, attention: 'question' }, f1a: { attention: 'approval' }, solo: { unread: true, failed: 'No key' }, orphan: { failed: 'seen already' }, f2: { unread: true } };
    const w = (current = '') => { const { waiting, failed } = M.wanting(list, current, (id) => st[id], N); return `${waiting.map((m) => m.id)}|${failed.map((m) => m.id)}`; };
    check('what waits, folded away or not, in the order of the list; what failed out of sight', w() === 'f1a,s1|solo', w());
    check('… the one on screen too, which has failed in front of the user', w('s1') === 's1,f1a|solo' || w('s1') === 'f1a,s1|solo', w('s1'));
    check('… and what failed is no news on screen', w('solo') === 'f1a,s1|', w('solo'));
    const { waiting } = M.wanting(list, '', (id) => st[id], N);
    const next = (from, all = waiting) => M.nextOf(all, from)?.id;
    check('the next one goes round, from any place', next('solo') === 'f1a' && next('f1a') === 's1' && next('s1') === 'f1a' && next('') === 'f1a');
    check('… and there is none beside the only one', next('s1', waiting.filter((m) => m.id === 's1')) === undefined && next('solo', []) === undefined);
    const run = { ...meta('run:r'), run: { id: 'r', name: 'claim', state: 'waiting', starter: 'solo', steps: ['w1'] } };
    check('… a run that this session started is in front of the user', next('solo', [run]) === undefined && next('w1', [run]) === undefined && next('q', [run]) === 'run:r');
  }

  // ---------- Indicator priority ----------
  const m0 = meta('m', { origin: 'fork', forkedFrom: 'p' });
  const ind = (st, o) => indicatorFor(m0, st, o)?.kind ?? null;
  check('waiting for the user beats running', ind({ running: true, attention: 'approval', unread: true }) === 'attention');
  check('running beats the rest', ind({ running: true, unread: true }) === 'running');
  check('waiting for the user beats unread', ind({ running: false, attention: 'plan', unread: true }) === 'attention');
  check('unread beats the kind glyph', ind({ running: false, unread: true }) === 'unread');
  check('unread is not shown for the session on screen', ind({ running: false, unread: true }, { current: true }) === 'fork');
  check('a run that failed out of sight has a mark of its own, until it is opened', JSON.stringify(ind({ running: false, unread: true, failed: 'No key' })) === '"failed"' && indicatorFor(m0, { running: false, unread: true, failed: 'No key' }).message === 'No key' && ind({ running: false, unread: true, failed: 'No key' }, { current: true }) === 'fork' && ind({ running: true, failed: 'No key' }) === 'running');
  const mDraft = meta('d1', { origin: 'user', draft: true });
  check('a draft shows once nothing else is up, and not on the session on screen', indicatorFor(mDraft, { running: false })?.kind === 'draft' && indicatorFor(mDraft, { running: true })?.kind === 'running' && indicatorFor(mDraft, { running: false, unread: true })?.kind === 'unread' && indicatorFor(mDraft, { running: false }, { current: true }) === null);
  check('a parent shows the family glyph', ind({ running: false }, { children: 2 }) === 'family');
  check('a fork shows the fork glyph', ind({ running: false }) === 'fork');
  check('a sub-session shows its glyph; a scheduled run nothing at the end (its lightning is in front)', indicatorFor(meta('s', { origin: 'spawn', parentId: 'q' }), { running: false })?.kind === 'spawn' && indicatorFor(meta('r', { origin: 'schedule' }), undefined) === null);
  check('… and names the custom agent it runs as', JSON.stringify(indicatorFor(meta('s', { origin: 'spawn', parentId: 'q', agent: 'reviewer' }), { running: false })) === '{"kind":"spawn","agent":"reviewer"}');
  check('a scheduled run shows unread and waiting like any session', indicatorFor(meta('r2', { origin: 'schedule' }), { running: false, unread: true })?.kind === 'unread' && indicatorFor(meta('r3', { origin: 'schedule' }), { running: false, attention: 'approval' })?.kind === 'attention');
  check('a dream: the dot while it waits, else nothing at the end; unread still shows', indicatorFor(meta('dw', { origin: 'dream', dream: { id: 'x', waiting: 2 } }), { running: false })?.kind === 'dream' && indicatorFor(meta('dn', { origin: 'dream', dream: { id: 'x', waiting: 0 } }), { running: false }) === null && indicatorFor(meta('du', { origin: 'dream', dream: { id: 'x', waiting: 0 } }), { running: false, unread: true })?.kind === 'unread');
  check('the lead: lightning for a scheduled run, the moon for a dream, nothing for the rest', leadFor(meta('l1', { origin: 'schedule' })) === 'schedule' && leadFor(meta('l2', { origin: 'dream' })) === 'dream' && leadFor(meta('l3', { origin: 'user' })) === null && leadFor(meta('l4', { origin: 'fork' })) === null);
  check('a plain session shows nothing', indicatorFor(meta('u', { origin: 'user' }), { running: false }) === null);
  check('the status on the meta is used when none is passed', indicatorFor(meta('v', { status: { running: true } }), undefined)?.kind === 'running');

  // ---------- A run of a flow is one row (run-rows.ts) ----------
  {
    const { withRuns, withoutSteps, followRuns, sessionOfRun, showsRun, runWord, runLine } = await load('run-rows');
    const step = (id, title, o = {}) => meta(id, { title: `report: ${title}`, origin: 'flow', flow: { run: 'r1', step: title }, parentId: 'q', createdAt: today(10), updatedAt: today(10), ...o });
    const flowList = [...list, step('w1', 'Write', { createdAt: today(10) }), step('c1', 'Check', { createdAt: today(11) }), step('w2', 'Write (round 2)', { createdAt: today(12) })];
    const runOf = (o = {}) => ({ id: 'r1', name: 'report', state: 'running', sessionId: 'q', cwd: '/w', startedAt: today(9), ...o });
    // Runs start folded: the view passes that in
    const folded = (o = {}) => opts({ parentCollapsed: (id) => id.startsWith('run:'), ...o });
    const flowRows = (runs, o, un) => visibleRows(withRuns(flowList, runs, un), o ?? folded());
    const r1 = row('run:r1', flowRows([runOf()]));
    check('the steps of a run are one row, with the name of the flow', r1?.meta.title === 'report' && !row('w1', flowRows([runOf()])) && flowRows([runOf()]).filter((r) => r.kind === 'session' && r.meta.run).length === 1, r1);
    check('… under the session that started it', r1.parentId === 'q' && r1.depth === 1 && r1.collapsed && r1.descendants === 3);
    check('… with its state', r1.indicator.kind === 'run' && r1.indicator.state === 'running' && r1.indicator.mark === 'running' && runWord('running') === 'Working' && runWord('waiting') === 'Waits for you' && runWord('done') === 'Done', r1.indicator);
    check('… in a second line while it goes, with the step it is at, and in one word when it is over', runLine({ state: 'running', at: 'Check' }) === 'Working: Check' && runLine({ state: 'waiting', at: 'Send' }) === 'Waits for you: Send' && runLine({ state: 'running' }) === 'Working' && ['done', 'failed', 'stopped', null].every((state) => runLine({ state, at: 'Check' }) === null));
    const openRun = flowRows([runOf()], opts());
    check('opened, its steps are under it, oldest first, without the name of the flow', JSON.stringify(openRun.filter((r) => r.parentId === 'run:r1').map((r) => r.meta.title)) === '["Write","Check","Write (round 2)"]', openRun.filter((r) => r.parentId === 'run:r1').map((r) => r.meta.title));
    check('… a title the user gave is left alone', withRuns([step('w9', 'x', { title: 'Mine' })], [runOf()])[0].title === 'Mine');
    const lone = withRuns(flowList, [runOf({ sessionId: 'empty' })]).find((m) => m.run);
    check('started from a session that is not in the list, the run stands by itself', lone.parentId === undefined && row('run:r1', flowRows([runOf({ sessionId: 'empty' })])).depth === 0);
    check('the runs of a list without any change nothing', withRuns(list, []) === list);
    // Three claims: each row has what its run was started with, and its steps leave it to the row
    const claim = (n) => ({ ...runOf({ id: `c${n}`, about: n, sessionId: 'empty' }), name: 'claim' });
    const draft = (n) => meta(`d${n}`, { title: `claim · ${n}: Draft (round 2)`, origin: 'flow', flow: { run: `c${n}`, step: 'Draft' }, createdAt: today(10), updatedAt: today(10) });
    const three = [draft('1042'), draft('1043'), meta('own', { title: 'The 1042 letter' })];
    const names = (runs) => new Map(runs.map((r) => [r.id, `${r.name} · ${r.about}`]));
    const claims = withRuns(three, [claim('1042'), claim('1043')], { names });
    check('a run is called by its flow and what it was started with', claims.filter((m) => m.run).map((m) => m.title).join() === 'claim · 1042,claim · 1043', claims.filter((m) => m.run).map((m) => m.title));
    check('… its steps only by their own names', claims.find((m) => m.id === 'd1042').title === 'Draft (round 2)', claims.find((m) => m.id === 'd1042').title);
    const search = (q, hits) => withoutSteps(shapeResults(q, [...three, ...claims.filter((m) => m.run)], hits), three).map((r) => r.id).sort().join();
    check('a search finds the run by its answer, once, not each of its steps', search('1042') === 'own,run:c1042' && search('claim') === 'run:c1042,run:c1043', [search('1042'), search('claim')]);
    check('… a step by its own name, and one with the words in its conversation', search('1042 draft') === 'd1042' && search('1042', [{ sessionId: 'd1042', role: 'assistant', snippet: 'Claim 1042 is paid.', matchStart: 6, matchEnd: 10, count: 1 }]) === 'd1042,own,run:c1042', search('1042 draft'));
    // The same three, started at once: one row for them, folded, and they are under it
    const batch = (n, nr, o = {}) => ({ ...claim(n), batch: { id: 'b1', nr, of: 3 }, ...o });
    const many = (runs) => ({ name: `claim, ${runs.length} runs`, state: runs.some((r) => r.state === 'waiting') ? 'waiting' : 'done', line: 'how they stand' });
    const wait = [batch('1042', 1, { state: 'waiting' }), batch('1043', 2, { state: 'waiting' }), batch('1044', 3, { state: 'done' })];
    const at3 = (runs, o, more) => visibleRows(withRuns(three, runs, { names, many, ...more }), o ?? folded());
    const one = at3(wait);
    check('runs that were started at once are one row', one.filter((r) => r.kind === 'session' && r.meta.run).map((r) => r.meta.title).join() === 'claim, 3 runs' && row('run:b1', one).collapsed && one[0].label === 'Waiting for you', one.map((r) => r.meta?.title ?? r.label));
    check('… with the dot when one of them waits, and how they stand', row('run:b1', one).indicator.mark === 'attention' && runLine(row('run:b1', one).meta.run) === 'how they stand' && JSON.stringify(row('run:b1', one).meta.run.many.runs) === '["c1042","c1043"]', row('run:b1', one));
    const unfolded = at3(wait, opts());
    check('unfolded, each has its own words, without the name the row above says', unfolded.filter((r) => r.parentId === 'run:b1').map((r) => r.meta.title).join() === '1042,1043' && row('d1042', unfolded).parentId === 'run:c1042', unfolded.filter((r) => r.parentId === 'run:b1').map((r) => r.meta.title));
    check('one that is left alone has its own row again', at3([batch('1042', 1, { state: 'waiting' }), claim('1043')]).filter((r) => r.meta?.run && !r.parentId).map((r) => r.meta.title).sort().join() === 'claim · 1042,claim · 1043');
    const from = at3(wait.map((r) => ({ ...r, sessionId: 'own' })), opts());
    check('they stand under the session that started them, which a click brings up', row('run:b1', from).parentId === 'own' && sessionOfRun(row('run:b1', from).meta, () => false) === 'own' && sessionOfRun(row('run:c1043', from).meta, () => false) === 'own');
    check('… and without one there is none to bring up', sessionOfRun(row('run:b1', one).meta, () => false) === undefined);
    check('all over: no second line, and unseen once', runLine({ ...row('run:b1', one).meta.run, state: 'done' }) === null && row('run:b1', at3(wait.map((r) => ({ ...r, state: 'done' })), undefined, { unseen: (id) => id === 'c1043' })).indicator.mark === 'unread');
    check('a run without a session of a step has a row while it goes or wants something', withRuns(list, [runOf()]).some((m) => m.run) && withRuns(list, [runOf({ state: 'stuck' })]).some((m) => m.run));
    check('… and once it is over only until it was seen', !withRuns(list, [runOf({ state: 'done' })]).some((m) => m.run) && withRuns(list, [runOf({ state: 'done' })], { unseen: () => true }).some((m) => m.run));
    const noRecord = row('run:r1', flowRows([]));
    check('a run whose record is gone is named after its steps and claims no state', noRecord?.meta.title === 'report' && noRecord.indicator.state === null && noRecord.parentId === 'q', noRecord);
    check('a fork of a step is the user’s own', withRuns([...flowList, meta('fw', { origin: 'fork', forkedFrom: 'w1', flow: { run: 'r1', step: 'Write' } })], [runOf()]).find((m) => m.id === 'fw').forkedFrom === 'w1');
    const waitRows = flowRows([runOf({ state: 'waiting' })]);
    check('a run that waits has the dot, and its family is on top', row('run:r1', waitRows).indicator.mark === 'attention' && waitRows[0].label === 'Waiting for you');
    check('… not while the session it was started from is on screen', flowRows([runOf({ state: 'waiting' })], folded({ currentId: 'q' }))[0].label === 'Today' && flowRows([runOf({ state: 'waiting' })], folded({ currentId: 'w1' }))[0].label === 'Today');
    check('one that is stuck, or stands still at a limit, wants the user as well: the dot, and what it is', ['stuck', 'paused'].every((state) => {
      const rs = flowRows([runOf({ state })], folded(), { unseen: () => true });
      const i = row('run:r1', rs).indicator;
      return i.mark === 'attention' && i.state === state && rs[0].label === 'Waiting for you' && !row('run:r1', rs).meta.status.unread;
    }) && runLine({ state: 'stuck', at: 'Check' }) === 'Stuck: Check' && runLine({ state: 'paused' }) === 'Paused');
    const night = new Date(2026, 11, 26, 2, 10).getTime();
    const [waits] = withRuns([], [{ id: 'r9', name: 'claim', state: 'running', at: 'Read', later: { until: night, why: 'x' }, startedAt: 1 }]);
    check('one that is over without all of it says so', runLine({ state: 'done', through: 1 }) === 'Done, 1 let through' && runLine({ state: 'done' }) === null);
    check('one whose provider does not answer: until when, and it does not turn', runLine(waits.run) === 'Tries again at 02:10: Read' && runLine({ ...waits.run, state: 'waiting' }) === 'Waits for you: Read' && !waits.status.running, waits);
    check('… and the session that started it has the dot, unfolded too', JSON.stringify(row('q', waitRows).indicator) === '{"kind":"attention","reason":"approval","inside":true}' && row('q', waitRows).collapsed === false && JSON.stringify(row('q', flowRows([runOf({ state: 'waiting' })], opts({ parentCollapsed: () => true }))).indicator) === '{"kind":"attention","reason":"approval","inside":true}', row('q', waitRows).indicator);
    check('… one that works, failed or is over leaves it as it was', ['running', 'failed', 'done'].every((state) => row('q', flowRows([runOf({ state })])).indicator.kind === 'family'));
    const card = flowRows([runOf()], folded({ status: (id) => (id === 'c1' ? { running: true, attention: 'approval' } : undefined) }));
    check('a step that asks: its run waits for the user', row('run:r1', card).indicator.mark === 'attention' && row('run:r1', card).indicator.state === 'waiting');
    const over = (un, status) => row('run:r1', flowRows([runOf({ state: 'done', endedAt: today(13) })], folded({ status }), { unseen: () => un, status })).indicator;
    check('a run that is over and unseen has the dot, once', over(true).mark === 'unread' && over(true).state === 'done' && over(false).mark === undefined);
    check('… and not beside that of the session that started it', over(true, (id) => (id === 'q' ? { running: false, unread: true } : undefined)).mark === undefined);
    check('a family moves up with its run', groupOf(withRuns(flowList, [runOf()]), 'w1', N) === 'Today');
    check('the way to a step goes through its run', JSON.stringify(ancestorsOf(withRuns(flowList, [runOf()]), 'w1')) === '["run:r1","q"]');
    const none = { going: [], unseen: [] };
    const off = () => false;
    check('a run that was over before is no news', JSON.stringify(followRuns(none, [runOf({ state: 'done' })], off)) === JSON.stringify(none));
    const went = followRuns(none, [runOf()], off);
    check('a run that comes to rest out of sight is unseen', JSON.stringify(followRuns(went, [runOf({ state: 'done' })], off)) === '{"going":[],"unseen":["r1"]}' && JSON.stringify(followRuns(went, [runOf({ state: 'stuck' })], off).unseen) === '["r1"]');
    check('… and in sight it is not', JSON.stringify(followRuns(went, [runOf({ state: 'done' })], () => true)) === JSON.stringify(none));
    const unseenRun = followRuns(went, [runOf({ state: 'done' })], off);
    check('… nor again after it was looked at', JSON.stringify(followRuns(followRuns(unseenRun, [runOf({ state: 'done' })], () => true), [runOf({ state: 'done' })], off)) === JSON.stringify(none));
    check('it goes on: unseen no more; its record is gone: forgotten', followRuns(unseenRun, [runOf()], off).unseen.length === 0 && JSON.stringify(followRuns(unseenRun, [], off)) === JSON.stringify(none));
    const clickOf = (runs, busy = '') => sessionOfRun(withRuns(flowList, runs).find((m) => m.run), (id) => id === busy);
    check('a click brings up the session that started it, or the step at work, or the last one', clickOf([runOf()]) === 'q' && clickOf([runOf({ sessionId: 'x' })], 'c1') === 'c1' && clickOf([runOf({ sessionId: 'x' })]) === 'w2');
    check('the run is in sight with its session or one of its steps', showsRun(lone.run, 'w1') && showsRun(lone.run, 'empty') && !showsRun(lone.run, 'solo') && !showsRun({ steps: [] }, ''));
  }

  // ---------- Search ----------
  const sm = [
    meta('a', { title: 'Fix the login bug', updatedAt: 30 }),
    meta('b', { title: 'Login page redesign', updatedAt: 20 }),
    meta('c', { title: 'Benchmarks', updatedAt: 40 }),
    meta('d', { title: 'Docs', updatedAt: 10 }),
  ];
  check('title matching: every word, any case', titleMatches('Fix the login bug', 'LOGIN fix') && !titleMatches('Fix the login bug', 'login page'));
  const r0 = shapeResults('login', sm, null);
  check('titles filter at once, newest first', r0.map((r) => r.id).join() === 'a,b' && r0[0].titleMatch?.join() === '8,13');
  const hits = [
    { sessionId: 'c', title: 'Benchmarks', updatedAt: 40, role: 'assistant', snippet: '…the  login\nflow is slow…', matchStart: 6, matchEnd: 11, count: 3 },
    { sessionId: 'b', title: 'Login page redesign', updatedAt: 20, role: 'user', snippet: 'the login form', matchStart: 4, matchEnd: 9, count: 1 },
    { sessionId: 'zz', title: 'Gone', updatedAt: 50, role: 'user', snippet: 'login', matchStart: 0, matchEnd: 5, count: 1 },
    { sessionId: 'd', title: 'Docs', updatedAt: 10, role: 'tool', snippet: 'login', matchStart: 0, matchEnd: 5, count: 1, trashed: true },
  ];
  const r1 = shapeResults('login', sm, hits);
  check('content matches follow the title matches; unknown and trashed sessions are left out', r1.map((r) => r.id).join() === 'a,b,c', r1.map((r) => r.id));
  check('one result per session; a title match takes its session\'s snippet', r1.filter((r) => r.id === 'b').length === 1 && r1[1].snippet?.text === 'the login form' && r1[1].role === 'user');
  check('a content-only match has no title highlight', r1[2].titleMatch === null && r1[2].count === 3);
  const sn = r1[2].snippet;
  check('snippets are one line with the match offsets kept', sn.text === '…the login flow is slow…' && sn.text.slice(sn.start, sn.end) === 'login', sn);
  const bad = cleanSnippet({ snippet: 'abc', matchStart: 10, matchEnd: -4 });
  check('match offsets out of range are clamped', bad.start === 3 && bad.end === 3);
  check('an empty snippet gives none', cleanSnippet({ snippet: '   ', matchStart: 0, matchEnd: 1 }) === null);
  check('the highlight is the whole query when it occurs, else its first word', matchRange('Login page', 'login page')?.join() === '0,10' && matchRange('page Login', 'login x')?.join() === '5,10');
  check('an empty query has no results', shapeResults('   ', sm, hits).length === 0);
  check('no match at all: an empty list', shapeResults('zebra', sm, []).length === 0);

  // ---------- What a sub-session's row says of its work (work-rows.ts) ----------
  {
    // (it imports from the renderer's own files: a copy with a package.json that says they are modules)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-work-rows-'));
    for (const f of ['sessions/work-rows.js', 'dom.js', 'icons.js']) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.copyFileSync(path.join(projectDir, 'dist/renderer', f), path.join(dir, f));
    }
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    const { workFrom, takeEvent, workLine, workTime, familyLine } = await import(pathToFileURL(path.join(dir, 'sessions/work-rows.js')).href);
    fs.rmSync(dir, { recursive: true, force: true });
    const words = (name, args) => (name === 'bash' ? `Runs ${args.command ?? 'a command'}` : `Read ${args.path}`);
    let t = 1_000_000;
    let w = workFrom({ ms: 0, tokens: 0 }, t, words);
    const line = () => workLine(w, t);
    const on = (ev, later = 0) => (w = takeEvent(w, ev, (t += later), words));
    const says = (text, facts, state) => line()?.text === text && line().facts === facts && (!state || line().state === state);
    check('one that never ran says nothing', line() === null);
    on({ type: 'run_start' });
    check('at work: what it does, for how long', says('Working', '0s', 'running'), line());
    on({ type: 'text_delta', text: 'x' }, 2000);
    const same = w;
    check('… more of the same text changes nothing', on({ type: 'text_delta', text: 'y' }) === same && says('Writing', '2s'), line());
    on({ type: 'usage', promptTokens: 1200, completionTokens: 300 });
    on({ type: 'tool_start', id: 'a', name: 'read_file', args: { path: 'src/app.ts' } }, 1000);
    check('… the call at work, and its tokens while no price is known', says('Read src/app.ts', '3s · 1.5k tok'), line());
    on({ type: 'cost', label: '$0.12' });
    on({ type: 'tool_start', id: 'b', name: 'bash', args: { command: 'npm publish' } }, 57_000);
    check('… its price once that is known', says('Runs npm publish', '1m 00s · $0.12'), line());
    on({ type: 'approval_request', id: 'c', name: 'bash', detail: 'npm publish' });
    t += 600_000;
    check('a card of it: what it asks, and the clock stands still', says('Asks: npm publish', '1m 00s · $0.12', 'waiting'), line());
    on({ type: 'approval_resolved', id: 'c', ok: true, scope: 'once' });
    t += 5000;
    check('… and goes on from there', says('Runs npm publish', '1m 05s · $0.12', 'running'), line());
    on({ type: 'question_request', id: 'q', questions: [{ question: 'Which\n registry?' }] });
    check('a question is said in one line', says('Asks: Which registry?', '1m 05s · $0.12', 'waiting'), line());
    on({ type: 'question_resolved', id: 'q' });
    check('a run that goes on by itself is not over', on({ type: 'run_end', reason: 'done', continued: true }) === w && line().state === 'running');
    on({ type: 'run_end', reason: 'done' }, 1000);
    check('done', says('Done', '1m 06s · $0.12', 'done'), line());
    w = workFrom({ ms: 66_000, tokens: 1500, cost: '$0.12', endedAt: t, result: 'Published 1.2.0' }, t, words);
    check('… then the first line of what came of it', says('Published 1.2.0', '1m 06s · $0.12', 'done'), line());
    w = workFrom({ ms: 1000, tokens: 0, endedAt: t, failed: 'No key', result: 'So far' }, t, words);
    check('one that stopped on an error says which', says('No key', '1s', 'failed'), line());
    w = workFrom({ ms: 1000, since: t - 4000, tokens: 10, asks: '', tool: { name: 'bash', args: { command: 'rm -r out' } } }, t, words);
    check('opened in the middle of it: the same words', says('Asks: rm -r out', '5s · 10 tok', 'waiting'), line());
    check('times', [0, 59_999, 60_000, 3_599_000, 3_900_000].map(workTime).join() === '0s,59s,1m 00s,59m 59s,1h 05m', [0, 59_999, 60_000, 3_599_000, 3_900_000].map(workTime));
    check('several of them in a line', familyLine(['running', 'waiting', 'running']) === '3 sub-sessions, 1 waits for you, 2 working' && familyLine(['waiting', 'waiting']) === '2 sub-sessions, 2 wait for you' && familyLine(['done', 'done', 'failed']) === '3 sub-sessions, 1 stopped on an error' && familyLine(['done', 'done']) === '2 sub-sessions, all done');
  }

  // ---------- Where a result opens (src/renderer/transcript/found-text.ts) ----------
  const F = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(projectDir, 'dist/renderer/transcript/found-text.js'), 'utf8')));
  const quote = (query, text) => ({ query, text, start: text.toLowerCase().indexOf(query.split(' ')[0]), end: text.toLowerCase().indexOf(query.split(' ')[0]) + query.split(' ')[0].length });
  const texts = ['What about a negative count?', 'It is refused.', 'The negative count is the total as it is.', 'Nothing here'];
  check('found text: the message the result quotes, its Markdown aside', F.quotedIn(texts, quote('negative count', 'The **negative** `count` is the total as it is.')) === 2 && F.quotedIn(texts, quote('negative count', 'What about a negative count?')) === 0);
  check('found text: a quote that is not on the page leads to the first message with every word', F.quotedIn(texts, quote('negative count', '…no such negative line…')) === 0);
  check('found text: nothing with every word, or no word', F.quotedIn(texts, quote('zebra', 'zebra')) === -1 && F.quotedIn(texts, { query: ' ', text: '', start: 0, end: 0 }) === -1);
  check('found text: marks the words as typed when they stand together, else each', JSON.stringify([F.markedIn(texts[0], 'Negative count'), F.markedIn(texts[0], 'count about')]) === '[[[13,27]],[[5,10],[22,27]]]', [F.markedIn(texts[0], 'Negative count'), F.markedIn(texts[0], 'count about')]);

  done();
})().catch((err) => {
  console.log('FAIL crashed', err && err.stack);
  process.exit(1);
});
