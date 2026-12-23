// Live check of HTTPS for the phone page (Settings → Remote control) in the real window: offered once the page is on the
// network, turned on it makes a new link and names this machine's certificate; the page answers over it to a client that
// trusts the root, and to this machine in plain. The certificate and the server itself: test/remote.js.
// Run: npm run build && node test/live/remote-https.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, until } = require('./rig.js');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  let app;
  try {
    app = await launch({ mock: true, size: { width: 1100, height: 760 }, args: (process.env.SILO_LIVE_ARGS ?? '').split(' ').filter(Boolean) });
    const status = () => app.evaluate(`window.oc.rpc('remote.status')`);
    const shown = (id) => app.evaluate(`Boolean(document.querySelector('#sp-row-${id}')?.offsetParent)`);
    await app.evaluate(`window.__oc_debug.settings.open('remote-enabled')`);
    await until(() => shown('remote-enabled'));
    await app.click('#sp-row-remote-enabled input');
    await until(async () => (await status()).running);
    await app.evaluate(`[...document.querySelectorAll('#sp-row-remote-bind label, #sp-row-remote-bind [role=radio], #sp-row-remote-bind button')].find((x) => x.textContent.trim() === 'This network')?.click()`);
    await until(async () => (await status()).bind === 'lan' && (await shown('remote-https')));
    const before = await status();
    check('on the network: HTTPS is offered, off, and nothing to install yet', (await shown('remote-https')) && !(await shown('remote-certificate')) && before.urls.every((u) => u.startsWith('http://')), before);
    await app.click('#sp-row-remote-https input');
    await until(async () => (await status()).https && (await shown('remote-certificate')));
    const st = await status();
    const link = st.urls.find((u) => u.startsWith('https://'));
    check('a click turns it on: a certificate, and a new link', !!st.certificate && !st.error && new URL(st.urls[0]).pathname !== new URL(before.urls[0]).pathname, st);
    check('the row says what to do with it', /AirDrop it, install it, then trust it/.test(await app.text('#sp-row-remote-certificate')));
    if (link) {
      const { root } = JSON.parse(fs.readFileSync(path.join(app.profile, 'remote.json'), 'utf8')).certificate;
      const u = new URL(link);
      const code = await new Promise((resolve) => https.get({ host: u.hostname.endsWith('.local') ? '127.0.0.1' : u.hostname, port: u.port, path: u.pathname, servername: u.hostname, ca: root, headers: { host: u.host }, agent: false }, (r) => (r.resume(), resolve(r.statusCode))).on('error', (e) => resolve(e.message)));
      check('the page answers over it to one that trusts the root', code === 200, code);
    } else check('(this machine has no network address: no https link to try)', true);
    check('… and on this machine in plain', (await fetch(`${st.urls[0]}api/state`)).status === 200);
    await app.evaluate(`document.activeElement?.blur()`);
    await app.screenshotThemes(path.join(shots, 'remote-https'));
  } catch (err) {
    check(`no crash: ${err.message}`, false);
  } finally {
    await app?.close();
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
