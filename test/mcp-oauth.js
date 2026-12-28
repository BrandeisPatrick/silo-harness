// OAuth sign-in for remote MCP servers, against local mocks (test/support/mock-oauth.js): an MCP server that needs a
// bearer token and an authorization server. The opener the manager gets fetches the authorization URL and follows its
// redirect to the callback, as a browser would: no browser opens. Run: node test/mcp-oauth.js <projectDir>
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { McpManager } = require(path.join(projectDir, 'dist/main/mcp/manager.js'));
const auth = require(path.join(projectDir, 'dist/main/mcp/mcp-auth.js'));
const { remember, scrub } = require(path.join(projectDir, 'dist/main/platform/secrets.js'));
const { startCallbackListener } = require(path.join(projectDir, 'dist/main/platform/oauth-callback.js'));
const { startMock, makeOpener } = require('./support/mock-oauth.js');
const { check, done, sleep, eventually } = require('./support/check.js');

// Every console line is kept, to look for secrets in them at the end.
const logged = [];
for (const k of ['log', 'warn', 'error', 'info', 'debug']) {
  const orig = console[k].bind(console);
  console[k] = (...a) => {
    logged.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
    orig(...a);
  };
}
const errors = []; // every error string the user or the model could see

const caught = async (p) => { try { await p; return ''; } catch (e) { errors.push(e.message); return e.message; } };

