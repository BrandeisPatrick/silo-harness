// Live check of Settings → Permissions → Websites (sandbox.allowSites) in the real window: hidden while the sandbox is
// off, an address pasted from the browser becomes its site, this Mac and a whole address space are refused in words,
// and the list is saved. What the list does: test/site-filter.js (under the real sandbox on macOS).
// Run: npm run build && node test/live/sandbox-sites.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  let app;
  try {
    app = await launch({ mock: true, size: { width: 1100, height: 900 }, args: (process.env.SILO_LIVE_ARGS ?? '').split(' ').filter(Boolean) });
    const ROW = '#sp-row-sandbox-allowSites';
    const saved = () => app.evaluate(`window.oc.getConfig().then((c) => JSON.stringify(c.sandbox?.allowSites ?? null))`);
    const type = async (text) => {
      await app.fill('#sandbox-allowSites', text);
      await app.evaluate(`document.querySelector('#sandbox-allowSites').dispatchEvent(new FocusEvent('blur'))`);
    };
    await app.evaluate(`window.__oc_debug.settings.open('sandbox-enabled')`);
    await app.waitFor(`Boolean(document.querySelector('${ROW}'))`, 10_000, 'the row');
    check('hidden while the sandbox is off', await app.evaluate(`document.querySelector('${ROW}').hidden`));
    await app.click('#sp-row-sandbox-enabled input');
    await app.waitFor(`!document.querySelector('${ROW}').hidden`, 5000, 'Websites to show');
    for (const [typed, words] of [['localhost:3000', /is this Mac: use Local ports/], ['*.com', /write a name, such as/], ['*', /write a name, such as/]]) {
      await type(typed);
      await app.waitFor(`!document.querySelector('${ROW} .sp-problem').hidden`, 5000, 'the problem line');
      const said = await app.text(`${ROW} .sp-problem`);
      check(`"${typed}" is refused in words, and not saved`, words.test(said ?? '') && (await saved()) === 'null', said);
    }
    await type('https://registry.npmjs.org/react\n*.pypi.org\nregistry.npmjs.org');
    await app.waitFor(`window.oc.getConfig().then((c) => c.sandbox?.allowSites?.length === 2)`, 5000, 'the sites saved');
    check('an address becomes its site, each once', (await saved()) === '["registry.npmjs.org","*.pypi.org"]', await saved());
    // (a Linux machine has no sandbox and says so under the switch: not in the picture)
    await app.evaluate(`(() => { document.querySelector('#sp-row-sandbox-enabled .sp-row-desc').textContent = 'In Auto mode, commands in the sandbox run without the check: they can write only in the project and temp folders.'; document.activeElement?.blur(); document.querySelector('#sp-row-sandbox-enabled').closest('.sp-group').scrollIntoView({ block: 'start' }); })()`);
    await app.evaluate(`document.querySelector('#sp-row-sandbox-enabled').closest('.sp-group').id = 'shot'`);
    await app.screenshotThemes(path.join(shots, 'sandbox-sites'), '#shot', 16);
  } catch (err) {
    check(`no crash: ${err.message}`, false);
  } finally {
    await app?.close();
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
