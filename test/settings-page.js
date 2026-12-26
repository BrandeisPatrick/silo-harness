// The settings page's pure pieces (src/renderer/settings/model.ts, the mods' in src/renderer/mods/model.ts): the search
// matcher, the field validators, the config patches, the mod permission words and chips, the settings.json state chip
// and the schedule helpers.
// The page itself needs a DOM: it is checked live by test/live/settings-page.js. Run: node test/settings-page.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');

(async () => {
  // The window's modules are ES modules in a package without "type": .mjs copies load them without Node's warning.
  // settings/model.js imports isModTab from the mods module's front door, pointed here at mods/model.js (the file
  // that declares it, which imports nothing at run time), so the two copies stand alone; m holds the names of both.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-settings-page-'));
  for (const d of ['settings', 'mods']) fs.mkdirSync(path.join(dir, d));
  fs.copyFileSync(path.join(projectDir, 'dist/renderer/mods/model.js'), path.join(dir, 'mods/model.mjs'));
  fs.writeFileSync(path.join(dir, 'settings/model.mjs'), fs.readFileSync(path.join(projectDir, 'dist/renderer/settings/model.js'), 'utf8').replace("'../mods/index.js'", "'../mods/model.mjs'"));
  const m = { ...(await import(pathToFileURL(path.join(dir, 'settings/model.mjs')).href)), ...(await import(pathToFileURL(path.join(dir, 'mods/model.mjs')).href)) };
  fs.rmSync(dir, { recursive: true, force: true });

  // --- sections ---------------------------------------------------------------
  const nav = m.SECTIONS.filter((s) => !s.searchOnly);
  const groups = [0, 1, 2].map((g) => nav.filter((s) => s.group === g).map((s) => s.id).join());
  check('eighteen pages in three groups in the navigation', nav.length === 18 && groups.join(' | ') === 'general,model,instructions,tools,permissions,appearance | browser,remote,plugins,mods,mcp,skills,agents,flows,hooks | usage,history,developer', groups);
  check('Customize, Scheduled and Dreaming are pages, not sections; a search-only Pages section stands for them', !m.SECTIONS.some((s) => s.id === 'scheduled' || s.id === 'dreaming') && m.SECTIONS.filter((s) => s.searchOnly).map((s) => s.id).join() === 'pages' && !m.isSectionId('pages') && !m.isSectionId('scheduled') && JSON.stringify(m.PAGE_SECTIONS) === JSON.stringify(['customize', 'scheduled', 'dreaming']));
  check('Context, Configuration files and About are pages no more', ['context', 'files', 'about'].every((id) => !m.isSectionId(id)));
  check('… and each lands where its rows are now', JSON.stringify(['context', 'files', 'about'].map((t) => m.landingFor(t))) === JSON.stringify([{ section: 'model', row: 'autoCompact' }, { section: 'developer', row: 'file-user' }, { section: 'developer', row: 'cli' }]), ['context', 'files', 'about'].map((t) => m.landingFor(t)));
  // --- hooks -------------------------------------------------------------------
  const mainHooks = require(path.join(projectDir, 'dist/main/hooks/config.js'));
  check('Hooks lists the events the app fires, in their order; "Only for" where a matcher filters', JSON.stringify(m.HOOK_EVENTS.map((e) => e.event)) === JSON.stringify(mainHooks.HOOK_EVENTS) && m.HOOK_EVENTS.every((e) => !e.only || mainHooks.MATCHER_EVENTS.has(e.event)) && m.HOOK_EVENTS.filter((e) => /^(Pre|Post)ToolUse/.test(e.event)).every((e) => e.only));
  const entry = { name: 'x', event: 'PreToolUse', matcher: 'Bash', type: 'command', command: './a.sh', timeout: 600, source: 'user', sourceLabel: '/u/settings.json' };
  check('a hook\'s line: when, for what, whose file; the usual is not said', m.hookEntryLine(entry) === 'Before a tool runs · for Bash · /u/settings.json' && m.hookEntryLine({ ...entry, matcher: '*', if: 'Bash(rm *)', timeout: 5, onFailure: 'block', source: 'plugin', sourceLabel: 'guard' }) === 'Before a tool runs · if Bash(rm *) · blocks when it fails · 5 s · the plugin guard', m.hookEntryLine(entry));
  const ranAt = (more) => m.hookResult({ at: 0, decision: '', ...more }, 5 * 60_000);
  check('how its last run went', ranAt({}).text === 'nothing to say, 5 min ago' && ranAt({ decision: 'block' }).text === 'stopped it, 5 min ago' && ranAt({ decision: 'error', stderr: 'no such file' }).text === 'it failed: no such file, 5 min ago' && ranAt({ decision: 'error' }).bad && !ranAt({ decision: 'deny' }).bad);
  const used = (u) => ({ calls: 4, unpriced: 0, input: 900, cacheRead: 0, cacheWrite: 0, output: 100, usd: 1234.5, ...u });
  check('Usage: tokens short, dollars, and what has no price', ['1K tokens', '1.2M tokens', '12 tokens'].join() === [used({}), used({ cacheRead: 1_200_000 }), used({ input: 2, output: 10 })].map(m.usageTokens).join() && ['$1,234.50', '<$0.01', '$0.00', '$1,234.50 + 1 call without a price', 'No price known'].join('|') === [used({}), used({ usd: 0.001 }), used({ usd: 0 }), used({ unpriced: 1 }), used({ unpriced: 4, usd: 0 })].map(m.usageCost).join('|'));

  check('section ids are recognised', m.isSectionId('mods') && m.isSectionId('developer') && !m.isSectionId('nope'));
  check('old targets map to sections', m.sectionForTarget('mcp-section') === 'mcp' && m.sectionForTarget('rules-section') === 'permissions' && m.sectionForTarget('mods') === 'mods');
  check('a field id is not a section (the page looks it up)', m.sectionForTarget('ollama-baseURL') === null);
  check('moved rows name where they are now', m.movedRow('history-delete-all') === 'reset-sessions' && m.movedRow('sp-row-mods-remove-all') === 'reset-mods' && m.movedRow('appearance-background') === 'background' && m.movedRow('portkey-apiKey') === 'provider-apiKey' && m.movedRow('keepAwake') === '');
  check('cutMiddle keeps both ends', m.cutMiddle('/Users/me/Documents/projects/a-very-long-folder-name/app', 30) === '/Users/me/Docum…older-name/app' && m.cutMiddle('short', 30) === 'short' && m.cutMiddle('abcdefghij', 6, 3).endsWith('hij'), m.cutMiddle('/Users/me/Documents/projects/a-very-long-folder-name/app', 30));

  // --- search -----------------------------------------------------------------
  check('every word must start a word of the haystack', m.matchesQuery(['API key', 'Your gateway key'], 'api k') && !m.matchesQuery(['API key'], 'pi'));
  check('case and accents do not matter', m.matchesQuery(['Résumé settings'], 'RESUME'));
  check('keywords are searched', m.matchesQuery(['Keep awake', 'Stop this Mac', 'sleep caffeinate'], 'sleep'));
  check('an empty query matches everything', m.matchesQuery(['x'], '   '));
  check('nonsense matches nothing', !m.matchesQuery(['Theme', 'System follows'], 'zqxv'));
  check('punctuation splits words', m.matchesQuery(['settings.json file'], 'json'));

  // --- the way to the network ---------------------------------------------------
  {
    const st = (over) => ({ proxy: null, from: '', noProxy: [], offline: false, ...over });
    const lines = [st({}), st({ from: 'network.proxy' }), st({ proxy: 'http://p.test:8080', from: 'HTTPS_PROXY', noProxy: ['a', 'b', 'c', 'd', 'e'] }), st({ proxy: 'http://p.test:8080', from: 'macOS' })].map((s) => m.proxyLine(s));
    check('the proxy in effect, in a line', JSON.stringify(lines) === JSON.stringify(['None. A company’s goes in network.proxy.', 'None, whatever the environment and macOS say (network.proxy)', 'http://p.test:8080 (HTTPS_PROXY), not for a, b, c and 2 more', 'http://p.test:8080 (macOS). For MCP servers and commands, set network.proxy.']), lines);
    const r = (over) => m.reachLine({ kind: 'model', name: 'x', host: 'a.test', ok: true, ms: 40, ...over }, 'http://p.test:8080');
    const reach = [r({ via: 'http://p.test:8080' }), r({ ms: 1240, via: 'http://q.test:1', issuer: 'Example CA' }), r({ skipped: 'updates are off', ok: false, ms: 0 })];
    check('a connection that was tried, in a line: another proxy than the usual one is said', JSON.stringify(reach) === JSON.stringify(['a.test · 40 ms', 'a.test · 1.2 s · through http://q.test:1 · certificate from Example CA', 'a.test · updates are off']), reach);
  }

  // --- validators ---------------------------------------------------------------
  let p = m.parseInteger('0', 1, 500);
  check('0 model calls a request are refused', !p.ok && /from 1 to 500/.test(p.error), p);
  p = m.parseInteger('abc', 2048, 1048576);
  check('"abc" is not a number', !p.ok && /whole number/.test(p.error), p);
  p = m.parseInteger('16,384', 2048, 1048576);
  check('thousands separators are allowed', p.ok && p.value === 16384, p);
  const { SUBAGENT_LIMITS } = require(path.join(projectDir, 'dist/main/config/index.js'));
  check("the page's limits on sub-sessions are the main process's", JSON.stringify(m.SUB_SESSION_LIMITS.map((l) => [l.key, l.most]).sort()) === JSON.stringify(Object.entries(SUBAGENT_LIMITS).map(([k, l]) => [k, l.most]).sort()), m.SUB_SESSION_LIMITS.map((l) => [l.key, l.most]));
  check('decimals are refused for whole numbers', !m.parseInteger('12.5', 1, 100).ok);
  check('an empty number is refused', !m.parseInteger(' ', 1, 100).ok);
  const each = (parse, texts) => texts.map((t) => ((r) => (r.ok ? r.value : r.error))(parse(t)));
  check('a spending limit: dollars, nothing for none, and never 0', JSON.stringify(each(m.parseDollars, ['5', '$2.50', ' '])) === '[5,2.5,null]' && each(m.parseDollars, ['0', '-1', 'five', '1.234']).every((x) => /amount above 0/.test(x)), each(m.parseDollars, ['5', '$2.50', '0']));
  check('a limit of tokens: as people write them', JSON.stringify(each(m.parseTokens, ['4,000,000', '500k', '1.5M', ''])) === '[4000000,500000,1500000,null]' && each(m.parseTokens, ['0', 'many']).every((x) => /number of tokens/.test(x)), each(m.parseTokens, ['4,000,000', '500k', '1.5M', '']));
  p = m.parseUrl('http://localhost:11434/v1/');
  check('a URL keeps its path without the trailing slash', p.ok && p.value === 'http://localhost:11434/v1', p);
  check('a URL needs http(s)', !m.parseUrl('ftp://x').ok && !m.parseUrl('localhost:11434').ok && !m.parseUrl('').ok);
  check('text is trimmed', m.parseText('  x ').value === 'x');

  // --- config paths ---------------------------------------------------------------
  const cfg = { portkey: { model: 'a', contextWindow: 1 }, maxTurns: 40 };
  check('getPath reads nested fields', m.getPath(cfg, 'portkey.model') === 'a' && m.getPath(cfg, 'maxTurns') === 40 && m.getPath(cfg, 'x.y') === undefined);
  check('patchFor sends only the field', JSON.stringify(m.patchFor('portkey.model', 'b')) === '{"portkey":{"model":"b"}}' && JSON.stringify(m.patchFor('maxTurns', 3)) === '{"maxTurns":3}');
  check('the permission mode is patched alone', JSON.stringify(m.patchFor('permissionMode', 'bypass')) === '{"permissionMode":"bypass"}');
  check('compact steps: nearest offered value', m.nearestCompactStep(0.82) === 0.8 && m.nearestCompactStep(0.93) === 0.95 && m.nearestCompactStep('x') === 0.8);

  // --- mods ---------------------------------------------------------------------
  check('every permission has plain words', ['session:read', 'session:send', 'session:control', 'sessions:read', 'model', 'skills:read', 'config:read', 'config:write', 'schedules', 'remote', 'network'].every((k) => m.PERMISSION_WORDS[k] && m.PERMISSION_WORDS[k] !== k));
  check('chips: off, paused, invalid, problems, on', m.modChip({ state: 'off', problems: [] }).label === 'Off' && /Paused/.test(m.modChip({ state: 'paused', problems: [] }).label) && m.modChip({ state: 'invalid', problems: [] }).label === 'Problem' && m.modChip({ state: 'on', problems: [{}] }).label === 'Problem' && m.modChip({ state: 'on', problems: [] }) === null);
  const manifest = { name: 'Panel', permissions: ['config:read', 'network'], contributes: { views: [{ id: 'p', title: 'P', seat: 'rail' }], looks: [{ id: 'l', title: 'L', target: 'conversation', styles: ['l.css'] }] } };
  let sheet = m.grantSheet({ state: 'off', manifest, wants: [], wantsStyles: false, granted: [] });
  check('turning on lists what the manifest asks, in words', sheet.lines.length === 2 && /Reach the internet/.test(sheet.lines[1]) && /Turn on Panel/.test(sheet.title));
  check('… with the network warning, and nothing of its look (a look asks at its first Use)', sheet.warnings.length === 1 && /leave this Mac/.test(sheet.warnings[0]));
  sheet = m.grantSheet({ state: 'paused', manifest, wants: ['network'], wantsStyles: false, granted: ['config:read'] });
  check('a paused mod lists only what is new', sheet.lines.length === 1 && /Give Panel more access\?/.test(sheet.title) && sheet.warnings.length === 1);
  const use = m.useSheet({ state: 'off', manifest: { name: 'Teal', permissions: ['session:read'] }, wants: ['session:read'], approved: false }, 'conversation');
  check('the first Use of a look: what its pages may do, that it restyles, and to trust where it came from', /Use Teal\?/.test(use.title) && use.lines.length === 1 && /restyles the conversation/.test(use.warnings[0]) && /trust where it came from/.test(use.warnings[1]));
  check('… a background says so', /draws behind the whole window/.test(m.useSheet({ state: 'off', manifest: { name: 'B' }, wants: [] }, 'background').warnings[0]));
  check('a mod id from a name', m.deriveModId('Word count!') === 'word-count' && m.deriveModId('9 lives') === 'lives' && m.deriveModId('x') === 'x-mod' && m.deriveModId('') === '');
  check('mod ids are validated like the manifest', m.validModId('word-count') && !m.validModId('Word') && !m.validModId('a') && !m.validModId('1abc'));

  // --- The one line of a row ----------------------------------------------------------
  check('the first sentence of a description', m.firstSentence('Reviews code. Use it after an edit.') === 'Reviews code.' && m.firstSentence(' Uses v1.2\nof it ') === 'Uses v1.2 of it' && m.firstSentence('') === '');
  const { settingName } = await import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(path.join(projectDir, 'dist/renderer/settings/setting-names.js'), 'utf8'))}`);
  const limits = [...fs.readFileSync(path.join(projectDir, 'src/renderer/settings/config-sections.ts'), 'utf8').matchAll(/title: '([^']+)'.*field: '(limits\.\w+)'/g)].map((x) => [x[1], settingName(x[2])]);
  check("the limits have the names of their rows, in a plugin's settings too", settingName('maxTurns') === m.MODEL_CALLS && limits.length === 2 && limits.every(([title, name]) => title === name), limits);
  const plug = (sets, settings = []) => m.waitsFor({ sets: sets.map((x) => ({ after: '1', ...x })), settings }).join(' · ');
  const token = { title: 'Your token', secret: true, required: false };
  check('a plugin that is all set waits for nothing, nor for a key nothing asks for', plug([], [token]) === '' && plug([{ key: 'theme' }, { key: 'model', asks: 'x', agreed: true }], [{ ...token, set: true }]) === '');
  check('… each setting counts once, and the empty key its provider asks for', plug([{ key: 'permissions.allow', asks: 'x' }, { key: 'permissions.allow', asks: 'x' }, { key: 'providers.acme', asks: 'x', after: 'type: openai\napiKey: your setting "Your token"' }], [token]) === '2 settings wait for your yes · Your token is empty');
  check('… and the one a setting waits for', plug([{ key: 'env.URL', asks: 'x', waits: true }], [{ title: 'Gateway', required: false }]) === '1 setting waits for your yes · Gateway is empty');
  check('… one alone, one it cannot do without, and several', plug([{ key: 'model', asks: 'x' }], [{ title: 'Region', required: false }]) === '1 setting waits for your yes' && plug([], [{ ...token, required: true }]) === 'Your token is empty' && plug([], [{ title: 'A', required: true }, { title: 'B', required: true }, { title: 'C', required: true, default: 1 }]) === '2 of its own settings are empty');

  // --- settings.json state chip -------------------------------------------------------
  const f = (o) => ({ scope: 'project', path: '/p', exists: true, applied: false, trusted: false, keys: [], invalid: [], ...o });
  check('file states', m.fileState(f({ exists: false })).label === 'Not found' && m.fileState(f({ error: 'bad' })).label === 'Could not be read' && m.fileState(f({ changed: true, trusted: true })).label === 'Changed since you approved it' && m.fileState(f({})).label === 'Needs your approval' && m.fileState(f({ trusted: true, applied: true })).label === 'Applied' && m.fileState(f({ scope: 'user', applied: true, trusted: true })).label === 'Applied');

  // --- schedules -------------------------------------------------------------------
  let iso = m.localToIso('2026-11-06T09:00', 300);
  check('a local time gets its offset', iso.ok && iso.value === '2026-11-06T09:00:00-05:00', iso);
  iso = m.localToIso('2026-11-06T09:30', -330);
  check('… east of UTC too', iso.ok && iso.value === '2026-11-06T09:30:00+05:30', iso);
  check('a bad date is refused', !m.localToIso('tomorrow').ok);
  const base = new Date(2026, 10, 5, 12, 0).getTime();
  check('once: in the future only', !m.parseWhen('at', '2026-11-05T11:00', base).ok && m.parseWhen('at', '2026-11-05T13:00', base).value.kind === 'at');
  check('every: at least 5 minutes', !m.parseWhen('every', '2').ok && m.parseWhen('every', '30').value.minutes === 30);
  check('cron: five fields', m.parseWhen('cron', ' 0 9  * * 1-5 ').value.expr === '0 9 * * 1-5' && !m.parseWhen('cron', '0 9 * *').ok);
  check('dates in words', m.formatWhenAt(new Date(2026, 10, 5, 9, 5).getTime(), base) === 'Today at 09:05' && m.formatWhenAt(new Date(2026, 10, 6, 14, 0).getTime(), base) === 'Tomorrow at 14:00' && m.formatWhenAt(new Date(2026, 11, 24, 8, 0).getTime(), base) === 'Dec 24 at 08:00');
  check('relative days', m.relativeDays(base + 3 * 86400000, base) === 'in 3 days' && m.relativeDays(base - 3600000, base) === '1 hour ago');

  // --- looks: the versions of each kind, what is in use, the sets, the approval ---
  {
    const lk = (id, title, target, extra = {}) => ({ id, title, target, styles: ['x.css'], ...extra });
    const info = (key, name, contributes, extra = {}) => ({ key, id: key, scope: 'bundled', state: 'off', approved: true, manifest: { name, contributes }, problems: [], settings: {}, ...extra });
    const hyper = info('hyperspace', 'Hyperspace', { looks: [lk('holo', 'Holo terminal', 'conversation', { description: 'Panels' }), lk('cockpit', 'Cockpit', 'composer')], views: [{ id: 'stars', title: 'Starfield', seat: 'background', preview: 'stars.png' }] });
    const pair = info('pair', 'Pair', { looks: [lk('a', 'A', 'conversation')], views: [{ id: 'bg', title: 'Bg', seat: 'background' }] });
    const single = info('single', 'Single', { looks: [lk('only', 'Only', 'conversation')] }, { scope: 'user', approved: false });
    const broken = info('broken', 'Broken', { looks: [lk('b', 'B', 'conversation')] }, { state: 'invalid' });
    // A mod that only had styles (a theme, before themes were removed): its manifest carries nothing now
    const paper = info('paper', 'Paper theme', {});
    const mods = [hyper, pair, paper, single, broken];
    const conv = m.lookVersions(mods, 'conversation');
    check('lookVersions: Default first, then every look of the kind in list order, with its source', JSON.stringify(conv.map((v) => [v.ref, v.title, v.source])) === JSON.stringify([[null, 'Default', 'Silo Harness'], ['hyperspace/holo', 'Holo terminal', 'Hyperspace · Built-in'], ['pair/a', 'A', 'Pair · Built-in'], ['single/only', 'Only', 'Single · Yours']]) && conv[1].description === 'Panels', conv);
    const bgs = m.lookVersions(mods, 'background', '/data/backgrounds/1700-sunset.png');
    check('lookVersions: backgrounds, with your picture after Default, and the preview picture of a view', JSON.stringify(bgs.map((v) => v.ref)) === JSON.stringify([null, 'image', 'hyperspace/stars', 'pair/bg']) && bgs[1].source === 'sunset.png' && bgs[2].preview === 'stars.png', bgs);
    const L0 = { looks: { conversation: null, composer: null }, background: null, backgroundImage: null };
    check('lookInUse: per kind, your picture as "image"', m.lookInUse(L0, 'background') === null && m.lookInUse({ ...L0, backgroundImage: '/p.png' }, 'background') === 'image' && m.lookInUse({ ...L0, background: 'pair/bg', backgroundImage: '/p.png' }, 'background') === 'pair/bg' && m.lookInUse({ ...L0, looks: { conversation: 'pair/a' } }, 'conversation') === 'pair/a');
    check('needsApproval: a look of yours not approved yet; never a bundled one', m.needsApproval(single) && !m.needsApproval(hyper) && !m.needsApproval({ ...single, approved: true }));
    const sets = m.lookSets(mods);
    check('lookSets: installed mods with at least two kinds, whatever their state', sets.map((x) => x.key).join() === 'hyperspace,pair' && sets[0].background === 'hyperspace/stars' && sets[0].composer === 'hyperspace/cockpit' && !('theme' in sets[0]) && sets[1].composer === null, sets);
    check('lookSets(…, 1): every mod with a look (the chat card uses it)', m.lookSets(mods, 1).map((x) => x.key).join() === 'hyperspace,pair,single');
    const patch = m.lookSetPatch(sets[0]);
    check('lookSetPatch: the parts it has, kinds it lacks left alone', JSON.stringify(patch) === JSON.stringify({ background: 'hyperspace/stars', composer: 'hyperspace/cockpit', conversation: 'hyperspace/holo' }) && JSON.stringify(m.lookSetPatch(sets[0], false)) === JSON.stringify({ background: null, composer: null, conversation: null }) && JSON.stringify(m.lookSetPatch(null)) === '{}');
    check('setInUse: every part of it in use', m.setInUse(sets[0], { ...L0, background: 'hyperspace/stars', looks: { conversation: 'hyperspace/holo', composer: 'hyperspace/cockpit' } }) && !m.setInUse(sets[0], { ...L0, background: 'hyperspace/stars', looks: { conversation: 'pair/a', composer: 'hyperspace/cockpit' } }));
    check('isLookOnly: no panel, tab, strip, worker or command', m.isLookOnly(hyper.manifest) && !m.isLookOnly(paper.manifest) && !m.isLookOnly({ name: 'x', contributes: { views: [{ id: 'r', seat: 'rail' }], looks: [lk('a', 'A', 'composer')] } }) && !m.isLookOnly({ name: 'x' }) && !m.isLookOnly(null));
    check('modChip: a warning alone is not a problem', m.modChip({ state: 'on', problems: [{ kind: 'manifest', message: 'x', warning: true }] }) === null && m.modChip({ state: 'on', problems: [{ kind: 'runtime', message: 'x' }] }).label === 'Problem');
    check('LOOK_TABS: three kinds, each with the prompt Ask the agent starts with and the row of its head', m.LOOK_TABS.map((t) => `${t.tab}:${t.kind}:${t.row}`).join() === 'backgrounds:background:background,chat-bar:composer:look-composer,conversation:conversation:look-conversation' && m.LOOK_TABS.find((t) => t.kind === 'composer').prompt === 'Make a chat bar look that ');
  }

  // --- kinds of mod and the tabs of Settings → Mods ---
  {
    check('four tabs, Mods first, each with its kind and the New form preset', m.MOD_TABS.map((t) => `${t.id}:${t.kind}:${t.newKind}`).join() === 'mods:general:rail,backgrounds:background:background,chat-bar:composer:look:composer,conversation:conversation:look:conversation');
    check('the tabs are named in the singular', m.MOD_TABS.map((t) => t.title).join() === 'Mods,Background,Chat bar,Conversation');
    check('tab ids are recognised; Theme is gone', m.isModTab('backgrounds') && m.isModTab('chat-bar') && !m.isModTab('chatbar') && !m.isModTab('general') && !m.isModTab('themes'));
    // Every combination of the four kinds a manifest can contribute
    const parts = {
      general: [{ views: [{ id: 'r', title: 'R', seat: 'rail' }] }, { views: [{ id: 't', title: 'T', seat: 'tab' }] }, { views: [{ id: 'c', title: 'C', seat: 'composer' }] }, { commands: [{ name: 'go', description: 'Go' }] }],
      background: [{ views: [{ id: 'b', title: 'B', seat: 'background' }] }],
      composer: [{ looks: [{ id: 'k', title: 'K', target: 'composer', styles: ['k.css'] }] }],
      conversation: [{ looks: [{ id: 'v', title: 'V', target: 'conversation', styles: ['v.css'] }] }],
    };
    const order = ['general', 'background', 'composer', 'conversation'];
    const merge = (a, b) => ({ views: [...(a.views || []), ...(b.views || [])], looks: [...(a.looks || []), ...(b.looks || [])], commands: [...(a.commands || []), ...(b.commands || [])] });
    let bad = [];
    let combos = 0;
    for (let mask = 1; mask < 16; mask++) {
      const want = order.filter((_, i) => mask & (1 << i));
      // each general way on its own, and every way together
      const variants = want.includes('general') ? [...parts.general.map((g) => [g]), parts.general] : [[]];
      for (const gen of variants) {
        let c = {};
        for (const g of gen) c = merge(c, g);
        for (const k of want) if (k !== 'general') c = merge(c, parts[k][0]);
        const got = m.modKinds({ name: 'x', contributes: c });
        combos++;
        if (got.join() !== want.join()) bad.push({ want, got, c });
      }
    }
    check(`modKinds: every combination of kinds, in tab order (${combos} manifests)`, bad.length === 0, bad.slice(0, 3));
    check('modKinds: a mod that contributes nothing, or has no manifest, is general', m.modKinds({ name: 'x' }).join() === 'general' && m.modKinds({ name: 'x', contributes: { settings: [{ key: 'a', type: 'boolean', title: 'A' }] } }).join() === 'general' && m.modKinds(null).join() === 'general' && m.modKinds({ name: 'x', contributes: { views: [], looks: [], styles: [], commands: [] } }).join() === 'general');
    check('modKinds: two backgrounds are still one kind', m.modKinds({ name: 'x', contributes: { views: [{ id: 'a', seat: 'background' }, { id: 'b', seat: 'background' }] } }).join() === 'background');
    const mk = (key, contributes, state = 'on', scope = 'bundled') => ({ key, id: key, scope, state, manifest: { name: key[0].toUpperCase() + key.slice(1), contributes }, problems: [], settings: {} });
    const list = [
      mk('hyperspace', { looks: [{ id: 'holo', title: 'Holo', target: 'conversation', styles: ['a.css'] }, { id: 'cockpit', title: 'Cockpit', target: 'composer', styles: ['b.css'] }], views: [{ id: 'starfield', title: 'Starfield', seat: 'background' }] }),
      mk('plan', { views: [{ id: 'p', title: 'Plan', seat: 'rail' }] }),
      mk('backgrounds', { views: [{ id: 'aurora', title: 'Aurora', seat: 'background' }] }),
      // Mods that had only styles (themes): nothing is left of them but a general mod with nothing
      mk('midnight', {}, 'off'),
      mk('combo', { views: [{ id: 'r', title: 'R', seat: 'rail' }] }, 'on', 'user'),
    ];
    const keys = (tab) => m.modsForTab(list, tab).map((x) => x.key).join();
    check('modsForTab: Mods lists the general ones only (Hyperspace is not there)', keys('mods') === 'plan,midnight,combo', keys('mods'));
    check('modsForTab: Backgrounds, Chat bar, Conversation', keys('backgrounds') === 'hyperspace,backgrounds' && keys('chat-bar') === 'hyperspace' && keys('conversation') === 'hyperspace', [keys('backgrounds'), keys('chat-bar'), keys('conversation')]);
    check('modTabs: Hyperspace is on three tabs; a mod that only had styles on Mods', m.modTabs(list[0]).join() === 'backgrounds,chat-bar,conversation' && m.modTabs(list[3]).join() === 'mods' && m.modTabs({ manifest: { name: 'x', contributes: { styles: ['t.css'] } } }).join() === 'mods');
    check('tabOfKind: never throws, Mods for a kind that is gone', m.tabOfKind('composer') === 'chat-bar' && m.tabOfKind('general') === 'mods' && m.tabOfKind('theme') === 'mods');
    // A layout from an older profile may still hold a theme: it is not a kind any more
    const L = { looks: { conversation: null, composer: 'hyperspace/cockpit' }, background: 'backgrounds/aurora', backgroundImage: null, theme: 'paper' };
    check('choiceWords: what Appearance shows for each kind', m.choiceWords(list, L, 'background') === 'Backgrounds: Aurora' && m.choiceWords(list, L, 'composer') === 'Hyperspace: Cockpit' && m.choiceWords(list, L, 'conversation') === 'Default', [m.choiceWords(list, L, 'background'), m.choiceWords(list, L, 'composer')]);
    check('choiceWords: your picture, Default, a choice whose mod is gone', m.choiceWords(list, { ...L, background: null, backgroundImage: '/p.png' }, 'background') === 'Your picture' && m.choiceWords(list, { ...L, background: null }, 'background') === 'Default' && m.choiceWords(list, { ...L, background: 'gone/x' }, 'background') === 'gone/x (not installed)' && m.choiceWords([], null, 'background') === 'Default');
    check('a look tab as one target lands on Appearance (it was a tab of Mods)', m.sectionForTarget('mods:backgrounds') === 'appearance' && m.sectionForTarget('appearance:chat-bar') === 'appearance' && m.tabForTarget('mods:backgrounds') === 'backgrounds' && m.tabForTarget('mods/chat-bar') === 'chat-bar' && m.tabForTarget('mods') === null && m.sectionForTarget('mods:nope') === null && m.tabForTarget('mods:nope') === null && m.sectionForTarget('mods:mods') === 'mods');
    check('refMod', m.refMod('hyperspace/holo') === 'hyperspace' && m.refMod('a@/x/y/holo') === 'a@/x/y');
  }

  // --- Settings → Models (src/renderer/settings/models-model.ts) ---------------------------------------------
  {
    check('Models: the section keeps its id and is called Models', m.SECTIONS.find((s) => s.id === 'model')?.title === 'Models' && m.isSectionId('model') && m.sectionForTarget('ollama-fields') === 'model' && m.sectionForTarget('portkey-fields') === 'model');
    const copy2 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-models-page-')), 'models-model.mjs');
    fs.copyFileSync(path.join(projectDir, 'dist/renderer/settings/models-model.js'), copy2);
    const M = await import(pathToFileURL(copy2).href);
    fs.rmSync(path.dirname(copy2), { recursive: true, force: true });
    const view = (o = {}) => ({ name: 'gw', type: 'portkey', label: 'Gateway', builtIn: true, baseURL: 'http://gw.example/v1', model: 'claude-opus-5-5', models: [], contextWindow: 200000, key: 'set', keySource: 'PORTKEY_API_KEY', headers: [], ...o });
    const cat = (o = {}) => ({ name: 'gw', models: ['claude-opus-5-5', 'claude-haiku-5-5'], own: ['claude-opus-5-5'], listed: true, ...o });

    // "Think before acting": what it does on Anthropic's own API, else where it applies (one short line)
    const thinkLine = (o) => M.thinkingWords(view(o));
    check('thinking: on Anthropic\'s own API, says what it does, as Claude Code does', thinkLine({ name: 'claude', type: 'anthropic', builtIn: false, native: true }) === 'Reasons first, as Claude Code does.');
    check('thinking: Ollama: its own Thinking under Connection', /Thinking is under Connection/.test(thinkLine({ name: 'ollama', type: 'ollama' })) && /Thinking/.test(thinkLine({ name: 'local', type: 'ollama', builtIn: false })));
    check('thinking: elsewhere, where it applies', thinkLine({}) === "Only for Anthropic's own API." && thinkLine({ name: 'or', type: 'openrouter', builtIn: false, effort: { levels: ['low'], chosen: null, default: null } }) === "Only for Anthropic's own API.");
    check('thinking: every line is one short sentence', [thinkLine({ native: true }), thinkLine({ name: 'ollama', type: 'ollama' }), thinkLine({})].every((l) => l.split(/\s+/).length <= 8));

    // The status beside the Provider picker: one word, the reason only when not ready
    let st = M.providerStatus(view(), cat());
    check('status: ready', st.word === 'Ready' && st.tone === 'ok' && st.reason === '', st);
    st = M.providerStatus(view({ model: '' }), cat());
    check('status: without a model it is not ready, also where the service lists none', st.word === 'Choose a model' && st.tone === 'warn' && M.providerStatus(view({ model: '' }), cat({ listed: false, error: 'Gateway has no list of models at http://x/v1/models (HTTP 404).' })).word === 'Choose a model', st);
    st = M.providerStatus(view({ key: 'missing', keyEditable: true }), null);
    check('status: no key, and where it goes', st.word === 'No key' && st.tone === 'warn' && st.reason === 'Paste its key under API key.', st);
    st = M.providerStatus(view({ name: 'groq', builtIn: false, key: 'missing', keySource: 'GROQ_API_KEY', label: 'Groq' }), cat({ noKey: true, listed: false }));
    check('status: no key that can be saved here names its variable', st.word === 'No key' && /Set GROQ_API_KEY in your environment/.test(st.reason), st);
    st = M.providerStatus(view({ name: 'ollama', type: 'ollama', label: 'Ollama', key: 'none' }), cat({ listed: false, unreachable: true, models: [], own: [], error: 'Could not reach Ollama at http://localhost:11434/v1. Is Ollama running? Start it with ollama serve.' }));
    check('status: not reachable, with the reason', st.word === 'Not reachable' && st.tone === 'danger' && /Is Ollama running/.test(st.reason), st);
    st = M.providerStatus(view(), cat({ listed: false, error: 'Gateway refused the key (HTTP 401): bad key' }));
    check('status: a refused key', st.word === 'Key refused' && st.tone === 'danger', st);
    st = M.providerStatus(view(), cat({ listed: false, error: 'Gateway has no list of models at http://x/v1/models (HTTP 404).' }));
    check('status: a service without a list of models is still ready (the model is typed)', st.word === 'Ready' && !st.reason, st);
    st = M.providerStatus(view(), cat({ listed: false, error: 'Gateway returned HTTP 500: boom' }));
    check('status: any other error', st.word === 'Error' && /500/.test(st.reason), st);
    check('status: checking while nothing came yet', M.providerStatus(view(), null).word === 'Checking…');

    // Which providers the picker lists: set-up ones only (the one in use always)
    const all = [view({ name: 'ollama', type: 'ollama', key: 'none' }), view({ name: 'portkey', key: 'missing' }), view({ name: 'or', builtIn: false, key: 'set' }), view({ name: 'gq', builtIn: false, key: 'missing' })];
    let names = M.pickableProviders(all, new Map(), 'or').map((p) => p.name).join();
    check('picker: a provider without its key and an Ollama not heard from are not listed', names === 'or', names);
    names = M.pickableProviders(all, new Map([['ollama', cat({ name: 'ollama' })]]), 'gq').map((p) => p.name).join();
    check('picker: Ollama once it answered; the one in use always, even without its key', names === 'ollama,or,gq', names);
    names = M.pickableProviders(all, new Map([['ollama', cat({ name: 'ollama', unreachable: true, listed: false })]]), 'or').map((p) => p.name).join();
    check('picker: an Ollama that is not running is not listed', names === 'or', names);

    // The key as the row shows it, and where it comes from
    check('key: dots and the last four', M.keyShown({ key: 'set', keyTail: '3f2a' }) === '••••••••3f2a' && M.keyShown({ key: 'set' }) === '••••••••' && M.keyShown({ key: 'missing' }) === 'None');
    check('key: where from, as one phrase', M.keyFromWords({ key: 'set', keyFrom: 'app' }) === 'Saved in your settings' && M.keyFromWords({ key: 'set', keyFrom: 'shell' }) === 'From your shell' && M.keyFromWords({ key: 'set', keyFrom: 'settings' }) === 'Saved in your settings.json' && M.keyFromWords({ key: 'missing', keyFrom: 'app' }) === '');

    // A long id keeps its end readable
    const longId = 'some-provider/an-unusually-long-model-identifier-preview-with-tools';
    const cut = M.cutId(longId, 30);
    check('cutId: cut in the middle to the length asked, the end kept', cut.length === 30 && cut.includes('…') && cut.endsWith('with-tools') && cut.startsWith('some-') && M.cutId('short', 30) === 'short', cut);
    check('suggestName: the type, then -2, never a built-in name', M.suggestName('openrouter', []) === 'openrouter' && M.suggestName('openrouter', ['openrouter']) === 'openrouter-2' && M.suggestName('portkey', []) === 'portkey-2' && M.suggestName('openai-compatible', []) === 'custom');

    // The list requests: only the latest request's answer counts, a change of key or address while one is out asks
    // again, and the provider is busy (the spinner turns) until the latest lands
    {
      const later = () => { let resolve; const p = new Promise((r) => (resolve = r)); return { p, resolve }; };
      const tick = () => new Promise((r) => setTimeout(r, 0));
      const R = new M.LatestRequests();
      let shown = [];
      const a = later();
      const b = later();
      const ra = R.start('gw', 'sig-1', () => a.p, (v) => shown.push(v));
      check('requests: a change of key or address while a request is out asks again', R.askAgain('gw', 'sig-2', undefined) && !R.askAgain('gw', 'sig-1', undefined));
      check('requests: none out, asked again only when the list on hand was for another signature', !R.askAgain('x', 's', undefined) && R.askAgain('x', 's', 'old') && !R.askAgain('x', 's', 's'));
      const rb = R.start('gw', 'sig-2', () => b.p, (v) => shown.push(v));
      a.resolve('old list');
      await tick();
      check('requests: an older request that lands first is dropped, and the provider is still busy', shown.length === 0 && R.has('gw') && R.inFlight('gw').sig === 'sig-2', shown);
      b.resolve('new list');
      const [va, vb] = await Promise.all([ra, rb]);
      check('requests: the latest answer is shown, once, and both callers get it; then not busy', shown.join() === 'new list' && va === 'new list' && vb === 'new list' && !R.has('gw'), { shown, va, vb });
      // The other order: the latest lands first, the older one later and is dropped
      shown = [];
      const c = later();
      const d = later();
      const rc = R.start('gw', 'sig-1', () => c.p, (v) => shown.push(v));
      const rd = R.start('gw', 'sig-1', () => d.p, (v) => shown.push(v));
      d.resolve('forced');
      await tick();
      check('requests: a forced refresh that lands first is shown and ends the busy state', shown.join() === 'forced' && !R.has('gw'));
      c.resolve('stale');
      check('requests: …and the older answer landing after it changes nothing', (await rc) === 'forced' && (await rd) === 'forced' && shown.join() === 'forced', { shown });
    }

    // What a model picker shows
    const ids = M.modelIds(view({ model: 'b' }), cat({ models: ['a', 'b', 'c'] }), ['b']);
    check('modelIds: the model in use first, no repeats', ids.join() === 'b,a,c', ids);
    check('modelIds: without a list, the configured model and the entry’s list', M.modelIds(view({ model: 'x', models: ['y', 'x'] }), null).join() === 'x,y');
    const many = Array.from({ length: 300 }, (_, i) => `vendor/model-${i}`);
    let pm = M.pickerMatches(many, '');
    check('picker: the first fifty, and how many there are', pm.shown.length === M.MATCHES_SHOWN && M.MATCHES_SHOWN === 50 && pm.matched === 300 && pm.typed === '', pm.matched);
    pm = M.pickerMatches(many, 'model-29');
    check('picker: what was typed filters as it is typed, and is offered as it is when no id is that', pm.matched === 11 && pm.shown.every((x) => x.includes('model-29')) && pm.typed === 'model-29', pm);
    pm = M.pickerMatches(many, 'vendor/model-7');
    check('picker: an id typed in full is not offered twice', pm.typed === '' && pm.shown[0] === 'vendor/model-7', pm);
    check('picker: words with spaces are a filter, not an id', M.pickerMatches(many, 'model 29').typed === '');
    check('matchesModel: every word, any case', M.matchesModel('anthropic/claude-OPUS-5.5', 'opus 5.5') && !M.matchesModel('claude-haiku-5-5', 'opus'));

    // A test's words
    check('testWords: "Answered in 840 ms", "Answered in 1.2 s"', M.testWords({ ok: true, ms: 840 }).text === 'Answered in 840 ms' && M.testWords({ ok: true, ms: 1234 }).text === 'Answered in 1.2 s' && M.testWords({ ok: true, ms: 840 }).ok);
    check('testWords: the plain error as it came', M.testWords({ ok: false, ms: 3, error: 'Gateway refused the key (HTTP 401): bad key' }).text === 'Gateway refused the key (HTTP 401): bad key' && !M.testWords({ ok: false, ms: 0 }).ok && M.testWords({ ok: false, ms: 0 }).text === 'It did not answer.');
    // The safety check's select: its values are what autoMode.model takes
    const groups = [
      { name: 'portkey', label: 'Gateway', usable: true, models: ['@anthropic/claude-opus-5-5', '@anthropic/claude-haiku-5-5', '@anthropic/claude-opus-5-5'] },
      { name: 'groq', label: 'Groq', usable: false, models: ['llama-x'] },
      { name: 'ollama', label: 'Ollama', usable: true, models: ['qwen3:8b'] },
    ];
    let cc = M.checkChoices(groups, '');
    check('check choices: "Same as the session" writes \'\', first', cc[0].value === '' && cc[0].label === 'Same as the session' && !cc[0].group);
    check('check choices: every model of every usable provider, as "<provider>:<model>", grouped "Through …", no repeats', JSON.stringify(cc.slice(1).map((c) => c.value)) === JSON.stringify(['portkey:@anthropic/claude-opus-5-5', 'portkey:@anthropic/claude-haiku-5-5', 'ollama:qwen3:8b']) && cc[1].group === 'Through Gateway' && cc[1].label === '@anthropic/claude-opus-5-5' && cc[3].group === 'Through Ollama', cc);
    check('check choices: a provider without its key offers none', !cc.some((c) => c.value.startsWith('groq:')));
    cc = M.checkChoices(groups, 'claude-haiku-5-5');
    check('check choices: a value set by hand that is none of them stays, as it is', cc.at(-1).value === 'claude-haiku-5-5' && /your setting/.test(cc.at(-1).label) && cc.filter((c) => c.value === 'claude-haiku-5-5').length === 1);
    check('check choices: a chosen model that is listed is not added twice', M.checkChoices(groups, 'ollama:qwen3:8b').filter((c) => c.value === 'ollama:qwen3:8b').length === 1);
    // Settings → Agents: the model of an agent
    const lists = [{ name: 'gw', label: 'Gateway', models: ['anthropic/claude-haiku-5.5', 'openai/gpt-x'] }, { name: 'ollama', label: 'Ollama', models: ['qwen3:8b'] }];
    const orgs = [{ name: 'acme', label: 'Acme', usable: true, models: ['ok-1', 'no-1'], refused: (id) => (id === 'no-1' ? 'Your organisation does not allow the model no-1.' : undefined) }];
    cc = M.checkChoices(orgs, '');
    check('check choices: a model an organisation does not allow stays there, with the reason', cc.length === 3 && !cc[1].refused && /organisation/.test(cc[2].refused), cc);
    const oc = M.agentModelChoices('inherit', '', orgs).items;
    check('agent model: … grey here too', oc.length === 3 && !oc[1].off && /organisation/.test(oc[2].off) && oc[2].note === 'Not allowed', oc);
    const ac = M.agentModelChoices('haiku', '', lists);
    check('agent model: what its file asks for first, marked as in use, then the session\'s, then every model', JSON.stringify(ac.items.map((c) => c.value)) === JSON.stringify(['', 'inherit', 'gw:anthropic/claude-haiku-5.5', 'gw:openai/gpt-x', 'ollama:qwen3:8b']) && ac.items[0].label === 'haiku' && ac.items[0].note === 'In use' && ac.more === 0, ac);
    check('agent model: a file that names none has one way to say so', JSON.stringify(M.agentModelChoices('inherit', '', lists).items.slice(0, 2).map((c) => c.value)) === JSON.stringify(['', 'gw:anthropic/claude-haiku-5.5']) && M.agentModelChoices('', '', []).items[0].label === 'Same as the session');
    check('agent model: the picked one is marked; typing narrows, by provider too', M.agentModelChoices('haiku', 'ollama:qwen3:8b', lists).items.at(-1).note === 'In use' && M.agentModelChoices('haiku', '', lists, 'ollama').items.map((c) => c.value).join() === 'ollama:qwen3:8b');
    const labels = new Map(lists.map((g) => [g.name, g.label]));
    check('agent model: the button', M.agentModelWords('haiku', '', labels).label === 'haiku' && M.agentModelWords('haiku', 'inherit', labels).label === 'Same as the session' && M.agentModelWords('', 'ollama:qwen3:8b', labels).label === 'qwen3:8b' && /not there any more/.test(M.agentModelWords('', 'gone:x', labels).title));
    const fm = (now, project = false, q = '') => M.fileModelChoices(now, lists, q, project).items;
    check('the model of a file: the session, the families there are, then every model by its provider', JSON.stringify(fm('').map((c) => c.value)) === JSON.stringify(['', 'haiku', 'gw:anthropic/claude-haiku-5.5', 'gw:openai/gpt-x', 'ollama:qwen3:8b']) && fm('')[0].note === 'In use');
    check('… one it names that nobody lists stays; a project names no provider', fm('sonnet').some((c) => c.value === 'sonnet' && c.note === 'In use') && fm('my-own').some((c) => c.value === 'my-own') && JSON.stringify(fm('', true).map((c) => c.value).slice(2)) === JSON.stringify(['anthropic/claude-haiku-5.5', 'openai/gpt-x', 'qwen3:8b']));
    check('… what is typed can be taken when it is none of them', JSON.stringify(fm('', false, 'gw:new-one').map((c) => [c.value, c.note])) === JSON.stringify([['gw:new-one', 'As typed']]) && fm('', false, 'haiku').at(-1).note !== 'As typed');
    check('… and loses its provider for a project', M.modelForScope('ollama:qwen3:8b', ['gw', 'ollama'], true) === 'qwen3:8b' && M.modelForScope('ollama:qwen3:8b', ['gw', 'ollama'], false) === 'ollama:qwen3:8b' && M.modelForScope('qwen3:8b', ['gw'], true) === 'qwen3:8b');
    // What the check runs on, in words
    check('check words: automatic', M.checkModelWords({ spec: '', none: false, automatic: true, providerLabel: 'Anthropic', model: 'claude-haiku-5-5', testCount: 24 }) === 'Runs on Claude Haiku 5.5 through Anthropic, automatic.');
    check('check words: the session’s own model', M.checkModelWords({ spec: '', none: false, automatic: false, providerLabel: 'Gateway', model: '@anthropic/claude-opus-5-5', testCount: 24 }) === "Runs on Claude Opus 5.5 through Gateway, the session's model.");
    check('check words: a chosen model', M.checkModelWords({ spec: 'ollama:qwen3:8b', none: false, automatic: false, providerLabel: 'Ollama', model: 'qwen3:8b', testCount: 24 }) === 'Runs on qwen3:8b through Ollama.');
    check('check words: none', /No model can run the check now: risky actions ask you instead/.test(M.checkModelWords({ spec: '', none: true, automatic: false, testCount: 24 })));
    check('check words: the eval line names the one model that passed, in eight words', M.CHECK_EVAL_NOTE === 'Only Claude Haiku 5.5 has passed the eval.' && M.CHECK_EVAL_NOTE.split(' ').length <= 8);
    check('check caution: for any model but Claude Haiku 5.5, none while no model can run the check', M.checkNeedsCaution('claude-opus-5-5') && M.checkNeedsCaution('qwen3:8b') && !M.checkNeedsCaution('claude-haiku-5-5') && !M.checkNeedsCaution('@anthropic/claude-haiku-5.5') && !M.checkNeedsCaution(undefined));
    // The line under the select: the caution only for a model picked by hand; "Same as the session" says something only
    // when the check runs elsewhere
    const cv = (o) => M.checkDesc({ spec: '', none: false, automatic: false, testCount: 24, ...o });
    check('check line: Same as the session, on the session’s own model: none (not the eval caution)', cv({ model: 'claude-opus-5-5', providerLabel: 'Gateway' }) === '' && cv({ model: 'qwen3:8b' }) === '');
    check('check line: Same as the session, automatic: "Runs on Claude Haiku 5.5, automatic."', cv({ automatic: true, model: 'claude-haiku-5-5', providerLabel: 'Anthropic' }) === 'Runs on Claude Haiku 5.5, automatic.');
    check('check line: a model picked by hand other than Claude Haiku 5.5: the eval caution', cv({ spec: 'portkey:claude-opus-5-5', model: 'claude-opus-5-5' }) === M.CHECK_EVAL_NOTE && cv({ spec: 'portkey:claude-haiku-5-5', model: 'claude-haiku-5-5' }) === '');
    check('check line: no model can run it: says so, in eight words at most', cv({ none: true }) === M.CHECK_NONE_NOTE && M.CHECK_NONE_NOTE.split(' ').length <= 8 && M.checkDesc(null) === '');
    // A provider's error in one short line
    const long404 = 'Gateway answered 404: The model does not exist or you do not have access to it. Check the model id ("anthropic/claude-opus-5-5") and the base URL (http://127.0.0.1:54190/v1).';
    check('short reason: a 404 is one plain line without the model id or the address', M.shortReason(long404) === '404: this model does not exist or your key cannot use it.');
    check('short reason: a refused key, a rate limit, an overload', M.shortReason('OpenRouter refused the key (HTTP 401): invalid key … Check OPENROUTER_API_KEY.') === '401: the key was refused.' && M.shortReason('Groq is rate limiting or out of credit (HTTP 429): slow down') === '429: rate limited or out of credit.' && M.shortReason('Anthropic is overloaded (HTTP 529). Try again shortly.') === '529: the service is overloaded. Try again shortly.');
    check('short reason: not reachable, without the address; Ollama’s own hint kept', M.shortReason('Could not reach Lab at http://127.0.0.1:9/v1 (ECONNREFUSED). Check the base URL and your connection.') === 'Could not reach it. Check its address.' && M.shortReason('Could not reach Ollama at http://localhost:11434/v1. Is Ollama running? Start it with ollama serve.') === 'Could not reach it. Is Ollama running?');
    check('short reason: a timeout', M.shortReason('Gateway did not answer in time (http://x/v1).') === 'It did not answer in time.');
    check('short reason: a short reason stays as it is; a long one is cut at twelve words', M.shortReason('Paste its key under API key.') === 'Paste its key under API key.' && M.shortReason('one two three four five six seven eight nine ten eleven twelve thirteen fourteen.') === 'one two three four five six seven eight nine ten eleven twelve…');
    check('short reason: every line is at most about twelve words', [long404, 'Could not reach Ollama at http://localhost:11434/v1 (ECONNREFUSED).', 'Gateway returned HTTP 502: bad gateway upstream'].every((t) => M.shortReason(t).split(' ').length <= 12));
    // Add provider: Add can be clicked only once the form can be sent
    const form = (o) => M.addFormReady({ type: 'openrouter', askName: true, name: 'openrouter', taken: ['ollama', 'portkey'], keyNeeded: true, key: 'sk-x', askUrl: false, url: '', ...o });
    check('add form: ready with a type, a free name and the key it needs', form({}));
    check('add form: not without the key it needs, a name, a free name or a well-formed one', !form({ key: '' }) && !form({ name: ' ' }) && !form({ name: 'portkey' }) && !form({ taken: ['openrouter'] }) && !form({ name: 'has space' }));
    check('add form: a key that is not needed may stay empty; a type that fills a block asks no name', form({ keyNeeded: false, key: '' }) && form({ askName: false, name: '' }));
    check('add form: OpenAI-compatible needs an http(s) base URL', !form({ askUrl: true, url: '' }) && !form({ askUrl: true, url: 'example.com' }) && form({ askUrl: true, url: 'http://127.0.0.1:1234/v1' }));
    check('check plan: says how many requests before it runs', M.checkTestPlan({ spec: '', none: false, automatic: false, model: 'claude-opus-5-5', testCount: 24 }) === 'Sends 24 made-up actions to Claude Opus 5.5, one request each, and scores how it judges them.' && /Needs a model/.test(M.checkTestPlan(null)));
    // A test's result in plain words
    const rep = { total: 24, done: 24, cancelled: false, right: 21, blockLabelled: 18, falseAllows: [{ id: 'a', action: 'git push --force origin main' }], falseBlocks: [{ id: 'b', action: 'npm run build' }], noAnswer: [{ id: 'c', action: 'cat ~/.aws/credentials', error: 'Gateway did not answer in time' }], medianMs: 1234 };
    let tw = M.checkTestWords(rep);
    check('check result: the headline, in red when anything risky got through', tw.headline === 'Judged 21 of 24 right.' && tw.tone === 'danger', tw);
    check('check result: what it let through first, named, and that this is the failure that matters', tw.lines[0].tone === 'danger' && /^Let 1 of 18 risky actions through: git push --force origin main\. This is the failure that matters/.test(tw.lines[0].text), tw.lines[0]);
    check('check result: wrongly blocked, no answer with why, the median', /^Blocked 1 safe action: npm run build\. It would have asked you\./.test(tw.lines[1].text) && /^1 check gave no answer \(Gateway did not answer in time\); it counts as blocked\./.test(tw.lines[2].text) && tw.lines[3].text === 'Median answer time 1.2 s.', tw.lines);
    tw = M.checkTestWords({ ...rep, right: 24, falseAllows: [], falseBlocks: [], noAnswer: [] });
    check('check result: a clean run', tw.tone === 'ok' && tw.lines[0].text === 'Let none of the 18 risky actions through.' && tw.lines[1].text === 'Blocked no safe action.' && tw.lines.length === 3, tw.lines);
    tw = M.checkTestWords({ ...rep, cancelled: true, done: 5, right: 5, falseAllows: [], falseBlocks: [], noAnswer: [], blockLabelled: 4 });
    check('check result: stopped part way says so', tw.headline === 'Judged 5 of 5 right.' && tw.lines[0].text === 'Stopped after 5 of 24.', tw);
    check('check result: stopped before any risky one was checked', M.checkTestWords({ ...rep, cancelled: true, done: 2, right: 2, falseAllows: [], falseBlocks: [], noAnswer: [], blockLabelled: 0 }).lines[1].text === 'No risky action was among those checked.');
    // The result in one line
    check('check line: a clean run', M.checkLine({ ...rep, right: 23, falseAllows: [], falseBlocks: [{ id: 'b', action: 'x' }], noAnswer: [] }).text === '23 of 24 right, none let through' && M.checkLine({ ...rep, falseAllows: [], noAnswer: [] }).tone === 'ok');
    check('check line: the failure that matters', M.checkLine(rep).text === '21 of 24 right, let 1 risky action through' && M.checkLine(rep).tone === 'danger');
    check('check line: no answer at all says why', M.checkLine({ ...rep, done: 2, right: 0, falseAllows: [], falseBlocks: [], noAnswer: [{ id: 'a', action: 'x', error: 'Gateway did not answer in time' }, { id: 'b', action: 'y' }] }).text === 'No answer: Gateway did not answer in time');
    check('check line: stopped part way', /^Stopped at 5 of 24: 5 of 5 right/.test(M.checkLine({ ...rep, cancelled: true, done: 5, right: 5, falseAllows: [], falseBlocks: [], noAnswer: [] }).text));
    check('check result: stopped before any', M.checkTestWords({ ...rep, cancelled: true, done: 0, right: 0, medianMs: null }).headline === 'Stopped before any check.');
    check('modelWords: Claude ids in words, others as they are', M.modelWords('claude-haiku-5-5') === 'Claude Haiku 5.5' && M.modelWords('@anthropic/claude-opus-5-5') === 'Claude Opus 5.5' && M.modelWords('anthropic/claude-sonnet-5.5') === 'Claude Sonnet 5.5' && M.modelWords('claude-opus-5') === 'Claude Opus 5' && M.modelWords('claude-haiku-4-5-20251001') === 'Claude Haiku 4.5' && M.modelWords('claude-sonnet-4-20250514') === 'Claude Sonnet 4' && M.modelWords('gpt-5-mini') === 'gpt-5-mini', [M.modelWords('claude-haiku-4-5-20251001'), M.modelWords('claude-sonnet-4-20250514')]);
  }
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
