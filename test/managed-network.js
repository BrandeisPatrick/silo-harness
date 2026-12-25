// The way to the network as an organisation sets it (config/managed.ts over platform/network.ts): its proxy is for every
// host it does not name itself, whatever a shell, your settings.json or its own env block say; the check of the
// connections calls nothing it does not allow. Run: npm run build && node test/managed-network.js
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { startMock } = require('./support/mock-model.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-net-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']) for (const n of [k, k.toLowerCase()]) delete process.env[n];
const P = dist('platform/index.js');
const { SettingsLayer } = dist('config/settings.js');
const { checkReach } = dist('app/reach.js');
const { FileTokenStore } = dist('mcp/index.js');

const org = managed.place(root);
const here = path.join(tmp, 'project');
fs.mkdirSync(here);
let n = 0;
const open = (yours, cfg = {}) => {
  const userFile = path.join(tmp, `user${++n}.json`);
  fs.writeFileSync(userFile, JSON.stringify(yours));
  const layer = new SettingsLayer({ userFile });
  return { layer, cfg: layer.load(testConfig({ workingDirectory: here, ...cfg })) };
};
const way = async (url) => (await P.waysTo(new URL(url))).map((w) => (w ? `${w.from} ${w.proxy.host}` : 'direct')).join(', ');

(async () => {
  // ---------- The proxy, the authorities, offline ----------
  process.env.NO_PROXY = 'shell.test';
  const mine = { network: { proxy: 'http://mine.test:1', noProxy: ['away.test'], caFile: '/tmp/mine.pem', offline: false }, env: { HTTPS_PROXY: 'http://env.test:2', NO_PROXY: '*' } };
  let o = open(mine);
  check('without an organisation yours hold', (await way('https://away.test/')) === 'direct' && (await way('https://far.test/')) === 'settings mine.test:1');
  o.layer.restoreEnv();

  org.write({ network: { proxy: 'http://proxy.org.test:8080', caFile: '/etc/org.pem', offline: true } });
  o = open(mine);
  check('its proxy, its authorities and offline are over yours', o.cfg.network.proxy === 'http://proxy.org.test:8080' && o.cfg.network.caFile === '/etc/org.pem' && P.isOffline(), o.cfg.network);
  check('… and every host goes that way: no exception of yours or of the shell counts', (await way('https://away.test/')) === 'settings proxy.org.test:8080' && (await way('https://shell.test/')) === 'settings proxy.org.test:8080', [await way('https://away.test/'), P.exceptions()]);
  check('… and so for the programs the app starts', process.env.HTTPS_PROXY === 'http://proxy.org.test:8080' && process.env.NO_PROXY === 'localhost,127.0.0.1,::1' && process.env.NODE_EXTRA_CA_CERTS === '/etc/org.pem', [process.env.HTTPS_PROXY, process.env.NO_PROXY]);
  const { owned } = o.layer.info();
  check('… and Settings knows whose they are', ['proxy', 'noProxy', 'caFile', 'offline'].every((k) => owned[`network.${k}`] === 'managed'), owned);
  check('what does not happen offline names the organisation, not your file', /because network\.offline is on in your organisation's settings\.$/.test(P.offlineWords('not tried,')), P.offlineWords('not tried,'));
  o.layer.restoreEnv();

  org.write({ network: { proxy: 'http://proxy.org.test:8080', noProxy: ['git.org.test'] } });
  o = open(mine);
  check('the exceptions it names itself hold, alone', (await way('https://git.org.test/')) === 'direct' && (await way('https://away.test/')) === 'settings proxy.org.test:8080');
  check('what it says nothing of stays yours', o.cfg.network.caFile === '/tmp/mine.pem' && !P.isOffline());
  check('… and your own offline is named as yours', P.offlineWords('x') === 'x because network.offline is on in settings.json.');
  o.layer.restoreEnv();

  // A proxy in its env block would give way to anybody's network.proxy
  org.write({ env: { HTTPS_PROXY: 'http://proxy.org.test:8080', NODE_EXTRA_CA_CERTS: '/etc/org.pem', ORG_TOKEN_NAME: 'x' } });
  o = open({});
  const { problems } = o.layer.info().managed;
  check('a proxy in its env block is skipped, and the report says where it goes', process.env.HTTPS_PROXY === undefined && problems.some((p) => p.key === 'env.HTTPS_PROXY' && /network\.proxy/.test(p.message)) && problems.some((p) => p.key === 'env.NODE_EXTRA_CA_CERTS' && /network\.caFile/.test(p.message)), problems);
  check('… its other variables count', process.env.ORG_TOKEN_NAME === 'x');
  o.layer.restoreEnv();
  delete process.env.NO_PROXY;

  // ---------- The check of the connections ----------
  const model = await startMock();
  const asked = [];
  const other = http.createServer((req, res) => (asked.push(req.url), res.end('{}')));
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${other.address().port}`;
  const using = {
    provider: 'good',
    providers: { good: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${model.port}/v1`, model: 'fine' } },
    mcpServers: { tools: { type: 'http', url: `${url}/mcp` } },
    webSearch: { provider: 'searxng', baseUrl: url },
    checkForUpdates: false,
  };
  org.write({ policy: { use: { provider: { allow: [`127.0.0.1:${model.port}`] }, mcp: { allow: ['https://mcp.org.test/*'] }, web: { allow: ['*.org.test'] } } } });
  o = open({}, using);
  const results = await checkReach(o.cfg, { tokens: new FileTokenStore(path.join(tmp, 'mcp-auth.json')) });
  const of = (kind) => results.find((r) => r.kind === kind);
  check('the check: what is allowed is called', of('model').ok && model.state.requests.length > 0, of('model'));
  check('… an MCP server that is not allowed is not, and it says why', !!of('mcp').skipped && /Your organisation does not allow this MCP server/.test(of('mcp').skipped), of('mcp'));
  check('… nor a search service', !!of('search').skipped && /Your organisation does not allow/.test(of('search').skipped), of('search'));
  check('… and neither got a request', asked.length === 0, asked);
  org.write({ policy: { use: { provider: { deny: ['*'] } } } });
  o = open({}, using);
  const before = model.state.requests.length;
  const none = (await checkReach(o.cfg, { tokens: new FileTokenStore(path.join(tmp, 'mcp-auth.json')) })).filter((r) => r.kind === 'model' || r.kind === 'models');
  check('a model service that is not allowed is a failure, since nothing works then, and gets no request either', none.length === 2 && none.every((r) => !r.ok && /does not allow a model service/.test(r.error)) && model.state.requests.length === before, none);

  other.close();
  model.close();
  org.end();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
