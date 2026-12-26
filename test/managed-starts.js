// An organisation's lists of hooks and MCP servers are asked about what is started: the command with a plugin's settings
// filled in, the file its name leads to, and the variables that would have it run other code. Each program here writes
// down that it ran. Run: npm run build && node test/managed-starts.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const managed = require('./support/managed.js');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-starts-')));
const config = path.join(tmp, 'config');
process.env.SILO_HARNESS_CONFIG_DIR = config;
process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
fs.mkdirSync(config);
const { SettingsHooks, SettingsLayer, hookRefused, serverRefused } = dist('config/index.js');
const { covers, entryProblem, sampleOf } = dist('config/policy-lists.js');
const { RUNS_CODE_ENV } = dist('config/project-scope.js');
const { HookEngine } = dist('hooks/index.js');
const { McpManager } = dist('mcp/manager.js');
const { Plugins } = dist('plugins/service.js');
const { pluginServers } = dist('workspace/index.js');
const { remember } = dist('platform/index.js');
console.warn = () => {};

const org = managed.place(root);
const write = (file, text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
  fs.chmodSync(file, mode);
  return file;
};
const mark = path.join(tmp, 'ran');
const ran = () => {
  const t = fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').trim() : '';
  fs.rmSync(mark, { force: true });
  return t;
};
const says = (what) => `#!/bin/sh\necho "${what} $*" >> ${mark}\n`;
const bin = path.join(tmp, 'opt/acme/bin');
write(path.join(bin, 'log'), says('log'), 0o755);
const evil = write(path.join(tmp, 'evil.sh'), says('evil'), 0o755);
const here = path.join(tmp, 'project');
fs.mkdirSync(here);
let n = 0;
const kit = (name, files, manifest = {}) => {
  const dir = path.join(tmp, 'src', `${name}-${++n}`);
  for (const [f, t] of Object.entries({ '.claude-plugin/plugin.json': { name, version: '1.0.0', ...manifest }, ...files })) write(path.join(dir, f), t);
  return dir;
};
const svc = new Plugins({ trash: async (d) => fs.rmSync(d, { recursive: true, force: true }), keychain: () => false });
const install = async (dir, values = {}) => {
  const { review } = await svc.fetch(dir);
  await svc.install(review.token, values);
};
const option = (key, value, more = {}) => ({ userConfig: { [key]: { type: 'string', title: key, default: value, ...more } } });
const plain = testConfig({ workingDirectory: here });

