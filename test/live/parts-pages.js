// Live check of the one pattern of the pages that list what a person can add (Settings → Agents, Skills, Flows, Mods,
// MCP servers, Plugins): the title with a sentence, New ⌄ with Import… and Open folder, one list by whose a thing is,
// and a name that opens the editor. All of it by keyboard: opening and closing a row, making a skill, importing an
// agent, a skill's folder, a flow and another app's MCP servers, turning a flow off. And where the focus is after each.
// Run: npm run build && node test/live/parts-pages.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, evalAt } = require('./rig.js');

const js = (v) => JSON.stringify(v);

(async () => {
  const { check, done } = checker();
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-parts-'));
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-parts-work-')));
  const project = path.join(tmp, 'billing');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-parts-profile-'));
  const mine = path.join(profile, 'home-config');
  const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)));
  const server = { command: 'node', args: [path.join(__dirname, '..', 'support', 'test-mcp-server.js')], env: { OC_PROJECT: path.join(__dirname, '..', '..') } };
  // The project's
  write(path.join(project, '.claude/agents/code-reviewer.md'), '---\nname: code-reviewer\ndescription: Reviews changed code for bugs and missing tests. Use it after a change, before a commit.\ntools: Read, Grep\n---\nYou review code.\n');
  write(path.join(project, '.silo-harness/skills/release-notes/SKILL.md'), '---\nname: release-notes\ndescription: Writes the release notes from the commits since the last tag. Use when the user asks for release notes.\n---\nWrite them.\n');
  write(path.join(project, '.silo-harness/flows/ship.md'), '---\nname: ship\ndescription: Notes, tests and a signature before a release.\n---\n## Notes\nWrite the notes.\n\n## Tests\nRun the tests.\n');
  write(path.join(project, '.mcp.json'), { mcpServers: { ledger: server } });
  // The person's
  write(path.join(mine, 'agents/scribe.md'), '---\nname: scribe\ndescription: Writes docs in short sentences.\n---\nYou write docs.\n');
  write(path.join(mine, 'skills/triage/SKILL.md'), '---\nname: triage\ndescription: Sorts new issues by area and urgency. Use when the user asks to triage issues.\n---\nSort them.\n');
  write(path.join(mine, 'flows/nightly.md'), '---\nname: nightly\ndescription: Looks at what failed over night.\n---\n## Look\nRead the logs.\n');
  // A plugin, not yet set up
  const kit = path.join(tmp, 'acme-kit');
  write(path.join(kit, '.claude-plugin/plugin.json'), { name: 'acme-kit', displayName: 'Acme kit', version: '1.2.0', description: 'How Acme works. Its rules, its agents.', userConfig: { token: { type: 'string', title: 'Your token', description: 'From the Acme console.', sensitive: true, required: false } } });
  write(path.join(kit, 'settings.json'), { toolActivity: 'all', maxTurns: 80, providers: { acme: { type: 'openai', baseURL: 'https://gateway.acme.example/v1', apiKey: '${user_config.token}', model: 'acme-large' } } });
  write(path.join(kit, 'agents/auditor.md'), '---\nname: auditor\ndescription: Reads the books.\n---\nRead.\n');
  write(path.join(kit, 'skills/invoice/SKILL.md'), '---\nname: invoice\ndescription: Checks an invoice against the price list.\n---\nCheck.\n');
  write(path.join(kit, 'flows/close.md'), '---\nname: close\ndescription: Closes the month.\n---\n## Close\nClose it.\n');
  write(path.join(kit, '.mcp.json'), { mcpServers: { rates: server } });
  // What is imported
  const away = path.join(tmp, 'away');
  write(path.join(away, 'tester.md'), '---\nname: tester\ndescription: Writes the tests that are missing.\ntools: Read, Write\n---\nYou write tests.\n');
  write(path.join(away, 'changelog/SKILL.md'), '---\nname: changelog\ndescription: Keeps the changelog. Use after a change.\n---\nSee style.md.\n');
  write(path.join(away, 'changelog/style.md'), 'One line each.\n');
  write(path.join(away, 'weekly.md'), '---\nname: weekly\ndescription: The report of the week.\n---\n## Report\nWrite it.\n');
  write(path.join(away, 'claude_desktop_config.json'), { theme: 'dark', mcpServers: { files: { command: 'node', args: ['files.js'] } } });

  const inspect = 20000 + Math.floor(Math.random() * 20000);
  const app = await launch({ project, profile, ownsProfile: true, mock: true, size: { width: 1280, height: 860 }, args: [`--inspect=${inspect}`, ...(process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean)] });
  const main = async (expr) => evalAt((await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0].webSocketDebuggerUrl, expr);
  const ev = (x) => app.evaluate(x);
  const E = `process.mainModule.require('electron')`;
  const at = () => ev(`(() => { const a = document.activeElement; return a?.id || a?.getAttribute('aria-label') || a?.textContent.trim() || a?.tagName; })()`);
  const until = async (expr, ms = 6000) => { try { await app.waitFor(expr, ms, expr.slice(0, 80)); return true; } catch { return false; } };
  const pick = (file) => main(`(${E}.dialog.showOpenDialog = async () => ({ canceled: ${file === null}, filePaths: ${js(file ? [file] : [])} }), 1)`);
  const press = (label, inside) => ev(`(() => { const b = [...document.querySelectorAll(${js(`${inside} button`)})].find((b) => b.offsetParent && b.textContent.trim() === ${js(label)}); b?.focus(); b?.click(); return !!b; })()`);
  /** Opens New ⌄ of a page and takes an entry, with the arrow keys and Enter */
  const fromMenu = async (page, label) => {
    await ev(`document.getElementById('${page}-new').focus()`);
    await app.key('Enter');
    await until(`!!document.querySelector('.menu [role="menuitem"], .popover [role="menuitem"], [role="menu"] [role="menuitem"]')`, 3000);
    for (let i = 0; i < 8 && !(await at()).startsWith(label); i++) await app.key('ArrowDown');
    await app.key('Enter');
  };
  const PAGES = [
    { id: 'agents', title: 'Agents', groups: ['This project', 'Yours', 'Plugins', 'Built in', 'Sub-sessions'] },
    { id: 'skills', title: 'Skills', groups: ['This project', 'Yours', 'Plugins', 'Built in'] },
    { id: 'flows', title: 'Flows', groups: ['This project', 'Yours', 'Plugins'] },
    { id: 'mcp', title: 'MCP servers', groups: ['This project', 'Plugins'] },
    { id: 'plugins', title: 'Plugins', groups: ['Yours'] },
    { id: 'mods', title: 'Mods', groups: ['Built in'] },
  ];
  const shot = async (name) => {
    await app.settle();
    await app.screenshotThemes(path.join(shots, name));
  };
  try {
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('mock-model')`, 15_000, 'the pill');
    // ---------- A plugin, by its folder ----------
    await app.openSettings('plugins');
    check('with nothing installed the page says so', /No plugins/.test(await app.text('#sp-row-plugins-head ~ .sp-parts-list')), await app.text('#sp-row-plugins-head ~ .sp-parts-list'));
    await fromMenu('plugins', 'Import');
    check('Import… opens its form, with the focus in the field', (await at()) === 'plugin-link', await at());
    await shot('plugins-import');
    await app.fill('#plugin-link', kit);
    await app.key('Enter');
    check('… and Enter looks inside', await until(`!!document.querySelector('.sp-plug-review')`, 15_000));
    await shot('plugins-review');
    await ev(`[...document.querySelectorAll('.sp-plug-review button')].find((b) => b.textContent.trim() === 'Install').click()`);
    await until(`!!document.querySelector('#sp-row-plugin-acme-kit')`, 15_000);
    await sleep(500);
    const kitRow = await app.text('#sp-row-plugin-acme-kit');
    check('a plugin that is not set up says what it waits for', /2 settings wait for your yes · Your token is empty/.test(kitRow) && (await app.exists('#sp-row-plugin-acme-kit .status-dot.attention')), kitRow);

    for (const p of PAGES) {
      await app.openSettings(p.id);
      const page = await ev(`(() => { const s = document.querySelector('#sp-row-${p.id}-head')?.closest('section'); return s && { title: s.querySelector('h3')?.textContent, about: s.querySelector('.sp-parts-head .sp-row-desc')?.textContent, groups: [...s.querySelectorAll('h4')].map((g) => g.textContent), rows: [...s.querySelectorAll('.sp-open')].length, off: [...s.querySelectorAll('.sp-open')].filter((b) => !['true', 'false'].includes(b.getAttribute('aria-expanded'))).length }; })()`);
      check(`${p.title}: its title, a sentence and its groups in order`, page && page.title === p.title && /\.$/.test(page.about) && page.groups.join() === p.groups.join() && page.rows > 0 && page.off === 0, page);
      await shot(`${p.id}`);
      await ev(`document.getElementById('${p.id}-new').focus()`);
      await app.key('Enter');
      await app.settle();
      const items = await ev(`[...document.querySelectorAll('[role="menuitem"]')].filter((b) => b.offsetParent).map((b) => b.textContent.trim())`);
      check(`${p.title}: New ⌄ has Import… and Open folder`, items.includes('Import…') && items.includes('Open folder'), items);
      if (p.id === 'agents') await shot('new-menu');
      await app.key('Escape');
      check('… and Escape goes back to the button, with Settings still open', (await at()) === `${p.id}-new` && (await ev(`document.querySelector('#settings').open`)), await at());
      // The first row, by keyboard
      await ev(`document.querySelector('#sp-row-${p.id}-head').closest('section').querySelector('.sp-open').focus()`);
      await app.key('Enter');
      const opens = `document.querySelector('#sp-row-${p.id}-head').closest('section').querySelector('.sp-open')`;
      check(`${p.title}: Enter on a name opens it`, await until(`${opens}.getAttribute('aria-expanded') === 'true'`), await at());
      await sleep(300);
      await shot(`${p.id}-open`);
    }

    // ---------- A skill of one's own ----------
    await app.openSettings('skills');
    await fromMenu('skills', 'New skill');
    check('New skill… opens the editor with the focus in it', await until(`document.activeElement.id === 'skill-form-text'`), await at());
    await app.fill('#skill-form-text', '---\nname: standup\ndescription: Writes what was done since yesterday. Use before the standup.\n---\nLook at the commits.\n');
    await fromMenu('skills', 'New skill');
    check('what was typed is not thrown away by another New', /Save this one or cancel it first/.test(await app.text('#skill-form')) && (await ev(`document.querySelector('#skill-form-text').value`)).includes('standup'), await app.text('#skill-form'));
    await press('Create', '#skill-form');
    const standup = path.join(mine, 'skills/standup/SKILL.md');
    check('Create writes it, and the focus is on its row', (await until(`document.activeElement.closest('.sp-row')?.id === 'sp-row-skill-user-standup'`)) && fs.existsSync(standup), await at());
    await app.key(' ');
    await until(`document.activeElement.id === 'skill-form-text'`);
    await app.key('Escape');
    check('Space opens it, Escape closes it and goes back to its name', (await until(`document.activeElement.closest('.sp-row')?.id === 'sp-row-skill-user-standup'`)) && !(await app.exists('#skill-form')) && (await ev(`document.querySelector('#settings').open`)), await at());

    // ---------- Import… ----------
    await pick(null);
    await fromMenu('skills', 'Import');
    await sleep(300);
    check('an import they changed their mind about opens nothing', !(await app.exists('#skill-form')) && (await at()) === 'skills-new', await at());
    await pick(path.join(away, 'changelog'));
    await fromMenu('skills', 'Import');
    await until(`document.activeElement.id === 'skill-form-text'`);
    check("a skill's folder is shown before anything is written, with what comes along", /style\.md/.test(await app.text('#skill-form')) && /name: changelog/.test(await ev(`document.querySelector('#skill-form-text').value`)) && !fs.existsSync(path.join(mine, 'skills/changelog')), await app.text('#skill-form'));
    await shot('skills-import');
    await press('Create', '#skill-form');
    check('… and is there after Create, its other file too', (await until(`!!document.querySelector('#sp-row-skill-user-changelog')`)) && fs.existsSync(path.join(mine, 'skills/changelog/style.md')));
    await app.openSettings('agents');
    await pick(path.join(away, 'tester.md'));
    await fromMenu('agents', 'Import');
    await until(`!!document.querySelector('#agent-form-name')`);
    check('an agent of another app is read into the form', (await ev(`document.querySelector('#agent-form-name').value`)) === 'tester');
    await press('Create', '#agent-form');
    check('… and saved', (await until(`!!document.querySelector('#sp-row-agent-user-tester')`)) && /Writes the tests/.test(fs.readFileSync(path.join(mine, 'agents/tester.md'), 'utf8')), await app.text('#agent-form'));
    await app.openSettings('flows');
    await pick(path.join(away, 'weekly.md'));
    await fromMenu('flows', 'Import');
    await until(`document.activeElement.id === 'flow-form-text'`);
    check('under a flow stands who does each step', await until(`/^[^:·]+: (agent|a person|a command)/.test(document.querySelector('.sp-file-says')?.textContent ?? '')`));
    await press('Create', '#flow-form');
    check('a flow is imported the same way', (await until(`!!document.querySelector('#sp-row-flow-user-weekly')`)) && fs.existsSync(path.join(mine, 'flows/weekly.md')), await app.text('#flow-form'));

    // ---------- Off ----------
    await ev(`document.querySelector('#sp-row-flow-user-weekly input.switch').focus()`);
    await app.key(' ');
    check('a flow is turned off by its switch, and is no / command then', (await until(`oc.getConfig().then((c) => (c.flowsOff ?? []).join() === 'weekly')`)) && (await ev(`document.querySelector('#sp-row-flow-user-weekly').classList.contains('sp-off')`)));

    // ---------- MCP servers of another app ----------
    await app.openSettings('mcp');
    const { root } = await app.cdp('DOM.getDocument', {});
    const { nodeId } = await app.cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#mcp-import-file' });
    await app.cdp('DOM.setFileInputFiles', { nodeId, files: [path.join(away, 'claude_desktop_config.json')] });
    await until(`!document.querySelector('#mcp-add').hidden && document.querySelector('#mcp-spec').value !== ''`);
    check("another app's file fills the form with its servers", js(JSON.parse(await ev(`document.querySelector('#mcp-spec').value`))) === js({ mcpServers: { files: { command: 'node', args: ['files.js'] } } }), await ev(`document.querySelector('#mcp-spec').value`));
    await shot('mcp-import');
    await ev(`document.querySelector('#mcp-spec').focus()`);
    await app.key('Escape');
    check('… and Escape goes back to New', (await at()) === 'mcp-new' && (await ev(`document.querySelector('#mcp-add').hidden`)), await at());

    await until(`document.querySelector('.mcp-row[data-name="acme-kit_rates"], .mcp-row[data-status="connected"]')`, 15_000);
    await ev(`document.querySelector('.mcp-row[data-status="connected"] .mcp-open').click()`);
    await shot('mcp-tools');

    // ---------- Search ----------
    await app.fill('#settings-search', 'invoice');
    await app.settle();
    await shot('search');
    await app.fill('#settings-search', '');

    // ---------- A narrow window ----------
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1, mobile: false });
    for (const id of ['agents', 'mcp', 'plugins', 'mods', 'flows']) {
      await app.openSettings(id);
      await shot(`960-${id}`);
    }
    check('no renderer errors', app.errors().length === 0, app.errors().slice(0, 3));
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