(async () => {
  // ---- units ----
  check('https and loopback http allowed', auth.isSecureOrLoopback('https://a.example/x') && auth.isSecureOrLoopback('http://127.0.0.1:9/x') && auth.isSecureOrLoopback('http://localhost/x') && auth.isSecureOrLoopback('http://[::1]:8/x'));
  check('other http refused', !auth.isSecureOrLoopback('http://a.example/x') && !auth.isSecureOrLoopback('http://127.0.0.1.evil.example/') && !auth.isSecureOrLoopback('javascript:alert(1)'));
  let msg = '';
  try { auth.checkDiscovery({ authorizationServerUrl: 'https://as.example', authorizationServerMetadata: { authorization_endpoint: 'https://as.example/a', token_endpoint: 'http://as.example/t', registration_endpoint: 'https://as.example/r' } }); } catch (e) { msg = e.message; }
  check('non-https token endpoint refused', /Refused the sign-in token endpoint http:\/\/as\.example\/t/.test(msg), msg);
  msg = '';
  try { await auth.guardedFetch(new URL('http://10.0.0.5/mcp'))('http://as.example/.well-known/x'); } catch (e) { msg = e.message; }
  check('guarded fetch refuses http to another host', /Refused/.test(msg), msg);
  remember('sekrit-value-123');
  const red = scrub('a sekrit-value-123 b Authorization: Bearer abc.def-ghi c ?code=xyz&state=s {"access_token":"tok","x":1}');
  check('redaction: known values, Bearer, code=, JSON tokens', !/sekrit-value-123|abc\.def|xyz|"tok"/.test(red) && /state=s/.test(red), red);
  const agentError = require(path.join(projectDir, 'dist/main/providers/errors.js')).errorMessage(new Error('HTTP 401 for sekrit-value-123, Authorization: Bearer abc.def-ghi'));
  check('an agent error that quotes a sign-in token or a Bearer header comes out without it', !/sekrit-value-123|abc\.def/.test(agentError), agentError);

  // the callback listener alone
  const l = await startCallbackListener({ state: 'st-1', path: '/callback', timeoutMs: 400 });
  let r = await fetch(`http://127.0.0.1:${l.port}/other?code=c&state=st-1`);
  check('listener: other paths get 404 and do not count', r.status === 404);
  r = await fetch(`http://127.0.0.1:${l.port}/callback?code=good-code-1&state=st-1`);
  const page = await r.text();
  check('listener: plain page "Signed in. You can close this tab."', r.status === 200 && page === 'Signed in. You can close this tab.' && /text\/plain/.test(r.headers.get('content-type')), page);
  check('listener: resolves with the code', (await l.code) === 'good-code-1');
  check('listener: closed after one callback', !!(await caught(fetch(`http://127.0.0.1:${l.port}/callback?code=x&state=st-1`))));
  const l2 = await startCallbackListener({ state: 'st-2', path: '/callback', timeoutMs: 300 });
  check('listener: times out', /timed out/.test(await caught(l2.code)));
  check('listener: closed after the timeout', !!(await caught(fetch(`http://127.0.0.1:${l2.port}/callback?code=x&state=st-2`))));
  const l3 = await startCallbackListener({ state: 'st-3', path: '/callback' });
  r = await fetch(`http://127.0.0.1:${l3.port}/callback?code=x&state=wrong`);
  check('listener: wrong state rejected', r.status === 400 && /unexpected state/.test(await caught(l3.code)));
  const l4 = await startCallbackListener({ state: 'st-4', path: '/callback' });
  l4.close();
  check('listener: cancel', /cancelled/.test(await caught(l4.code)));
  const l5 = await startCallbackListener({ state: 'st-5', path: '/callback' });
  check('listener: bound to 127.0.0.1 only', l5.redirectUrl === `http://127.0.0.1:${l5.port}/callback`);
  l5.close();

  // ---- the manager against the mocks ----
  const mock = await startMock(projectDir, { requireAuth: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-oauth-'));
  const tokenFile = path.join(tmp, 'data', 'mcp-auth.json');
  const opener = makeOpener();
  let config = { mcpServers: { remote: { type: 'http', url: mock.mcpUrl } }, mcpTrusted: {} };
  const make = (open = opener.open, store = new auth.FileTokenStore(tokenFile)) =>
    new McpManager({ getConfig: () => config, saveConfig: (p) => { config = { ...config, ...p }; }, cwd: () => tmp, auth: { store, openExternal: open, signInTimeoutMs: 5000 } });
  const m = make();
  await m.reload();
  const st = (mgr = m, name = 'remote') => mgr.list().find((x) => x.name === name);
  check('401 → needs-auth', st().status === 'needs-auth' && !st().error && !st().signedIn, st());
  check('…with no browser opened and no registration', opener.opened.length === 0 && mock.state.registrations === 0 && mock.state.authorizeRequests === 0);
  check('…and no tools offered', m.tools().length === 0);
  check('…and nothing written to the data folder', !fs.existsSync(tokenFile));
  errors.push(await caught(m.call('mcp__remote__whoami', {})));

  // full sign-in
  const signedIn = m.signIn('remote', 'user');
  check('sign-in: status authorizing at once', st().status === 'authorizing');
  await signedIn;
  check('sign-in: connected with the tools', st().status === 'connected' && st().tools.length === 2 && st().signedIn === true, st());
  check('sign-in: browser opened once, client registered once', opener.opened.length === 1 && mock.state.registrations === 1);
  const authUrl = new URL(opener.opened[0]);
  check('sign-in: PKCE S256, state, loopback redirect', authUrl.searchParams.get('code_challenge_method') === 'S256' && !!authUrl.searchParams.get('code_challenge') && (authUrl.searchParams.get('state') || '').length >= 20 && /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(authUrl.searchParams.get('redirect_uri')));
  check('sign-in: the browser saw "Signed in"', await eventually(() => opener.results.some((x) => x.status === 200 && x.body === 'Signed in. You can close this tab.'), 8000), opener.results);
  const cbPort = new URL(authUrl.searchParams.get('redirect_uri')).port;
  check('sign-in: callback listener closed', !!(await caught(fetch(`http://127.0.0.1:${cbPort}/callback?code=x`))));
  let res = await m.call('mcp__remote__whoami', {});
  check('sign-in: calls work', res.content === 'hello from remote');
  const mode = fs.statSync(tokenFile).mode & 0o777;
  check('token file mode 0600', mode === 0o600, mode.toString(8));
  const stored = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
  check('token file holds the tokens and the registration', !!stored.servers['user:remote'].tokens.access_token && !!stored.servers['user:remote'].client.client_id && stored.servers['user:remote'].url === mock.mcpUrl);
  check('no verifier stored', !JSON.stringify(stored).includes('verifier'));
  check('no temp files left beside it', fs.readdirSync(path.dirname(tokenFile)).join(',') === 'mcp-auth.json');

  // second manager from the same file
  const opener2 = makeOpener();
  const m2 = make(opener2.open);
  await m2.reload();
  check('second instance reuses the stored token', st(m2).status === 'connected' && st(m2).signedIn && opener2.opened.length === 0 && mock.state.registrations === 1, st(m2));
  await m2.close();

  // refresh
  mock.expireAccess();
  const refreshesBefore = mock.state.tokenRequests.filter((g) => g === 'refresh_token').length;
  res = await m.call('mcp__remote__whoami', {});
  check('expired token refreshed on its own', res.content === 'hello from remote' && mock.state.tokenRequests.filter((g) => g === 'refresh_token').length === refreshesBefore + 1 && opener.opened.length === 1);

  // failed refresh
  mock.expireAccess();
  mock.revokeRefresh();
  const e1 = await caught(m.call('mcp__remote__whoami', {}));
  check('failed refresh → needs-auth, one clear line', /needs sign-in/.test(e1) && st().status === 'needs-auth', [e1, st().status]);
  check('…no browser opened by itself', opener.opened.length === 1 && mock.state.authorizeRequests === 1);
  await sleep(200);
  check('…and no reconnect loop', st().status === 'needs-auth');

  // Only the sign-in server cannot be reached (a VPN that is off, a restart): the sign-in itself is still good
  await m.signIn('remote', 'user');
  for (const [how, says] of [['cut', /^Not reachable: The sign-in server 127\.0\.0\.1:\d+ does not answer \(fetch failed.*\)\. Silo keeps trying\.$/], [503, /^Not reachable: The sign-in server 127\.0\.0\.1:\d+ answers HTTP 503\. Silo keeps trying\.$/]]) {
    const mw = make(opener.open);
    mw.opts.reconnect = { tries: 1, baseMs: 5, slowMs: 30 };
    await mw.reload();
    const [had, opened] = [mw.tools().length, opener.opened.length];
    mock.expireAccess();
    mock.state.tokenDown = how;
    const said = await caught(mw.call('mcp__remote__whoami', {}));
    const row = await eventually(() => says.test(st(mw).error ?? ''));
    check(`sign-in server ${how}: away and tried again, not "needs sign-in"`, row && st(mw).status !== 'needs-auth' && st(mw).signedIn && !/needs sign-in/.test(said) && mw.tools().length === had && had === 2, [said, st(mw)]);
    mock.state.tokenDown = null;
    const back = await eventually(() => st(mw).status === 'connected');
    check('… and back by itself, without a browser', back && (await mw.call('mcp__remote__whoami', {})).content === 'hello from remote' && opener.opened.length === opened, st(mw));
    await mw.close();
    mock.expireAccess();
    mock.state.tokenDown = how;
    const first = make(opener.open);
    first.opts.reconnect = { slowMs: 30 };
    await first.reload();
    const at = st(first);
    mock.state.tokenDown = null;
    check('… the same when Silo is opened meanwhile', says.test(at.error ?? '') && at.signedIn && (await eventually(() => st(first).status === 'connected')) && opener.opened.length === opened, [at, st(first)]);
    await first.close();
  }
  mock.expireAccess();
  mock.state.tokenDown = 500;
  const refusing = make(opener.open);
  await refusing.reload();
  check('a 500 is no reason to wait: needs sign-in', st(refusing).status === 'needs-auth', st(refusing));
  await refusing.close();
  mock.state.tokenDown = { error: 'token_revoked' };
  check('a sign-in server that says no in words of its own: needs sign-in', /needs sign-in/.test(await caught(m.call('mcp__remote__whoami', {}))) && st().status === 'needs-auth', st());
  mock.state.tokenDown = null;
  mock.revokeRefresh();

  // sign in again, then sign out
  opener.opened.length = 1;
  await m.signIn('remote', 'user');
  check('sign in again', st().status === 'connected' && opener.opened.length === 2);
  await m.signOut('remote', 'user');
  const after = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
  check('sign out: tokens and registration deleted', !after.servers['user:remote'] && st().status === 'needs-auth' && !st().signedIn, st());
  check('sign out: file still 0600', (fs.statSync(tokenFile).mode & 0o777) === 0o600);

  // cancel
  const quiet = { opened: [], open: async (u) => { quiet.opened.push(u); } };
  const m3 = make(quiet.open, new auth.MemoryTokenStore());
  await m3.reload();
  const pending = m3.signIn('remote', 'user');
  await eventually(() => quiet.opened.length === 1, 8000);
  check('waiting for the browser', st(m3).status === 'authorizing');
  await m3.cancelSignIn('remote', 'user');
  await pending;
  const port3 = new URL(new URL(quiet.opened[0]).searchParams.get('redirect_uri')).port;
  check('cancel: back to needs-auth, listener closed', st(m3).status === 'needs-auth' && !st(m3).error && !!(await caught(fetch(`http://127.0.0.1:${port3}/callback?code=x`))));
  await m3.close();

  // wrong state
  const bad = makeOpener({ tamperState: true });
  const m4 = make(bad.open, new auth.MemoryTokenStore());
  await m4.reload();
  await m4.signIn('remote', 'user');
  check('wrong state rejected: needs-auth with the reason, no token', st(m4).status === 'needs-auth' && /unexpected state/.test(st(m4).error) && !st(m4).signedIn, st(m4));
  check('…token endpoint not asked for a code', mock.state.tokenRequests.filter((g) => g === 'authorization_code').length === 3);
  errors.push(st(m4).error);
  await m4.close();

  // non-https endpoint
  mock.state.insecure = 'token_endpoint';
  const m5 = make(makeOpener().open, new auth.MemoryTokenStore());
  await m5.reload();
  check('non-https token endpoint: connect refused with the reason', st(m5).status === 'error' && /Refused the sign-in token endpoint http:\/\/not-loopback\.example/.test(st(m5).error), st(m5));
  const op5 = makeOpener();
  const m6 = make(op5.open, new auth.MemoryTokenStore());
  await m6.reload();
  await m6.signIn('remote', 'user').catch(() => undefined);
  check('non-https token endpoint: sign-in refused before the browser', op5.opened.length === 0 && st(m6).status === 'needs-auth' && /Refused/.test(st(m6).error), st(m6));
  errors.push(st(m5).error, st(m6).error);
  mock.state.insecure = null;
  await m5.close();
  await m6.close();

  // a server with its own Authorization header is not an OAuth server
  config = { mcpServers: { remote: { type: 'http', url: mock.mcpUrl, headers: { Authorization: 'Bearer static-wrong-token' } } }, mcpTrusted: {} };
  const m7 = make(makeOpener().open, new auth.MemoryTokenStore());
  await m7.reload();
  check('static Authorization header: a 401 is an error, not needs-auth', st(m7).status === 'error', st(m7));
  errors.push(st(m7).error);
  await m7.close();
  check('sign-in refused for a stdio server', /not a remote server/.test(await caught((async () => {
    config = { mcpServers: { local: { command: 'node', args: ['-e', ''] } }, mcpTrusted: {} };
    const m8 = make();
    await m8.reload();
    try { await m8.signIn('local', 'user'); } finally { await m8.close(); }
  })())));

  await m.close();

  // ---- two projects, each with a server of one name ----
  const other = await startMock(projectDir, { requireAuth: true });
  const projects = ['a', 'b', 'same'].map((n) => path.join(tmp, n));
  const [a, b, same] = projects;
  const jira = (dir, url) => (fs.mkdirSync(dir, { recursive: true }), fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { jira: { type: 'http', url } } })));
  jira(a, mock.mcpUrl);
  jira(b, other.mcpUrl);
  jira(same, mock.mcpUrl);
  config = { mcpServers: {}, mcpTrusted: Object.fromEntries(projects.map((p) => [p, ['jira']])) };
  let shown = a;
  const file2 = path.join(tmp, 'data', 'projects.json');
  const kept = () => Object.keys(JSON.parse(fs.readFileSync(file2, 'utf8')).servers).sort();
  const makeP = () => new McpManager({ getConfig: () => config, saveConfig: (p) => { config = { ...config, ...p }; }, cwd: () => shown, keepMs: 0, auth: { store: new auth.FileTokenStore(file2), openExternal: opener.open, signInTimeoutMs: 5000 } });
  let mp = makeP();
  const go = async (p) => { shown = p; await mp.reload(); return st(mp, 'jira'); };
  await go(a);
  await mp.signIn('jira', 'project');
  await go(b);
  await mp.signIn('jira', 'project');
  check('two projects: a sign-in in the second leaves the first one\'s', (await go(a)).status === 'connected' && (await go(b)).status === 'connected', [st(mp, 'jira')]);
  check('… and a third with the same address as the first does not get its account', (await go(same)).status === 'needs-auth');
  await go(b);
  await mp.signOut('jira', 'project');
  check('signing out in one leaves the other', st(mp, 'jira').status === 'needs-auth' && (await go(a)).status === 'connected');
  await go(b);
  await mp.signIn('jira', 'project');
  await mp.remove('jira', 'project');
  check('… and so does removing the server', kept().join() === `project:jira\n${a}` && (await go(a)).status === 'connected', kept());
  await mp.close();

  // As earlier versions kept it: by name alone, whichever project signed in last
  jira(b, other.mcpUrl);
  config.mcpTrusted[b] = ['jira'];
  const old = JSON.parse(fs.readFileSync(file2, 'utf8')).servers[`project:jira\n${a}`];
  const before = opener.opened.length;
  fs.writeFileSync(file2, JSON.stringify({ version: 1, servers: { 'project:jira': old } }));
  mp = makeP();
  check('a sign-in of an earlier version is not the other project\'s', (await go(b)).status === 'needs-auth' && kept().join() === 'project:jira');
  check('… and stays with the one whose address it is for', (await go(a)).status === 'connected' && kept().join() === `project:jira\n${a}` && opener.opened.length === before, kept());
  check('… for that one alone', (await go(same)).status === 'needs-auth');
  fs.writeFileSync(file2, JSON.stringify({ version: 1, servers: { 'project:jira': old } }));
  config.mcpTrusted[a] = [];
  config.mcpTrustedEntries = {};
  await go(a);
  await mp.remove('jira', 'project');
  check('removing a server takes its old sign-in too', kept().length === 0, kept());
  await mp.close();
  await other.close();
  await mock.close();
  mock.state.issued.push(...other.state.issued);

  // ---- no secret anywhere ----
  const secrets = mock.state.issued;
  const leakedLog = logged.filter((line) => secrets.some((s) => line.includes(s)));
  const leakedErr = errors.filter((e) => e && secrets.some((s) => e.includes(s)));
  check(`tokens and codes absent from every log line (${logged.length}) and error string (${errors.length})`, secrets.length >= 6 && !leakedLog.length && !leakedErr.length, { leakedLog: leakedLog.length, leakedErr: leakedErr.length });

  done();
})().catch((e) => { console.error('TEST CRASHED', e); process.exit(1); });