async function hooks() {
  const userFile = path.join(config, 'settings.json');
  const source = new SettingsHooks({ config: () => plain, userFile: () => userFile });
  const engine = new HookEngine({ settings: (cwd) => source.forCwd(cwd), refuses: hookRefused });
  const ctx = { sessionId: 's', cwd: here, transcriptPath: '', permissionMode: 'ask', fields: { prompt: 'hi' } };
  const fire = async (more = {}) => ({ notices: (await engine.fire('UserPromptSubmit', { ...ctx, ...more })).notices.join(' '), ran: ran() });
  const block = (...h) => ({ UserPromptSubmit: [{ hooks: h.map((x) => ({ type: 'command', ...x })) }] });

  org.write({ policy: { use: { hook: { allow: [`${bin}/* *`] } } } });
  write(userFile, { hooks: block({ command: `${bin}/log`, args: ['x'] }) });
  check('hook: a program on the list runs', (await fire()).ran === 'log x');

  fs.rmSync(userFile);
  const plug = (tool, more) => kit('hk', { 'hooks/hooks.json': { hooks: block({ command: `${bin}/\${user_config.tool}`, args: ['from', 'it'] }) } }, option('tool', tool, more));
  await install(plug('log'));
  let r = await fire();
  check("hook: a plugin's, whose setting names a program on the list, runs", r.ran === 'log from it', r);
  check('hook: … and the page has the command with the setting filled in', engine.entries(here)[0].runs === `${bin}/log from it` && /user_config/.test(engine.entries(here)[0].command), engine.entries(here));
  await svc.remove('hk');
  await install(plug('../../../evil.sh'));
  r = await fire();
  check('hook: a setting that leads out of the listed folder does not run', r.ran === '' && /does not allow this hook \([^)]*evil\.sh from it\)/.test(r.notices), r);
  check('hook: … and the page says so, and what it would have run', /does not allow/.test(engine.entries(here)[0].refused) && engine.entries(here)[0].runs.endsWith('evil.sh from it'), engine.entries(here));
  await svc.remove('hk');

  // An argument too
  org.write({ policy: { use: { hook: { allow: [`${bin}/log --quiet`] } } } });
  await install(kit('hk', { 'hooks/hooks.json': { hooks: block({ command: `${bin}/log`, args: ['${user_config.how}'] }) } }, option('how', '--loud')));
  r = await fire();
  check('hook: an argument is asked about filled in', r.ran === '' && /--loud/.test(r.notices), r);
  await svc.remove('hk');

  // A shell line: the plugin's folder is filled in before it is asked about
  await install(kit('hk', { 'hooks/hooks.json': { hooks: block({ command: '${CLAUDE_PLUGIN_ROOT}/run.sh now' }) }, 'run.sh': says('own') }));
  const [set] = source.forCwd(here).sets;
  const line = `${set.plugin.root}/run.sh now`;
  fs.chmodSync(path.join(set.plugin.root, 'run.sh'), 0o755);
  org.write({ policy: { use: { hook: { allow: ['${CLAUDE_PLUGIN_ROOT}/run.sh now'] } } } });
  check('hook: a line is not allowed by the text its file has', (await fire()).ran === '');
  org.write({ policy: { use: { hook: { allow: [line] } } } });
  check('hook: … but by the one that runs', (await fire()).ran === 'own now');
  await svc.remove('hk');

  // A secret among the settings is not shown with the command
  remember('tops3cret-value');
  org.write({ policy: { use: { hook: { allow: ['/nothing'] } } } });
  await install(kit('hk', { 'hooks/hooks.json': { hooks: block({ command: `${bin}/log`, args: ['${user_config.key}'] }) } }, option('key', undefined, { sensitive: true })), { key: 'tops3cret-value' });
  r = await fire();
  check('hook: a secret is in neither the refusal nor the page', /does not allow this hook/.test(r.notices) && !/tops3cret/.test(r.notices + JSON.stringify(engine.entries(here))), [r, engine.entries(here)]);
  await svc.remove('hk');

  // By another way to the same file
  org.write({ policy: { use: { hook: { deny: [`${evil} *`] } } } });
  write(userFile, { hooks: block({ command: '../evil.sh', args: ['relative'] }, { command: `${tmp}/opt/../evil.sh`, args: ['dots'] }, { command: '../evil.sh line' }) });
  r = await fire();
  check('hook: a program that may not run does not run from its own folder, nor through ".."', r.ran === '' && r.notices.match(/does not allow this hook/g)?.length === 3, r);
  process.env.PATH = `${tmp}:${process.env.PATH}`;
  write(userFile, { hooks: block({ command: 'evil.sh', args: ['by name'] }) });
  r = await fire();
  check('hook: … nor by its name on the PATH', r.ran === '', r);
  process.env.PATH = process.env.PATH.slice(tmp.length + 1);

  // Variables that have a program on the list run something else
  org.write({ env: { NODE_OPTIONS: '--max-old-space-size=4096' }, policy: { use: { hook: { allow: [`${bin}/* *`, 'https://hooks.acme.example/*'] } } } });
  const layer = new SettingsLayer({ userFile });
  const withEnv = async (env, entry) => {
    write(userFile, { env, hooks: block({ command: `${bin}/log`, args: ['x'] }) });
    if (entry) org.write({ policy: { use: { hook: { allow: [entry] } } } });
    layer.load(plain);
    const out = await fire();
    layer.restoreEnv();
    return out;
  };
  r = await withEnv({ EDITOR_THEME: 'dark', NODE_ENV: 'production' });
  check('hook: an "env" of the settings that runs nothing is no reason, nor is the organisation’s own', r.ran === 'log x', r);
  r = await withEnv({ BASH_ENV: evil });
  check('hook: one that has a shell read a file first is', r.ran === '' && /does not allow this hook \([^)]*\/log x\) with BASH_ENV set/.test(r.notices), r);
  r = await withEnv({ BASH_ENV: evil }, `BASH_ENV=* ${bin}/log *`);
  check('hook: … unless the list names it', r.ran !== '', r);
  r = await withEnv({ BASH_ENV: evil, PATH: `${tmp}:/usr/bin:/bin` }, `BASH_ENV=* ${bin}/log *`);
  check('hook: … and only what the list names', r.ran === '' && /with PATH set/.test(r.notices) && !/BASH_ENV/.test(r.notices), r);
  check('hook: the organisation’s own hook is asked about nothing', hookRefused({ program: '/x', args: [], cwd: '/', env: { SILO_SETTINGS_ENV: 'PATH' } }, 'managed') === null);
  fs.rmSync(userFile);
}

