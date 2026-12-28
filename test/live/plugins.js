// Live check of plugins in the real app: Settings → Plugins looks inside a Git link (a repository in a temp folder stands
// in for github.com) and shows every hook and server before anything is installed; once installed its skill is in the /
// menu, its agent is offered to the model, its hook runs after an edit, its server's tool is called, its mod waits to be
// turned on; a newer version shows what is new; a marketplace gives a list; off and Remove take all of it away.
// Run: npm run build && node test/live/plugins.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');
const { startMock } = require('../support/mock-model.js');

const js = (v) => JSON.stringify(v);
const root = path.resolve(__dirname, '..', '..');

(async () => {
  const { check, done } = checker();
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-plugins-'));
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-plugins-work-')));
  const project = path.join(tmp, 'lexer');
  const web = path.join(tmp, 'web');
  const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : js(text)));
  write(path.join(project, 'src/parse.js'), 'module.exports = (s) => s.split(",")   \n');
  write(path.join(tmp, 'gitconfig'), `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n`);
  const env = { GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_ALLOW_PROTOCOL: 'file:https' };
  const commit = (repo, files) => {
    const dir = path.join(web, repo);
    for (const [f, t] of Object.entries(files)) write(path.join(dir, f), t);
    const git = (...a) => execFileSync('git', a, { cwd: dir, env: { ...process.env, ...env }, stdio: 'pipe' });
    if (!fs.existsSync(path.join(dir, '.git'))) git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
  };
  const md = (fields, body) => `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${body}\n`;
  const hook = (args) => ({ hooks: { PostToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: `node "\${CLAUDE_PLUGIN_ROOT}/scripts/format.js"${args}`, timeout: 30 }] }] } });
  commit('acme/format-tools', {
    '.claude-plugin/plugin.json': { name: 'format-tools', version: '1.3.0', description: 'Formats what the agent writes, and reviews it.', author: { name: 'Acme' } },
    'skills/review/SKILL.md': md({ name: 'review', description: 'Reviews a change against the style guide. Use it before a commit.' }, 'Read the diff and compare it with ${CLAUDE_PLUGIN_ROOT}/style.md.'),
    'commands/explain.md': md({ description: 'Explains a formatting rule', 'argument-hint': '<rule>' }, 'Explain the rule $ARGUMENTS.'),
    'agents/style-checker.md': md({ name: 'style-checker', description: 'Checks files against the style guide.', tools: 'Read, Grep' }, 'You check style.'),
    'hooks/hooks.json': hook(''),
    'scripts/format.js': "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const fs=require('fs');const f=JSON.parse(s).tool_input.file_path;fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace(/[ \\t]+$/gm,''))})\n",
    'style.md': 'No spaces at the end of a line.\n',
    '.mcp.json': { mcpServers: { rules: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/scripts/server.js'], env: { OC_PROJECT: '${SILO_REPO}', TOKEN: '${GITHUB_TOKEN:-}' } } } },
    'scripts/server.js': fs.readFileSync(path.join(root, 'test/support/test-mcp-server.js'), 'utf8'),
    'mods/style-count/mod.json': { protocol: 1, id: 'style-count', name: 'Style count', version: '1.0.0', description: 'Counts the lines a session formatted', permissions: ['session:read'], contributes: { views: [{ id: 'main', title: 'Style count', entry: 'index.html', seat: 'rail' }] } },
    'mods/style-count/index.html': '<p>0 lines formatted</p>',
  });
  commit('acme/market', {
    '.claude-plugin/marketplace.json': { name: 'Acme tools', plugins: [
      { name: 'format-tools', source: { source: 'github', repo: 'acme/format-tools' }, description: 'Formats what the agent writes, and reviews it.' },
      { name: 'release-notes', source: './release-notes', description: 'Writes release notes from the commits since the last tag.' },
      { name: 'db-guard', source: './db-guard', description: 'Asks before a migration drops a column.' },
      { name: 'deploy-kit', source: './deploy-kit', description: 'Ships a release to your servers.' },
      { name: 'charts', source: { source: 'npm', package: '@acme/charts' }, description: 'Draws charts from a CSV file.' },
    ] },
    'release-notes/skills/notes/SKILL.md': md({ name: 'notes', description: 'Writes release notes' }, 'x'),
    'deploy-kit/.claude-plugin/plugin.json': { name: 'deploy-kit', version: '2.0.0', description: 'Ships a release to your servers.', dependencies: ['db-guard'], userConfig: {
      address: { type: 'string', title: 'Server', description: 'Where releases go', required: true },
      token: { type: 'string', title: 'Access token', description: 'From your account page', sensitive: true, required: true },
      tone: { type: 'string', title: 'Announcements', description: 'How they are written', options: ['short', 'full'], default: 'short' },
      checks: { type: 'boolean', title: 'Run the checks first', description: '', default: true },
    } },
    'deploy-kit/skills/ship/SKILL.md': md({ name: 'ship', description: 'Ships the current commit' }, 'Ship to ${user_config.address}, announcement ${user_config.tone}, with ${user_config.token}.'),
    'deploy-kit/.mcp.json': { mcpServers: { deploy: { type: 'http', url: 'https://deploy.example.com/mcp', headers: { Authorization: 'Bearer ${user_config.token}' }, disabled: true } } },
    'db-guard/hooks/hooks.json': { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/guard.js"' }] }] } },
    'db-guard/guard.js': '',
    'db-guard/skills/guard/SKILL.md': md({ name: 'guard', description: 'x' }, 'x'),
  });

  const mock = await startMock();
  const { state } = mock;
  state.models = ['claude-opus-5-5'];
  state.anthropicModels = true;
  const providers = { claude: { type: 'anthropic', baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'sk-mock-plugins-0123456789', model: 'claude-opus-5-5' } };
  const app = await launch({ project, mock: true, mode: 'acceptEdits', size: { width: 1440, height: 1000 }, env: { ...env, SILO_REPO: root }, config: { provider: 'claude', providers, autoTitles: false }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const text = (sel) => ev(`document.querySelector(${js(sel)})?.innerText ?? ''`);
  const press = (label, inside = '.sp-page, .settings, body') => ev(`(() => { const b = [...document.querySelectorAll('button')].filter((b) => b.offsetParent && b.closest(${js(inside)})).find((b) => b.textContent.trim() === ${js(label)}); b?.click(); return !!b; })()`);
  const plugins = () => ev(`oc.rpc('plugins.list')`).catch(() => []);
  const chat = () => state.requests.filter((r) => r.payload?.stream);
  const folder = path.join(app.profile, 'home-config', 'plugins', 'format-tools');
  const card = '.sp-plug-review';
  const look = async (link) => {
    if (!(await app.exists('#plugin-link'))) await ev(`document.querySelector('#plugins-new').click(); [...document.querySelectorAll('#sp-sec-plugins [role="menuitem"]')].find((b) => /^Import/.test(b.textContent)).click()`);
    await app.fill('#plugin-link', link);
    await press('Look inside');
  };
  try {
    await app.waitFor(`document.querySelector('#model-btn').innerText.includes('claude-opus-5-5')`, 15_000, 'the pill');
    if ((await ev(`document.querySelector('#pane-toggle').getAttribute('aria-pressed')`)) === 'true') await app.click('#pane-toggle');

    // ---------- Look inside, then install ----------
    await app.openSettings('plugins');
    check('with none installed the page says what a plugin is', /No plugins yet/.test(await text('.settings, body')));
    await look('acme/tools-that-are-not-there');
    await app.waitFor(`/Couldn't fetch/.test(document.querySelector('#plugin-form .sp-ff-problem:not([hidden])')?.innerText ?? '')`, 15_000, 'the error');
    check('a link that leads nowhere is said under the field', true);
    await look('https://github.com/acme/format-tools');
    await app.waitFor(`document.querySelector('${card}')`, 15_000, 'the review');
    const said = await text(card);
    check('the card shows the hook and the server with exactly what they run', said.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/format.js"') && said.includes('node ${CLAUDE_PLUGIN_ROOT}/scripts/server.js') && /Reads GITHUB_TOKEN, SILO_REPO|Reads SILO_REPO, GITHUB_TOKEN/.test(said), said);
    check('… its skill, command, agent and mod by name, where it is from, and the warning', /\/format-tools:review/.test(said) && /\/format-tools:explain/.test(said) && /format-tools:style-checker/.test(said) && /Style count/.test(said) && /github\.com\/acme\/format-tools · 1\.3\.0/.test(said) && /outside the sandbox/.test(said), said);
    check('nothing is installed yet', !fs.existsSync(folder) && !(await plugins()).length);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-review'));
    check('Install', await press('Install', card));
    await app.waitFor(`document.querySelector('#sp-row-plugin-format-tools')`, 15_000, 'the row');
    check('it is listed, and its files are there', /1 hook, 1 MCP server, 1 skill, 1 command, 1 agent, 1 mod/.test(await text('#sp-row-plugin-format-tools')) && fs.existsSync(folder) && !(await ev(`!!document.querySelector('${card}')`)), await text('#sp-row-plugin-format-tools'));
    await ev(`document.querySelector('#sp-row-plugin-format-tools .sp-row-text').click()`);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-installed'));

    // ---------- Its parts on the other pages ----------
    const go = async (id) => {
      await ev(`document.querySelector('#settings-close').click()`);
      await app.openSettings(id);
    };
    await go('mcp');
    await app.waitFor(`/rules/.test(document.querySelector('.settings, body').innerText) && /8 tools|Connected/i.test(document.querySelector('.settings, body').innerText)`, 15_000, 'its server');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-mcp'));
    await go('skills');
    await app.waitFor(`/format-tools:explain/.test(document.querySelector('.settings, body').innerText)`, 5000, 'its skills');
    check('Skills lists its skill and its command', /format-tools:review/.test(await text('.settings, body')));
    await go('agents');
    await app.waitFor(`/format-tools:style-checker/.test(document.querySelector('.settings, body').innerText)`, 5000, 'its agent');
    await go('mods');
    await app.waitFor(`/Style count/.test(document.querySelector('.settings, body').innerText)`, 5000, 'its mod');
    check('its mod is there and off', (await ev(`oc.rpc('mods.list')`).then((l) => l.find((m) => m.plugin === 'format-tools')?.state)) !== 'on');
    await go('hooks');
    await app.waitFor(`/format\\.js/.test(document.querySelector('.settings, body').innerText)`, 5000, 'its hook');
    await ev(`document.querySelector('#settings-close').click()`);

    // ---------- In a session ----------
    await app.fill('#input', '/form');
    await app.waitFor(`/format-tools:review/.test(document.body.innerText)`, 5000, 'the menu');
    check('the / menu offers its skill and its command', /\/format-tools:review/.test(await text('body')) && /\/format-tools:explain/.test(await text('body')));
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-menu'));
    await app.fill('#input', '');

    state.replies.push({ toolCalls: [{ id: 'c1', name: 'write_file', args: js({ path: 'src/join.js', content: 'module.exports = (a) => a.join(",")   \n' }) }] });
    state.replies.push({ toolCalls: [{ id: 'c2', name: 'mcp__plugin_format-tools_rules__echo', args: js({ text: 'trailing spaces' }) }] });
    state.replies.push({ content: 'Wrote `src/join.js` and checked it against the rules.' });
    await app.send('Add a join to go with the parser');
    await app.waitFor(`document.querySelector('.approval.prompt-card:not(.done)') || /checked it against the rules/.test(document.querySelector('#messages').innerText)`, 15_000, 'the call');
    if (await ev(`!!document.querySelector('.approval.prompt-card:not(.done)')`)) {
      const asked = await text('.approval.prompt-card:not(.done)');
      check("the card for its server's tool names the plugin and the server", /format-tools: rules/.test(asked), asked);
      await ev(`document.querySelector('.approval.prompt-card:not(.done) .allow').click()`);
    }
    await app.waitFor(`/checked it against the rules/.test(document.querySelector('#messages').innerText)`, 15_000, 'the answer');
    check('its hook ran: the file has no spaces at the end of its line', fs.readFileSync(path.join(project, 'src/join.js'), 'utf8') === 'module.exports = (a) => a.join(",")\n');
    check("its server's tool answered", js(chat().at(-1).payload.messages).includes('echo: trailing spaces'));
    const sys = js(chat()[0].payload.system) + js(chat()[0].payload.messages) + js(chat()[0].payload.tools);
    check('the model is told of its skill and its agent', /format-tools:review/.test(sys) && /format-tools:style-checker/.test(sys));
    state.replies.push({ content: 'Reviewed.' });
    await app.send('/format-tools:review');
    await app.waitFor(`/Reviewed\\./.test(document.querySelector('#messages').innerText)`, 15_000, 'the skill');
    check('its skill runs, and names the folder of the plugin', js(chat().at(-1).payload.messages).includes(`${folder}/style.md`));

    // ---------- A newer version ----------
    commit('acme/format-tools', { '.claude-plugin/plugin.json': { name: 'format-tools', version: '1.4.0', description: 'Formats what the agent writes, and reviews it.', author: { name: 'Acme' } }, 'hooks/hooks.json': hook(' --all'), 'skills/fix/SKILL.md': md({ name: 'fix', description: 'Fixes what the review found.' }, 'x') });
    write(path.join(folder, 'style.md'), 'No spaces at the end of a line, and tabs.\n');
    write(path.join(folder, 'notes/ours.md'), 'Ours.\n');
    await app.openSettings('plugins');
    await app.waitFor(`document.querySelector('#sp-row-plugin-format-tools')`, 5000, 'the row');
    await app.click('[aria-label="Look for a newer format-tools"]');
    await app.waitFor(`document.querySelector('${card}')`, 15_000, 'the newer one');
    check('it asks about the files you changed, with your change, and keeps yours unless you say otherwise', /You changed these files\s*notes\/ours\.md\s*The new version leaves it as it was\.\s*Keep mine\s*Take theirs[^]*style\.md/.test(await text(card)) && (await ev(`[...document.querySelectorAll('${card} .sp-plug-mine input:checked')].map((i) => i.value).join()`)) === 'keep,keep', await text(card));
    check('… and shows the text of what the update changes', /The 3 files that changed\s*\.claude-plugin\/plugin\.json/.test(await text(card)) && (await ev(`!!document.querySelector('${card} .sp-plug-file .line.add')`)), await text(card));
    // Theirs for one of them
    await ev(`[...document.querySelectorAll('${card} .sp-plug-mine')].find((x) => /style\\.md/.test(x.innerText)).querySelector('input[value=take]').click()`);
    const newer = await ev(`[...document.querySelectorAll('${card} li')].filter((l) => l.querySelector('.sp-chip, .chip')).map((l) => l.querySelector('.sp-plug-name').firstChild.textContent)`);
    check('it marks the hook that changed and the skill that is new, and nothing else', js(newer) === js(['PostToolUse · Write|Edit', '/format-tools:fix']), newer);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-update'));
    await press('Update', card);
    await app.waitFor(`/1\\.4\\.0/.test(document.querySelector('#sp-row-plugin-format-tools')?.innerText ?? '')`, 15_000, 'the update');
    check('updated', /2 skills/.test(await text('#sp-row-plugin-format-tools')));
    const kept = fs.readdirSync(path.dirname(folder)).filter((n) => n.startsWith('format-tools.edits-'));
    check('the file you kept stands over the plugin\'s, and its row says so', fs.readFileSync(path.join(folder, 'notes/ours.md'), 'utf8') === 'Ours.\n' && /Yours in place of its own: notes\/ours\.md/.test(await text('#sp-row-plugin-format-tools')), await text('#sp-row-plugin-format-tools'));
    check('the one you gave up is beside it', kept.length === 1 && /and tabs/.test(fs.readFileSync(path.join(path.dirname(folder), kept[0], 'style.md'), 'utf8')) && (await text('#sp-row-plugin-format-tools .sp-plug-kept + .sp-plug-kept')).includes(kept[0]), await text('#sp-row-plugin-format-tools'));
    await ev(`document.querySelector('#sp-row-plugin-format-tools').scrollIntoView({ block: 'start' })`);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-kept'));
    await app.click('[aria-label="Look for a newer format-tools"]');
    await app.waitFor(`/Newest version/.test(document.querySelector('#sp-row-plugin-format-tools')?.innerText ?? '')`, 15_000, 'the chip');
    check('and there is none newer now', true);

    // ---------- A marketplace ----------
    await look('acme/market');
    await app.waitFor(`document.querySelector('.sp-plug-catalog')`, 15_000, 'the list');
    const shelf = await text('.sp-plug-catalog');
    check('a marketplace is a list: one is installed, one cannot be', /format-tools\s*Installed/i.test(shelf) && /release-notes/.test(shelf) && /only Git repositories/.test(shelf), shelf);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-market'));
    await ev(`document.querySelector('#sp-row-plugin-pick-release-notes button').click()`);
    await app.waitFor(`/release-notes:notes/.test(document.querySelector('${card}')?.innerText ?? '')`, 15_000, 'one of it');
    check('one with no hook or server has no warning', !/outside the sandbox/.test(await text(card)));
    await press('Back', card);
    check('Back: the list again', await ev(`!!document.querySelector('.sp-plug-catalog')`));

    // ---------- One with settings, that needs another ----------
    await ev(`document.querySelector('#sp-row-plugin-pick-deploy-kit button').click()`);
    await app.waitFor(`/deploy-kit:ship/.test(document.querySelector('${card}')?.innerText ?? '')`, 15_000, 'the one with settings');
    const asked = await text(card);
    check('the card has the plugin it needs, with what that runs, and says where the token goes', /db-guard, which it needs/.test(asked) && asked.includes('node "${CLAUDE_PLUGIN_ROOT}/guard.js"') && /its setting "Access token" → deploy\.example\.com/.test(asked), asked);
    await press('Install', card);
    await app.waitFor(`/must be filled in first/.test(document.querySelector('${card}').innerText)`, 5000, 'what is missing');
    check('without its settings it is not installed', !(await plugins()).some((p) => p.name === 'deploy-kit' || p.name === 'db-guard'));
    const field = (key) => `#sp-row-plugin-set-deploy-kit-${key} input`;
    await app.fill(field('address'), 'ship.example.com');
    await app.fill(field('token'), 'tok-1a2b3c4d5e');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-settings'));
    await press('Install', card);
    await app.waitFor(`document.querySelector('#sp-row-plugin-deploy-kit')`, 15_000, 'its row');
    check('both are installed', js((await plugins()).map((p) => p.name)) === js(['db-guard', 'deploy-kit', 'format-tools']));
    await ev(`document.querySelector('#sp-row-plugin-deploy-kit .sp-row-text').click()`);
    check('its row has the settings; the token is not in the page', (await ev(`document.querySelector('${field('address')}').value`)) === 'ship.example.com' && (await ev(`document.querySelector('${field('token')}').placeholder`)) === 'Saved' && !js(await plugins()).includes('tok-1a2b') && !(await ev(`[...document.querySelectorAll('input')].some((i) => i.value.includes('tok-1a2b'))`)));
    await app.fill(field('address'), 'ship2.example.com');
    await app.key('Enter');
    await app.waitFor(`oc.rpc('plugins.list').then((l) => l.find((p) => p.name === 'deploy-kit').settings[0].value === 'ship2.example.com')`, 5000, 'the change');
    check('a change is saved, and the row stays open', await ev(`!document.querySelector('#sp-row-plugin-deploy-kit .sp-plug-detail').hidden && document.querySelector('${field('address')}').value === 'ship2.example.com'`));
    await ev(`document.querySelector('#sp-row-plugin-deploy-kit').scrollIntoView({ block: 'start' })`);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'plugins-settings-row'));
    await ev(`document.querySelector('#sp-row-plugin-db-guard input[type=checkbox]').click()`);
    await app.waitFor(`/It needs db-guard, which is off/.test(document.querySelector('#sp-row-plugin-deploy-kit').innerText)`, 5000, 'what it lacks');
    check('turning off the one it needs is said on its row', true);
    for (const name of ['db-guard', 'deploy-kit']) await ev(`oc.rpc('plugins.remove', '${name}')`);
    await app.waitFor(`!document.querySelector('#sp-row-plugin-deploy-kit')`, 10_000, 'both to go');

    // ---------- The record of them cannot be read ----------
    const record = path.join(path.dirname(folder), '.installed.json');
    const right = fs.readFileSync(record, 'utf8');
    fs.writeFileSync(record, right.replace('"version": 1,', '"version": 1'));
    await app.waitFor(`/cannot be read, so none of your plugins is used/.test(document.querySelector('#sp-sec-plugins').innerText)`, 10_000, 'the note');
    check('a broken record: the page says so once, and lists none', (await ev(`document.querySelector('#sp-sec-plugins').innerText.split('cannot be read').length - 1`)) === 1 && !(await ev(`!!document.querySelector('#sp-row-plugin-format-tools')`)) && !(await ev(`/No plugins yet/.test(document.querySelector('#sp-sec-plugins').innerText)`)));
    await app.screenshotThemes(path.join(shots, 'plugins-broken-record'));
    fs.writeFileSync(record, right);
    await app.waitFor(`!!document.querySelector('#sp-row-plugin-format-tools') && !/cannot be read/.test(document.querySelector('#sp-sec-plugins').innerText)`, 10_000, 'the plugins again');
    check('… put right, they are back', true);

    // ---------- Off, and removed ----------
    await ev(`document.querySelector('#sp-row-plugin-format-tools input[type=checkbox]').click()`);
    await app.waitFor(`oc.rpc('plugins.list').then((l) => l[0].enabled === false)`, 5000, 'the switch');
    const off = await ev(`(async () => ({ skills: (await oc.skills.list()).filter((s) => s.source === 'plugin').length, servers: (await oc.mcp.list()).length }))()`).catch((err) => String(err));
    check('off: none of it is used', js(off) === js({ skills: 0, servers: 0 }), off);
    if (await ev(`document.querySelector('#sp-row-plugin-format-tools .sp-plug-detail').hidden`)) await ev(`document.querySelector('#sp-row-plugin-format-tools .sp-row-text').click()`);
    await press('Remove', '#sp-row-plugin-format-tools');
    await app.waitFor(`document.querySelector('#confirm-ok')?.offsetParent`, 5000, 'the question');
    await app.click('#confirm-ok');
    await app.waitFor(`!document.querySelector('#sp-row-plugin-format-tools')`, 10_000, 'the row to go');
    check('removed: its folder is in the Trash', !fs.existsSync(folder) && fs.readdirSync(`${app.profile}-trash`).some((n) => n.startsWith('format-tools')));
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
