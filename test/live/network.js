// Live check of the way to the network in the real window: a company's network made here (support/net-lab.js), whose
// names exist only at a proxy that wants a password and whose servers a certificate authority of its own signs for.
// The provider's key comes from a command, the model answers through all of it, Settings → Developer → Network shows
// what is in effect and Check connections lists what answers, the Browser pane goes through the same proxy with the
// password, and a changed settings.json counts at once. Nothing outside this machine is asked.
// Run: npm run build && node test/live/network.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep, until } = require('./rig.js');
const lab = require('../support/net-lab.js');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const { check, done } = checker();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-network-'));
  const settingsFile = path.join(profile, 'home-config', 'settings.json');
  fs.mkdirSync(path.dirname(settingsFile));
  const names = ['llm.grid.test', 'mcp.grid.test', 'api.tavily.com', 'api.github.com'];
  const ca = lab.authority();
  const TOKEN = 'grid-token-SECRET-0123456789';
  const site = await lab.server((req, body, res) => {
    const host = req.headers.host;
    if (host === 'llm.grid.test') {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: { error: { message: 'no such key' } } };
      if (req.url === '/v1/models') return { body: { data: [{ id: 'grid-large', object: 'model' }] } };
      const choice = { index: 0, finish_reason: 'stop' };
      if (!JSON.parse(body).stream) return { body: { id: '1', object: 'chat.completion', model: 'grid-large', choices: [{ ...choice, message: { role: 'assistant', content: 'ok' } }] } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ id: '1', object: 'chat.completion.chunk', model: 'grid-large', choices: [{ ...choice, delta: { role: 'assistant', content: 'Hello from behind the proxy.' } }] })}\n\ndata: [DONE]\n\n`);
      return undefined;
    }
    if (host === 'mcp.grid.test') {
      if (req.method !== 'POST') return { status: 405, body: '' };
      const m = JSON.parse(body);
      if (m.id === undefined) return { status: 202, body: '' };
      return { body: { jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'grid', version: '1' } } : { tools: [] } } };
    }
    if (host === 'api.tavily.com') return { body: { results: [{ title: 'T', url: 'https://example.com/', content: 'x' }] } };
    return { body: { tag_name: 'v0.0.1' } };
  }, ca.sign('grid.test', names.map((n) => `DNS:${n}`)));
  const page = await lab.server((req) => ({ headers: { 'content-type': 'text/html' }, body: `<title>Intranet</title><h1>Intranet</h1><p>${req.headers.host}</p>` }));
  const px = await lab.proxy({ hosts: { ...Object.fromEntries(names.map((n) => [n, site.port])), 'intranet.grid.test': page.port }, auth: 'ann:p@ss-SECRET' });
  const address = px.url;
  const settings = {
    provider: 'company',
    providers: { company: { type: 'openai-compatible', label: 'Company', baseURL: 'https://llm.grid.test/v1', model: 'grid-large', keyCommand: `echo '{"token":"${TOKEN}","expires_in":3600}'` } },
    webSearch: { provider: 'tavily', apiKey: 'tv-0123456789' },
    network: { proxy: address.replace('//', '//ann:p%40ss-SECRET@'), noProxy: ['build.grid.test', '10.0.0.0/8'], caFile: ca.file },
  };
  const save = (network) => fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, network }, null, 2));
  save(settings.network);
  const none = Object.fromEntries(['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS'].map((k) => [k, '']));
  let app;
  try {
    app = await launch({
      mock: true,
      profile,
      ownsProfile: true,
      env: none,
      size: { width: 1200, height: 900 },
      scale: 1,
      config: { mcpServers: { tickets: { type: 'http', url: 'https://mcp.grid.test/mcp' }, wiki: { type: 'http', url: 'https://wiki.grid.test/mcp' } } },
    });
    // ---------- The model, through all of it ----------
    await app.send('Hello');
    await app.waitIdle(30_000);
    check('the model answers through the proxy, with the key of the command', /Hello from behind the proxy/.test(await app.text('#messages')), await app.text('#messages'));

    // ---------- Settings ----------
    const desc = (id) => app.evaluate(`(() => { const r = document.querySelector('#sp-row-${id}'); return r && r.offsetParent ? r.querySelector('.sp-row-desc').textContent : null; })()`);
    const problem = (id) => app.evaluate(`document.querySelector('#sp-row-${id} .sp-problem:not([hidden])')?.textContent ?? ''`);
    await app.evaluate(`window.__oc_debug.settings.open('provider-apiKey')`);
    await until(async () => (await desc('provider-apiKey')) === 'Key from a command');
    check('Models: "Key from a command", nothing to replace', (await desc('provider-apiKey')) === 'Key from a command' && !(await app.evaluate(`[...document.querySelectorAll('#sp-row-provider-apiKey button')].some((b) => b.offsetParent && /Replace|Remove/.test(b.textContent))`)), await desc('provider-apiKey'));
    await app.screenshotThemes(path.join(shots, 'key-command'));
    await app.evaluate(`window.__oc_debug.settings.open('network-proxy')`);
    await until(async () => (await desc('network-proxy')) !== null && (await desc('network-proxy')) !== '');
    check('the proxy in effect, who says so and what is left out, without the password', (await desc('network-proxy')) === `${address} (network.proxy), not for build.grid.test, 10.0.0.0/8`, await desc('network-proxy'));
    check('the certificate authorities added', /^1 from .*ca\.pem, beside those macOS knows$/.test(await desc('network-ca')), await desc('network-ca'));
    check('no row for what is not set', (await desc('network-client')) === null && (await desc('network-offline')) === null);
    await app.click('#sp-row-network-check button');
    const results = () => app.evaluate(`[...document.querySelectorAll('[id^="sp-row-network-result-"]')].map((r) => ({ name: r.querySelector('.sp-row-name').textContent, chip: r.querySelector('.sp-chip').textContent, desc: r.querySelector('.sp-row-desc').textContent, problem: r.querySelector('.sp-problem:not([hidden])')?.textContent ?? '' }))`);
    await until(async () => (await results()).length === 6 && (await app.text('#sp-row-network-check button')).trim() === 'Check', 30_000);
    const got = await results();
    const of = (n) => got.find((r) => r.name.includes(n)) ?? {};
    check('Check connections: a row each', got.length === 6 && ['Company · grid-large', 'list of models', 'Tavily', 'tickets', 'Updates'].every((n) => of(n).chip === 'OK'), got);
    check('… host, time and the authority', /^llm\.grid\.test · \d+ ms · certificate from Grid Internal CA$/.test(of('Company · grid-large').desc), of('Company · grid-large'));
    check('… and what is wrong with the one that fails', of('wiki').chip === 'Failed' && /Could not reach wiki\.grid\.test through the proxy/.test(of('wiki').problem), of('wiki'));
    await app.evaluate(`document.querySelector('#sp-row-network-proxy').closest('.sp-group').scrollIntoView({ block: 'start' })`);
    await app.screenshotThemes(path.join(shots, 'network'));
    const text = await app.text('#settings');
    check('no password and no key in the window', !/SECRET/.test(text) && !/SECRET/.test(await app.evaluate(`oc.getConfig().then((c) => JSON.stringify(c))`)));

    // ---------- The Browser pane ----------
    px.log.length = 0;
    await app.evaluate(`oc.rpc('browser.newTab', 'http://intranet.grid.test/').then(() => 1, (e) => e.message)`);
    await app.evaluate(`document.querySelector('#settings').close()`);
    const shown = await until(async () => ((await app.evaluate('oc.browser.state()')).title === 'Intranet'), 10_000);
    check('the Browser pane goes through the same proxy, with its password', shown && px.log.some((l) => l === 'GET http://intranet.grid.test/'), [px.log, await app.evaluate('oc.browser.state()')]);

    // ---------- A changed file counts at once ----------
    save({ caFile: '~/not-there.pem', offline: true });
    await app.evaluate(`window.__oc_debug.settings.open('network-proxy')`);
    await until(async () => /^None/.test(await desc('network-proxy')), 15_000);
    check('without network.proxy the card follows, no restart', /^None/.test(await desc('network-proxy')), await desc('network-proxy'));
    check('a certificate file that is not there is said', /network\.caFile cannot be used: there is no file .*not-there\.pem/.test(await problem('network-ca')), await problem('network-ca'));
    check('offline is said, with what it does not stop', /MCP servers still connect\./.test(await desc('network-offline')), await desc('network-offline'));
    await app.click('#sp-row-network-check button');
    await until(async () => (await results()).length === 6 && (await app.text('#sp-row-network-check button')).trim() === 'Check', 40_000);
    const off = await results();
    check('… Check connections leaves the internet alone and says why', ['Tavily', 'Updates'].every((n) => off.find((r) => r.name.includes(n)).chip === 'Not tried' && /network\.offline is on/.test(off.find((r) => r.name.includes(n)).desc)), off);
    check('… and a server that is not found is said with its name', /^Could not reach mcp\.grid\.test: this (Mac|machine) does not find that name/.test(off.find((r) => r.name.includes('tickets')).problem), off.find((r) => r.name.includes('tickets')));
    await app.evaluate(`document.querySelector('#sp-row-network-proxy').closest('.sp-group').scrollIntoView({ block: 'start' })`);
    await app.screenshotThemes(path.join(shots, 'network-offline'));
    await app.evaluate(`window.__oc_debug.settings.open('checkForUpdates')`);
    await sleep(500);
    check('General says why there is no update check', /not checked, because network\.offline is on/.test(await desc('checkForUpdates')), await desc('checkForUpdates'));
    const errors = app.errors();
    check('no error in the window', !errors.length, errors);
  } catch (err) {
    check(`no crash: ${err.stack}`, false);
  } finally {
    await app?.close();
    await Promise.all([site.close(), page.close(), px.close()]);
    fs.rmSync(ca.dir, { recursive: true, force: true });
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
