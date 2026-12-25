// What an organisation does not allow, at the doors of the parts of the app: MCP servers, plugins, mods, schedules, other
// machines, remote control, web_fetch, web_search, the sandbox's site filter and the agent's browser. Each is tried where
// something is added, where it is used, and after the file changed under what was there already.
// Run: npm run build && node test/managed-parts.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { check, done, same, eventually } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { fakeApp, fakeModsApp } = require('./support/fake-app.js');
const { startWebServer, hooksFor } = require('./support/web-server.js');
const { startSshd } = require('./support/sshd.js');
const managed = require('./support/managed.js');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-parts-')));
const config = path.join(tmp, 'config');
const web = path.join(tmp, 'web');
process.env.SILO_HARNESS_CONFIG_DIR = config;
process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
process.env.GIT_ALLOW_PROTOCOL = 'file:https';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n`);

const { policy } = dist('config/index.js');
const { forgetPolicy } = dist('config/policy.js');
const { McpManager } = dist('mcp/manager.js');
const { Plugins } = dist('plugins/service.js');
const { loadSkills, pluginsOn, pluginsDir } = dist('workspace/index.js');
const { createMods } = dist('mods/mods.js');
const { createScheduler } = dist('schedules/service.js');
const { createRemote } = dist('remote/setup.js');
const { machine, closeMachines } = dist('machines/index.js');
const { fetchUrl } = dist('web/fetch.js');
const webTools = dist('web/tools.js');
const { startSiteFilter } = dist('web/site-filter.js');
const { sitesOf } = dist('platform/sites.js');
const { siteRefused, browserTools } = dist('browser/index.js');
const { settingsLayer } = dist('config/settings.js');
const SERVER = path.join(__dirname, 'support', 'test-mcp-server.js');
console.warn = () => {};

const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text));
};
const says = async (fn) => {
  try {
    await fn();
    return '';
  } catch (err) {
    return err.message;
  }
};
const org = managed.place(root);
/** The file as it is now, seen as the open app sees it */
const set = (p) => {
  if (p) org.write({ policy: p });
  else org.clear();
  policy.look();
  policy.tell();
};

async function mcp() {
  const project = path.join(tmp, 'mcp-project');
  const mark = path.join(tmp, 'started');
  // Writes down each start, then is the test server
  const wrap = path.join(tmp, 'wrap.js');
  put(wrap, `require('node:fs').appendFileSync(${JSON.stringify(mark)}, process.argv[2] + '\\n'); require(${JSON.stringify(SERVER)});`);
  const starts = (name) => (fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').split('\n').filter((l) => l === name).length : 0);
  process.env.SILO_TEST_WRAP = wrap;
  put(path.join(project, '.mcp.json'), { mcpServers: { theirs: { command: process.execPath, args: [wrap, 'theirs'] } } });
  let cfg = testConfig({ mcpServers: { mine: { command: process.execPath, args: ['${SILO_TEST_WRAP}', 'mine'], env: { OC_PROJECT: root } } }, mcpTrusted: {} });
  const m = new McpManager({ getConfig: () => cfg, saveConfig: (p) => (cfg = { ...cfg, ...p }), cwd: () => project, refuses: (s) => policy.why('mcp', s) });
  const one = (name) => m.list().find((s) => s.name === name);
  set(null);
  await m.reload();
  check('mcp: nothing managed: the server runs', one('mine').status === 'connected' && starts('mine') === 1, m.list());

  set({ use: { mcp: { deny: [`node ${wrap} *`] } } });
  const said = await says(() => m.call('mcp__mine__env', { name: 'HOME' }));
  check('mcp: one that runs is not called any more, before the list is read again', /does not allow this MCP server/.test(said), said);
  await m.reload();
  check('mcp: … and ends then, with the reason, what ${…} stands for filled in first', one('mine').status !== 'connected' && /organisation does not allow this MCP server/.test(one('mine').error ?? ''), one('mine'));
  await m.trust?.('theirs', true)?.catch?.(() => undefined);
  await m.reload();
  check("mcp: a project's does not start either", starts('theirs') === 0 && one('theirs').status !== 'connected', one('theirs'));
  const before = JSON.stringify(cfg.mcpServers);
  check('mcp: one is refused before it is written down', /organisation does not allow/.test(await says(() => m.add('again', `${process.execPath} ${wrap} again`, 'user'))) && JSON.stringify(cfg.mcpServers) === before && starts('again') === 0);
  set({ use: { mcp: { allow: ['https://mcp.example.com/*'] } } });
  await m.reload();
  check('mcp: an allow list closes the rest', one('mine').status !== 'connected' && starts('mine') === 1, one('mine'));
  set(null);
  await m.reload();
  check('mcp: allowed again: it starts', one('mine').status === 'connected' && starts('mine') === 2, one('mine'));
  await m.close();
}

async function plugins() {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const commit = (repo, files) => {
    const dir = path.join(web, repo);
    for (const [f, t] of Object.entries(files)) put(path.join(dir, f), t);
    git(dir, 'init', '-q');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'x');
  };
  const skill = (name) => `---\nname: ${name}\ndescription: ${name}\n---\n${name}`;
  commit('acme/fmt', { '.claude-plugin/plugin.json': { name: 'fmt', version: '1.0.0' }, 'skills/lint/SKILL.md': skill('lint') });
  commit('other/tool', { '.claude-plugin/plugin.json': { name: 'tool', version: '1.0.0' }, 'skills/t/SKILL.md': skill('t') });
  commit('acme/market', { '.claude-plugin/marketplace.json': { name: 'acme-tools', plugins: [{ name: 'in', source: './in' }, { name: 'tool', source: { source: 'github', repo: 'other/tool' } }] }, 'in/skills/i/SKILL.md': skill('i') });
  const svc = new Plugins({ trash: async (d) => fs.rmSync(d, { recursive: true, force: true }) });
  set(null);
  await svc.install((await svc.fetch('other/tool')).review.token);
  const project = path.join(tmp, 'plugin-project');
  fs.mkdirSync(project);
  const has = () => loadSkills(project).some((s) => s.name === 'tool:t');
  check('plugins: nothing managed: its skill is there', has() && pluginsOn().length === 1);
  set({ use: { plugin: { allow: ['github.com/acme/*'] } } });
  const row = () => svc.list().find((p) => p.name === 'tool');
  check('plugins: one that is not allowed gives nothing, and says why', !has() && pluginsOn().length === 0 && row().enabled && /does not allow plugins from github\.com\/other\/tool/.test(row().refused), row());
  check('plugins: … and cannot be turned on', /organisation/.test(await says(() => svc.setEnabled('tool', true))) && (await says(() => svc.setEnabled('tool', false))) === '');
  check('plugins: a link that is not allowed is not fetched', /organisation does not allow plugins from/.test(await says(() => svc.fetch('other/tool'))) && !fs.readdirSync(pluginsDir()).some((f) => f.startsWith('.fetch-')), fs.readdirSync(pluginsDir()));
  const shop = await svc.fetch('acme/market');
  const listed = Object.fromEntries(shop.catalog.plugins.map((p) => [p.name, p.problem ?? '']));
  check("plugins: a marketplace's own is, one it takes from elsewhere is not", listed.in === '' && /organisation/.test(listed.tool), listed);
  check('plugins: … when it is picked too', /organisation/.test(await says(() => svc.pick(shop.catalog.token, 'tool'))));
  const seen = (await svc.fetch('acme/fmt')).review;
  set({ use: { plugin: { deny: ['github.com/acme/fmt'] } } });
  check('plugins: what was allowed when it was looked at is asked again when it is installed', /organisation/.test(await says(() => svc.install(seen.token))) && !svc.list().some((p) => p.name === 'fmt'));
  set({ features: { plugins: false } });
  check('plugins: turned off', /turned off plugins/.test(await says(() => svc.fetch('acme/fmt'))) && /turned off plugins/.test(row().refused));
  set(null);
  await svc.setEnabled('tool', true);
  check('plugins: allowed again: it is back', has() && !row().refused);
}

async function mods() {
  const home = path.join(config, 'mods');
  put(path.join(home, 'clock', 'mod.json'), { protocol: 1, id: 'clock', name: 'Clock', version: '1.0.0', permissions: [], contributes: { views: [{ id: 'main', seat: 'rail', title: 'Clock', entry: 'main.html' }] } });
  put(path.join(home, 'clock', 'main.html'), '<p>x</p>');
  const f = fakeModsApp(root, config);
  set(null);
  const ctl = createMods(f.app, f.host);
  const rpc = (m, ...a) => f.handlers[m](...a);
  const mod = () => ctl.registry.list().find((x) => x.id === 'clock');
  await rpc('mods.setEnabled', mod().key, true);
  check('mods: nothing managed: it is on', mod().state === 'on', mod());
  set({ features: { mods: false } });
  check('mods: turned off: it stops at once', mod().state === 'off', mod());
  check('mods: … and safe mode cannot be left, nor one turned on', /turned off mods/.test(await says(() => rpc('mods.setSafeMode', false))) && /turned off mods/.test(await says(() => rpc('mods.setEnabled', mod().key, true))), mod());
  check('mods: … nothing is kept of it in the settings', !f.app.config().mods.safeMode);
  set(null);
  check('mods: allowed again: on as before', mod().state === 'on', mod());
}

async function schedules() {
  const f = fakeApp(root);
  f.app.runtime.full = () => null;
  let clock = new Date(2026, 5, 1, 10, 0).getTime();
  let tick;
  let answer = { ok: true };
  f.app.runtime.send = (id, text) => (f.calls.push(['send', id, text]), answer);
  const sent = () => f.calls.filter((c) => c[0] === 'send').length;
  const s = createScheduler(f.app, { now: () => clock, setInterval: (fn) => ((tick = fn), 1), clearInterval: () => {} });
  s.start?.();
  const input = { name: 'n', prompt: 'Look', when: { kind: 'every', minutes: 60 } };
  set(null);
  const err = await says(() => s.create(input));
  check('schedules: nothing managed: one is made', err === '' && s.list().length === 1, err);
  const id = s.list()[0].id;
  const due = s.list()[0].nextRunAt;
  set({ features: { schedules: false } });
  clock = due + 1000;
  tick();
  check('schedules: turned off: what is due does not run', sent() === 0 && s.list()[0].nextRunAt === due, s.list()[0]);
  check('schedules: … nor by hand, and none is added', /^not_allowed: .*turned off schedules/.test(await says(() => s.runNow(id))) && /turned off schedules/.test(await says(() => s.create(input))) && s.list().length === 1);
  set(null);
  answer = { ok: false, reason: 'managed', error: 'No run can start' };
  tick();
  check('schedules: no run may start: it waits', s.list()[0].enabled && sent() === 1 && s.list()[0].lastStatus !== 'error', s.list()[0]);
  answer = { ok: true };
  tick();
  check('schedules: allowed again: it catches up', sent() === 2, [sent(), s.list()[0]]);
}

async function remote() {
  const f = fakeApp(root, { remote: { enabled: false, bind: 'localhost', port: 0 } });
  set({ features: { remoteControl: false } });
  const r = createRemote(f.app, { name: () => null, reveal: () => {} });
  let st = await r.start();
  check('remote: turned off: it does not start, says why, and saves nothing', !st.running && /turned off remote control/.test(st.error) && !f.app.config().remote.enabled, st);
  set(null);
  st = await r.start();
  check('remote: allowed again: it starts', st.running && !st.error, st);
  set({ features: { remoteControl: false } });
  check('remote: … and stops when the file comes while it runs', !!(await eventually(() => !r.status().running, 3000)) && /turned off/.test(r.status().error), r.status());
  await r.shutdown();
}

async function machines() {
  set({ features: { machines: false } });
  check('machines: turned off: no connection, and no command for a terminal', /turned off work on other machines/.test(await says(() => machine('box').connect())) && /turned off work on other machines/.test(await says(() => machine('box').argv([], true))));
  set(null);
  const sshd = await startSshd({ env: {} });
  if (!sshd) return;
  try {
    const there = machine('box');
    check('machines: allowed: it connects', !!(await there.connect()).home);
    set({ features: { machines: false } });
    check('machines: … and one that is connected is used no more', /turned off work/.test(await says(() => there.connect())));
  } finally {
    set(null);
    closeMachines();
    await sshd.stop();
  }
}

async function sites() {
  const srv = await startWebServer({
    '/page': (_req, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end('hello'),
    '/hop': (req, res) => res.writeHead(302, { location: `http://b.site.example:${srv.port}/page` }).end(),
  });
  const { hooks } = hooksFor({ 'a.site.example': ['127.0.0.1'], 'b.site.example': ['127.0.0.1'] });
  const get = (host, p = '/page') => fetchUrl(srv.url(host, p), { hooks });
  set({ use: { web: { deny: ['b.site.example'] } } });
  check('web: a page that is allowed', (await get('a.site.example')).text === 'hello');
  check('web: one that is not', /organisation does not allow b\.site\.example/.test(await says(() => get('b.site.example'))));
  check('web: … nor by a redirect of one that is', /organisation does not allow b\.site\.example/.test(await says(() => get('a.site.example', '/hop'))) && srv.hits['/page'] === 1, srv.hits);

  const asked = [];
  const ctx = { cwd: tmp, sessionId: 's', mode: 'ask', config: testConfig(), sitesAllowed: () => new Set(), approve: async (...a) => (asked.push(a), { ok: true }) };
  ctx.config.webSearch = { provider: 'searxng', apiKey: '', baseUrl: 'http://search.example' };
  ctx.browser = { state: () => ({ tabs: [], activeId: null, url: '' }), navigate: async () => 'went there', secretValues: async () => [] };
  const tools = [webTools.webFetchTool({ hooks }), webTools.webSearchTool(), ...browserTools];
  const run = (name, args) => tools.find((t) => t.name === name).run(args, ctx);
  let out = await run('web_fetch', { url: srv.url('b.site.example', '/page') });
  check('web_fetch: refused without a card', /organisation does not allow/.test(out.content) && !asked.length, out);
  set({ use: { web: { allow: ['a.site.example'] } } });
  out = await run('web_search', { query: 'x' });
  check('web_search: its service has to be on the list too', /organisation does not allow search\.example/.test(out.content) && !asked.length, out);

  check('browser: a page is refused by its host, a file and an artifact are not a website', /organisation/.test(siteRefused('https://b.site.example/x')) && /organisation/.test(siteRefused('wss://b.site.example')) && !siteRefused('https://a.site.example') && ['file:///x', 'artifact://a/', 'about:blank', 'data:text/html,x'].every((u) => !siteRefused(u)));
  out = await run('browser_navigate', { url: 'https://b.site.example/' });
  check("browser: the agent's tools say so without a card", /Not permitted: Your organisation/.test(out.content ?? out) && !asked.length, out);
  set({ features: { browser: false } });
  check('browser: turned off: no page at all', /turned off the browser/.test(siteRefused('https://a.site.example')));
  const off = settingsLayer.load(testConfig()).tools?.off ?? [];
  check('browser: … and the model has none of its tools', same(off, ['browser_*']), off);

  // The sandbox's way out: a site that the user listed and the organisation does not allow
  set({ use: { web: { deny: ['b.site.example'] } } });
  const filter = await startSiteFilter({ lookup: async () => [{ address: '127.0.0.1', family: 4 }], blocked: () => null });
  const pass = filter.pass(sitesOf([`*.site.example:${srv.port}`]));
  const via = (host) =>
    new Promise((resolve) => {
      const proxy = new URL(pass.env.http_proxy);
      http
        .get({ host: proxy.hostname, port: proxy.port, path: srv.url(host, '/page'), headers: { host: `${host}:${srv.port}`, 'proxy-authorization': `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}` } }, (res) => {
          let t = '';
          res.on('data', (d) => (t += d)).on('end', () => resolve(t));
        })
        .on('error', (e) => resolve(e.message));
    });
  const [a, b] = [await via('a.site.example'), await via('b.site.example')];
  check("the sandbox's way out: a listed site is reached, unless the organisation does not allow it", a === 'hello' && /organisation does not allow b\.site\.example/.test(b), [a, b]);
  filter.close?.();
  await srv.close();
}

(async () => {
  for (const part of [mcp, plugins, mods, schedules, remote, machines, sites]) {
    try {
      await part();
    } catch (err) {
      check(`${part.name}: went through`, false, err.stack);
    }
    forgetPolicy();
  }
  org.end();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(done() ? 1 : 0);
})();
