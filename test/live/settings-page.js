// Live check of the settings page in the real window: its layout in light and dark at two window sizes (one launch,
// the theme and the size switched in place; with SETTINGS_SWEEP=1 a screenshot of every page in each), one control
// of each kind applied at once and still there after a relaunch, rejected values, a field a settings.json owns (its
// lock), search (rows inside a closed Advanced included), Esc and the keyboard, the MCP and rules panels, the mods
// list (real backend), Appearance's look tabs, and every old entry point and row id landing where its setting lives
// now. Some answers (settings.info, app.info, history.*) are driven through window.__oc_debug.settings.mock. The
// model is never called, so this runs against the mock model.
//
// Run: npm run build && [SETTINGS_SWEEP=1] node test/live/settings-page.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launch, checker } = require('./rig.js');

// Scheduled and Dreaming are pages of their own (test/live/pages.js); a search finds them under Pages
const SECTIONS = ['general', 'model', 'instructions', 'tools', 'permissions', 'appearance', 'browser', 'remote', 'plugins', 'mods', 'mcp', 'skills', 'agents', 'flows', 'hooks', 'usage', 'history', 'developer'];
const now = Date.now();
const MOCK = {
  info: {
    files: [
      { scope: 'user', path: '/Users/me/.silo-harness/settings.json', exists: true, applied: true, trusted: true, keys: ['maxTurns', 'portkey.model', 'env.GITHUB_TOKEN'], invalid: [{ key: 'theme', message: 'expected "system", "light" or "dark"' }] },
      { scope: 'project', path: '/Users/me/project/.silo-harness/settings.json', exists: true, applied: false, trusted: false, keys: ['permissionMode'], invalid: [] },
    ],
    owned: { maxTurns: 'user', 'portkey.model': 'user' },
  },
  changes: { path: '/Users/me/project/.silo-harness/settings.json', hash: 'h', again: false, sends: [], runs: [], others: [{ key: 'permissionMode', before: 'ask', after: 'plan' }], same: [] },
  app: { name: 'Silo Harness', version: '0.1.0', electron: '45.0.0', chrome: '142.0.0.0', node: '22.20.0', platform: 'darwin', arch: 'arm64', userData: '/Users/me/Library/Application Support/Silo Harness', configDir: '/Users/me/.silo-harness' },
  history: {
    stats: { sessions: 42, bytes: 18234567, trash: 2, trashBytes: 129000, dir: '/Users/me/Library/Application Support/Silo Harness/history' },
    trash: [
      { id: 't1', title: 'Fix the flaky login test', deletedAt: now - 2 * 86400000, purgeAt: now + 28 * 86400000, messageCount: 14, bytes: 120000 },
      { id: 't2', title: 'Explore the build', deletedAt: now - 3600000, purgeAt: now + 30 * 86400000, messageCount: 3, bytes: 9000 },
    ],
  },
};

