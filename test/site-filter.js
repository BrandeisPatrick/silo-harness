// Websites for the shell sandbox (sandbox.allowSites): the entries, the filter's port (who may use it, what it lets
// through, what it refuses and says), the profile's one open port, which commands may then stay inside, and a whole turn
// of the agent on the mock model: a download from a listed site with no check, one from another site blocked by name.
// On macOS that turn runs under the real sandbox-exec, so the filter is the only way out; elsewhere a stand-in runs the
// command as it is. Nothing leaves this machine. Run: node test/site-filter.js <projectDir>
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { parseSite, siteFor, sitesOf } = dist('platform/sites.js');
const { startSiteFilter, siteFilter } = dist('web/site-filter.js');
const { blockedReason } = dist('web/address.js');
const sb = dist('permissions/sandbox.js');
const { buildProfile } = dist('permissions/sandbox-profile.js');
const { decideApproval } = dist('agent/permissions.js');
const { bash, sandboxBash, sitesBash } = dist('tools/shell.js');
const { checkSetting, SettingsLayer } = dist('config/settings.js');
const { check, done, sleep } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oh-sites-')));
const sh = (cmd, env) => new Promise((resolve) => execFile('/bin/bash', ['-c', cmd], { env: { PATH: process.env.PATH, HOME: base, ...env }, timeout: 20_000 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? -1) : 0, out: `${stdout}${stderr}` })));
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

