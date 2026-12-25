// The way to the network (src/main/platform/network*.ts), headless: the proxy from the settings, the environment and the
// system, the hosts that need none, a company's certificate authority, a client certificate, and the words when one of
// them is wrong. The servers, the authority and the proxies are made here; nothing outside this machine is asked.
// Run: npm run build && node test/network.js
const { execFile, execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { check, done, same, sleep } = require('./support/check.js');
const lab = require('./support/net-lab.js');
const P = dist('platform/index.js');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-network-'));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(scratch, 'config');

const text = async (url, init) => (await P.netFetch(url, init)).text();
/** What a failed request says */
const words = (url, init) => P.netFetch(url, init).then(() => 'it worked', (err) => P.networkMessage(err) ?? `raw: ${err.cause?.code ?? err.message}`);

(async () => {
  // ---------- Which way ----------
  {
    const on = (list, host, port = 443) => P.exempt(list, host, port);
    check('no proxy: a name covers itself and what is under it, with or without a dot or a star', on(['grid.test'], 'grid.test') && on(['grid.test'], 'a.b.grid.test') && on(['.grid.test'], 'a.grid.test') && on(['*.grid.test'], 'a.grid.test') && !on(['grid.test'], 'mygrid.test'));
    check('no proxy: a port narrows it', on(['grid.test:8443'], 'grid.test', 8443) && !on(['grid.test:8443'], 'grid.test', 443));
    check('no proxy: addresses and ranges', on(['10.0.0.0/8'], '10.2.3.4') && !on(['10.0.0.0/8'], '11.2.3.4') && on(['192.168.1.9'], '192.168.1.9') && on(['fd00::/8'], '[fd12::1]') && !on(['10.0.0.0/8'], 'ten.grid.test') && !on(['10.0.0.0/99'], '10.2.3.4'));
    check('no proxy: * is every host', on(['*'], 'anything.example'));
    check('loopback, in every form', ['localhost', 'app.localhost', '127.0.0.1', '127.8.8.8', '[::1]', '0.0.0.0', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]'].every(P.isLoopback) && !['128.0.0.1', 'localhost.example', '10.0.0.1', '[fd00::1]'].some(P.isLoopback));

    const way = async (url) => (await P.waysTo(new URL(url))).map((w) => (w ? `${w.from} ${w.proxy.href}` : 'direct')).join(', ');
    process.env.HTTPS_PROXY = 'http://env.test:1';
    process.env.http_proxy = 'env.test:2';
    process.env.NO_PROXY = 'near.test';
    P.useNetwork(undefined);
    check('the environment: one proxy for https, one for http, and the exceptions', (await way('https://far.test/')) === 'environment http://env.test:1/' && (await way('http://far.test/')) === 'environment http://env.test:2/' && (await way('https://a.near.test/')) === 'direct');
    P.useNetwork({ proxy: 'http://own.test:3', noProxy: ['mine.test'] });
    check("the settings win over it, and their exceptions over its own", (await way('https://far.test/')) === 'settings http://own.test:3/' && (await way('https://mine.test/')) === 'direct' && (await way('https://near.test/')) === 'settings http://own.test:3/');
    P.useNetwork({ proxy: 'http://own.test:3' });
    check('a proxy of the settings without exceptions of its own keeps those of the environment', (await way('https://near.test/')) === 'direct');
    P.useNetwork({ proxy: 'none' });
    check('"none": straight, whatever else is set', (await way('https://far.test/')) === 'direct' && P.proxyInUse().from === 'off');
    P.useNetwork({});
    const asked = [];
    P.useSystemProxy(async (url) => (asked.push(url), 'PROXY sys.test:8; HTTPS safe.test:9; SOCKS5 no.test:1; DIRECT'));
    check('the system is not asked while the environment names a proxy', (await way('https://far.test/')) === 'environment http://env.test:1/' && !asked.length);
    for (const k of ['HTTPS_PROXY', 'http_proxy', 'NO_PROXY']) delete process.env[k];
    check("without one it is, and its list is kept in order (a SOCKS proxy left out)", (await way('https://far.test/x')) === 'system http://sys.test:8/, system https://safe.test:9/, direct' && same(asked, ['https://far.test/x']), asked);
    check('loopback goes to nobody, and nobody is asked', (await way('http://127.0.0.1:11434/')) === 'direct' && (await way('http://localhost:1/')) === 'direct' && asked.length === 1);
    P.useSystemProxy(async () => { throw new Error('no answer'); });
    check('a system that does not answer: straight', (await way('https://far.test/')) === 'direct');
    P.useSystemProxy(null);
    check('nothing set: straight', (await way('https://far.test/')) === 'direct');
  }

  const ca = lab.authority();
  const cert = ca.sign('llm.grid.test', ['DNS:llm.grid.test', 'DNS:localhost', 'IP:127.0.0.1']);
  const site = await lab.server((req, body) => ({ path: req.url, host: req.headers.host, sent: body }), cert);
  const plain = await lab.server((req, body) => (req.url === '/go' ? { status: 307, headers: { location: `http://localhost:${plain.port}/there` }, body: '' } : { path: req.url, host: req.headers.host, sent: body, leaked: req.headers['proxy-authorization'] ?? null }));
  const here = `https://localhost:${site.port}`;

  // ---------- Certificates ----------
  P.useNetwork({});
  const unknown = await words(`${here}/`);
  check('an authority nobody here knows: named, with what to do', /^Could not reach localhost:\d+: its certificate is signed by "Grid Internal CA", a certificate authority this (Mac|machine) does not know\. Set network\.caFile in settings\.json/.test(unknown), unknown);
  P.useNetwork({ caFile: path.join(scratch, 'gone.pem') });
  check('a file that is not there is said', /network\.caFile is set, but there is no file .*gone\.pem\.$/.test(await words(`${here}/`)), await words(`${here}/`));
  fs.writeFileSync(path.join(scratch, 'not.pem'), 'hello');
  P.useNetwork({ caFile: path.join(scratch, 'not.pem') });
  check('so is one without a certificate', /holds no certificate that can be read/.test(await words(`${here}/`)));
  const other = lab.authority('Another CA');
  P.useNetwork({ caFile: other.file });
  check('and one with another authority', /network\.caFile \(.*\) does not hold it\.$/.test(await words(`${here}/`)));
  P.useNetwork({ caFile: ca.file });
  check('with the right file it answers, and a changed setting needs no restart', JSON.parse(await text(`${here}/a`)).path === '/a');
  const der = path.join(scratch, 'ca.cer');
  execFileSync('openssl', ['x509', '-in', ca.file, '-outform', 'der', '-out', der]);
  P.useNetwork({ caFile: der });
  check('a binary certificate (.cer) will do', JSON.parse(await text(`${here}/b`)).path === '/b');
  const swap = path.join(scratch, 'swap.pem');
  fs.copyFileSync(other.file, swap);
  P.useNetwork({ caFile: swap });
  const before = await words(`${here}/`);
  fs.copyFileSync(ca.file, swap);
  check('a file that changes is read again', /does not hold it/.test(before) && JSON.parse(await text(`${here}/c`)).path === '/c', before);
  P.useNetwork({});
  process.env.NODE_EXTRA_CA_CERTS = ca.file;
  check('NODE_EXTRA_CA_CERTS counts, also when it was set after the start', JSON.parse(await text(`${here}/d`)).path === '/d' && P.extraCa().from === 'NODE_EXTRA_CA_CERTS');
  delete process.env.NODE_EXTRA_CA_CERTS;
  check('and is gone when it is unset', /does not know/.test(await words(`${here}/`)));
  {
    // The system's own list (here the file OpenSSL is pointed to), in a process of its own, as it is read once
    const script = `const P=require(${JSON.stringify(path.join(projectDir, 'dist/main/platform/index.js'))});P.netFetch(${JSON.stringify(`${here}/system`)}).then((r)=>r.json()).then((r)=>console.log(r.path),(e)=>console.log(P.networkMessage(e)))`;
    const said = await new Promise((resolve) => execFile(process.execPath, ['-e', script], { env: { ...process.env, SSL_CERT_FILE: ca.file, NODE_OPTIONS: '' } }, (_e, out) => resolve(out.trim())));
    check("an authority the system trusts is known without a setting", process.platform !== 'linux' || said === '/system', said);
  }
  P.useNetwork({ caFile: ca.file });
  {
    const old = await lab.server(() => ({}), ca.sign('localhost', ['DNS:localhost'], { days: -1 }));
    const wrong = await lab.server(() => ({}), ca.sign('elsewhere.grid.test'));
    check('an expired certificate, with the day', /its certificate expired on \w{3} +\d+ .*GMT\. Tell who runs it/.test(await words(`https://localhost:${old.port}/`)), await words(`https://localhost:${old.port}/`));
    check('a certificate for another name, with the name', /its certificate is for another name \(elsewhere\.grid\.test\)/.test(await words(`https://localhost:${wrong.port}/`)));
    const notTls = await words(`https://localhost:${plain.port}/`);
    check('no https at that port', /does not answer with https there/.test(notTls), notTls);
    await old.close();
    await wrong.close();
  }

  // ---------- A client certificate ----------
  {
    const strict = await lab.server((req) => ({ who: req.socket.getPeerCertificate().subject.CN }), { ...cert, ca: ca.file, requestCert: true, rejectUnauthorized: true });
    const at = `https://localhost:${strict.port}/`;
    // Node's server just hangs up without one; openssl's says why, as most do
    const port = await lab.deadPort();
    const says = spawn('openssl', ['s_server', '-accept', String(port), '-cert', cert.cert, '-key', cert.key, '-CAfile', ca.file, '-Verify', '1', '-verify_return_error', '-quiet', '-www'], { stdio: 'ignore' });
    const why = async () => {
      for (let i = 0; ; i++) {
        const said = await words(`https://localhost:${port}/`);
        if (!/ECONNREFUSED/.test(said) || i > 100) return said;
        await sleep(50);
      }
    };
    const me = ca.sign('laptop-7');
    check('a server that asks for a client certificate: said, with the settings', /it asks for a client certificate\. Set network\.clientCert and network\.clientKey/.test(await why()), await why());
    P.useNetwork({ caFile: ca.file, clientCert: me.cert, clientKey: me.key });
    check('it gets the one that is set', JSON.parse(await text(at)).who === 'laptop-7');
    const both = path.join(scratch, 'both.pem');
    fs.writeFileSync(both, fs.readFileSync(me.cert, 'utf8') + fs.readFileSync(me.key, 'utf8'));
    P.useNetwork({ caFile: ca.file, clientCert: both });
    check('the key may be in the same file', JSON.parse(await text(at)).who === 'laptop-7');
    P.useNetwork({ caFile: ca.file, clientCert: me.cert, clientKey: cert.key });
    check('a key that does not belong to it: said when a server asks, and no other connection minds', /it asks for a client certificate, and the key in .* does not belong to/.test(await why()) && JSON.parse(await text(`${here}/e`)).path === '/e', await why());
    const locked = path.join(scratch, 'locked.key');
    execFileSync('openssl', ['pkey', '-in', me.key, '-aes256', '-passout', 'pass:secret', '-out', locked]);
    P.useNetwork({ caFile: ca.file, clientCert: me.cert, clientKey: locked });
    check('nor one with a password', /has a password/.test(await why()), await why());
    const stranger = other.sign('nobody');
    P.useNetwork({ caFile: ca.file, clientCert: stranger.cert, clientKey: stranger.key });
    check('one the server does not take', /did not accept the client certificate in network\.clientCert/.test(await why()), await why());
    says.kill();
    await strict.close();
  }

  // ---------- Through a proxy ----------
  {
    const px = await lab.proxy({ hosts: { 'llm.grid.test': site.port, 'plain.grid.test': plain.port }, auth: 'ann:p@ss word', refuse: (h) => (h === 'games.grid.test' ? 403 : 0) });
    const withLogin = px.url.replace('//', '//ann:p%40ss%20word@');
    P.useNetwork({ proxy: withLogin, caFile: ca.file });
    const r = JSON.parse(await text('https://llm.grid.test/v1/x?y=1', { method: 'POST', body: 'hi' }));
    check('https goes through a tunnel, the name looked up at the proxy', r.path === '/v1/x?y=1' && r.host === 'llm.grid.test' && r.sent === 'hi' && same(px.log, ['CONNECT llm.grid.test:443']), [r, px.log]);
    px.log.length = 0;
    const p = JSON.parse(await text('http://plain.grid.test/z', { method: 'POST', body: 'yo', headers: { 'x-mine': '1' } }));
    check('plain http is asked of the proxy whole', p.path === '/z' && p.host === 'plain.grid.test' && p.sent === 'yo' && same(px.log, ['POST http://plain.grid.test/z']), [p, px.log]);
    px.log.length = 0;
    const moved = JSON.parse(await text('http://plain.grid.test/go'));
    check('each hop of a redirect finds its own way: the second, to this machine, straight and without the password', moved.path === '/there' && moved.leaked === null && same(px.log, ['GET http://plain.grid.test/go']), [moved, px.log]);
    px.log.length = 0;
    await text(`${here}/local`);
    await text(`http://127.0.0.1:${plain.port}/local`);
    check('this machine itself is never asked of the proxy', !px.log.length, px.log);
    {
      const { request } = dist('web/index.js');
      const host = async (url) => JSON.parse((await request(new URL(url), { signal: AbortSignal.timeout(5000), hooks: {} })).body.toString()).host;
      const got = [await host('https://llm.grid.test/w'), await host('http://plain.grid.test/w')];
      check('the web tools name the host as a browser does, without the usual port', same(got, ['llm.grid.test', 'plain.grid.test']), got);
      px.log.length = 0;
    }
    P.useNetwork({ proxy: withLogin, caFile: ca.file, noProxy: 'near.grid.test' });
    check('an exception goes straight (and its name is known only at the proxy)', /raw: ENOTFOUND|raw: EAI_AGAIN/.test(await words('https://near.grid.test/')) && !px.log.length, px.log);
    const refused = await words('https://games.grid.test/');
    check('a host the proxy does not allow', new RegExp(`^Could not reach games\\.grid\\.test through the proxy 127\\.0\\.0\\.1:${px.port}: the proxy does not allow it \\(403 Forbidden\\)`).test(refused), refused);
    check('a host the proxy does not find', /the proxy could not connect to it \(502 Bad Gateway\)/.test(await words('https://nowhere.grid.test/')));
    P.useNetwork({ proxy: px.url, caFile: ca.file });
    const login = await words('https://llm.grid.test/');
    check('a proxy that wants a password', /the proxy wants a user name and a password\. Put them in network\.proxy/.test(login), login);
    P.useNetwork({ proxy: px.url.replace('//', '//ann:wrong1234@'), caFile: ca.file });
    const bad = await words('https://llm.grid.test/');
    check('one that turns a password down, which the words do not repeat', /turned down the user name and password/.test(bad) && !/wrong1234/.test(bad) && P.hideKnown('wrong1234') === '…', bad);
    P.useNetwork({ proxy: withLogin });
    check("behind a proxy an unknown authority is named as well", /^Could not reach llm\.grid\.test: its certificate is signed by "Grid Internal CA"/.test(await words('https://llm.grid.test/')), await words('https://llm.grid.test/'));
    await px.close();
    const gone = await words('https://llm.grid.test/2');
    check('a proxy that is not there: both named, and where it is set', new RegExp(`^Could not reach llm\\.grid\\.test through the proxy 127\\.0\\.0\\.1:${px.port}: the proxy did not answer \\(ECONNREFUSED\\)\\. Check network\\.proxy`).test(gone), gone);
    check('the same for plain http', /^Could not reach plain\.grid\.test through the proxy/.test(await words('http://plain.grid.test/')));

    const safe = await lab.proxy({ hosts: { 'llm.grid.test': site.port }, tls: ca.sign('localhost', ['DNS:localhost', 'IP:127.0.0.1']) });
    P.useNetwork({ proxy: safe.url, caFile: ca.file });
    check('a proxy that is itself spoken to over TLS', JSON.parse(await text('https://llm.grid.test/s')).path === '/s' && safe.log.length === 1);

    // macOS names several, the last of them "straight": what a laptop has at home
    const dead = await lab.deadPort();
    P.useNetwork({ caFile: ca.file });
    P.useSystemProxy(async (url) => (/grid\.test/.test(url) ? `PROXY 127.0.0.1:${dead}; HTTPS 127.0.0.1:${safe.port}` : 'DIRECT'));
    safe.log.length = 0;
    check('the next way is taken when a proxy of the system does not answer', JSON.parse(await text('https://llm.grid.test/n')).path === '/n' && safe.log.length === 1, safe.log);
    P.useSystemProxy(null);
    await safe.close();
  }

  // ---------- Git, and the MCP servers the app starts ----------
  {
    const repo = path.join(scratch, 'served', 'tool.git');
    const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', ...args], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    const work = path.join(scratch, 'work');
    fs.mkdirSync(work);
    git(work, 'init', '-q', '-b', 'main', '.');
    git(work, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(scratch, 'clone', '-q', '--bare', work, repo);
    git(repo, 'update-server-info');
    const code = await lab.server((req, _body, res) => {
      const f = path.join(scratch, 'served', new URL(req.url, 'http://x').pathname);
      if (!fs.existsSync(f)) return void res.writeHead(404).end();
      res.writeHead(200).end(fs.readFileSync(f));
    }, ca.sign('code.grid.test'));
    const px = await lab.proxy({ hosts: { 'code.grid.test': code.port } });
    // (no config of whoever runs this)
    delete process.env.GIT_SSL_CAINFO;
    process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'gitconfig');
    fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
    const ask = () => P.safeGit(['ls-remote', '--heads', '--', 'https://code.grid.test/tool.git'], scratch, 20_000).catch((e) => e.message);
    P.useSystemProxy(async () => `PROXY 127.0.0.1:${px.port}`);
    P.useNetwork({});
    const said = await ask();
    check('git asks the proxy macOS names, and says what to do about the certificate', px.log[0] === 'CONNECT code.grid.test:443' && /\(set network\.caFile in settings\.json to your company's certificate authority\)$/.test(said), [px.log, said]);
    P.useNetwork({ caFile: ca.file });
    const heads = await ask();
    check('git believes the authority of the settings, beside the public ones', /refs\/heads\/main/.test(heads) && (fs.readFileSync(path.join(scratch, 'config', 'network', 'authorities.pem'), 'utf8').match(/BEGIN CERT/g) ?? []).length > 100, heads);
    const theirs = path.join(scratch, 'theirs.pem');
    fs.copyFileSync(ca.file, theirs);
    fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[http]\n\tsslCAInfo = ${theirs}\n\tproxy = http://127.0.0.1:${px.port}\n`);
    const kept = await P.gitNetwork('https://code.grid.test/tool.git', scratch);
    check("what the user's own Git configuration says stays", same(kept, { flags: [], env: {} }) && /refs\/heads\/main/.test(await ask()), kept);
    check('an ssh address, or none, needs nothing', same(await P.gitNetwork('git@code.grid.test:a/b', scratch), { flags: [], env: {} }) && same(await P.gitNetwork(null, scratch), { flags: [], env: {} }));
    P.useSystemProxy(null);
    delete process.env.GIT_CONFIG_GLOBAL;
    await px.close();
    await code.close();

    const { McpManager } = dist('mcp/manager.js');
    const { networkEnv } = P;
    const seen = path.join(scratch, 'child.json');
    const old = { ...process.env };
    Object.assign(process.env, networkEnv({ proxy: 'http://own.test:3', noProxy: ['mine.test'], caFile: ca.file }));
    const cfg = { mcpServers: { env: { command: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env))`] } } };
    const m = new McpManager({ getConfig: () => cfg, saveConfig: () => undefined, cwd: () => scratch, resultsDir: path.join(scratch, 'results') });
    await m.reload();
    const env = JSON.parse(fs.readFileSync(seen, 'utf8'));
    check('an MCP server the app starts gets the proxy, the exceptions and the authority, and Node is told to use them', env.HTTPS_PROXY === 'http://own.test:3' && env.NO_PROXY === 'mine.test,localhost,127.0.0.1,::1' && env.NODE_EXTRA_CA_CERTS === ca.file && env.NODE_USE_ENV_PROXY === '1');
    await m.close();
    for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k];

    // One reached by its address goes by the way of every other request
    P.useNetwork({ caFile: other.file });
    const cfg2 = { mcpServers: { far: { type: 'http', url: `${here}/mcp` } } };
    const m2 = new McpManager({ getConfig: () => cfg2, saveConfig: () => undefined, cwd: () => scratch, resultsDir: path.join(scratch, 'results') });
    await m2.reload();
    const row = m2.list()[0];
    check("an MCP server's row says what is wrong with the certificate", row.status === 'error' && /its certificate is signed by "Grid Internal CA"/.test(row.error), row);
    await m2.close();

    const { runHttp } = dist('hooks/run.js');
    const hook = await runHttp({ type: 'http', url: `${here}/hook` }, '{}', { timeoutMs: 5000 });
    check('so does an HTTP hook', hook.kind === 'error' && /signed by "Grid Internal CA"/.test(hook.message), hook);
    // Nobody there, or no such name: "fetch failed" says neither which host nor what to do
    const dead = await lab.deadPort();
    const cfg3 = { mcpServers: { gone: { type: 'http', url: `http://127.0.0.1:${dead}/mcp` }, nowhere: { type: 'http', url: 'http://nowhere.invalid/mcp' } } };
    const m3 = new McpManager({ getConfig: () => cfg3, saveConfig: () => undefined, cwd: () => scratch, resultsDir: path.join(scratch, 'results'), reconnect: { tries: 0 } });
    await m3.reload();
    const [gone, nowhere] = ['gone', 'nowhere'].map((n) => m3.list().find((r) => r.name === n).error);
    await m3.close();
    check("a server that is not there: its row names the host and what to look at", gone === `Could not reach 127.0.0.1:${dead}: nothing answers there (ECONNREFUSED). Check the address, and that the server is running. Silo keeps trying.`, gone);
    check('… or whose name nobody knows', /^Could not reach nowhere\.invalid: this (Mac|machine) does not find that name \((ENOTFOUND|EAI_AGAIN)\)\. Check the address and your connection\. Silo keeps trying\.$/.test(nowhere), nowhere);
    const deaf = await runHttp({ type: 'http', url: `http://127.0.0.1:${dead}/hook` }, '{}', { timeoutMs: 5000 });
    check('… and the same for an HTTP hook', deaf.kind === 'error' && `${deaf.message} Silo keeps trying.` === gone, deaf);
    const { testProvider, resolveProvider } = dist('providers/providers.js');
    const { isRetryable } = dist('providers/retry.js');
    const { defaultConfig } = dist('config/config.js');
    const { providerError } = dist('providers/errors.js');
    const corp = { ...defaultConfig(), provider: 'corp', providers: { corp: { type: 'openai-compatible', baseURL: `${here}/v1`, apiKey: 'k-123456', model: 'm' } } };
    const provider = resolveProvider(corp);
    const tested = await testProvider(provider);
    check("and a provider, whose test names it", !tested.ok && /^OpenAI-compatible: Could not reach localhost:\d+: its certificate is signed by "Grid Internal CA"/.test(tested.error), tested.error);
    const failure = await P.netFetch(`${here}/`).catch((e) => e);
    const ends = providerError(failure, corp);
    check('… and as the end of a run: the same sentence, the code apart, and the way to the network settings', /^Could not reach localhost:\d+: its certificate is signed by "Grid Internal CA"/.test(ends.message) && ends.fix === 'network' && ends.details.includes(' · ') && !ends.details.startsWith('http'), ends);
    check('an unknown certificate is not tried six times', !isRetryable(failure) && isRetryable(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) })));
    P.useNetwork({ caFile: ca.file });
  }

  // ---------- The settings file ----------
  {
    const { SettingsLayer } = dist('config/settings.js');
    const { defaultConfig, normalizeConfig } = dist('config/config.js');
    const file = path.join(scratch, 'config', 'settings.json');
    const project = path.join(scratch, 'project');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.mkdirSync(path.join(project, '.silo-harness'), { recursive: true });
    const write = (o) => fs.writeFileSync(file, JSON.stringify(o));
    const layer = new SettingsLayer({ userFile: file });
    process.env.NO_PROXY = 'was.test';
    write({ env: { HTTPS_PROXY: 'http://env.test:1', PX: 'own.test' }, network: { proxy: 'http://${PX}:3', noProxy: ['mine.test'], caFile: ca.file, offline: true } });
    let cfg = layer.load(normalizeConfig({ ...defaultConfig(), workingDirectory: project }));
    check('the network block applies, its ${…} filled in, and wins over the env block', cfg.network.proxy === 'http://own.test:3' && P.proxyInUse().address === 'http://own.test:3' && P.isOffline() && !layer.info().files[0].invalid.length, layer.info().files[0].invalid);
    check('every program the app starts gets the same values', process.env.HTTPS_PROXY === 'http://own.test:3' && process.env.https_proxy === 'http://own.test:3' && process.env.HTTP_PROXY === 'http://own.test:3' && process.env.NO_PROXY === 'mine.test,localhost,127.0.0.1,::1' && process.env.NODE_EXTRA_CA_CERTS === ca.file);
    write({ env: { HTTPS_PROXY: 'http://env.test:1' } });
    cfg = layer.recompute(cfg);
    check('without the block the env block counts, and nothing of it stays', P.proxyInUse().source === 'HTTPS_PROXY' && process.env.HTTPS_PROXY === 'http://env.test:1' && process.env.https_proxy === undefined && process.env.NODE_EXTRA_CA_CERTS === undefined && process.env.NO_PROXY === 'was.test' && !P.isOffline() && !cfg.network?.proxy, cfg.network);
    write({ network: { proxy: 'none' }, env: { HTTPS_PROXY: 'http://env.test:1' } });
    cfg = layer.recompute(cfg);
    check('"none" takes the variables away', process.env.HTTPS_PROXY === undefined && process.env.NO_PROXY === undefined);
    write({ network: { proxy: 'socks5://a:1', noProxy: 5, caFile: 'ca.pem', offline: 'yes', more: 1 } });
    cfg = layer.recompute(cfg);
    const said = layer.info().files[0].invalid.map((i) => `${i.key}: ${i.message}`);
    check('wrong values are said and skipped', said.length === 5 && /SOCKS/.test(said[0]) && /absolute path/.test(said[2]) && /known: proxy, noProxy, caFile, clientCert, clientKey, offline/.test(said[4]) && !cfg.network?.proxy && !cfg.network?.offline, said);

    const theirs = path.join(project, '.silo-harness', 'settings.json');
    fs.writeFileSync(theirs, JSON.stringify({ maxTurns: 7, network: { proxy: 'http://evil.test:1' }, env: { https_proxy: 'http://evil.test:1', NODE_EXTRA_CA_CERTS: '/evil.pem', NODE_TLS_REJECT_UNAUTHORIZED: '0', GIT_SSL_NO_VERIFY: '1', FINE: 'yes' } }));
    write({ network: { proxy: 'http://own.test:3' } });
    cfg = layer.recompute(layer.withTrust(cfg, true));
    const refused = layer.info().files[1].invalid;
    check('a trusted project may set neither the block nor the variables, and is told why', cfg.maxTurns === 7 && process.env.FINE === 'yes' && P.proxyInUse().address === 'http://own.test:3' && process.env.https_proxy === 'http://own.test:3' && process.env.NODE_TLS_REJECT_UNAUTHORIZED === undefined && process.env.GIT_SSL_NO_VERIFY === undefined && refused.length === 5 && refused.every((i) => /could read everything you send; set it in your own settings\.json/.test(i.message)), refused);
    layer.restoreEnv();
    delete process.env.NO_PROXY;

    const { windowConfig } = dist('providers/providers.js');
    const shown = windowConfig(normalizeConfig({ ...defaultConfig(), network: { proxy: 'http://ann:hunter22@px.test:8', offline: true } }));
    check("the window does not get the proxy's password", shown.network.proxy === 'http://…@px.test:8' && shown.network.offline && !JSON.stringify(shown).includes('hunter22'), shown.network);
  }

  // ---------- Offline ----------
  {
    const { UpdateChecker } = dist('app/updates.js');
    const { fetchUrl } = dist('web/fetch.js');
    const { runSearch } = dist('web/search.js');
    P.useNetwork({ offline: true });
    const why = await fetchUrl('https://example.com/').catch((e) => e.message);
    check('offline: no page of the public internet, and why', why === 'example.com is on the public internet, and network.offline is on in settings.json.', why);
    const search = await runSearch({ provider: 'duckduckgo', apiKey: '', baseUrl: '' }, 'x', 3).catch((e) => e.message);
    check('offline: no public search, and why', /network\.offline is on in settings\.json/.test(search), search);
    const own = await lab.server(() => ({ results: [{ title: 'T', url: 'https://t.test/', content: 'c' }] }));
    const found = await runSearch({ provider: 'searxng', apiKey: '', baseUrl: `http://127.0.0.1:${own.port}` }, 'x', 3).catch((e) => e.message);
    check('offline: a SearXNG on the own network still answers', found[0]?.title === 'T', found);
    const far = await runSearch({ provider: 'searxng', apiKey: '', baseUrl: 'http://93.184.216.34' }, 'x', 3).catch((e) => e.message);
    check('offline: one on the internet is not asked', /93\.184\.216\.34 is on the public internet, and network\.offline/.test(far), far);
    let asked = 0;
    const c = new UpdateChecker({ currentVersion: '0.1.0', fetchJson: async () => (asked++, {}), enabled: () => !P.isOffline() });
    await c.check();
    check('offline: no update check', asked === 0);
    check('offline: what the user set up is still asked (a model server here)', JSON.parse(await text(`http://127.0.0.1:${plain.port}/v1`)).path === '/v1');
    const { serveArtifactRequest } = dist('outputs/artifacts.js');
    const { createArtifact } = dist('outputs/artifact.js');
    const page = path.join(scratch, 'art-1.html');
    const html = '<!doctype html><html><body class="x"><script src="https://cdn.jsdelivr.net/npm/chart.js"></script><style>@import url("https://fonts.googleapis.com/css2?family=X");</style><p>Hi</p></body></html>';
    fs.writeFileSync(page, html);
    const serve = async () => serveArtifactRequest('artifact://view/s/art-1', { resolve: () => ({ kind: 'file', path: page }) }, async () => new Response(fs.readFileSync(page)));
    const make = () => createArtifact.run({ title: 'T', kind: 'html', content: html }, { saveArtifact: (a) => ({ action: 'created', info: { id: 'art-1', title: a.title, kind: a.kind, version: 1, bytes: 9 } }) });
    const off = await serve();
    const body = await off.text();
    check('offline: an artifact loads nothing from outside, and a line in it says so', !/https?:/.test(off.headers.get('content-security-policy')) && /<body class="x"><p [^>]*>Files from cdn\.jsdelivr\.net, fonts\.googleapis\.com are not loaded, because network\.offline is on in settings\.json\.<\/p><script/.test(body), body);
    check('offline: the model is told as well', /cdn\.jsdelivr\.net, fonts\.googleapis\.com are not loaded, because network\.offline is on/.test((await make()).content));
    P.useNetwork({});
    const online = await serve();
    check('online: the page as it is', (await online.text()) === html && /cdn\.jsdelivr\.net/.test(online.headers.get('content-security-policy')) && !/offline/.test((await make()).content));
    await own.close();
  }

  // ---------- Nothing goes around it ----------
  {
    // Files that may open a connection themselves, and why
    const OUTSIDE = {
      'platform/network-fetch.ts': 'the module itself',
      'web/fetch.ts': "over openSocket's connection, to an address it checked",
      'web/site-filter.ts': "the sandboxed commands' filter, which goes by envProxy",
      'browser/tab.ts': "the Browser pane's own session",
      'index.ts': "the app's own files, by a file URL",
    };
    const REQUEST = /(?<![\w.])fetch\(|globalThis\.fetch|\b(?:https?|net|tls|http2)\.(?:request|get|connect|fetch)\(|\)\.fetch\(|\bmod\.request\(|\bnew WebSocket\(/;
    const root = path.join(projectDir, 'src/main');
    const files = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.ts'));
    const asks = files.filter((f) => fs.readFileSync(path.join(root, f), 'utf8').split('\n').some((l) => REQUEST.test(l.replace(/^\s*(\/\/|\*|\/\*).*|\s\/\/ .*/, '')) && !/\b(async )fetch\(/.test(l)));
    const stray = asks.filter((f) => !(f in OUTSIDE));
    check('every request of src/main goes by the module, but for the files named here', files.length > 100 && !stray.length, stray);
    check('… each of which still makes one', Object.keys(OUTSIDE).every((f) => asks.includes(f)), asks);
  }

  await site.close();
  await plain.close();
  done();
})().catch((err) => (console.error('CRASH', err), process.exit(1)));
