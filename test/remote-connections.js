// Who may hold a connection to the phone page, and for how long (src/main/remote/connections.ts): the same clients over HTTP
// and over HTTPS, where Node's own limits do not work. One that sends nothing, half a request or a trickle is closed; the
// live events and a phone that asks properly are not; there is an end to how many one address and all may have. The 30
// seconds are half a second here. Run: npm run build && node test/remote-connections.js
const { EventEmitter } = require('node:events');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { RemoteServer } = require(path.join(projectDir, 'dist/main/remote/server.js'));
const { Connections } = require(path.join(projectDir, 'dist/main/remote/connections.js'));
const { makeCertificate } = require(path.join(projectDir, 'dist/main/remote/certificate.js'));
const { fakeApp } = require('./support/fake-app.js');
const { check, done, eventually, sleep } = require('./support/check.js');

const TOKEN = 'a'.repeat(64);
const LIMIT = 500;

(async () => {
  for (const mode of ['http', 'https']) {
    const { app } = fakeApp(projectDir);
    const server = new RemoteServer(app, TOKEN, () => {}, { all: 20, each: 32, requestMs: LIMIT });
    const cert = mode === 'https' ? makeCertificate(['127.0.0.1'], 'x') : null;
    const port = await server.listen('localhost', 0, cert);
    const host = `127.0.0.1:${port}`;
    /** One connection that sends `text`, and then `more` again and again; `at`: how long it lasted */
    const client = (text, more, plain = false) =>
      new Promise((resolve) => {
        const c = { at: null, got: '' };
        const t0 = Date.now();
        const ready = () => {
          if (text) c.socket.write(text);
          if (more) c.timer = setInterval(() => c.socket.write(more), 50);
          resolve(c);
        };
        c.socket = cert && !plain ? tls.connect({ port, host: '127.0.0.1', ca: cert.root }, ready) : net.connect(port, '127.0.0.1', ready);
        c.socket.on('data', (d) => (c.got += d)).on('error', () => {}).on('close', () => (clearInterval(c.timer), (c.at = Date.now() - t0)));
      });
    const lib = cert ? https : http;
    const agent = new lib.Agent({ keepAlive: true, maxSockets: 1 });
    const ask = (route = '') =>
      new Promise((resolve) => {
        const req = lib.get({ host: '127.0.0.1', port, path: `/r/${TOKEN}/${route}`, ca: cert?.root, agent, headers: { host } }, (res) => res.on('data', () => {}).on('end', () => resolve({ status: res.statusCode, reused: req.reusedSocket })));
        req.on('error', (e) => resolve({ status: e.message }));
      });
    const live = await client(`GET /r/${TOKEN}/api/events HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
    const first = await ask('api/state');
    const slow = {
      'sends nothing': await client(''),
      'sends half a header': await client('GET / HTTP/1.1\r\nX-a: '),
      'sends a header without an end': await client('GET / HTTP/1.1\r\n', 'X-a: b\r\n'),
      'never sends the body it speaks of': await client(`POST /r/${TOKEN}/api/send HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nX-Silo-Harness-Remote: 1\r\nContent-Length: 50\r\n\r\n{`),
      'asks once and then for ever': await client(`GET /none HTTP/1.1\r\nHost: ${host}\r\n\r\nGET / HTTP/1.1\r\n`, 'X-a: b\r\n'),
      ...(cert ? { 'sends nothing, not even a handshake': await client('', '', true) } : {}),
    };
    await sleep(LIMIT / 2);
    const early = Object.entries(slow).filter(([, c]) => c.at !== null).map(([n]) => n);
    const again = await ask('api/state');
    for (const [what, c] of Object.entries(slow)) check(`${mode}: one that ${what} is closed`, await eventually(() => c.at !== null, LIMIT * 4), c.at);
    check(`${mode}: … none of them before its time`, !early.length, early);
    check(`${mode}: … and one with a wrong link got its answer first`, /^HTTP\/1\.1 404/.test(slow['asks once and then for ever'].got));
    await sleep(LIMIT);
    check(`${mode}: the live events go on, and a phone keeps its connection from one request to the next`, live.at === null && live.got.includes('event: sessions') && first.status === 200 && again.status === 200 && again.reused, [live.at, first, again]);

    // More than there may be: strangers make way, the one with the link does not
    const crowd = [];
    for (let i = 0; i < 30; i++) crowd.push(await client('GET / HTTP/1.1\r\n'));
    await sleep(50);
    const left = crowd.filter((c) => c.at === null).length;
    check(`${mode}: no more than 20 at a time, the oldest strangers go first`, left > 10 && left < 20 && crowd[29].at === null && crowd[0].at !== null, left);
    check(`${mode}: … and the phone is still served`, live.at === null && (await ask()).status === 200);
    server.setToken('b'.repeat(64));
    check(`${mode}: a new link ends the live events and what waits`, await eventually(() => live.at !== null && crowd.every((c) => c.at !== null)));
    agent.destroy();
    await server.close();
  }

  // One address on the network, on sockets that are not real
  const all = new Connections({ all: 100, each: 3, requestMs: 60_000 });
  const socket = (remoteAddress, remotePort) => Object.assign(new EventEmitter(), { remoteAddress, remotePort, destroyed: false, destroy() { this.destroyed = true; this.emit('close'); } });
  const seen = Array.from({ length: 5 }, (_, i) => socket('192.168.1.7', 5000 + i));
  for (const s of seen) all.add(s);
  check('one address has no more than its share', seen.map((s) => s.destroyed).join() === 'false,false,false,true,true');
  seen[0].destroy();
  const next = socket('192.168.1.7', 6000);
  const other = socket('192.168.1.8', 6000);
  all.add(next);
  all.add(other);
  check('… a place that is given back is free again, and another address has its own', !next.destroyed && !other.destroyed);
  const here = Array.from({ length: 10 }, (_, i) => socket('127.0.0.1', 7000 + i));
  for (const s of here) all.add(s);
  check('… this Mac itself has no such share (a tunnel ends here)', here.every((s) => !s.destroyed));
  all.close('all');
  check('closing ends them all', [...seen, next, other, ...here].every((s) => s.destroyed));
  done();
})().catch((e) => {
  console.log('FAIL', e.stack);
  process.exit(1);
});