const js = (v) => JSON.stringify(v);
/** Screenshots of every page at each size and theme (nothing checks them, so only when asked) */
const SWEEP = process.env.SETTINGS_SWEEP === '1';

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-settings-shots-'));
  const { check, done } = checker();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-settings-profile-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-settings-project-'));
  // A skill so its section has rows to look at.
  fs.mkdirSync(path.join(project, '.silo-harness', 'skills', 'release-notes'), { recursive: true });
  fs.writeFileSync(path.join(project, '.silo-harness', 'skills', 'release-notes', 'SKILL.md'), '---\nname: release-notes\ndescription: Write release notes from the merged pull requests since the last tag.\n---\nSteps…\n');
  // The old ids (pages and rows that moved), from the window's own table: each must land where its setting lives
  // (.mjs copies: settings/model.js imports isModTab from mods/index.js at run time, pointed at mods/model.js, which
  // declares it and imports nothing)
  const copies = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-settings-model-'));
  for (const d of ['settings', 'mods']) fs.mkdirSync(path.join(copies, d));
  fs.copyFileSync(path.join(__dirname, '..', '..', 'dist', 'renderer', 'mods', 'model.js'), path.join(copies, 'mods', 'model.mjs'));
  fs.writeFileSync(path.join(copies, 'settings', 'model.mjs'), fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'renderer', 'settings', 'model.js'), 'utf8').replace("'../mods/index.js'", "'../mods/model.mjs'"));
  const { LEGACY_SECTIONS, ROW_MOVES } = await import(pathToFileURL(path.join(copies, 'settings', 'model.mjs')).href);
  fs.rmSync(copies, { recursive: true, force: true });

  const isOpen = (app) => app.evaluate(`document.querySelector('#settings').open`);
  /** Waits for what the next check reads (a timeout is left for the check to report) */
  const until = (app, expression, ms = 3000) => app.waitFor(expression, ms).catch(() => false);
  const stateIs = (cond) => `(() => { const s = window.__oc_debug.settings.state(); return ${cond}; })()`;
  const cfg = (app) => app.evaluate('window.oc.getConfig()');
  /** Opens a disclosure (a page's Advanced, Models → Connection) when it is closed */
  const disclose = async (app, sel) => {
    if (!(await app.evaluate(`document.querySelector(${js(sel)}).classList.contains('open')`))) await app.click(`${sel} > .sp-disclosure-row > .sp-disclosure`);
    await until(app, `document.querySelector(${js(sel)}).classList.contains('open')`);
    await app.settle();
  };
  const advancedOf = (s) => `#sp-sec-${s} .sp-page-advanced`;

  let app;
  try {
    // ---------- Layout: light and dark, 1440 × 900 and 1000 × 640, switched in place ----------
    app = await launch({ mock: true, project, config: { theme: 'light' } });
    await app.evaluate(`window.__oc_debug.settings.mock(${js(MOCK)})`);
    await app.evaluate(`window.__oc_debug.rules.mock({ cwd: ${js(project)}, programs: ['git', 'npm'], reasons: ['uses sudo'], edits: true, mcp: [] })`);
    // The first mod's details open, as a fresh launch's first look at Mods left them
    const expandMod = () => app.evaluate(`(() => { const b = document.querySelector('#sp-sec-mods .sp-part .sp-open'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); })()`);
    for (const size of [{ width: 1440, height: 900 }, { width: 1000, height: 640 }]) {
      await app.cdp('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: false });
      for (const theme of ['light', 'dark']) {
        await app.setTheme(theme);
        if (SWEEP) {
          for (const s of SECTIONS) {
            await app.openSettings(s);
            if (s === 'mods') await expandMod();
            await app.settle();
            await app.screenshot(path.join(shots, `${size.width}-${theme}-${s}.png`));
          }
        }
        // Layout: the controls on screen sit in one column at the right, nothing overflows the page horizontally.
        await app.openSettings('general');
        const layout = await app.evaluate(`(() => {
          const body = document.querySelector('#settings-body');
          const rights = [...document.querySelectorAll('.sp-section.current .sp-row:not(.full) .sp-row-control')].filter((c) => c.offsetParent).map((c) => Math.round(c.getBoundingClientRect().right));
          const dlg = document.querySelector('#settings').getBoundingClientRect();
          return { rights, overflow: body.scrollWidth - body.clientWidth, dlg: { w: Math.round(dlg.width), h: Math.round(dlg.height) } };
        })()`);
        check(`${size.width}/${theme}: controls align at the right`, layout.rights.length >= 4 && new Set(layout.rights).size === 1, layout.rights);
        check(`${size.width}/${theme}: no horizontal overflow`, layout.overflow <= 0, layout);
        check(`${size.width}/${theme}: General's Advanced is closed at first`, !(await app.evaluate(`document.querySelector(${js(advancedOf('general'))}).classList.contains('open')`)) && !(await app.evaluate(`Boolean(document.querySelector('#sp-row-autoTitles').offsetParent)`)));
        await app.openSettings('mods');
        await expandMod();
        await app.settle();
        const modRights = await app.evaluate(`[...document.querySelectorAll('.sp-section.current .sp-card .sp-row .sp-row-control')].filter((c) => c.offsetParent).map((c) => Math.round(c.getBoundingClientRect().right))`);
        check(`${size.width}/${theme}: mod switches align with the other controls`, new Set(modRights).size === 1, modRights);
        // The words of a setting are never cut. A line of a list may be: hovered, it shows the whole text (not a path)
        if (theme === 'light') {
          const cut = [];
          for (const s of SECTIONS) {
            await app.openSettings(s);
            await app.settle();
            cut.push(...(await app.evaluate(`(() => {
              const sec = document.querySelector('.sp-section.current');
              const shut = [...sec.querySelectorAll('.sp-disclosure[aria-expanded="false"]')];
              shut.forEach((b) => b.click());
              const out = [...sec.querySelectorAll('.sp-row:not(.bare) > .sp-row-text > .sp-row-desc')].filter((d) => d.offsetParent && (d.scrollWidth > d.clientWidth || d.childElementCount)).map((d) => {
                const r = d.closest('.sp-row');
                d.dispatchEvent(new PointerEvent('pointerenter'));
                const over = (d.title || r.title).trim();
                return { row: r.dataset.row, list: /\\bsp-(agent|skill|mod|plug|tool|part)\\b/.test(r.className), whole: over.length >= d.textContent.trim().length && !over.startsWith('/') };
              });
              shut.reverse().forEach((b) => b.click());
              return out;
            })()`)));
          }
          check(`${size.width}: no explanation of a setting is cut`, !cut.some((c) => !c.list), cut.filter((c) => !c.list).map((c) => c.row));
          check(`${size.width}: a line of a list that is cut shows all of it when hovered`, cut.every((c) => c.whole), cut.filter((c) => !c.whole).map((c) => c.row));
        }
        const errs = app.errors();
        check(`${size.width}/${theme}: no renderer errors`, errs.length === 0, errs.slice(0, 3));
      }
    }
    await app.close();
    app = null;

    // ---------- Behaviour, on a profile kept for a relaunch ----------
    app = await launch({ mock: true, profile, project });
    await app.evaluate(`window.__oc_debug.settings.mock(${js({ app: MOCK.app, history: MOCK.history })})`);
    const st = () => app.evaluate('window.__oc_debug.settings.state()');
    const shown = (sel) => app.evaluate(`(() => { const e = document.querySelector(${js(sel)}); return Boolean(e && e.offsetParent); })()`);
    const visible = (id) => shown(`#sp-row-${id}`);

    // Entry points
    await app.click('#settings-btn');
    check('the sidebar button opens it', await isOpen(app));
    const nav = await app.evaluate(`[...document.querySelectorAll('.sp-nav-item[data-section]')].filter((b) => !b.hidden).map((b) => b.dataset.section).join()`);
    check('eighteen pages in order: General, Models, Instructions, Tools, Permissions, Appearance | Browser, Remote control, Plugins, Mods, MCP servers, Skills, Agents, Flows, Hooks | Usage, History, Developer', nav === SECTIONS.join(), nav);
    await app.key('Escape');
    check('Esc closes it', !(await isOpen(app)));
    await app.key(',', { meta: true });
    await until(app, `document.querySelector('#settings').open`);
    check('⌘, opens it', await isOpen(app));
    await app.evaluate(`document.querySelector('#settings-close').click()`);
    await app.evaluate(`document.querySelector('#conn-settings').click()`);
    check("the connection banner's Settings button opens it", await isOpen(app));
    await app.evaluate(`document.querySelector('#settings').close()`);
    await app.send('/mcp');
    await app.waitFor(`Boolean(document.querySelector('.mcp-manage'))`, 5000);
    await app.click('.mcp-manage');
    await until(app, stateIs(`s.open && s.section === 'mcp'`));
    check('"Manage in Settings…" opens MCP servers', (await st()).section === 'mcp' && (await isOpen(app)));
    await app.evaluate(`document.querySelector('#settings').close()`);

    // One control of each kind, applied at once
    await app.openSettings('general');
    const before = await cfg(app);
    await app.click('#sp-row-notifications input.switch');
    await app.evaluate(`[...document.querySelectorAll('#sp-row-keepAwake input')].find((i) => i.value === 'always').click()`);
    check('General has the limits of a request together, by one name each', (await app.evaluate(`['maxTurns', 'limits-usd', 'limits-tokens'].map((id) => document.querySelector('#sp-row-' + id + ' .sp-row-name').textContent).join('|')`)) === 'Model calls a request|Spending limit a request ($)|Token limit a request' && (await app.evaluate(`Boolean(document.querySelector('#limits-usd').offsetParent)`)));
    await app.fill('#limits-usd', '$5');
    await app.key('Enter');
    await app.fill('#limits-tokens', '500k');
    await app.key('Enter');
    await until(app, `window.oc.getConfig().then((c) => c.limits?.usd === 5 && c.limits?.tokens === 500000)`);
    check('a spending limit is saved, and shown as it is', (await app.evaluate(`document.querySelector('#limits-usd').value + ' ' + document.querySelector('#limits-tokens').value`)) === '5 500,000', await app.evaluate(`document.querySelector('#limits-tokens').value`));
    await app.fill('#limits-usd', '');
    await app.key('Enter');
    await until(app, `window.oc.getConfig().then((c) => c.limits?.usd === undefined && c.limits?.tokens === 500000)`);
    check('… and an empty field takes one out', true);
    await app.fill('#limits-tokens', '');
    await app.key('Enter');
    await disclose(app, advancedOf('general'));
    check('General → Advanced opens on a click', await app.evaluate(`Boolean(document.querySelector('#sp-row-autoTitles').offsetParent)`));
    await app.fill('#maxTurns', '25');
    await app.evaluate(`document.querySelector('#maxTurns').blur()`);
    await app.openSettings('model');
    await disclose(app, advancedOf('model'));
    await app.fill('#compactThreshold', '0.65');
    await disclose(app, '#sp-sec-model .sp-connection');
    await app.fill('#portkey-contextWindow', '150000');
    await app.key('Enter');
    await until(app, `window.oc.getConfig().then((c) => c.portkey.contextWindow === 150000 && c.maxTurns === 25 && c.compactThreshold === 0.65)`);
    let c = await cfg(app);
    check('switch applied (notifications)', c.notifications === !before.notifications, c.notifications);
    check('segmented applied (keep awake)', c.keepAwake === 'always', c.keepAwake);
    check('text applied on blur (model calls a request, in General)', c.maxTurns === 25, c.maxTurns);
    check('select applied (compact at, in Models → Advanced)', c.compactThreshold === 0.65, c.compactThreshold);
    check('text applied on Enter (context window, in Models → Connection)', c.portkey.contextWindow === 150000, c.portkey.contextWindow);
    check('the Saved tick showed', await app.exists('#sp-row-portkey-contextWindow .sp-saved.show'));

    // Rejected values: nothing saved, the problem inline
    await app.openSettings('general');
    await app.fill('#maxTurns', '0');
    await app.evaluate(`document.querySelector('#maxTurns').blur()`);
    await until(app, `/from 1 to 500/.test(document.querySelector('#sp-row-maxTurns .sp-problem')?.innerText ?? '')`);
    check('0 model calls show the problem', /from 1 to 500/.test((await app.text('#sp-row-maxTurns .sp-problem')) || ''), await app.text('#sp-row-maxTurns .sp-problem'));
    check('… and are not saved', (await cfg(app)).maxTurns === 25);
    await app.screenshot(path.join(shots, 'rejected-maxturns.png'));
    await app.fill('#maxTurns', '30');
    await app.evaluate(`document.querySelector('#maxTurns').blur()`);
    await until(app, `window.oc.getConfig().then((c) => c.maxTurns === 30)`);
    check('a valid value clears the problem and saves', (await cfg(app)).maxTurns === 30 && !(await app.exists('#sp-row-maxTurns.invalid')));
    await app.openSettings('model');
    // The Ollama rows show only for Ollama: choose it in the Provider picker to edit one, then back to the gateway
    const pickProvider = async (label) => {
      await app.click('#provider');
      await until(app, `Boolean(document.querySelector('.sp-picker-pop .sp-picker-item'))`);
      const ok = await app.evaluate(`(() => { const o = [...document.querySelectorAll('.sp-picker-pop .sp-picker-item')].find((x) => x.title === ${js(label)} || x.innerText.trim().startsWith(${js(label)})); if (!o) return false; o.click(); return true; })()`);
      if (ok) await until(app, `(document.querySelector('#provider')?.innerText ?? '').includes(${js(label)})`);
      await app.settle();
      return ok;
    };
    // Ollama is offered once it is set up (Add provider, covered by models-page.js); the same call here
    await app.evaluate(`window.oc.rpc('providers.use', 'ollama')`);
    await until(app, `/Ollama/.test(document.querySelector('#provider')?.innerText ?? '')`);
    check('the Provider picker shows Ollama in use', /Ollama/.test((await app.text('#provider')) || ''), await app.text('#provider'));
    await disclose(app, '#sp-sec-model .sp-connection');
    await app.fill('#ollama-numCtx', 'abc');
    await app.evaluate(`document.querySelector('#ollama-numCtx').blur()`);
    await until(app, `/whole number/.test(document.querySelector('#sp-row-ollama-numCtx .sp-problem')?.innerText ?? '')`);
    const numCtxProblem = /whole number/.test((await app.text('#sp-row-ollama-numCtx .sp-problem')) || '');
    check('Ollama rows show for Ollama (under Connection), the gateway rows do not', (await visible('ollama-numCtx')) && !(await visible('portkey-baseURL')));
    await app.fill('#ollama-numCtx', String(before.ollama.numCtx));
    await app.evaluate(`document.querySelector('#ollama-numCtx').blur()`);
    check('… and back to the gateway', await pickProvider('Gateway'));
    await disclose(app, '#sp-sec-model .sp-connection');
    await app.fill('#portkey-contextWindow', 'abc');
    await app.evaluate(`document.querySelector('#portkey-contextWindow').blur()`);
    await until(app, `/whole number/.test(document.querySelector('#sp-row-portkey-contextWindow .sp-problem')?.innerText ?? '')`);
    c = await cfg(app);
    check('a context size of "abc" shows the problem', /whole number/.test((await app.text('#sp-row-portkey-contextWindow .sp-problem')) || '') && numCtxProblem, numCtxProblem);
    check('"abc" is not saved', c.portkey.contextWindow === 150000 && c.ollama.numCtx === before.ollama.numCtx, [c.portkey.contextWindow, c.ollama.numCtx]);
    await app.screenshot(path.join(shots, 'rejected-context.png'));
    await app.fill('#portkey-contextWindow', '150000');
    await app.evaluate(`document.querySelector('#portkey-contextWindow').blur()`);

    // Provider: only the selected provider's rows show
    check('gateway rows show for the gateway', (await visible('portkey-baseURL')) && (await visible('provider-apiKey')) && !(await visible('ollama-baseURL')));

    // An owned field (the main-process side is absent here: through the mock)
    await app.evaluate(`window.__oc_debug.settings.mock(${js(MOCK)})`);
    await app.openSettings('general');
    await until(app, `document.querySelector('#maxTurns').disabled`);
    check('a field settings.json owns is disabled', await app.evaluate(`document.querySelector('#maxTurns').disabled`));
    const lock = await app.evaluate(`(() => { const l = document.querySelector('#sp-row-maxTurns .sp-lock'); return l ? { title: l.title, label: l.getAttribute('aria-label') } : null; })()`);
    check('… with a lock on its control: "Set in settings.json", the file in its label', lock?.title === 'Set in settings.json' && lock.label.includes('/Users/me/.silo-harness/settings.json'), lock);
    check('… and no lock on a field no file sets', !(await app.exists('#sp-row-notifications .sp-lock')));
    await app.screenshot(path.join(shots, 'owned.png'));
    await app.click('#sp-row-maxTurns .sp-lock');
    await until(app, stateIs(`s.section === 'developer' && s.revealed === 'file-user'`));
    let s0 = await st();
    check("clicking the lock opens Developer at the file's row", s0.section === 'developer' && s0.revealed === 'file-user' && (await visible('file-user')), s0);
    await app.evaluate(`[...document.querySelectorAll('#sp-sec-developer button')].find((b) => /Review/.test(b.innerText)).click()`);
    await app.waitFor(`document.querySelector('#trust-dialog')?.open`, 3000);
    await app.click('#trust-ok');
    await until(app, `/Applied/.test(document.querySelector('#sp-row-file-project-trust')?.innerText ?? '')`);
    check('Trust and apply reaches settings.trustProject', (await app.evaluate('window.__oc_debug.settings.calls()')).some((x) => x.method === 'settings.trustProject' && x.args[0] === true));
    check('… and the project file now shows Applied', /Applied/.test(await app.text('#sp-row-file-project-trust')));

    // Search
    const searchFor = async (q) => {
      await app.fill('#settings-search', q);
      await until(app, stateIs(`s.query === ${js(q)}`));
      return app.evaluate(`({ rows: [...document.querySelectorAll('.sp-section.has-hit .sp-row.hit')].filter((r) => r.offsetParent).map((r) => r.dataset.row), empty: !document.querySelector('#settings-empty').hidden, dim: [...document.querySelectorAll('.sp-nav-item.dim')].length })`);
    };
    const iconAt = await app.evaluate(`['.sp-search .icon', '.sp-nav-item .icon'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().left))`);
    check('the icon of the search field stands in line with those of the pages', iconAt[0] === iconAt[1], iconAt);
    let s = await searchFor('theme');
    check('search "theme" finds the colour scheme', s.rows.includes('theme'), s.rows);
    await app.screenshot(path.join(shots, 'search-theme.png'));
    s = await searchFor('key');
    check('search "key" finds the API key and the gateway’s keys (inside Connection, closed or not)', s.rows.includes('provider-apiKey') && s.rows.includes('portkey-providerApiKey') && s.rows.includes('portkey-virtualKey'), s.rows);
    check('… and dims sections without a match', s.dim > 3, s.dim);
    await app.screenshot(path.join(shots, 'search-key.png'));
    s = await searchFor('sleep');
    check('search "sleep" finds Keep awake', s.rows.includes('keepAwake') && s.rows.length <= 3, s.rows);
    const money = [];
    for (const q of ['spend', 'budget', 'limit', 'cost', 'money']) if (!(await searchFor(q)).rows.includes('limits-usd')) money.push(q);
    check('search "spend", "budget", "limit", "cost" and "money" find the spending limit', !money.length, money);
    s = await searchFor('compact');
    check('search "compact" finds the context rows inside Models → Advanced', s.rows.includes('autoCompact') && s.rows.includes('compactThreshold'), s.rows);
    s = await searchFor('dream');
    check('search "dream" finds the Dreaming page (no longer a section), listed first', s.rows[0] === 'page-dreaming' && s.rows.includes('page-dreaming-daily'), s.rows);
    s = await searchFor('cron');
    check('search "cron" finds the Scheduled tasks page', s.rows.includes('page-scheduled'), s.rows);
    s = await searchFor('zqxv blorf');
    check('nonsense says nothing matches', s.empty && s.rows.length === 0, s);
    await app.screenshot(path.join(shots, 'search-none.png'));
    await app.evaluate(`document.querySelector('#settings-search').focus()`);
    await app.key('Escape');
    await until(app, `document.querySelector('#settings-search').value === ''`);
    check('Esc first clears the search', (await isOpen(app)) && (await app.evaluate(`document.querySelector('#settings-search').value`)) === '');
    check('… and the page that was open comes back', (await st()).section === 'developer' && (await shown('#files-reload')));
    await app.key('Escape');
    check('… then Esc closes', !(await isOpen(app)));

    // Keyboard navigation
    await app.click('#settings-btn');
    await app.evaluate(`document.querySelector('#sp-nav-history').focus()`);
    await app.key('ArrowDown');
    await until(app, stateIs(`s.section === 'developer'`));
    check('ArrowDown moves to the next page', (await st()).section === 'developer' && (await app.evaluate(`document.activeElement.id`)) === 'sp-nav-developer');
    await app.key('ArrowUp');
    await app.key('ArrowUp');
    check('ArrowUp goes back', (await st()).section === 'usage');
    check('every control has a name', await app.evaluate(`[...document.querySelectorAll('#settings input, #settings select, #settings textarea')].filter((e) => e.offsetParent && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.labels?.length && !e.closest('label')).map((e) => e.id || e.outerHTML.slice(0, 80)).length === 0`));

    // A feature that is absent hides its section
    await app.evaluate(`window.__oc_debug.settings.mock(${js({ app: MOCK.app, history: null })})`);
    await until(app, `document.querySelector('#sp-nav-history').hidden && document.querySelector('#sp-sec-history').hidden`);
    check('without history.* the History section and its nav item hide', await app.evaluate(`document.querySelector('#sp-nav-history').hidden && document.querySelector('#sp-sec-history').hidden`));
    // The same for Developer's Configuration files card when settings.info is reported absent; with the real backend it shows.
    const filesCardHidden = `document.querySelector('#files-reload').closest('.sp-card-group').hidden`;
    await app.evaluate(`window.__oc_debug.settings.mock(${js({ app: MOCK.app, history: MOCK.history, absent: ['settings.info'] })})`);
    await until(app, filesCardHidden);
    check('without settings.info the Configuration files card hides', await app.evaluate(filesCardHidden));
    await app.evaluate(`window.__oc_debug.settings.mock(null)`);
    await until(app, `!${filesCardHidden}`);
    check('with the real backend Configuration files shows', !(await app.evaluate(filesCardHidden)));

    // Every old page and row id lands where its setting lives now: its page, its row on screen (Advanced, a tab or
    // Connection opened for it). Real backend, the gateway in use.
    const landed = [];
    const old = { ...Object.fromEntries(Object.entries(LEGACY_SECTIONS).map(([k, v]) => [k, v.row ?? null])), ...ROW_MOVES };
    // ("Add provider" opens its form, which stands where its row was)
    const placeOf = (id) => (id === 'provider-add' ? '#provider-add-form' : `#sp-row-${id}`);
    for (const [target, rowId] of Object.entries(old)) {
      // Where the row is on the page (its section), before asking for it
      const want = rowId ? await app.evaluate(`document.querySelector('#sp-row-${rowId}')?.closest('.sp-section')?.dataset.section ?? null`) : LEGACY_SECTIONS[target].section;
      await app.evaluate(`(() => { const d = document.querySelector('#settings'); if (d.open) d.close(); })()`);
      // Advanced closed on every page, so the target has to open it
      await app.evaluate(`document.querySelectorAll('.sp-page-advanced.open > .sp-disclosure-row > .sp-disclosure, .sp-connection.open > .sp-disclosure-row > .sp-disclosure').forEach((d) => d.click())`);
      await app.evaluate(`window.__oc_debug.settings.open(${js(target)})`);
      await until(app, stateIs(`s.open && ${rowId ? `s.revealed === ${js(rowId)} && Boolean(document.querySelector('${placeOf(rowId)}')?.offsetParent)` : `s.section === ${js(want)}`}`), 2000);
      const got = await st();
      // A target that is still an element of the page (the reload button's id) is used as it is
      const still = await app.evaluate(`(() => { const e = document.getElementById(${js(target)}); return e && e.closest('.sp-section') ? { section: e.closest('.sp-section').dataset.section, shown: Boolean(e.offsetParent) } : null; })()`);
      const ok = still ? got.open && got.section === still.section && still.shown : got.open && got.section === want && (!rowId || (got.revealed === rowId && (await shown(placeOf(rowId)))));
      if (!ok) landed.push({ target, rowId, want, got: { section: got.section, revealed: got.revealed } });
      // An old id with the sp-row- prefix too
      if (rowId && ROW_MOVES[target]) {
        await app.evaluate(`window.__oc_debug.settings.open(${js(`sp-row-${target}`)})`);
        await until(app, stateIs(`s.revealed === ${js(rowId)} && Boolean(document.querySelector('${placeOf(rowId)}')?.offsetParent)`), 2000);
        const g2 = await st();
        if (g2.revealed !== rowId || !(await shown(placeOf(rowId)))) landed.push({ target: `sp-row-${target}`, rowId, got: g2.revealed });
      }
    }
    check(`every old page and row id (${Object.keys(old).length}) lands on its row, on screen`, landed.length === 0, landed);
    await app.evaluate(`window.__oc_debug.settings.open('autoMode-checkTest')`);
    await until(app, stateIs(`s.section === 'model' && document.querySelector(${js(advancedOf('model'))}).classList.contains('open')`));
    check('… e.g. the old safety check Test row opens Models with its Advanced open', (await st()).section === 'model' && (await app.evaluate(`document.querySelector(${js(advancedOf('model'))}).classList.contains('open')`)));
    await app.evaluate(`window.__oc_debug.settings.mock(${js({ app: MOCK.app, history: MOCK.history })})`);
    await app.settle();

    // History through the mock: restore one
    await app.openSettings('history');
    await app.evaluate(`[...document.querySelectorAll('#sp-row-trash-t2 button')].find((b) => /Restore/.test(b.innerText)).click()`);
    await until(app, `!document.querySelector('#sp-row-trash-t2')`);
    check('Restore takes it out of the trash', !(await app.exists('#sp-row-trash-t2')) && (await app.exists('#sp-row-trash-t1')));

    // MCP panel (debug mock): add, then remove a server
    await app.evaluate(`window.__oc_debug.mcp.mock([])`);
    await app.openSettings('mcp');
    await app.click('#mcp-new');
    await app.evaluate(`[...document.querySelectorAll('#sp-sec-mcp .sp-menu-item')].find((b) => /^New server/.test(b.textContent)).click()`);
    await app.fill('#mcp-name', 'files');
    await app.fill('#mcp-spec', 'npx -y @modelcontextprotocol/server-filesystem /tmp');
    await app.click('#mcp-add-btn');
    await app.waitFor(`document.querySelectorAll('#mcp-list .mcp-row').length === 1`, 5000).catch(() => false);
    check('the MCP panel adds a server', (await app.count('#mcp-list .mcp-row')) === 1);
    await app.click('#mcp-list .mcp-open');
    await app.evaluate(`[...document.querySelectorAll('#mcp-list .mcp-actions button')].find((b) => /Remove/.test(b.textContent)).click()`);
    await app.waitFor(`document.querySelector('#confirm-dialog').open`, 3000).catch(() => false);
    if (await app.evaluate(`document.querySelector('#confirm-dialog').open`)) await app.click('#confirm-ok');
    await app.waitFor(`document.querySelectorAll('#mcp-list .mcp-row').length === 0`, 5000).catch(() => false);
    check('… and removes it', (await app.count('#mcp-list .mcp-row')) === 0);
    check('the settings page stays open after the confirmation', await isOpen(app));
    await app.evaluate(`window.__oc_debug.mcp.mock(null)`);

    // Rules panel (debug mock): remove a rule
    await app.evaluate(`window.__oc_debug.rules.mock({ cwd: ${js(project)}, allow: [{ text: 'Bash(git:*)' }, { text: 'Bash(npm:*)' }], ask: [], deny: [], reasons: [] })`);
    await app.openSettings('permissions');
    await until(app, `document.querySelectorAll('#rules-allow .rule-chip').length === 2`);
    const chips = await app.count('#rules-allow .rule-chip');
    await app.click('#rules-allow .rule-remove');
    await until(app, `document.querySelectorAll('#rules-allow .rule-chip').length === 1`);
    check('the rules panel removes a rule', chips === 2 && (await app.count('#rules-allow .rule-chip')) === 1, chips);
    await app.evaluate(`window.__oc_debug.rules.mock(null)`);

    // Mods (real backend). The built-in mods that restyle the app start off, so this follows one mod that is on.
    await app.openSettings('mods');
    check('the bundled mods are listed, one line each', (await app.count('#sp-sec-mods .sp-part')) >= 7);
    check('… but not a mod that is only looks (Hyperspace: its looks are on Appearance)', !(await app.exists('#sp-row-mod-hyperspace')));
    const modId = (await app.evaluate(`document.querySelector('#sp-sec-mods .sp-part input.switch:checked').closest('.sp-row').id`)).replace('sp-row-mod-', '');
    const modKey = await app.evaluate(`window.oc.rpc('mods.list').then((l) => l.find((m) => m.scope === 'bundled' && m.id === ${js(modId)}).key)`);
    const modSwitch = `#sp-row-mod-${modId} input.switch`;
    await app.evaluate(`document.querySelector(${js(modSwitch)}).click()`);
    await until(app, `window.oc.rpc('mods.list').then((l) => l.find((m) => m.key === ${js(modKey)})?.state === 'off')`);
    let mods = await app.evaluate(`window.oc.rpc('mods.list')`);
    check('turning a built-in mod off applies at once', mods.find((m) => m.key === modKey)?.scope === 'bundled' && mods.find((m) => m.key === modKey)?.state === 'off', modKey);
    await app.evaluate(`document.querySelector(${js(modSwitch)}).click()`);
    await until(app, `window.oc.rpc('mods.list').then((l) => l.find((m) => m.key === ${js(modKey)})?.state === 'on')`);
    mods = await app.evaluate(`window.oc.rpc('mods.list')`);
    check('… and back on without asking', mods.find((m) => m.key === modKey)?.state === 'on' && !(await app.evaluate(`document.querySelector('#confirm-dialog').open`)), modKey);
    // A mod written while the page is open shows up (as when the agent writes one)
    const modDir = path.join(app.profile, 'home-config', 'mods', 'word-count');
    fs.mkdirSync(modDir, { recursive: true });
    fs.writeFileSync(path.join(modDir, 'panel.html'), '<!doctype html><p>words</p>');
    fs.writeFileSync(
      path.join(modDir, 'mod.json'),
      JSON.stringify({ protocol: 1, id: 'word-count', name: 'Word count', version: '0.1.0', description: 'Counts the words of the last reply.', permissions: ['session:read', 'network'], contributes: { views: [{ id: 'main', title: 'Words', entry: 'panel.html', seat: 'rail' }], settings: [{ key: 'unit', type: 'select', title: 'Count', options: ['words', 'characters'], default: 'words' }] } }),
    );
    const appeared = await app.waitFor(`Boolean(document.querySelector('#sp-row-mod-word-count'))`, 10_000).catch(() => false);
    check('a mod written while the page is open appears (mods:changed)', Boolean(appeared));
    check('… under Yours, its switch off', await app.evaluate(`(() => { const r = document.querySelector('#sp-row-mod-word-count'); return r.closest('.sp-card-group')?.querySelector('.sp-card-title')?.textContent === 'Yours' && !r.querySelector('input.switch').checked; })()`));
    await app.click('#sp-row-mod-word-count input.switch');
    await app.waitFor(`document.querySelector('#confirm-dialog').open`, 3000).catch(() => false);
    const sheet = (await app.text('#confirm-dialog')) || '';
    check('turning it on first shows what it asks for, in plain words', /Read the session on screen/.test(sheet) && /Reach the internet/.test(sheet) && /leave this Mac/.test(sheet), sheet.slice(0, 300));
    await app.settle();
    await app.screenshot(path.join(shots, 'mod-grant.png'));
    await app.click('#confirm-ok');
    await until(app, `window.oc.rpc('mods.list').then((l) => l.find((m) => m.id === 'word-count')?.state === 'on')`);
    mods = await app.evaluate(`window.oc.rpc('mods.list')`);
    check('… and confirming turns it on', mods.find((m) => m.id === 'word-count')?.state === 'on');
    await app.click('#sp-row-mod-word-count .sp-open');
    await until(app, `document.querySelector('#sp-row-mod-word-count .sp-open').getAttribute('aria-expanded') === 'true'`);
    check('the row expands to where it lives, what it adds, permissions and settings', await app.evaluate(`(() => { const t = document.querySelector('#sp-row-mod-word-count').innerText; return /Where it lives/.test(t) && /Words: a panel in the right-hand rail/.test(t) && /Permissions/.test(t) && /Count/.test(t) && /Remove/.test(t); })()`));
    await app.evaluate(`(() => { const s = document.querySelector('#sp-row-mod-word-count .sp-mod-settings select'); s.value = 'characters'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(app, `window.oc.rpc('mods.list').then((l) => l.find((m) => m.id === 'word-count')?.settings.unit === 'characters')`);
    mods = await app.evaluate(`window.oc.rpc('mods.list')`);
    check("its own setting applies (mods.setSetting)", mods.find((m) => m.id === 'word-count')?.settings.unit === 'characters');
    await app.screenshot(path.join(shots, 'mod-expanded.png'));

    // New ⌄ on the Mods page: one form open at a time
    check('the Mods page has no tab strip (the looks are on Appearance)', !(await app.exists('#sp-sec-mods [role=tablist]')));
    const menuInside = [];
    const pickNew = async (label) => {
      await app.click('#mods-new');
      await until(app, `Boolean(document.querySelector('#sp-sec-mods .sp-menu .sp-menu-item'))`);
      await app.settle();
      const items = await app.evaluate(`[...document.querySelectorAll('#sp-sec-mods .sp-menu .sp-menu-item')].map((b) => b.textContent)`);
      menuInside.push(await app.evaluate(`(() => { const m = document.querySelector('#sp-sec-mods .sp-menu').getBoundingClientRect(); const p = document.querySelector('#sp-sec-mods').getBoundingClientRect(); return m.left >= p.left - 1 && m.right <= p.right + 1; })()`));
      await app.evaluate(`[...document.querySelectorAll('#sp-sec-mods .sp-menu .sp-menu-item')].find((b) => b.textContent === ${js(label)}).click()`);
      await app.settle();
      return items;
    };
    const forms = () => app.evaluate(`({ create: !document.querySelector('#sp-sec-mods .sp-form[aria-label="Create a mod"]')?.hidden, install: !document.querySelector('#sp-sec-mods .sp-form[aria-label="Import a mod"]')?.hidden, focus: document.activeElement?.closest('.sp-form')?.getAttribute('aria-label') ?? document.activeElement?.id ?? null })`);
    const newItems = await pickNew('From a template…');
    check('New ⌄ offers From a template…, Import…, Open folder and Reload', JSON.stringify(newItems) === js(['From a template…', 'Import…', 'Open folder', 'Reload']), newItems);
    let fm = await forms();
    check('From a template… opens the New mod form, its first field focused', fm.create && !fm.install && fm.focus === 'Create a mod', fm);
    await pickNew('Import…');
    fm = await forms();
    check('Import… opens its form instead (one at a time), its field focused', !fm.create && fm.install && fm.focus === 'Import a mod', fm);
    await app.key('Escape');
    fm = await forms();
    check('Escape closes it, back to New, with Settings open', !fm.create && !fm.install && fm.focus === 'mods-new' && (await isOpen(app)), fm);
    check('the menu opens inside the page, not over the side bar', menuInside.length === 2 && menuInside.every(Boolean), menuInside);

    // ---------- Appearance: the colour scheme and the look tabs (Background, Chat bar, Conversation) ----------
    const layoutNow = async () => (await cfg(app)).mods.layout;
    const looks = (t) => app.evaluate(`window.__oc_debug.looks.state(${js(t)})`);
    const tabTo = async (t) => {
      if ((await st()).section !== 'appearance') await app.openSettings('appearance');
      await app.click(`#sp-modtab-${t}`);
      await until(app, stateIs(`s.tab === ${js(t)}`));
    };
    /** A version used as a person does: its card (it shows in the preview), then Use */
    const useCard = async (t, ref) => {
      await tabTo(t);
      await app.click(`.sp-look-tab[data-subtab="${t}"] .sp-look-card[data-ref="${ref}"]`);
      await until(app, `window.__oc_debug.looks.state(${js(t)})?.shown === ${js(ref)}`);
      await app.click(`.sp-look-tab[data-subtab="${t}"] .sp-look-use`);
      await until(app, `window.__oc_debug.looks.state(${js(t)})?.current === ${js(ref)}`);
    };
    const LOOK_TABS = ['backgrounds', 'chat-bar', 'conversation'];
    await app.openSettings('appearance');
    check('Appearance: the colour scheme as three pictures, Light, Dark, System', (await app.evaluate(`[...document.querySelectorAll('#sp-row-theme input')].map((i) => i.value).join()`)) === 'light,dark,system' && (await app.count('#sp-row-theme .sp-scheme svg')) === 3);
    check('… then the tab strip Background, Chat bar, Conversation (no Mods, no Theme)', (await app.evaluate(`[...document.querySelectorAll('#sp-sec-appearance [role=tablist] [role=tab]')].map((b) => b.textContent).join()`)) === 'Background,Chat bar,Conversation' && !(await app.exists('#sp-modtab-themes')) && !(await app.exists('#sp-modtab-mods')));
    await app.screenshot(path.join(shots, 'appearance.png'));
    await tabTo('chat-bar');
    check('a tab is selected by a click', (await st()).tab === 'chat-bar' && (await app.evaluate(`document.querySelector('#sp-modtab-chat-bar').getAttribute('aria-selected')`)) === 'true');
    // Hyperspace has no switch: no row on Mods, its looks are versions on Appearance's tabs
    const onTabs = {};
    for (const t of LOOK_TABS) {
      await tabTo(t);
      onTabs[t] = {
        words: await shown('#sp-row-mod-word-count'),
        hyperVersion: await shown(`.sp-look-tab[data-subtab="${t}"] .sp-look-card[data-ref^="hyperspace/"]`),
        theme: await shown(`.sp-look-tab[data-subtab="${t}"] .sp-look-card[data-ref^="theme-"]`),
      };
      await app.screenshot(path.join(shots, `appearance-tab-${t}.png`));
    }
    check("a general mod (Word count) is not on Appearance's tabs", LOOK_TABS.every((t) => !onTabs[t].words), onTabs);
    check("Hyperspace's looks are versions on Background, Chat bar and Conversation", LOOK_TABS.every((t) => onTabs[t].hyperVersion), onTabs);
    check('no theme is a version on any tab', LOOK_TABS.every((t) => !onTabs[t].theme), onTabs);

    // Background: use Hyperspace's, see its settings under it, move Dim
    await tabTo('backgrounds');
    check('Background has the preview, the Dim row and New; no picker', (await shown('.sp-look-tab[data-subtab="backgrounds"] .sp-look-pane .lp-stage')) && (await shown('#sp-row-background-dim')) && (await shown('.sp-look-tab[data-subtab="backgrounds"] .sp-look-new')) && !(await app.exists('#sp-sec-appearance select[aria-labelledby="sp-t-background"]')));
    await useCard('backgrounds', 'hyperspace/starfield');
    await app.waitFor(`window.oc.getConfig().then((c) => c.mods.layout.background === 'hyperspace/starfield')`, 5000).catch(() => {});
    check('using the Hyperspace background applies it', (await layoutNow()).background === 'hyperspace/starfield' && (await app.evaluate(`document.documentElement.classList.contains('mod-bg')`)));
    await until(app, `Boolean(document.querySelector('#sp-row-pick-backgrounds-modset-hyperspace-glow')?.offsetParent && document.querySelector('#sp-row-pick-backgrounds-modset-hyperspace-motion')?.offsetParent)`);
    check("… and Hyperspace's own settings show under it", (await shown('#sp-row-pick-backgrounds-modset-hyperspace-glow')) && (await shown('#sp-row-pick-backgrounds-modset-hyperspace-motion')));
    await app.evaluate(`(() => { const r = document.querySelector('#sp-row-background-dim input[type=range]'); r.value = '30'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); })()`);
    await until(app, `window.oc.getConfig().then((c) => Math.abs(c.mods.layout.backgroundDim - 0.3) < 1e-9)`);
    check('the Dim slider on the Background tab applies', Math.abs((await layoutNow()).backgroundDim - 0.3) < 1e-9, (await layoutNow()).backgroundDim);
    // Chat bar and Conversation
    await useCard('chat-bar', 'hyperspace/cockpit');
    await app.waitFor(`document.querySelector('#chatbar').dataset.look === 'hyperspace/cockpit'`, 5000).catch(() => {});
    check('using the Cockpit chat bar look applies it', (await layoutNow()).looks.composer === 'hyperspace/cockpit' && (await app.evaluate(`document.querySelector('#chatbar').dataset.look`)) === 'hyperspace/cockpit');
    await useCard('conversation', 'hyperspace/holo');
    await app.waitFor(`document.querySelector('#messages').dataset.look === 'hyperspace/holo'`, 5000).catch(() => {});
    check('using the Holo conversation look applies it', (await layoutNow()).looks.conversation === 'hyperspace/holo' && (await app.evaluate(`document.querySelector('#messages').dataset.look`)) === 'hyperspace/holo');
    await app.settle();
    check('with all three in use, the whole set is not offered again', !(await app.exists('.sp-look-tab[data-subtab="conversation"] .sp-look-acts button[aria-label^="Use the set"]')));
    // The whole set, from the Chat bar tab
    await app.evaluate(`window.oc.rpc('mods.use', { background: null, composer: null, conversation: null })`);
    await until(app, `window.oc.getConfig().then((c) => !c.mods.layout.background && !c.mods.layout.looks.conversation && !c.mods.layout.looks.composer)`);
    await app.settle();
    let L = await layoutNow();
    check('Default for all three puts them back', !L.background && !L.looks.conversation && !L.looks.composer, L);
    await tabTo('chat-bar');
    await app.click('.sp-look-tab[data-subtab="chat-bar"] .sp-look-card[data-ref="hyperspace/cockpit"]');
    await until(app, `Boolean(document.querySelector('.sp-look-tab[data-subtab="chat-bar"] .sp-look-acts button[aria-label^="Use the set"]')?.offsetParent)`);
    check('… and Cockpit previewed on the Chat bar tab offers "Use the set"', await shown('.sp-look-tab[data-subtab="chat-bar"] .sp-look-acts button[aria-label^="Use the set"]'));
    await app.click('.sp-look-tab[data-subtab="chat-bar"] .sp-look-acts button[aria-label^="Use the set"]');
    await app.waitFor(`window.__oc_debug.mods.views().some((v) => v.key === 'hyperspace/starfield')`, 10_000).catch(() => {});
    L = await layoutNow();
    check('"Use the set" applies the conversation look, the chat bar look and the background', L.background === 'hyperspace/starfield' && L.looks.conversation === 'hyperspace/holo' && L.looks.composer === 'hyperspace/cockpit', L);
    const inUse = (await Promise.all(['conversation', 'chat-bar', 'backgrounds'].map(looks))).map((x) => x.current).join();
    check('… and the tabs follow', inUse === 'hyperspace/holo,hyperspace/cockpit,hyperspace/starfield', inUse);
    // Keyboard: the arrows move between the tabs
    await tabTo('conversation');
    await app.evaluate(`document.querySelector('#sp-modtab-conversation').focus()`);
    await app.key('ArrowRight');
    await until(app, stateIs(`s.tab === 'backgrounds'`));
    check('ArrowRight from the last tab wraps to the first', (await st()).tab === 'backgrounds' && (await app.evaluate('document.activeElement.id')) === 'sp-modtab-backgrounds');
    await app.key('ArrowRight');
    await until(app, stateIs(`s.tab === 'chat-bar'`));
    check('ArrowRight moves to the next tab', (await st()).tab === 'chat-bar' && (await app.evaluate('document.activeElement.id')) === 'sp-modtab-chat-bar');
    await app.key('ArrowLeft');
    await app.key('ArrowLeft');
    await until(app, stateIs(`s.tab === 'conversation'`));
    check('ArrowLeft goes back (and wraps)', (await st()).tab === 'conversation' && (await app.evaluate('document.activeElement.id')) === 'sp-modtab-conversation');
    check('only the selected tab is in the tab order', (await app.evaluate(`[...document.querySelectorAll('#sp-sec-appearance [role=tab]')].map((b) => b.tabIndex).join()`)) === '-1,-1,0');
    // Search: a row inside a tab is found, and choosing it opens its tab
    await tabTo('chat-bar');
    s = await searchFor('dim');
    check('search "dim" finds the Dim row on the Background tab', s.rows.includes('background-dim'), s.rows);
    await app.click('#sp-row-background-dim .sp-row-name');
    await until(app, stateIs(`s.tab === 'backgrounds' && s.query === ''`));
    let at = await st();
    check('choosing the hit clears the search and opens Appearance → Background', at.section === 'appearance' && at.tab === 'backgrounds' && at.query === '' && (await shown('#sp-row-background-dim')), at);
    await app.screenshot(path.join(shots, 'search-opened-backgrounds.png'));
    s = await searchFor('import');
    check('search "import" finds the look tabs, whose New ⌄ has Import…', ['background', 'look-composer', 'look-conversation'].every((r) => s.rows.includes(r)), s.rows);
    s = await searchFor('chat bar look');
    check('search "chat bar look" finds the Chat bar tab\'s look in use', s.rows.includes('look-composer'), s.rows);
    await app.evaluate(`document.querySelector('#settings-search').focus()`);
    await app.key('Enter');
    await until(app, stateIs(`s.tab === 'chat-bar' && s.query === ''`));
    at = await st();
    check('Enter goes to the first hit, on its tab', at.section === 'appearance' && at.tab === 'chat-bar' && at.query === '' && (await app.evaluate(`Boolean(document.activeElement.closest('#sp-row-look-composer'))`)), at);
    // The old entry points: the sidebar's Customize row, openSettings('mods', { tab }), 'mods:<tab>', an old row id
    await app.evaluate(`window.__oc_debug.settings.open('appearance-conversation')`);
    await until(app, stateIs(`s.tab === 'conversation' && s.revealed === 'look-conversation'`));
    at = await st();
    check("the old Appearance → Conversation row's id opens Appearance → Conversation", at.section === 'appearance' && at.tab === 'conversation' && at.revealed === 'look-conversation', at);
    await app.evaluate(`document.querySelector('#settings').close()`);
    await app.evaluate(`document.querySelector('#customize-row').click()`);
    await until(app, `document.querySelectorAll('.part-row').length > 5`);
    await app.click('[data-part=window]');
    await until(app, stateIs(`s.open && s.section === 'appearance'`));
    at = await st();
    check("the sidebar's Customize row opens the page, and Window on it Appearance at the tab last open", at.open && at.section === 'appearance' && at.tab === 'conversation', at);
    await app.evaluate(`window.__oc_debug.settings.open('mods', { tab: 'chat-bar' })`);
    at = await st();
    check("openSettings('mods', { tab: 'chat-bar' }) opens Appearance at that tab", at.section === 'appearance' && at.tab === 'chat-bar', at);
    await app.evaluate(`window.__oc_debug.settings.open('mods', { tab: 'themes' })`);
    at = await st();
    check('… a tab that is gone (themes) opens Mods, without an error', at.section === 'mods', at);
    await app.evaluate(`window.__oc_debug.settings.open('mods:backgrounds')`);
    at = await st();
    check("… 'mods:backgrounds' opens Appearance → Background", at.section === 'appearance' && at.tab === 'backgrounds', at);
    await app.evaluate(`window.__oc_debug.settings.open('general')`);
    await app.evaluate(`window.__oc_debug.settings.open('sp-row-look-conversation')`);
    await until(app, stateIs(`s.tab === 'conversation'`));
    at = await st();
    check('an element id on a tab opens that tab', at.section === 'appearance' && at.tab === 'conversation', at);
    await app.evaluate(`window.oc.rpc('mods.setLayout', { looks: { conversation: null, composer: null }, background: null, backgroundImage: null, backgroundDim: 0.5 })`);
    await app.evaluate(`window.oc.rpc('mods.setEnabled', 'hyperspace', false)`);
    // The card in the chat for a new background links to the Background tab
    await app.evaluate(`document.querySelector('#settings').close()`);
    const bgDir = path.join(app.profile, 'home-config', 'mods', 'dusk-glow');
    fs.mkdirSync(bgDir, { recursive: true });
    fs.writeFileSync(path.join(bgDir, 'bg.html'), '<!doctype html><body style="background:#223">');
    fs.writeFileSync(path.join(bgDir, 'mod.json'), JSON.stringify({ protocol: 1, id: 'dusk-glow', name: 'Dusk glow', version: '0.1.0', contributes: { views: [{ id: 'main', title: 'Dusk', entry: 'bg.html', seat: 'background' }] } }));
    const card = await app.waitFor(`Boolean(document.querySelector('.mod-offer[data-mod="dusk-glow"] .mod-offer-later'))`, 10_000).catch(() => false);
    if (card) {
      await app.click('.mod-offer[data-mod="dusk-glow"] .mod-offer-later');
      await until(app, `/Settings → Appearance → Background/.test(document.querySelector('.mod-offer[data-mod="dusk-glow"]')?.innerText ?? '')`);
      const where = (await app.text('.mod-offer[data-mod="dusk-glow"]')) || '';
      await app.click('.mod-offer[data-mod="dusk-glow"] .mod-offer-where');
      await until(app, stateIs(`s.open && s.section === 'appearance' && s.tab === 'backgrounds'`));
      at = await st();
      const bgTab = await looks('backgrounds');
      check('the chat card of a new background links to Settings → Appearance → Background, with it previewed', /Settings → Appearance → Background/.test(where) && at.open && at.section === 'appearance' && at.tab === 'backgrounds' && bgTab.shown === 'dusk-glow/main' && bgTab.previewing, { where, at, bgTab });
      await app.evaluate(`document.querySelector('#settings').close()`);
    } else check('the chat card of a new background appears', false);

    // General's Advanced left open, for the relaunch
    await app.openSettings('general');
    await disclose(app, advancedOf('general'));
    // Theme through the page applies to the window
    await app.openSettings('appearance');
    await app.evaluate(`[...document.querySelectorAll('#sp-row-theme input')].find((i) => i.value === 'dark').click()`);
    await until(app, `document.documentElement.dataset.theme === 'dark' && window.oc.getConfig().then((c) => c.theme === 'dark')`);
    check('Theme applies to the window at once', (await app.evaluate(`document.documentElement.dataset.theme`)) === 'dark' && (await cfg(app)).theme === 'dark');

    const errs = app.errors();
    check('no renderer errors', errs.length === 0, errs.slice(0, 3));
    await app.close();
    app = null;

    // ---------- Relaunch on the same profile: the changes persisted ----------
    app = await launch({ mock: true, profile, project });
    c = await cfg(app);
    check('after a relaunch: notifications, keep awake, max turns, compact at, context window, theme persisted', c.notifications === !before.notifications && c.keepAwake === 'always' && c.maxTurns === 30 && c.compactThreshold === 0.65 && c.portkey.contextWindow === 150000 && c.theme === 'dark', [c.notifications, c.keepAwake, c.maxTurns, c.compactThreshold, c.portkey.contextWindow, c.theme]);
    await app.click('#settings-btn');
    await until(app, stateIs(`s.open`));
    check('the page reopens at the section last open', (await app.evaluate('window.__oc_debug.settings.state().section')) === 'appearance');
    await app.evaluate(`window.__oc_debug.settings.open('general')`);
    await until(app, stateIs(`s.section === 'general'`));
    check("… and General's Advanced as it was left (open)", await app.evaluate(`document.querySelector(${js(advancedOf('general'))}).classList.contains('open')`));
    await app.close();
    app = null;
    console.log(`screenshots: ${shots}`);
  } finally {
    if (app) await app.close();
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('LIVE TEST CRASHED', err);
  process.exit(1);
});
