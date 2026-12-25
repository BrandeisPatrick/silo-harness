// A remote MCP server that cannot be reached for longer than the quick tries: a laptop without network, a VPN that is off.
// Its tools stay with the model (the request keeps its cache), a call says what is wrong, and it is back by itself. One that
// answers with a refusal is not asked again. Run: npm run build && node test/mcp-away.js
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { McpManager } = require(path.join(projectDir, 'dist/main/mcp'));
const { check, done, eventually, sleep } = require('./support/check.js');

/** A server for MCP over HTTP; `refuse`: the status it answers everything with */
function serve(port = 0) {
  return new Promise((resolve) => {
    const socks = new Set();
    const s = http.createServer((q, res) => {
      let b = '';
      q.on('data', (d) => (b += d));
      q.on('end', () => {
        s.asked++;
        if (s.refuse) return res.writeHead(s.refuse).end('no');
        if (q.method !== 'POST') return res.writeHead(405).end();
        const m = JSON.parse(b);
        if (m.id === undefined) return res.writeHead(202).end();
        const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' }, instructions: 'Ask it.' } : m.method === 'tools/list' ? { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] } : { content: [{ type: 'text', text: 'pong' }] };
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      });
    });
    s.asked = 0;
    s.on('connection', (c) => (socks.add(c), c.on('close', () => socks.delete(c))));
    s.stop = () => new Promise((r) => (s.close(r), socks.forEach((c) => c.destroy())));
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-mcp-away-'));
  let server = await serve();
  const { port } = server.address();
  const cfg = { mcpServers: { linear: { type: 'http', url: `http://127.0.0.1:${port}/mcp` } } };
  const waits = [];
  let tick = null; // ends the slow wait the manager is in
  const make = () => new McpManager({
    getConfig: () => cfg, saveConfig: () => {}, cwd: () => cwd, resultsDir: path.join(cwd, 'out'), connectTimeoutMs: 3000,
    sleep: (ms) => (waits.push(ms), ms === 60_000 ? new Promise((r) => (tick = r)) : sleep(5)),
  });
  const says = (p) => p.then((r) => r.content, (e) => e.message);
  let m = make();
  const now = () => m.list()[0];
  const model = () => JSON.stringify([m.tools(), m.describe(), m.serverInstructions()]);
  const ping = () => says(m.call('mcp__linear__ping', {}));
  const back = async () => (server = await serve(port));
  const away = async () => {
    await server.stop();
    await ping();
    await eventually(() => now().status === 'error');
  };
  await m.reload();
  const before = model();
  check('it is connected', now().status === 'connected' && (await ping()) === 'pong', now());

  await away();
  check('after the quick tries (31 s) it is away, and says that Silo keeps trying', waits.join() === '1000,2000,4000,8000,16000,60000' && /^Could not reach 127\.0\.0\.1:\d+: nothing answers there \(ECONNREFUSED\)\. Check the address, and that the server is running\. Silo keeps trying\.$/.test(now().error), [now().error, waits]);
  check('the model has its tools, their line and its notes as before', model() === before && before.includes('mcp__linear__ping'));
  check('a call tries once more and says what is wrong', (await ping()) === `MCP server "linear" is not connected (${now().error})` && now().status === 'error');
  await back();
  tick();
  check('once the network is back, the next slow try connects it', await eventually(() => now().status === 'connected'), now());
  check('… and nothing changed for the model', model() === before);

  await away();
  await back();
  check('a call finds it back at once', (await ping()) === 'pong' && now().status === 'connected');

  await away();
  await back();
  m.start(cwd);
  check('so does a run that starts in the folder', await eventually(() => now().status === 'connected'));

  await away();
  waits.length = 0;
  m.woke();
  check('when the computer wakes up it is tried at once, then as often as when it dropped', (await eventually(() => waits.length === 6)) && waits.join() === '1000,2000,4000,8000,16000,60000', waits);
  await back();
  m.woke();
  check('… and is there', await eventually(() => now().status === 'connected'));

  await away();
  await back();
  server.refuse = 503;
  await ping();
  check('a gateway that says 503 counts as away', now().status === 'error' && /HTTP 503.*keeps trying/.test(now().error) && model() === before, now());
  server.refuse = 403;
  tick();
  check('one that refuses is not asked again, and its tools go', (await eventually(() => !m.tools().length)) && now().status === 'error' && /^Could not reconnect: HTTP 403/.test(now().error), now());
  const asked = server.asked;
  m.start(cwd);
  m.woke();
  await sleep(100);
  check('… also not by a run or a wake-up', server.asked === asked && now().status === 'error');
  await m.close();

  // The app opened without network
  server.refuse = 0;
  await server.stop();
  m = make();
  await m.reload();
  check('a first connection without network: failed, no tools, and Silo keeps trying', now().status === 'error' && /keeps trying/.test(now().error) && !m.tools().length, now());
  await back();
  tick();
  check('… and it comes when the network does', await eventually(() => now().status === 'connected' && model() === before));
  await m.close();
  server.refuse = 404;
  m = make();
  waits.length = 0;
  await m.reload();
  check('a wrong address (404) is not tried again', now().status === 'error' && !/keeps trying/.test(now().error) && !waits.length, now());
  await m.close();
  await server.stop();

  // Turned off while it is away
  m = make();
  await m.reload();
  cfg.mcpServers.linear.disabled = true;
  await m.reload();
  await back();
  tick();
  await sleep(100);
  check('a server turned off meanwhile is left alone', now().status === 'disabled' && server.asked === 0);
  await m.close();
  await server.stop();
  fs.rmSync(cwd, { recursive: true, force: true });
  done();
})().catch((e) => {
  console.log('FAIL', e.stack);
  process.exit(1);
});
