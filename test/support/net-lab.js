// A company's network on this machine, for the network suites: a certificate authority made on the spot (openssl), https
// servers it signs for, and a proxy that writes down what it is asked. The names (*.grid.test) exist only at the proxy.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

/** A certificate authority: its file, and certificates signed by it */
exports.authority = (name = 'Grid Internal CA') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-ca-'));
  const at = (f) => path.join(dir, f);
  const openssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-keyout', at('ca.key'), '-out', at('ca.pem'), '-subj', `/O=Grid Internal/CN=${name}`, '-addext', 'basicConstraints=critical,CA:TRUE');
  let n = 0;
  return {
    dir,
    file: at('ca.pem'),
    /** A certificate for these names (DNS:x or IP:x), and its key; `days` below 0: it has expired */
    sign(cn, names = [`DNS:${cn}`], { days = 30 } = {}) {
      const id = `c${++n}`;
      openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', at(`${id}.key`), '-out', at(`${id}.csr`), '-subj', `/CN=${cn}`);
      fs.writeFileSync(at(`${id}.ext`), `subjectAltName=${names.join(',')}\n`);
      const signed = (...until) => openssl('x509', '-req', '-in', at(`${id}.csr`), '-CA', at('ca.pem'), '-CAkey', at('ca.key'), '-CAcreateserial', '-out', at(`${id}.pem`), '-extfile', at(`${id}.ext`), ...until);
      try {
        signed('-days', String(days));
      } catch (err) {
        // OpenSSL 4 takes no days below 0, and older ones no dates
        if (days >= 0) throw err;
        signed('-not_before', '20200101000000Z', '-not_after', '20200102000000Z');
      }
      return { cert: at(`${id}.pem`), key: at(`${id}.key`) };
    },
  };
};

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

/** An http(s) server; `answer(req, body, res)` may return an object to send as JSON, or write itself */
exports.server = async (answer, tlsOptions) => {
  const seen = [];
  const handler = (req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const out = await answer(req, body, res);
      if (out !== undefined) res.writeHead(out.status ?? 200, { 'content-type': 'application/json', ...(out.headers ?? {}) }).end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body ?? out));
    });
  };
  const server = tlsOptions ? https.createServer({ ...tlsOptions, cert: fs.readFileSync(tlsOptions.cert), key: fs.readFileSync(tlsOptions.key), ...(tlsOptions.ca ? { ca: fs.readFileSync(tlsOptions.ca) } : {}) }, handler) : http.createServer(handler);
  server.on('tlsClientError', () => undefined);
  const port = await listen(server);
  return { port, seen, close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))) };
};

/**
 * A proxy: `hosts` maps the names it knows to ports here; `auth` "name:password" when it wants one; `refuse(host)` a
 * status it answers instead. `log` has a line for everything asked: "CONNECT host:port", "GET http://…".
 */
exports.proxy = async ({ hosts = {}, auth, refuse, tls: tlsOptions } = {}) => {
  const log = [];
  const portFor = (host, port) => hosts[host] ?? hosts[`${host}:${port}`];
  const allowed = (req) => !auth || req.headers['proxy-authorization'] === `Basic ${Buffer.from(auth).toString('base64')}`;
  const handler = (req, res) => {
    log.push(`${req.method} ${req.url}`);
    const url = new URL(req.url);
    const no = !allowed(req) ? 407 : refuse?.(url.hostname);
    if (no) return res.writeHead(no, no === 407 ? { 'proxy-authenticate': 'Basic realm="grid"' } : {}).end();
    const { 'proxy-authorization': _mine, ...headers } = req.headers;
    const out = http.request({ host: '127.0.0.1', port: portFor(url.hostname, url.port || 80), method: req.method, path: url.pathname + url.search, headers }, (back) => (res.writeHead(back.statusCode, back.headers), back.pipe(res)));
    out.on('error', () => res.writeHead(502).end());
    req.pipe(out);
  };
  const server = tlsOptions ? https.createServer({ cert: fs.readFileSync(tlsOptions.cert), key: fs.readFileSync(tlsOptions.key) }, handler) : http.createServer(handler);
  server.on('connect', (req, client, head) => {
    log.push(`CONNECT ${req.url}`);
    client.on('error', () => undefined);
    const [host, port] = req.url.split(':');
    const say = (line) => client.end(`HTTP/1.1 ${line}\r\n${line.startsWith('407') ? 'proxy-authenticate: Basic realm="grid"\r\n' : ''}content-length: 0\r\n\r\n`);
    if (!allowed(req)) return say('407 Proxy Authentication Required');
    const no = refuse?.(host);
    if (no) return say(`${no} ${http.STATUS_CODES[no]}`);
    const to = portFor(host, port);
    if (!to) return say('502 Bad Gateway');
    const up = net.connect(to, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(client).pipe(up);
    });
    up.on('error', () => client.destroy());
    client.on('close', () => up.destroy());
    up.on('close', () => client.destroySoon());
  });
  const port = await listen(server);
  return { port, log, url: `${tlsOptions ? 'https' : 'http'}://127.0.0.1:${port}`, close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))) };
};

/** A port nothing listens on */
exports.deadPort = async () => {
  const s = net.createServer();
  const port = await new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  await new Promise((r) => s.close(r));
  return port;
};
