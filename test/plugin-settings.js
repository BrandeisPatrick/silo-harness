// The settings a plugin asks for (`userConfig`) and the plugins it needs (`dependencies`), docs/plugins.md: what a
// manifest may declare, which values fit, where they go (servers, hooks, skills, agents) and where a secret never does,
// what an update keeps; and needs: brought from the same marketplace after a look at each, or said to be missing.
// Run: npm run build && node test/plugin-settings.js
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-plugin-settings-')));
const config = path.join(tmp, 'config');
const web = path.join(tmp, 'web');
process.env.SILO_HARNESS_CONFIG_DIR = config;
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
process.env.GIT_ALLOW_PROTOCOL = 'file:https';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n`);
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { Plugins } = dist('plugins/service.js');
const { pluginServers, readRecords } = dist('workspace/plugins.js');
const { readOptions, checkOption, scrub } = dist('platform/index.js');
const { loadSkills, expandSlashCommand, findSkill } = dist('workspace/skills.js');
const { loadAgents, findAgent } = dist('workspace/agents.js');
const { SettingsHooks } = dist('config/hooks-source.js');
const { HookEngine } = dist('hooks/engine.js');
const { McpManager } = dist('mcp/manager.js');
const { testConfig } = require('./support/config.js');
const { check, done, same } = require('./support/check.js');

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)), file);
const commit = (repo, files) => {
  const dir = path.join(web, repo);
  for (const [f, t] of Object.entries(files)) write(path.join(dir, f), t);
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  if (!fs.existsSync(path.join(dir, '.git'))) git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'x');
};
const fails = (p) => p.then(() => '', (err) => err.message);
const md = (fields, body) => `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${body}\n`;
const SECRET = 'tok-9f8e7d6c5b4a';

(async () => {
  // ---------- 1. What a manifest may declare, and which values fit ----------
  {
    const said = [];
    const o = readOptions({ url: { type: 'string', title: 'Address', description: 'Where', required: true }, tone: { type: 'string', options: ['warm', 'formal'], default: 'warm' }, 'a-b': { type: 'string' }, n: { type: 'number', min: 1, max: 5, default: 9 }, URL: { type: 'string' }, what: { type: 'date' }, on: { type: 'boolean', default: true } }, (t) => said.push(t));
    check('1: the ones that can be used', same(o.map((x) => x.key), ['url', 'tone', 'n', 'on']) && o[1].default === 'warm' && o[2].default === undefined && o[3].default === true, o);
    check('1: … and what is wrong with the others', said.length === 4 && /"a-b"/.test(said[0]) && /default of n does not fit.*at most 5/.test(said[1]) && /URL is there twice/.test(said[2]) && /what needs a "type"/.test(said[3]), said);
    const fit = (type, raw, extra = {}) => checkOption({ key: 'k', title: 'K', description: '', required: false, type, ...extra }, raw);
    check('1: a number, a yes or no, a path, a list, one of a few', fit('number', ' 3 ').value === 3 && /number/.test(fit('number', 'x').problem) && fit('boolean', 'TRUE').value === true && /true or false/.test(fit('boolean', 'maybe').problem) && fit('directory', '~/x').value === `${os.homedir()}/x` && /whole path/.test(fit('file', 'x').problem) && same(fit('string', 'a\n\n b ', { multiple: true }).value, ['a', 'b']) && /one of warm, formal/.test(fit('string', 'cold', { choices: ['warm', 'formal'] }).problem));
    check('1: an empty one is none', ['', null, undefined, '   '].every((v) => 'value' in fit('string', v) && fit('string', v).value === undefined));
  }

  // ---------- 2. Asked for, and used ----------
  const userConfig = {
    endpoint: { type: 'string', title: 'API address', description: 'Your team\'s server', required: true },
    api_token: { type: 'string', title: 'API token', description: 'From your account page', sensitive: true, required: true },
    tone: { type: 'string', title: 'Tone', description: 'How it writes', options: ['neutral', 'warm'], default: 'neutral' },
    lines: { type: 'number', title: 'Lines', description: 'At most', min: 1, default: 40 },
  };
  const hookScript = "const fs=require('fs');fs.writeFileSync(process.env.CLAUDE_PLUGIN_DATA+'/hook.json',JSON.stringify({args:process.argv.slice(2),token:process.env.CLAUDE_PLUGIN_OPTION_API_TOKEN,lines:process.env.CLAUDE_PLUGIN_OPTION_LINES}))";
  const deploy = {
    '.claude-plugin/plugin.json': { name: 'deploy', version: '1.0.0', description: 'Deploys.', userConfig },
    'skills/ship/SKILL.md': md({ name: 'ship', description: 'Ships' }, 'Ship to ${user_config.endpoint} in a ${user_config.tone} tone with ${user_config.api_token} and ${user_config.other}.'),
    'agents/shipper.md': md({ name: 'shipper', description: 'Ships' }, 'Work from ${CLAUDE_PLUGIN_ROOT}, at most ${user_config.lines} lines, token ${user_config.api_token}.'),
    'hook.js': hookScript,
    'hooks/hooks.json': { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hook.js', '${user_config.endpoint}'] }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo ${user_config.api_token}' }] }] } },
    '.mcp.json': { mcpServers: { api: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js'], env: { TOKEN: '${user_config.api_token}', AT: '${user_config.endpoint}/v1', OC_PROJECT: '${SDK_AT}' } }, web: { type: 'http', url: 'https://api.example.com/mcp', headers: { 'X-Token': '${user_config.api_token}' }, disabled: true }, lost: { command: 'node', args: ['${user_config.nope}'] } } },
    'server.js': fs.readFileSync(path.join(projectDir, 'test/support/test-mcp-server.js'), 'utf8'),
  };
  commit('acme/deploy', deploy);
  process.env.SDK_AT = projectDir;
  const svc = new Plugins({ trash: async (d) => fs.rmSync(d, { recursive: true, force: true }) });
  let r = (await svc.fetch('acme/deploy')).review;
  check('2: the review has its settings, and nothing of them is left out as not used', same(r.settings.map((s) => s.key), ['endpoint', 'api_token', 'tone', 'lines']) && r.settings[1].secret && r.settings[1].set === false && r.settings[2].value === 'neutral' && !r.notes.length, [r.settings, r.notes]);
  const part = (name) => r.parts.find((p) => p.name === name);
  check('2: … and where they are read and sent', same(part('api').reads, ['its setting "API token"', 'its setting "API address"', 'SDK_AT']) && same(part('web').reads, ['its setting "API token" → api.example.com']), [part('api'), part('web')]);
  check('2: a setting in a shell line, and one not declared, are said', r.problems.some((p) => /^Stop: a setting in a shell line/.test(p)) && r.problems.some((p) => /lost: it names the setting "nope"/.test(p)), r.problems);
  check('2: what must be filled in, must', /"API address" and "API token" must be filled in first/.test(await fails(svc.install(r.token))) && /"API token" must be/.test(await fails(svc.install(r.token, { endpoint: 'https://x.dev' }))) && !Object.keys(readRecords()).length);
  check('2: a value that does not fit, or for a setting there is none of, is refused', /Lines" must be at least 1/.test(await fails(svc.install(r.token, { endpoint: 'x', api_token: 'y', lines: 0 }))) && /no setting "tokn": it has endpoint, api_token/.test(await fails(svc.install(r.token, { tokn: 'x' }))));
  let info = await svc.install(r.token, { endpoint: 'https://x.dev', api_token: SECRET });
  check('2: installed with them; the secret is kept for the user alone and given to no window', readRecords().deploy.options.api_token === SECRET && (fs.statSync(path.join(config, 'plugins', '.installed.json')).mode & 0o077) === 0 && info.settings[1].set === true && !JSON.stringify(info).includes(SECRET) && !info.problems.some((p) => /needs its setting/.test(p)), info.settings);
  check('2: … nor in an error\'s text', scrub(`401 for ${SECRET}`) === '401 for …');

  const project = path.join(tmp, 'project');
  fs.mkdirSync(project, { recursive: true });
  const ship = () => JSON.stringify(expandSlashCommand('/deploy:ship', loadSkills(project, projectDir)));
  check('2: a skill reads them; a secret is named, not given', ship().includes('Ship to https://x.dev in a neutral tone with [the plugin\'s secret \\"API token\\"] and ${user_config.other}.'), ship());
  const shipper = () => findAgent(loadAgents(project), 'deploy:shipper').body;
  check('2: an agent too, and the plugin\'s folder', shipper() === `Work from ${path.join(config, 'plugins', 'deploy')}, at most 40 lines, token [the plugin's secret "API token"].`, shipper());
  check('2: the list of skills carries no secret', !JSON.stringify(findSkill(loadSkills(project, projectDir), 'deploy:ship').body).includes(SECRET));

  const hooks = new SettingsHooks({ config: () => testConfig({ workingDirectory: project }), userFile: () => path.join(config, 'settings.json') });
  const engine = new HookEngine({ settings: (cwd) => hooks.forCwd(cwd) });
  const at = (o = {}) => ({ sessionId: 'S', cwd: project, transcriptPath: '/t', permissionMode: 'ask', fields: {}, ...o });
  const bash = () => engine.fire('PreToolUse', at({ fields: { tool_name: 'Bash', tool_input: { command: 'ls' }, silo_tool_name: 'bash', silo_tool_input: {} }, match: ['Bash'], tool: { names: ['Bash'], input: { command: 'ls' } } }));
  const left = () => JSON.parse(fs.readFileSync(path.join(config, 'plugins', '.data', 'deploy', 'hook.json'), 'utf8'));
  await bash();
  check('2: a hook has them in its arguments and its environment', same(left(), { args: ['https://x.dev'], token: SECRET, lines: '40' }), left());
  const stop = await engine.fire('Stop', at());
  check('2: one with a setting in a shell line does not run, and says what to do', stop.notices.some((n) => /shell line.*CLAUDE_PLUGIN_OPTION_API_TOKEN/.test(JSON.stringify(n))), stop.notices);

  let cfg = testConfig({ workingDirectory: project, mcpServers: {}, mcpTrusted: {} });
  const mcp = new McpManager({ getConfig: () => cfg, saveConfig: (p) => (cfg = { ...cfg, ...p }), cwd: () => project, plugins: pluginServers });
  await mcp.reload();
  const env = async (name) => (await mcp.call('mcp__plugin_deploy_api__env', { name })).content;
  check('2: a server is given what its entry names, and no more', (await env('TOKEN')).includes(SECRET) && (await env('AT')).includes('https://x.dev/v1') && !(await env('CLAUDE_PLUGIN_OPTION_API_TOKEN')).includes(SECRET), [await env('TOKEN'), await env('AT')]);
  check('2: … and its row says nothing of the secret', !JSON.stringify(mcp.list()).includes(SECRET) && same(mcp.list().find((s) => s.plugin.server === 'api').vars.map((v) => v.name), ['SDK_AT']), mcp.list().map((s) => s.vars));

  // ---------- 3. Changed, and kept ----------
  await svc.setOptions('deploy', { endpoint: 'https://y.dev', lines: '7' });
  await mcp.reload();
  await bash();
  check('3: a change is used at once: skill, agent, hook, server', ship().includes('https://y.dev') && shipper().includes('most 7 lines') && left().args[0] === 'https://y.dev' && left().lines === '7' && (await env('AT')).includes('https://y.dev/v1'));
  check('3: … the others stay', readRecords().deploy.options.api_token === SECRET);
  await svc.setOptions('deploy', { api_token: null, lines: '' });
  info = svc.list()[0];
  await mcp.reload();
  const api = mcp.list().find((s) => s.plugin.server === 'api');
  check('3: cleared: the default again; one it cannot do without is said, on the plugin and its server', info.settings[3].value === 40 && info.settings[1].set === false && info.problems.includes('It needs its setting "API token".') && api.status === 'error' && /needs the plugin's setting "API token"/.test(api.error), [info.problems, api]);
  await svc.setOptions('deploy', { api_token: SECRET, tone: 'warm' });
  const next = structuredClone(userConfig);
  delete next.endpoint;
  next.tone.options = ['neutral', 'formal'];
  commit('acme/deploy', { '.claude-plugin/plugin.json': { name: 'deploy', version: '1.1.0', userConfig: { ...next, region: { type: 'string', title: 'Region', description: '', default: 'eu' } } } });
  r = await svc.check('deploy');
  check('3: a newer version shows what is set', r.settings.find((s) => s.key === 'api_token').set === true && r.settings.find((s) => s.key === 'region').value === 'eu');
  // (its hook no longer gets the address, so it is started with something else than before: the secret needs a yes)
  check('3: … and asks before a hook that is another now has the secret', /would go to the hook node .*\$\{user_config\.endpoint\}, which it does not now/.test(await fails(svc.install(r.token))));
  await svc.install(r.token, {}, { agree: { deploy: ['userConfig.api_token'] } });
  check('3: … and keeps what still fits', same(readRecords().deploy.options, { api_token: SECRET, tone: undefined, region: undefined }) && svc.list()[0].settings.find((s) => s.key === 'tone').value === 'neutral', readRecords().deploy.options);
  write(path.join(tmp, 'deploy/.claude-plugin/plugin.json'), { name: 'deploy', userConfig });
  r = (await svc.fetch(path.join(tmp, 'deploy'))).review;
  check('3: another plugin of that name does not get them', r.settings.find((s) => s.key === 'api_token').set === false && /must be filled in/.test(await fails(svc.install(r.token, { endpoint: 'x' }))));
  svc.cancel(r.token);
  await svc.remove('deploy');
  check('3: removed: they are gone', !fs.readFileSync(path.join(config, 'plugins', '.installed.json'), 'utf8').includes(SECRET));

  // ---------- 4. Plugins that need others ----------
  const plugin = (name, more = {}) => ({ name, version: '1.0.0', ...more });
  commit('acme/market', {
    '.claude-plugin/marketplace.json': { name: 'acme-tools', plugins: ['kit', 'logger', 'vault', 'store', 'old'].map((name) => ({ name, source: `./${name}` })) },
    'kit/.claude-plugin/plugin.json': plugin('kit', { dependencies: ['logger', { name: 'vault', version: '^2.0' }, { name: 'old', version: '~3.1.0' }, 'far@other-tools', { version: '1' }] }),
    'logger/.claude-plugin/plugin.json': plugin('logger', { dependencies: ['store'] }),
    'logger/hooks/hooks.json': { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo logged' }] }] } },
    'vault/.claude-plugin/plugin.json': plugin('vault', { version: '2.3.0', dependencies: ['kit'], userConfig: { key: { type: 'string', title: 'Vault key', description: '', required: true, sensitive: true } } }),
    'store/.claude-plugin/plugin.json': plugin('store'),
    'store/skills/keep/SKILL.md': md({ name: 'keep', description: 'Keeps' }, 'x'),
    'old/.claude-plugin/plugin.json': plugin('old', { version: '2.9.0' }),
  });
  let { catalog } = await svc.fetch('acme/market');
  r = await svc.pick(catalog.token, 'kit');
  check('4: what it needs of its marketplace comes with it, what those need first, and each is laid out', same(r.brings.map((b) => b.name), ['store', 'logger', 'vault']) && r.brings[1].parts.some((p) => p.kind === 'hook' && p.detail === 'echo logged'), r.brings.map((b) => [b.name, b.parts]));
  check('4: … what cannot be had is said: another version, another marketplace, no name', r.problems.some((p) => p === 'It needs the plugin old ~3.1.0, which is not installed.') && r.problems.some((p) => /far, which is not installed: it is in the marketplace "other-tools"/.test(p)) && r.problems.some((p) => /names no plugin/.test(p)) && !r.problems.some((p) => /logger|vault/.test(p)), r.problems);
  await svc.install(r.token);
  const named = (n) => svc.list().find((p) => p.name === n);
  check('4: all are installed, each its own', same(svc.list().map((p) => p.name), ['kit', 'logger', 'store', 'vault']) && svc.list().every((p) => p.enabled) && readRecords().store.pick === 'store');
  check('4: one that came along and needs a setting says so', named('vault').problems.includes('It needs its setting "Vault key".'));
  await svc.setEnabled('logger', false);
  check('4: one it needs is off, or gone: said', named('kit').problems.some((p) => p === 'It needs logger, which is off.'));
  await svc.remove('store');
  check('4: … a plugin that is off says nothing', !named('logger').problems.length);
  await svc.setEnabled('logger', true);
  check('4: … on again it does', named('logger').problems.some((p) => /store, which is not installed/.test(p)));
  svc.close();
  r = await svc.check('logger');
  check('4: a look for a newer version offers what is missing', !r.same && same(r.brings.map((b) => b.name), ['store']));
  await svc.install(r.token);
  check('4: … and it is back', !named('logger').problems.length);
  r = await svc.check('logger');
  check('4: nothing more to bring', r.same === true && !r.brings.length);
  svc.close();
  write(path.join(tmp, 'alone/plugin.json'), plugin('alone', { dependencies: ['logger', 'nowhere'] }));
  r = (await svc.fetch(path.join(tmp, 'alone'))).review;
  check('4: outside a marketplace: what is installed will do, the rest is for the user', !r.brings.length && r.problems.length === 1 && /nowhere, which is not installed\./.test(r.problems[0]), r.problems);
  svc.close();

  // ---------- 5. The command ----------
  commit('acme/deploy', deploy);
  const noElectron = write(path.join(tmp, 'no-electron.js'), "const M=require('node:module');const l=M._load;M._load=(r,...a)=>{if(r==='electron')throw new Error('electron was loaded');return l(r,...a)}");
  const silo = (args, env = {}) => {
    const s = spawnSync(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'plugin', ...args], { encoding: 'utf8', env: { ...process.env, ...env, SILO_HARNESS_USER_DATA: path.join(tmp, 'data'), NODE_OPTIONS: `--require ${noElectron}` } });
    return { code: s.status, out: s.stdout, err: s.stderr };
  };
  let s = silo(['install', 'acme/deploy', '--yes']);
  check('5: without what it needs nothing is installed', s.code === 1 && /endpoint +\(needed\) +API address/.test(s.out) && /must be filled in first/.test(s.err) && !readRecords().deploy, s);
  s = silo(['install', 'acme/deploy', '--yes', '--set', 'endpoint=https://z.dev', '--set', `api_token=${SECRET}`]);
  check('5: a secret is not taken from the command line', s.code === 2 && /--set-env api_token=<VAR>/.test(s.err) && !readRecords().deploy, s);
  s = silo(['install', 'acme/deploy', '--yes', '--set', 'endpoint=https://z.dev', '--set-env', 'api_token=MY_TOKEN'], { MY_TOKEN: SECRET });
  check('5: … but from a variable', s.code === 0 && readRecords().deploy.options.api_token === SECRET && !(s.out + s.err).includes(SECRET), s);
  s = silo(['set', 'deploy', 'tone=warm']);
  check('5: set changes one and shows them all', s.code === 0 && /^tone +warm +Tone: neutral, warm$/m.test(s.out) && /^api_token +\(saved\) +API token \(a secret\)$/m.test(s.out) && readRecords().deploy.options.tone === 'warm', s);
  check('5: … says what does not fit, and wrong use', /one of neutral, warm/.test(silo(['set', 'deploy', 'tone=loud']).err) && silo(['set', 'deploy', 'tone']).code === 2 && silo(['set']).code === 2 && silo(['set', 'none']).code === 1 && /asks for no settings/.test(silo(['set', 'kit']).out));
  await svc.remove('kit');
  await svc.remove('logger');
  s = silo(['install', 'acme/market', '--pick', 'kit', '--yes']);
  check('5: the plugins it brings are shown in full first', s.code === 0 && s.out.indexOf('echo logged') < s.out.indexOf('--- needed by kit:') && same(svc.list().map((p) => p.name), ['deploy', 'kit', 'logger', 'store', 'vault']), s);

  await mcp.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