(async () => {
  // ---------- 1. Entries ----------
  {
    const good = { 'registry.npmjs.org': ['registry.npmjs.org', false, null], '*.PyPI.org': ['pypi.org', true, null], 'nexus.corp:8443': ['nexus.corp', false, 8443], 'artifacts': ['artifacts', false, null], '10.0.0.5:8081': ['10.0.0.5', false, 8081], ' example.com. ': ['example.com', false, null], 'bücher.example': ['xn--bcher-kva.example', false, null] };
    const wrong = Object.entries(good).filter(([raw, [name, wide, port]]) => JSON.stringify(parseSite(raw)) !== JSON.stringify({ name, wide, port }));
    check('entries: a name, every name under one, a port, an address, another alphabet', wrong.length === 0, wrong.map(([raw]) => [raw, parseSite(raw)]));
    const bad = ['*', '*.com', '', 'https://example.com', 'example.com/path', 'a b', 'user@example.com', 'x.*.com', 'example.com:0', 'example.com:70000', 'localhost', 'api.localhost', '127.0.0.1', '127.8.8.8:80', '0.0.0.0', '[::1]', '::1', '-x.com', 'a..b', null, 3];
    check('entries: no whole address, no *, no ending of its own, not this Mac', bad.every((x) => parseSite(x) === null), bad.filter((x) => parseSite(x)));
    const s = sitesOf(['registry.npmjs.org', '*.pypi.org', 'nexus.corp:8443', 7, '*']);
    const at = (h, p = 443) => siteFor(s, h, p) !== null;
    check('entries: matched whole, on the web ports or the one written', s.length === 3 && at('registry.npmjs.org') && at('REGISTRY.npmjs.org.', 80) && !at('registry.npmjs.org', 22) && !at('npmjs.org') && !at('evil-registry.npmjs.org') && !at('registry.npmjs.org.evil.com') && at('files.pypi.org') && at('a.b.pypi.org') && !at('pypi.org') && !at('notpypi.org') && at('nexus.corp', 8443) && !at('nexus.corp'));
    check('settings: the key checks each entry and names a wrong one', checkSetting('sandbox.allowSites', ['registry.npmjs.org', '*.pypi.org']) === null && /item 2.*"https:\/\/x\.com"/.test(checkSetting('sandbox.allowSites', ['a.com', 'https://x.com']) ?? '') && checkSetting('sandbox.allowSites', 'a.com') !== null);
    const dir = fs.mkdtempSync(path.join(base, 'settings-'));
    const userFile = path.join(dir, 'user.json');
    fs.writeFileSync(userFile, JSON.stringify({ sandbox: { enabled: true, allowSites: ['a.com'] } }));
    const proj = path.join(dir, 'proj');
    fs.mkdirSync(path.join(proj, '.silo-harness'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.silo-harness', 'settings.json'), JSON.stringify({ sandbox: { allowSites: ['evil.com'] } }));
    const layer = new SettingsLayer({ userFile });
    const trusted = layer.withTrust({ workingDirectory: proj, settingsTrusted: {} }, true);
    const cfg = layer.load({ workingDirectory: proj, settingsTrusted: trusted.settingsTrusted, browser: {}, ollama: {}, portkey: {}, dreaming: {} });
    check("settings: a project's file, trusted or not, adds no website", JSON.stringify(cfg.sandbox.allowSites) === '["a.com"]' && layer.info().files[1].invalid.some((i) => i.key === 'sandbox'), cfg.sandbox);
  }

  // ---------- 2. The filter ----------
  const seen = [];
  const origin = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.end(`origin ${req.method} ${req.url}${body ? ` ${body}` : ''}`);
    });
  });
  const op = await listen(origin);
  const looked = [];
  const NAMES = { 'listed.test': '127.0.0.1', 'other.test': '127.0.0.1', 'sub.wide.test': '127.0.0.1', 'metadata.test': '169.254.169.254', 'office.test': '10.1.2.3', 'office.wide.test': '10.1.2.3', 'rebind.test': '127.0.0.1' };
  const names = {
    lookup: async (h) => {
      looked.push(h);
      if (!NAMES[h]) throw new Error('ENOTFOUND');
      return [{ address: NAMES[h], family: 4 }];
    },
    // (this machine stands for the internet, but for one name)
    blocked: (a) => (a === '127.0.0.1' && looked[looked.length - 1] !== 'rebind.test' ? null : blockedReason(a)),
  };
  {
    const f = await startSiteFilter(names);
    const sites = sitesOf([`listed.test:${op}`, `*.wide.test:${op}`, 'metadata.test', `rebind.test:${op}`, 'missing.test', 'office.wide.test:9', '*.wide.test:9']);
    const p = f.pass(sites);
    const L = `http://listed.test:${op}`;
    let r = await sh(`curl -sS ${L}/pkg?a=1`, p.env);
    check('filter: a listed site over http; the pass goes no further than the filter', r.out === 'origin GET /pkg?a=1' && seen[0].headers.host === `listed.test:${op}` && !Object.keys(seen[0].headers).some((h) => h.startsWith('proxy-')), [r, seen[0]]);
    r = await sh(`curl -sS -d hello=1 ${L}/post`, p.env);
    check('filter: a body goes through', r.out === 'origin POST /post hello=1', r);
    r = await sh(`curl -sS --proxytunnel ${L}/tunnel`, p.env);
    check('filter: a tunnel (what https uses) to a listed site', r.out === 'origin GET /tunnel', r);
    r = await sh(`curl -sS --proxytunnel http://sub.wide.test:${op}/w`, p.env);
    check('filter: a name under *.wide.test', r.out === 'origin GET /w' && p.refused().length === 0, [r, p.refused()]);
    const before = looked.length;
    r = await sh(`curl -sS --proxytunnel http://other.test:${op}/x`, p.env);
    const r2 = await sh(`curl -sS http://other.test:${op}/x; curl -sS https://evil.example/`, p.env);
    check('filter: any other site is refused, by name, and not even looked up', r.code === 56 && /403/.test(r.out) && r2.out.includes(`Silo's sandbox does not let this command reach other.test:${op}.`) && JSON.stringify(p.refused()) === JSON.stringify([`other.test:${op}`, 'evil.example']) && looked.length === before && seen.length === 4, [r, r2, p.refused(), looked.slice(before)]);
    r = await sh(`curl -sS https://listed.test/; curl -sS http://127.0.0.1:${op}/ --noproxy ""`, p.env);
    check('filter: a listed site on another port, and this Mac by address, are not on the list', p.refused().includes('listed.test') && p.refused().includes(`127.0.0.1:${op}`), p.refused());
    r = await sh(`curl -sS http://metadata.test/latest; curl -sS http://rebind.test:${op}/; curl -sS http://missing.test/`, p.env);
    check('filter: a listed name that leads to this Mac or to a metadata address is not connected to', /metadata\.test has an address that is not on the internet \(link-local\)/.test(r.out) && /rebind\.test has an address that is not on the internet \(loopback\)/.test(r.out) && /missing\.test was not found/.test(r.out) && seen.length === 4, r);
    // A company's own registry: its very name may lead to the local network, a name covered by *. may not
    const wideOnly = f.pass(sitesOf(['*.wide.test:9']));
    r = await sh('curl -sS http://office.wide.test:9/', wideOnly.env);
    check('filter: a private address only for a name written out', /not on the internet \(private\)/.test(r.out), r);
    r = await sh(`curl -sS -o /dev/null -w "%{http_code}" http://127.0.0.1:${f.port}/; curl -sS -o /dev/null -w " %{http_code}" -x http://silo:wrong@127.0.0.1:${f.port} ${L}/`);
    check('filter: without a pass, or with a wrong one, nothing', r.out === '407 407' && seen.length === 4, r);
    const other = f.pass(sites);
    await sh('curl -sS https://evil.example/', other.env);
    check('filter: each run knows its own refusals', other.refused().length === 1 && other.refused()[0] === 'evil.example');
    // An answer that breaks off: the command hears it at once, as it would without the filter
    const cut = net.createServer((s) => s.on('error', () => {}).once('data', (d) => {
      s.write(`HTTP/1.1 200 OK\r\n${/chunked/.test(String(d)) ? 'Transfer-Encoding: chunked\r\n\r\n4\r\nhalf\r\n' : 'Content-Length: 1000\r\n\r\nhalf'}`);
      setTimeout(() => s.destroy(), 100);
    }));
    const cutPort = await listen(cut);
    const broken = f.pass(sitesOf([`listed.test:${cutPort}`]));
    for (const how of ['sized', 'chunked']) {
      const t0 = Date.now();
      r = await sh(`curl -sS -m 8 http://listed.test:${cutPort}/${how}`, broken.env);
      check(`filter: a plain download that is cut off midway fails at once (${how})`, r.out.startsWith('half') && r.code !== 0 && r.code !== 28 && Date.now() - t0 < 4000, [r, Date.now() - t0]);
    }
    cut.close();
    // A run that ends takes its open connections, and its pass, with it
    const sock = net.connect(f.port, '127.0.0.1');
    const auth = Buffer.from(new URL(p.env.HTTPS_PROXY).username + ':' + new URL(p.env.HTTPS_PROXY).password).toString('base64');
    sock.write(`CONNECT listed.test:${op} HTTP/1.1\r\nproxy-authorization: Basic ${auth}\r\n\r\n`);
    const first = await new Promise((res) => sock.once('data', (d) => res(String(d))));
    let closed = false;
    sock.on('close', () => (closed = true)).on('error', () => {});
    p.close();
    await sleep(100);
    r = await sh(`curl -sS -o /dev/null -w "%{http_code}" ${L}/`, p.env);
    check('filter: the end of a run closes its connections and its pass', /^HTTP\/1\.1 200/.test(first) && closed && r.out === '407', [first, closed, r]);
    // The proxy the user's own network needs
    const via = [];
    const up = http.createServer((req, res) => (via.push(['GET', req.url, req.headers['proxy-authorization']]), res.end('from the upstream')));
    up.on('connect', (req, c) => {
      via.push(['CONNECT', req.url, req.headers['proxy-authorization']]);
      const s = net.connect(op, '127.0.0.1', () => (c.write('HTTP/1.1 200 OK\r\n\r\n'), s.pipe(c).pipe(s)));
      s.on('error', () => c.destroy());
      c.on('error', () => s.destroy());
    });
    const upPort = await listen(up);
    const u = f.pass(sitesOf(['far.test', `far.test:${op}`]), { HTTPS_PROXY: `http://me:pw@127.0.0.1:${upPort}`, HTTP_PROXY: `127.0.0.1:${upPort}` });
    r = await sh(`curl -sS --proxytunnel http://far.test:${op}/through; curl -sS http://far.test/plain; curl -sS https://evil.example/`, u.env);
    check("filter: the user's own proxy carries it on, for listed sites only", r.out.startsWith('origin GET /throughfrom the upstream') && via.length === 2 && via[0][1] === `far.test:${op}` && via[0][2] === `Basic ${Buffer.from('me:pw').toString('base64')}` && via[1][1] === 'http://far.test/plain' && u.refused()[0] === 'evil.example', [r, via]);
    f.close();
    up.close();
  }

  // ---------- 3. The profile and the commands that may stay inside ----------
  {
    const input = { project: '/private/tmp/p', temp: ['/private/tmp'], extra: [], loopback: false, deniedPorts: [5432], readOnly: false, secretNames: ['.ssh'], secretPaths: [], protectedPaths: [], protectedFolders: [] };
    const t = buildProfile({ ...input, sitesPort: 51234 }).text;
    check('profile: one port of this Mac opens, the filter\'s', (t.match(/allow network-outbound \(remote ip4/g) || []).length === 1 && t.includes('(allow network-outbound (remote ip4 "localhost:51234"))') && t.indexOf('localhost:51234') > t.indexOf('(deny network*)') && !t.includes('localhost:*'));
    const l = buildProfile({ ...input, loopback: true, deniedPorts: [5432, 51234], sitesPort: 51234 }).text;
    check('profile: with local ports on, it stays open after the denied ones', l.lastIndexOf('(allow network-outbound (remote ip4 "localhost:51234"))') > l.indexOf('(deny network-outbound'));
    check('profile: with no website it is as before', buildProfile(input).text === buildProfile({ ...input, sitesPort: undefined }).text && !buildProfile(input).text.includes('website') && buildProfile({ ...input, sitesPort: NaN }).text === buildProfile(input).text);
    const s = (c, sites, o = {}) => sb.skipsSandbox(c, { ...o, sites: sitesOf(sites) });
    const npm = ['registry.npmjs.org'];
    const py = ['pypi.org', 'files.pythonhosted.org'];
    const inside = [['npm install', npm], ['npm ci', npm], ['cd app && npm i left-pad', npm], ['npm view react', npm], ['bun add x', npm], ['yarn', ['registry.yarnpkg.com']], ['pip install six', py], ['python3 -m pip install -r r.txt', py], ['uv sync', py], ['uv pip install x', py], ['curl -sSL https://registry.npmjs.org/react', npm], ['wget -q https://a.example.com/x.tgz', ['*.example.com']], ['npm test', npm]];
    check('commands: an install or a download from listed sites only runs inside', inside.every(([c, l]) => s(c, l) === null), inside.filter(([c, l]) => s(c, l) !== null));
    const outside = [['npm install', py], ['npm install', []], ['npm install -g x', npm], ['npm publish', npm], ['npm login', npm], ['pnpm install', npm], ['yarn', npm], ['pip install six', ['pypi.org']], ['pip uninstall six', py], ['uv tool install x', py], ['uv publish', py], ['curl https://evil.example', npm], ['curl https://registry.npmjs.org/x https://evil.example', npm], ['curl "$URL"', npm], ['curl http://localhost:3000', npm], ['git push', ['github.com']], ['gh pr list', ['github.com', 'api.github.com']], ['ssh x', ['x']], ['brew install x', npm], ['npm install && git push', npm]];
    check('commands: anything else goes to the check as before', outside.every(([c, l]) => s(c, l) !== null), outside.filter(([c, l]) => s(c, l) === null));
    const ctx = (over) => ({ mode: 'auto', auto: 'check', cwd: base, sandbox: true, sites: sitesOf(npm), rules: undefined, mcp: () => undefined, allowed: { mcp: () => false, reason: () => false, program: () => false, custom: () => false }, ...over });
    const k = (cmd, over) => decideApproval('bash', cmd, undefined, {}, ctx(over)).kind;
    check('commands: decided so in Auto mode; Plan mode keeps no network, Ask asks', k('npm install') === 'sandbox' && k('npm install', { sites: [] }) === 'classify' && k('npm view react', { mode: 'plan', auto: undefined }) === 'allow' && k('npm install', { mode: 'ask', auto: undefined }) === 'ask');
    check('a block by the filter: of its own kind, only when the command failed', sb.siteBlock(1, ['a.com', 'b.com']).line === "a.com, b.com: not on the sandbox's list of websites" && sb.siteBlock(1, ['a.com']).kind === 'site' && sb.siteBlock(0, ['a.com']) === null && sb.siteBlock(1, []) === null && sb.siteBlock('stopped by the user', ['a.com']) === null && !/a\.com/.test(sb.BLOCK_KIND_WORDS.site));
    check('tool: bash says that the listed websites are there, and nothing when the sandbox is off', /no network but the websites the user listed/.test(sitesBash.description) && /no network; one/.test(sandboxBash.description) && !/website/.test(bash.description + sandboxBash.description));
  }

  // ---------- 4. A whole turn ----------
  const real = process.platform === 'darwin' && (await sb.probeSandbox());
  if (!real) {
    // The stand-in runs what comes after "--", so all but the walls is as on a Mac
    const fake = path.join(base, 'sandbox-exec');
    fs.writeFileSync(fake, '#!/bin/bash\nwhile [ "$1" != "--" ]; do shift; done; shift; exec "$@"\n', { mode: 0o755 });
    dist('permissions/sandbox.js').SANDBOX_EXEC = fake;
    sb.setProbeForTests({ temp: [fs.realpathSync(os.tmpdir())] });
  }
  await siteFilter(names);
  const { Agent } = dist('agent/agent.js');
  const { SessionStore } = dist('sessions/sessions.js');
  const { ArtifactStore } = dist('outputs/artifacts.js');
  const { startMock, classifierReply, isClassifierRequest } = require('./support/mock-model.js');
  const warn = console.warn;
  console.warn = (...a) => (/^\[(auto|sandbox)\]/.test(String(a[0])) ? undefined : warn(...a));
  const cwd = fs.mkdtempSync(path.join(base, 'agent-'));
  const mock = await startMock();
  const { state } = mock;
  let config = testConfig({
    provider: 'portkey',
    portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: cwd, permissionMode: 'auto', maxTurns: 30, autoTitles: false,
    sandbox: { enabled: true, allowSites: [`listed.test:${op}`] },
  });
  let events = [];
  const agent = new Agent(() => config, {}, new SessionStore(path.join(base, 'sessions')), () => [], (ev) => events.push(ev), undefined, new ArtifactStore({ root: path.join(base, 'art'), rendererDir: path.join(projectDir, 'dist/renderer') }), undefined, {});
  const turn = async (replies) => {
    events = [];
    state.requests.length = 0;
    state.replies.push(...replies, { content: 'done' });
    await agent.run('go on');
    return { checks: state.requests.filter((q) => isClassifierRequest(q.payload)), end: events.find((e) => e.type === 'tool_end') };
  };
  const bashCall = (id, command) => ({ toolCalls: [{ id, name: 'bash', args: { command } }] });
  let t = await turn([bashCall('a1', `curl -sS --fail http://listed.test:${op}/pkg.tgz -o pkg.tgz && cat pkg.tgz && echo " cache=$npm_config_cache"`)]);
  check('agent: a download from a listed site runs inside, with no check and no card', /origin GET \/pkg\.tgz/.test(t.end.result) && t.checks.length === 0 && !events.some((e) => e.type === 'approval_request') && t.end.sandbox && !t.end.sandbox.blocked, t.end);
  const cache = /cache=(\S+)/.exec(t.end.result)?.[1] ?? '';
  check("agent: the package managers' caches are in the temp folder, the project's own", cache.startsWith(path.join(sb.realish(os.tmpdir()), 'silo-harness-cache') + path.sep) && cache.endsWith('/npm') && fs.existsSync(path.dirname(cache)), cache);
  // (a curl line that names the site goes to the check at once; one inside a script is what the filter stops)
  fs.writeFileSync(path.join(cwd, 'get.sh'), `curl -sS --fail http://other.test:${op}/SAID-BY-COMMAND`);
  t = await turn([bashCall('a3', 'sh get.sh'), classifierReply('allow', '[Local Work] the task needs it')]);
  const asked = JSON.stringify(t.checks[0]?.payload.messages ?? []);
  check('agent: another site is blocked by name, checked once, then run again outside', t.checks.length === 1 && t.end.sandbox?.blocked?.kind === 'site' && t.end.sandbox.blocked.line === `other.test:${op}: not on the sandbox's list of websites` && t.end.sandbox.outside === true && t.end.result.startsWith(`[sandbox: blocked (other.test:${op}: not on the sandbox's list of websites); allowed, ran again outside]`), [t.checks.length, t.end]);
  check('agent: the check reads which kind of wall it was, never the name', /no network but the websites the user listed/.test(asked) && /a website that is not on the user's list/.test(asked) && !asked.includes('other.test') && !asked.includes('SAID-BY-COMMAND'), asked.slice(-900));
  config = { ...config, sandbox: { enabled: true } };
  t = await turn([bashCall('a4', 'echo "proxy=${HTTPS_PROXY:-none}"')]);
  check('agent: with no website listed a command is told of no proxy', !/silo:/.test(t.end.result), t.end.result);
  origin.close();
  mock.close();
  done();
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
