// The check of the connections (src/main/app/reach.ts, `silo doctor --reach`) and the window's part of the way to the
// network (src/main/app/network.ts), headless: a company's network made here (support/net-lab.js), whose names exist only
// at its proxy, and stand-ins for Electron. Nothing outside this machine is asked.
// Run: npm run build && node test/reach.js
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { check, done, same } = require('./support/check.js');
const lab = require('./support/net-lab.js');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-reach-'));
const config = path.join(scratch, 'config');
const data = path.join(scratch, 'data');
const project = path.join(scratch, 'project');
for (const d of [config, data, project]) fs.mkdirSync(d);
process.env.SILO_HARNESS_CONFIG_DIR = config;
process.env.SILO_HARNESS_USER_DATA = data;
for (const v of ['GIT_SSL_CAINFO', 'SSL_CERT_FILE', 'GIT_SSL_NO_VERIFY']) delete process.env[v];

const P = dist('platform/index.js');
const { checkReach, networkStatus, windowNetwork } = dist('app/index.js');
const { FileTokenStore } = dist('mcp/index.js');
const { defaultConfig, normalizeConfig } = dist('config/config.js');

(async () => {
  // ---------- A company's services, all behind its proxy ----------
  const ca = lab.authority();
  const names = ['llm.grid.test', 'mcp.grid.test', 'shut.grid.test', 'code.grid.test', 'api.tavily.com', 'api.github.com'];
  const cert = ca.sign('grid.test', names.map((n) => `DNS:${n}`));
  const calls = [];
  const site = await lab.server((req, body) => {
    const host = req.headers.host;
    calls.push(`${host} ${req.method} ${req.url}`);
    if (host === 'llm.grid.test') {
      if (req.headers.authorization !== 'Bearer key-0123456789') return { status: 401, body: { error: { message: 'no such key' } } };
      return req.url === '/v1/models' ? { body: { data: [{ id: 'grid-1', object: 'model' }] } } : { body: { id: '1', object: 'chat.completion', model: 'grid-1', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] } };
    }
    if (host === 'mcp.grid.test') {
      if (req.method !== 'POST') return { status: 405, body: '' };
      const m = JSON.parse(body);
      if (m.id === undefined) return { status: 202, body: '' };
      const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'grid', version: '1' } } : { tools: [] };
      return { body: { jsonrpc: '2.0', id: m.id, result } };
    }
    if (host === 'shut.grid.test') return { status: 401, headers: { 'www-authenticate': 'Bearer' }, body: '' };
    if (host === 'api.tavily.com') return { body: { results: [{ title: 'T', url: 'https://example.com/', content: 'x' }] } };
    if (host === 'code.grid.test') return req.url.startsWith('/team/tools.git/info/refs') ? { headers: { 'content-type': 'text/plain' }, body: `${'a'.repeat(40)}\trefs/heads/main\n` } : req.url === '/team/tools.git/HEAD' ? { headers: { 'content-type': 'text/plain' }, body: 'ref: refs/heads/main\n' } : { status: 404, body: '' };
    if (host === 'api.github.com') return { body: { tag_name: 'v0.0.1' } };
    return { status: 404, body: '' };
  }, cert);
  const px = await lab.proxy({ hosts: Object.fromEntries(names.map((n) => [n, site.port])) });
  const at = px.url.replace('http://', '');

  fs.mkdirSync(path.join(config, 'plugins', 'tools', 'skills', 'x'), { recursive: true });
  fs.writeFileSync(path.join(config, 'plugins', 'tools', 'skills', 'x', 'SKILL.md'), '---\nname: x\ndescription: d\n---\nx');
  fs.writeFileSync(path.join(config, 'plugins', '.installed.json'), JSON.stringify({ plugins: { tools: { source: 'https://code.grid.test/team/tools.git', hash: 'x', installedAt: 1, updatedAt: 1, enabled: true }, local: { source: '/somewhere', hash: 'x', installedAt: 1, updatedAt: 1, enabled: true } } }));
  const started = path.join(scratch, 'started');
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { theirs: { type: 'http', url: 'https://theirs.grid.test/mcp' } } }));
  const settings = {
    provider: 'co',
    providers: { co: { type: 'openai-compatible', label: 'Company', baseURL: 'https://llm.grid.test/v1', model: 'grid-1', apiKey: 'key-0123456789' } },
    webSearch: { provider: 'tavily', apiKey: 'tv-0123456789' },
    mcpServers: { good: { type: 'http', url: 'https://mcp.grid.test/mcp' }, shut: { type: 'http', url: 'https://shut.grid.test/mcp' }, gone: { type: 'http', url: 'https://gone.grid.test/mcp' }, off: { type: 'http', url: 'https://off.grid.test/mcp', disabled: true }, mine: { command: 'touch', args: [started] } },
    network: { proxy: px.url, caFile: ca.file },
  };
  const cfg = normalizeConfig({ ...defaultConfig(), ...settings, workingDirectory: project });
  const deps = { tokens: new FileTokenStore(path.join(data, 'mcp-auth.json')) };
  const by = (list) => Object.fromEntries(list.map((r) => [r.name.replace(/^MCP server · /, 'mcp '), r]));

  /** As the settings layer does: the app's own way, and the variables for the programs it starts */
  const use = (block) => {
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS']) delete process.env[k];
    P.useNetwork(block);
    for (const [k, v] of Object.entries(P.networkEnv(block))) if (v !== undefined) process.env[k] = v;
  };

  // ---------- Everything that is in use ----------
  use(settings.network);
  const came = [];
  const all = await checkReach(cfg, deps, (r) => came.push(r));
  const r = by(all);
  check('each thing in use has a line, in a fixed order, and comes as it is there', same(all.map((x) => x.kind), ['model', 'models', 'search', 'mcp', 'mcp', 'mcp', 'mcp', 'updates', 'git']) && came.length === all.length, all.map((x) => x.name));
  const model = r['Company · grid-1'];
  check('the model answers: host, time, proxy, and the authority that is not a public one', model.ok && model.host === 'llm.grid.test' && model.ms > 0 && model.via === px.url && /Grid Internal CA/.test(model.issuer), model);
  check('… asked once, for one word', calls.filter((c) => c === 'llm.grid.test POST /v1/chat/completions').length === 1 && site.seen.filter((s) => s.url === '/v1/chat/completions').every((s) => JSON.parse(s.body).max_tokens <= 16 && s.body.length < 200));
  check('its list of models', r['Company: its list of models'].ok);
  check('web search, updates and the Git host of a plugin', r['Web search · Tavily'].ok && r.Updates.ok && r['Plugins · tools'].ok && r['Plugins · tools'].host === 'code.grid.test', [r['Web search · Tavily'], r.Updates, r['Plugins · tools']]);
  check('an MCP server that answers', r['mcp good'].ok && r['mcp good'].host === 'mcp.grid.test', r['mcp good']);
  check('one that wants a sign-in says where', !r['mcp shut'].ok && /sign in: Settings → MCP servers/.test(r['mcp shut'].error), r['mcp shut']);
  check('one the proxy cannot reach names both', !r['mcp gone'].ok && r['mcp gone'].error.includes(`Could not reach gone.grid.test through the proxy ${at}`), r['mcp gone']);
  check("a project's server nobody trusts is not asked", /have not trusted it/.test(r['mcp theirs'].skipped) && !px.log.some((l) => l.includes('theirs')), r['mcp theirs']);
  check('a server on this machine is not started, one that is off is left out', !fs.existsSync(started) && !r['mcp mine'] && !r['mcp off']);
  check('no line holds a key', !/key-0123456789|tv-0123456789/.test(JSON.stringify(all)));

  // ---------- What is wrong ----------
  use({ proxy: px.url });
  const unknown = by(await checkReach(cfg, deps));
  const what = [unknown['Company · grid-1'], unknown['Web search · Tavily'], unknown['mcp good'], unknown.Updates, unknown['Plugins · tools']];
  check('without the authority every line says what to set', what.every((x) => !x.ok && /set network\.caFile/i.test(x.error)), what.map((x) => x.error));
  use({ ...settings.network, offline: true });
  calls.length = 0;
  const off = by(await checkReach(cfg, deps));
  check('offline: no search and no update check, and why; what the user set up is asked', /network\.offline is on/.test(off['Web search · Tavily'].skipped) && /network\.offline is on/.test(off.Updates.skipped) && off['Company · grid-1'].ok && off['mcp good'].ok && !calls.some((c) => /tavily|github/.test(c)), off.Updates);
  const wrong = by(await checkReach({ ...cfg, checkForUpdates: false, webSearch: undefined, providers: { co: { ...cfg.providers.co, apiKey: 'wrong-0123456789' } } }, deps));
  check('a refused key is not a lost connection', /refused the key \(HTTP 401\)/.test(wrong['Company · grid-1'].error) && wrong['Company · grid-1'].via === px.url, wrong['Company · grid-1']);
  check('no search service chosen: no line; updates off: said', !Object.keys(wrong).some((n) => n.startsWith('Web search')));

  // ---------- silo doctor ----------
  use({});
  const silo = (...args) =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), ...args], { cwd: project, env: process.env });
      let out = '';
      let err = '';
      c.stdout.on('data', (d) => (out += d));
      c.stderr.on('data', (d) => (err += d));
      c.on('close', (code) => resolve({ code, out, err }));
    });
  const { mcpServers, ...mine } = settings;
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ mcpServers }));
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ ...mine, workingDirectory: project, network: { ...settings.network, proxy: px.url.replace('://', '://me:pw-SECRET-1@') } }));
  const quiet = await silo('doctor');
  check('doctor says that it asked nobody, and how to', quiet.code === 0 && /No problems found in the settings\. Nothing was called yet: silo doctor --reach tries the connections\./.test(quiet.out), quiet.out + quiet.err);
  check('… and shows the way to the network without the password', quiet.out.includes(`network         ${px.url} (network.proxy); 1 certificate authority from ${ca.file}`) && !quiet.out.includes('SECRET'), quiet.out);
  const reach = await silo('doctor', '--reach');
  const line = (name) => reach.out.split('\n').find((l) => l.includes(name)) ?? '';
  check('doctor --reach: a line each, with the reason and what to do', /^ok .*Company · grid-1 +llm\.grid\.test +\d+ ms/.test(line('Company · grid-1')) && /^FAILED .*gone +gone\.grid\.test/.test(line('· gone')) && /through the proxy/.test(reach.out) && /^- .*theirs/.test(line('· theirs')), reach.out + reach.err);
  check('… the proxy and the authority once, not on every line', (reach.out.match(/Grid Internal CA/g) ?? []).length === 1, reach.out);
  check('… and the exit code says that something failed', reach.code === 1 && !reach.out.includes('SECRET'), reach.code);
  const json = await silo('doctor', '--reach', '--json');
  const parsed = JSON.parse(json.out);
  check('--json has them under "reach"', parsed.ok === false && parsed.reach.length === 9 && parsed.reach.find((x) => x.name === 'Company · grid-1').ok && /2 of 8 connections/.test(parsed.error) && json.code === 1, parsed.error);
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ ...mine, workingDirectory: project, network: { caFile: ca.file } }));
  process.env.HTTPS_PROXY = px.url;
  const shell = await silo('doctor');
  delete process.env.HTTPS_PROXY;
  check('a proxy that only this shell names: said, since the app from the Dock does not see it', shell.out.includes(`network         ${px.url} (HTTPS_PROXY)`) && /HTTPS_PROXY is set in this shell\. The app started from the Dock or Finder does not see it/.test(shell.out), shell.out);
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ ...mine, workingDirectory: project, network: { ...settings.network, proxy: px.url.replace('://', '://me:pw-SECRET-1@') } }));
  const get = await silo('config', 'get', 'network.proxy');
  const every = await silo('config', 'get');
  check('config get shows a proxy without its password', get.out.trim() === px.url.replace('://', '://…@') && !every.out.includes('SECRET'), get.out);
  const set = await silo('config', 'set', 'network.proxy', 'http://me:pw-SECRET-2@proxy.grid.test:8080');
  check('config set takes no password from the command line', set.code === 2 && /--stdin/.test(set.err) && !set.err.includes('SECRET'), set.err);
  const plain = await silo('config', 'set', 'network.proxy', 'http://proxy.grid.test:8080');
  check('… an address without one is fine', plain.code === 0 && JSON.parse(fs.readFileSync(path.join(config, 'settings.json'), 'utf8')).network.proxy === 'http://proxy.grid.test:8080', plain.err);

  // ---------- The window ----------
  {
    const electron = new EventEmitter();
    const did = [];
    const session = (name) => ({ setProxy: async (c) => void did.push([name, c]), closeAllConnections: async () => void did.push([name, 'closed']), resolveProxy: async (u) => (did.push([name, u]), 'PROXY sys.test:8; DIRECT') });
    P.useNetwork({});
    const w = windowNetwork(electron, [session('app'), session('pane')]);
    await w.apply();
    check('nothing set: the app and the Browser pane follow macOS', same(did, [['app', { mode: 'system' }], ['pane', { mode: 'system' }], ['app', 'closed'], ['pane', 'closed']]), did);
    did.length = 0;
    const status = await networkStatus(cfg);
    check('macOS is asked for the proxy to the model', status.proxy === 'http://sys.test:8' && status.from === 'macOS' && same(did, [['app', 'https://llm.grid.test/v1']]), [status, did]);
    P.useNetwork({ proxy: 'http://me:p%40ss@proxy.grid.test:3128', noProxy: ['*.near.test', '10.0.0.0/8'], caFile: '/nowhere.pem' });
    did.length = 0;
    await w.apply();
    check('network.proxy: both take it, with the exceptions, and open connections end', same(did[0], ['app', { mode: 'fixed_servers', proxyRules: 'http://proxy.grid.test:3128', proxyBypassRules: 'near.test;*.near.test;10.0.0.0/8' }]) && did.length === 4 && did[3][1] === 'closed', did);
    const set2 = await networkStatus(cfg);
    check('what Settings shows: no password, and a file that is not there', set2.proxy === 'http://proxy.grid.test:3128' && set2.from === 'network.proxy' && /no file \/nowhere\.pem/.test(set2.caFile.problem), set2);
    const login = (auth, first = true) => {
      const got = [];
      electron.emit('login', { preventDefault: () => got.push('held') }, null, { firstAuthAttempt: first }, { isProxy: true, host: 'proxy.grid.test', port: 3128, ...auth }, (...a) => got.push(...a));
      return got;
    };
    check('the proxy that asks gets the name and password of the settings, once', same(login({}), ['held', 'me', 'p@ss']) && same(login({}, false), []));
    check('another proxy, another port or a website gets nothing', [{ host: 'evil.test' }, { port: 1 }, { isProxy: false }].every((a) => same(login(a), [])));
    P.useNetwork({ proxy: 'none' });
    did.length = 0;
    await w.apply();
    check('"none": straight', did[0][1].mode === 'direct');
    P.useSystemProxy(null);
  }

  await Promise.all([site.close(), px.close()]);
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.rmSync(ca.dir, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