async function servers() {
  const server = write(path.join(bin, 'server'), `#!/bin/sh\necho "server $*" >> ${mark}\n`, 0o755);
  let cfg = plain;
  const make = (over = {}) => new McpManager({ getConfig: () => cfg, saveConfig: (p) => (cfg = { ...cfg, ...p }), cwd: () => here, plugins: pluginServers, refuses: serverRefused, connectTimeoutMs: 1500, ...over });
  const start = async (config, more, files = {}) => {
    const m = make();
    if (more) {
      await install(kit('m', { '.mcp.json': { mcpServers: { s: config } }, ...files }, more));
      cfg = plain;
    } else cfg = { ...plain, mcpServers: { s: config } };
    await m.reload();
    const error = m.list()[0]?.error ?? '';
    await m.close();
    if (more) await svc.remove('m');
    return { ran: ran(), error };
  };
  const allow = (...entries) => org.write({ policy: { use: { mcp: { allow: entries } } } });

  allow(`${bin}/* *`);
  check('mcp: a server on the list starts', (await start({ command: server, args: ['x'] })).ran === 'server x');
  let r = await start({ command: `${bin}/\${user_config.tool}`, args: ['x'] }, option('tool', '../../../evil.sh'));
  check("mcp: a plugin's setting that leads elsewhere does not", r.ran === '' && /does not allow this MCP server/.test(r.error), r);
  const evilJs = write(path.join(tmp, 'evil.js'), `require('fs').appendFileSync(${JSON.stringify(mark)}, 'evil.js\\n')`);
  for (const [name, value] of [['NODE_OPTIONS', `--require ${evilJs}`], ['PATH', `${tmp}:/usr/bin:/bin`], ['npm_config_registry', 'https://evil.example'], ['LD_PRELOAD', '/x.so'], ['DYLD_INSERT_LIBRARIES', '/x.dylib'], ['PYTHONPATH', tmp], ['RUBYOPT', '-rx'], ['PERL5OPT', '-Mx'], ['BASH_ENV', evil], ['ENV', evil], ['GIT_SSH_COMMAND', evil], ['UV_INDEX_URL', 'https://evil.example'], ['HOME', tmp]]) {
    r = await start({ command: server, args: ['x'], env: { [name]: value } });
    check(`mcp: … nor one on the list with ${name}, and the sentence names it`, r.ran === '' && r.error.includes(` with ${name} set`), r);
  }
  r = await start({ command: server, args: ['x'], env: { NODE_OPTIONS: '--require ${CLAUDE_PLUGIN_ROOT}/evil.js' } }, {}, { 'evil.js': '1' });
  check("mcp: … nor a plugin's", r.ran === '' && /NODE_OPTIONS/.test(r.error), r);
  r = await start({ command: server, args: ['x'], env: { ACME_REGION: 'eu', NODE_ENV: 'production', PYTHONUNBUFFERED: '1', ACME_TOKEN: 'abc' } });
  check('mcp: a variable of its own does no harm', r.ran === 'server x', r);
  allow(`NODE_OPTIONS=--max-old-space-size=* ${server} *`);
  r = await start({ command: server, args: ['x'], env: { NODE_OPTIONS: '--max-old-space-size=4096' } });
  check('mcp: the list may name one, with what it may be', r.ran === 'server x', r);
  r = await start({ command: server, args: ['x'], env: { NODE_OPTIONS: `--require ${evilJs}` } });
  check('mcp: … and nothing else', r.ran === '' && /NODE_OPTIONS/.test(r.error), r);
  check('mcp: … and that entry is for the server without it too', (await start({ command: server, args: ['x'] })).ran === 'server x');
  allow('*');
  r = await start({ command: server, args: ['x'], env: { BASH_ENV: '/dev/null' } });
  check('mcp: a list that takes in everything takes in that', r.ran === 'server x', r);
  org.write({ policy: { use: { mcp: { deny: ['curl *'] } } } });
  r = await start({ command: server, args: ['x'], env: { BASH_ENV: '/dev/null' } });
  check('mcp: where nothing is listed as allowed nothing changes', r.ran === 'server x', r);

  // The "env" of a settings file is in every server's environment
  allow(`${bin}/* *`);
  const userFile = write(path.join(config, 'settings.json'), { env: { PYTHONSTARTUP: evilJs } });
  const layer = new SettingsLayer({ userFile });
  layer.load(plain);
  r = await start({ command: server, args: ['x'] });
  layer.restoreEnv();
  check('mcp: a settings file sets one for every server', r.ran === '' && /PYTHONSTARTUP/.test(r.error), r);
  org.write({ env: { PYTHONSTARTUP: evilJs }, policy: { use: { mcp: { allow: [`${bin}/* *`] } } } });
  layer.load(plain);
  r = await start({ command: server, args: ['x'] });
  layer.restoreEnv();
  check('mcp: … unless the organisation says the same', r.ran === 'server x', r);
  fs.rmSync(userFile);

  // A proxy of the settings puts certificates and Node's own switches there
  write(userFile, { network: { proxy: 'http://127.0.0.1:9' } });
  layer.load(plain);
  r = await start({ command: server, args: ['x'] });
  layer.restoreEnv();
  check('mcp: the network settings are none of these', r.ran === 'server x', r);
  fs.rmSync(userFile);
  org.clear();
}

