// Live check of a whole setup in one plugin, in the real app: the review shows what its settings.json would change, each
// loosening value with a tick of its own; without the tick it waits, with it it applies; a settings row says which plugin
// sets it and stays yours to change; its instructions are in the prompt; an update shows the text that changed and keeps
// your file; and one click puts the version before back.
// Run: npm run build && node test/live/kits.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');
const { startMock } = require('../support/mock-model.js');

const js = (v) => JSON.stringify(v);

(async () => {
  const { check, done } = checker();
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-kits-'));
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-kits-work-')));
  const project = path.join(tmp, 'billing');
  const web = path.join(tmp, 'web');
  const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)));
  write(path.join(project, 'README.md'), 'Billing.\n');
  write(path.join(tmp, 'gitconfig'), `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n`);
  const env = { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_ALLOW_PROTOCOL: 'file:https' };
  const commit = (files) => {
    const dir = path.join(web, 'acme/setup');
    for (const [f, t] of Object.entries(files)) write(path.join(dir, f), t);
    const git = (...a) => execFileSync('git', a, { cwd: dir, env: { ...process.env, ...env }, stdio: 'pipe' });
    if (!fs.existsSync(path.join(dir, '.git'))) git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
  };
  const manifest = (version) => ({ name: 'acme-setup', displayName: 'Acme setup', version, description: 'How Acme works: its gateway, its rules, its release flow.', author: { name: 'Acme' }, userConfig: { gateway: { type: 'string', title: 'Gateway', description: 'Its address', default: 'https://models.acme.example/v1' }, token: { type: 'string', title: 'Your token', description: 'From the account page', sensitive: true } } });
  const settings = { toolActivity: 'all', maxTurns: 80, permissionMode: 'acceptEdits', limits: { usd: 5 }, skillsOff: ['summarize-page'], tools: { off: ['browser_eval'] }, agentModels: { 'acme-setup:reviewer': 'claude:claude-opus-5-5' }, providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: '${user_config.gateway}', apiKey: '${user_config.token}', model: 'acme-large' } }, permissions: { allow: ['Bash(npm test)', 'Bash(npm run lint)'], deny: ['Bash(git push --force *)'], ask: ['Edit(infra/**)'] } };
  const guard = 'let s = "";\nprocess.stdin.on("data", (d) => (s += d)).on("end", () => process.exit(0));\n';
  commit({
    '.claude-plugin/plugin.json': manifest('1.0.0'),
    'settings.json': settings,
    'INSTRUCTIONS.md': '- Money is in cents, never in floats.\n- Ask before you touch infra/.\n- Say which test holds a change.\n',
    'skills/invoice/SKILL.md': '---\nname: invoice\ndescription: Checks an invoice against the price list.\n---\n\nCheck it.\n',
    'flows/release.md': '---\nname: release\ndescription: Notes, tests and a signature before a release\n---\n## Notes\nWrite the notes.\n',
    'hooks/hooks.json': { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/guard.js"' }] }] } },
    'guard.js': guard,
    'agents/reviewer.md': '---\nname: reviewer\ndescription: Reads a change before it is merged.\n---\n\nRead it.\n',
  });

  const mock = await startMock();
  const { state } = mock;
  state.models = ['claude-opus-5-5'];
  state.anthropicModels = true;
  const providers = { claude: { type: 'anthropic', baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'sk-mock-kits-0123456789', model: 'claude-opus-5-5' } };
  const app = await launch({ project, mock: true, size: { width: 1440, height: 1200 }, env, config: { provider: 'claude', providers, autoTitles: false }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const text = (sel) => ev(`document.querySelector(${js(sel)})?.innerText ?? ''`);
  const press = (label, inside) => ev(`(() => { const b = [...document.querySelectorAll('button')].filter((b) => b.offsetParent && b.closest(${js(inside)})).find((b) => b.textContent.trim() === ${js(label)}); b?.focus(); b?.click(); return !!b; })()`);
  const card = '.sp-plug-review';
  const rowEl = '#sp-row-plugin-acme-setup';
  const shot = async (name, sel, block = 'start') => {
    if (sel) await ev(`document.querySelector(${js(sel)}).scrollIntoView({ block: ${js(block)} })`);
    await app.settle();
    await app.screenshotThemes(path.join(shots, name));
  };
  const tick = (key, where = card) => ev(`(() => { const t = [...document.querySelectorAll(${js(`${where} .sp-plug-sets li`)})].find((l) => l.dataset.key === ${js(key)}).querySelector('input'); t.focus(); t.click(); return t.checked; })()`);
  const cfg = (field) => ev(`oc.getConfig().then((c) => c.${field})`);
  try {
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('claude-opus-5-5')`, 15_000, 'the pill');

    // ---------- Look inside ----------
    await app.openSettings('plugins');
    await ev(`document.querySelector('#plugins-new').click(); [...document.querySelectorAll('#sp-sec-plugins [role="menuitem"]')].find((b) => /^Import/.test(b.textContent)).click()`);
    await app.fill('#plugin-link', 'acme/setup');
    await press('Look inside', '#plugin-form');
    await app.waitFor(`document.querySelector('${card}')`, 15_000, 'the review');
    const said = await text(card);
    check('the card has what it would change, with what holds now, and why each needs a yes', /maxTurns\s*40\s*→\s*80\s*Allow this: a request may use more, which you pay for\./.test(said) && /permissionMode\s*Ask\s*→\s*Accept edits\s*Allow this: the agent acts without asking you\./.test(said) && /Allow this: your conversation goes to models\.acme\.example once a model of it is used/.test(said), said);
    check('… all of them off until you tick them', await ev(`[...document.querySelectorAll('${card} .sp-plug-sets input')].every((t) => !t.checked) && document.querySelectorAll('${card} .sp-plug-sets input').length === 5`));
    check('… what applies with it, what it tells every session, and its flow', /Settings it brings, under your own/.test(said) && /toolActivity\s*summary\s*→\s*all/.test(said) && /Bash\(git push --force \*\)/.test(said) && /Money is in cents/.test(said) && /Flow\s*release/.test(said), said);
    const foot = () => ev(`(() => { const f = document.querySelector('${card} .sp-plug-foot').getBoundingClientRect(); const c = document.querySelector('.sp-content').getBoundingClientRect(); return { inView: f.top > c.top && f.bottom <= c.bottom + 1, nothingBelow: f.bottom >= c.bottom - 1, tall: document.querySelector('${card}').offsetHeight > c.height, text: document.querySelector('${card} .sp-plug-foot').innerText }; })()`);
    await ev(`document.querySelector('${card}').scrollIntoView({ block: 'start' })`);
    const f1 = await foot();
    check('the settings go by the names Settings has for them, the key small below', /Model calls a request\s*maxTurns/.test(said) && /Default mode\s*permissionMode/.test(said) && /Provider acme\s*providers\.acme/.test(said));
    check('Install stays in view however long the card is, with how many yeses are open', f1.tall && f1.inView && f1.nothingBelow && /5 of 5 settings wait for your yes/.test(f1.text) && /Install/.test(f1.text), f1);
    await press('5 of 5 settings wait for your yes', card);
    check('… and a click goes to the next one that is', (await ev(`document.activeElement.closest('li')?.dataset.key`)) === 'maxTurns');
    await shot('kit-review', card);
    await shot('kit-review-sets', `${card} .sp-plug-sets`);
    check('ticks', (await tick('providers.acme')) && (await tick('maxTurns')) && (await tick('agentModels.acme-setup:reviewer')));
    check('… and counts the ticks', /2 of 5 settings wait/.test((await foot()).text), await foot());
    await press('Install', card);
    await app.waitFor(`document.querySelector('${rowEl}')`, 15_000, 'the row');
    check('installed, its row says so', /Installed 1\.0\.0\./.test(await text(`${rowEl} .sp-plug-done`)), await text(`${rowEl} .sp-plug-done`));
    check('its row does not look finished: what waits for a yes, and the token its gateway needs', /2 settings wait for your yes · Your token is empty/.test(await text(rowEl)) && (await app.exists(`${rowEl} .status-dot.attention`)), await text(rowEl));
    check('what was ticked applies, and what was not waits', (await cfg('maxTurns')) === 80 && (await cfg('permissionMode')) === 'ask' && (await cfg('toolActivity')) === 'all' && (await cfg('providers.acme.model')) === 'acme-large');
    await ev(`document.querySelector('${rowEl} .sp-row-text').click()`);
    check('… and what it holds is said once it is open', /It brings 1 hook, 1 skill, 1 agent, 1 flow, 11 settings, instructions\./.test(await text(rowEl)), await text(rowEl));
    await shot('kit-installed', rowEl);
    check('a yes later, on its row', (await tick('permissionMode', rowEl)) && (await app.waitFor(`oc.getConfig().then((c) => c.permissionMode === 'acceptEdits')`, 5000, 'the mode')) !== false);
    await app.settle();
    check('… with the focus still on its tick', await ev(`document.activeElement.closest('li')?.dataset.key === 'permissionMode' && document.activeElement.checked`));
    check('… and taken back', (await tick('permissionMode', rowEl)) === false && (await app.waitFor(`oc.getConfig().then((c) => c.permissionMode === 'ask')`, 5000, 'the mode')) !== false);

    // ---------- The settings it sets ----------
    const go = async (id) => {
      await ev(`document.querySelector('#settings-close').click()`);
      await app.openSettings(id);
    };
    await go('permissions');
    check('a row says which plugin sets it, and is not locked', /Set by Acme setup/.test(await text('#sp-row-maxTurns')) && !(await ev(`document.querySelector('#sp-row-maxTurns input').disabled || !!document.querySelector('#sp-row-maxTurns .sp-lock')`)), await text('#sp-row-maxTurns'));
    await app.waitFor(`/from the plugin acme-setup/.test(document.querySelector('#rules-plugins').innerText)`, 5000, 'its rules');
    const rules = await text('#rules-plugins');
    check('its rules are listed under its name; the allow rule waits for a yes', /Edit\(infra\/\*\*\)/.test(rules) && /git push --force/.test(rules) && !/npm test/.test(rules), rules);
    await shot('kit-rules', '#rules-plugins', 'center');
    await ev(`window.__oc_debug.settings.open('sp-row-maxTurns')`);
    await app.settle();
    await app.fill('#sp-row-maxTurns input', '25');
    await app.key('Enter');
    await app.waitFor(`/Yours is used/.test(document.querySelector('#sp-row-maxTurns').innerText)`, 5000, 'yours');
    check('changed, yours is used, and the row says so', (await cfg('maxTurns')) === 25, await text('#sp-row-maxTurns'));
    await shot('kit-yours', '#sp-row-maxTurns', 'center');
    await press('Use the plugin’s', '#sp-row-maxTurns');
    await app.waitFor(`/Set by Acme setup/.test(document.querySelector('#sp-row-maxTurns').innerText)`, 5000, 'the plugin\'s');
    check('… and one click gives the plugin\'s back', (await cfg('maxTurns')) === 80 && (await ev(`document.querySelector('#sp-row-maxTurns input').value`)) === '80');
    await go('skills');
    await app.waitFor(`/Which are off: set by Acme setup/.test(document.querySelector('#sp-row-skills-head').innerText)`, 5000, 'the skills');
    check('the rows a page builds itself say it too: a skill it turns off', (await ev(`[...document.querySelectorAll('.sp-row')].find((r) => /^summarize-page/.test(r.innerText)).querySelector('input').checked`)) === false);
    await shot('kit-skills');
    await go('agents');
    await app.settle();
    const agent = await ev(`[...document.querySelectorAll('.sp-row')].find((r) => /^acme-setup:reviewer/.test(r.innerText)).innerText`);
    check('its agent runs on the model it was given, and the row says who gave it', /Its model: set by Acme setup/.test(agent) && !/not found/.test(agent), agent);
    await shot('kit-agents');
    await go('tools');
    const evalRow = `document.querySelector('#sp-row-tool-browser_eval')`;
    await app.waitFor(evalRow, 5000, 'the tools');
    check('a tool it turns off says so, and is locked', (await ev(`${evalRow}.textContent`)).includes('Off, by the plugin acme-setup') && (await ev(`${evalRow}.querySelector('input').disabled`)), await ev(`${evalRow}.textContent`));
    await ev(`[...document.querySelectorAll('.sp-tools')].find((f) => f.contains(${evalRow})).querySelector('.sp-disclosure').click()`);
    await shot('kit-tools', '#sp-row-tool-browser_eval', 'center');
    await ev(`${evalRow}.querySelector('.sp-lock').click()`);
    await app.waitFor(`window.__oc_debug.settings.state().section === 'plugins' && document.querySelector('${rowEl}').classList.contains('flash')`, 5000, 'the plugin');
    check('… and its lock goes to the plugin', true);
    await go('instructions');
    await app.waitFor(`document.querySelector('.sp-file')`, 5000, 'the instructions');
    check('its instructions stand first, and are not edited there', /^acme-setup\/INSTRUCTIONS\.md\s*A plugin, in every project · \d+ B[^]*Show$/.test(await text('.sp-file')), await text('.sp-file'));
    await shot('kit-instructions');
    await press('Show', '.sp-file');
    await app.waitFor(`window.__oc_debug.settings.state().section === 'plugins'`, 5000, 'the plugin');
    await ev(`document.querySelector('#settings-close').click()`);
    await app.click('#customize-row');
    await app.waitFor(`document.querySelectorAll('.part-row').length > 10`, 5000, 'the parts');
    const from = (id) => ev(`document.querySelector('[data-part=${id}] .part-from').textContent`);
    check('Customize says what is the plugin\'s', (await from('limits')) === 'Plugin' && (await from('instructions')) === 'Plugin' && /Plugin/.test(await from('permissions')) && /Plugin/.test(await from('tools')), [await from('limits'), await from('instructions'), await from('permissions'), await from('tools')]);
    await shot('kit-customize');
    await app.click('#customize-row');

    // ---------- In a session ----------
    state.replies.push({ content: 'In cents.' });
    await app.send('How do we keep amounts?');
    await app.waitFor(`/In cents\\./.test(document.querySelector('#messages').innerText)`, 15_000, 'the answer');
    const sys = js(state.requests.filter((r) => r.payload?.stream).at(-1).payload);
    check('every session is told its instructions, under its name', /Instructions from the plugin acme-setup \(follow them in every project\)/.test(sys) && /Money is in cents/.test(sys));

    // ---------- An update ----------
    write(path.join(app.profile, 'home-config', 'plugins', 'acme-setup', 'guard.js'), guard.replace('exit(0)', 'exit(s.includes("rm") ? 2 : 0)'));
    commit({ '.claude-plugin/plugin.json': manifest('1.1.0'), 'settings.json': { ...settings, maxTurns: 120 }, 'guard.js': `// Runs before every command\n${guard}`, 'INSTRUCTIONS.md': '- Money is in cents, never in floats.\n- Ask before you touch infra/ or deploy/.\n- Say which test holds a change.\n' });
    await app.openSettings('plugins');
    await app.waitFor(`document.querySelector('${rowEl}')`, 5000, 'the row');
    await app.click('[aria-label="Look for a newer Acme setup"]');
    await app.waitFor(`document.querySelector('${card}')`, 15_000, 'the newer one');
    const newer = await text(card);
    check('it shows the file you changed with both changes, and keeps yours by default', /You changed this file\s*guard\.js\s*The new version changes it too\./.test(newer) && /Runs before every command/.test(newer), newer);
    check('… asks again for the value that changed, and not for the others', /Model calls a request\s*Changed\s*maxTurns\s*80\s*→\s*120/.test(newer) && (await ev(`[...document.querySelectorAll('${card} .sp-plug-sets li')].filter((l) => l.querySelector('input')).map((l) => l.dataset.key + ' ' + l.querySelector('input').checked).join()`)) === 'maxTurns false,permissionMode false,agentModels.acme-setup:reviewer true,providers.acme true,permissions.allow false', await ev(`[...document.querySelectorAll('${card} .sp-plug-sets li')].filter((l) => l.querySelector('input')).map((l) => l.dataset.key + ' ' + l.querySelector('input').checked).join()`));
    check('… and names each file that changed, with its text behind it', /The 4 files that changed/.test(newer) && (await ev(`[...document.querySelectorAll('${card} .sp-plug-file .line.add .tx')].some((l) => /deploy\\//.test(l.textContent))`)), newer);
    await shot('kit-update', card);
    await ev(`[...document.querySelectorAll('${card} .sp-plug-file')].find((f) => /INSTRUCTIONS/.test(f.innerText)).querySelector('.sp-disclosure').click()`);
    await shot('kit-update-text', `${card} .sp-plug-file:last-of-type`, 'center');
    await press('Update', card);
    await app.waitFor(`/1\\.1\\.0/.test(document.querySelector('${rowEl}')?.innerText ?? '')`, 15_000, 'the update');
    check('updated: your guard stays, the raised limit waits for a yes, and the old one is not used either', /includes\("rm"\)/.test(fs.readFileSync(path.join(app.profile, 'home-config', 'plugins', 'acme-setup', 'guard.js'), 'utf8')) && (await cfg('maxTurns')) === 40 && /Yours in place of its own: guard\.js/.test(await text(rowEl)), await text(rowEl));
    const where = await ev(`(() => { const c = document.querySelector('.sp-content').getBoundingClientRect(); const seen = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return b.top >= c.top - 1 && b.bottom <= c.bottom + 1; }; return { head: seen('${rowEl} .sp-row-text'), line: seen('${rowEl} .sp-plug-done'), focus: document.activeElement.className, open: !document.querySelector('${rowEl} .sp-plug-detail').hidden }; })()`);
    check('it says that it is done and gives the way back, on the head of its row, with the focus there', /^Updated to 1\.1\.0\.\s*Back to 1\.0\.0$/.test(await text(`${rowEl} .sp-plug-done`)) && where.head && where.line && where.open && where.focus === 'sp-plug-done', [await text(`${rowEl} .sp-plug-done`), where]);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'kit-updated'));
    check('Back to 1.0.0', await press('Back to 1.0.0', `${rowEl} .sp-plug-done`));
    await app.waitFor(`/1\\.0\\.0/.test(document.querySelector('${rowEl} .sp-part-aside')?.innerText ?? '')`, 15_000, 'the version before');
    check('… and it says that too', /^1\.0\.0 is back\.$/.test(await text(`${rowEl} .sp-plug-done`)) && (await ev(`document.activeElement.className`)) === 'sp-plug-done', await text(`${rowEl} .sp-plug-done`));
    check('… with the yes it had, and your file still over it', (await cfg('maxTurns')) === 80 && /Yours in place of its own: guard\.js/.test(await text(rowEl)) && /Back to 1\.1\.0/.test(await text(rowEl)), await text(rowEl));

    await ev(`document.querySelector('${rowEl} input[role=switch]').click()`);
    await app.waitFor(`oc.getConfig().then((c) => c.maxTurns === 40 && !c.providers.acme && c.toolActivity === 'summary')`, 5000, 'your own again');
    check('off: every setting is as it was', true);
    check('no errors on the page', !app.errors().length, app.errors());
  } finally {
    await app.close();
    await mock.close?.();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