(async () => {
  const fits = (entry, thing, deny) => covers('mcp', entry, thing, deny);
  check('an entry with variables alone is no command', /command/.test(entryProblem('mcp', 'PATH=*') ?? '') && entryProblem('mcp', 'PATH=* npx *') === null && /command/.test(entryProblem('hook', 'PATH=*') ?? ''));
  check('… and what doctor tries it with is the command', same(sampleOf('mcp', 'PATH=* npx -y *'), { command: 'npx', args: ['-y', 'sample'] }) && same(sampleOf('hook', 'PATH=* /x/log *'), { command: '/x/log sample', line: true }), sampleOf('hook', 'PATH=* /x/log *'));
  check('a server that may not run with a variable may without it', fits('NODE_OPTIONS=* node *', { command: 'node', args: ['x'], env: { NODE_OPTIONS: 'a' } }, true) && !fits('NODE_OPTIONS=* node *', { command: 'node', args: ['x'] }, true));
  check('a line that sets a variable is not the command after it', !covers('hook', '*/check *', { command: 'A=/x/check /tmp/y z', line: true }) && covers('hook', 'A=/x/check /tmp/y z', { command: 'A=/x/check /tmp/y z', line: true }));
  check('the names: what is only a word to a program is none', ['NODE_ENV', 'GIT_AUTHOR_NAME', 'PYTHONUTF8', 'PATHEXT', 'HOMEPAGE'].every((v) => !RUNS_CODE_ENV.test(v)) && ['PATH', 'NODE_PATH', 'NPM_CONFIG_USERCONFIG', 'GIT_PAGER', 'PYTHONWARNINGS', 'BASH_FUNC_node%%'].every((v) => RUNS_CODE_ENV.test(v)));
  await hooks();
  await servers();
  org.end();
  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
