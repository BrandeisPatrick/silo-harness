// Live checks of Settings → Appearance → Text size, the zoom of the app's window: ⌘+, ⌘− and ⌘0 are the same thing, it
// is kept over a relaunch, the page in the Browser pane stays in its place and keeps a zoom of its own, and in the
// narrowest window nothing runs out of it: the details step aside, then the sidebar.
// Run: npm run build && node test/live/text-size.js [screenshot-dir]
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-text-size-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-text-size-')));
  const profile = path.join(base, 'profile');
  const site = http.createServer((_q, r) => r.setHeader('content-type', 'text/html').end('<title>Page</title><h1>A page</h1>'));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const start = () => launch({ profile, mock: true, config: { theme: 'light' }, args: [`--inspect=${port}`, ...(process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean)] });
  let app = await start();

  /** Runs an expression in the main process (through its inspector) */
  const main = async (expression) => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const ws = new WebSocket(list[0].webSocketDebuggerUrl);
    await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
    const said = new Promise((resolve) => (ws.onmessage = (m) => resolve(JSON.parse(m.data))));
    ws.send(js({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    const { result } = await said;
    ws.close();
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed in the main process');
    return result.result.value;
  };
  const E = `process.mainModule.require('electron')`;
  const win = `${E}.BrowserWindow.getAllWindows()[0]`;
  const menu = (label) => main(`(() => { ${E}.Menu.getApplicationMenu().items.flatMap((i) => i.submenu?.items ?? []).find((i) => i.label === ${js(label)} && i.visible).click(); return true; })()`);
  const draw = async () => {
    await main(`(async () => { for (let i = 0; i < 3; i++) { ${win}.webContents.invalidate(); await Promise.race([${win}.webContents.capturePage(), new Promise((r) => setTimeout(r, 500))]); } return true; })()`);
    await sleep(300);
  };
  const percent = () => main(`Math.round(${win}.webContents.getZoomFactor() * 100)`);
  /** The page's own view, and where the window has the place for it, both in points of the window */
  const page = async () => {
    const f = await main(`${win}.webContents.getZoomFactor()`);
    const want = await app.evaluate(`(() => { const r = document.querySelector('#browser-view').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
    const is = await main(`(() => { const v = ${win}.contentView.children.map((c) => ({ c, b: c.getBounds() })).find((x) => /127\\.0\\.0\\.1/.test(x.c.webContents?.getURL() ?? '')); return v ? [v.b.x, v.b.y, v.b.width, v.b.height] : null; })()`);
    return { is, want: want.map((v) => Math.round(v * f)), zoom: await main(`${E}.webContents.getAllWebContents().filter((w) => /127\\.0\\.0\\.1/.test(w.getURL())).map((w) => Math.round(w.getZoomFactor() * 100))[0]`) };
  };
  const until = async (ok) => {
    for (let i = 0; i < 40 && !(await ok()); i++) await sleep(100);
  };
  const resize = async (w, h) => {
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    for (let i = 0; i < 12 && Math.abs((await app.evaluate('innerWidth')) - w / ((await percent()) / 100)) > 1; i++) await draw();
    await draw();
  };
  const picture = async (name) => {
    for (const theme of ['light', 'dark']) {
      await app.setTheme(theme);
      await draw();
      await app.screenshot(path.join(shots, `${name}-${theme}.png`));
    }
    await app.setTheme('light');
  };
  /** Until nothing moves: the sidebar slides, and a hidden window is late */
  const still = async () => {
    for (let i = 0, was = ''; i < 20; i++) {
      await draw();
      const now = js(await seen());
      if (now === was) return JSON.parse(now);
      was = now;
    }
    return seen();
  };
  /** In every section of Settings: controls that lie over the words beside them, or run out of their row */
  const rowsWrong = async () => {
    const wrong = [];
    for (const id of await app.evaluate(`[...document.querySelectorAll('.sp-nav [data-section]')].map((e) => e.dataset.section)`)) {
      await app.evaluate(`window.__oc_debug.settings.open(${js(id)})`);
      await sleep(250);
      wrong.push(...(await app.evaluate(`[...document.querySelectorAll('#settings .sp-row')].filter((r) => r.offsetParent).flatMap((r) => {
        const text = r.querySelector(':scope > .sp-row-text'), control = r.querySelector(':scope > .sp-row-control');
        if (!text || !control || !text.offsetParent) return [];
        const range = document.createRange(); range.selectNodeContents(text);
        const words = [...range.getClientRects()].filter((b) => b.width > 1), box = r.getBoundingClientRect();
        return [...control.children].filter((c) => !c.classList.contains('sp-saved')).map((c) => c.getBoundingClientRect()).filter((c) => c.width && (c.right > box.right + 1 || c.left < box.left - 1 || words.some((w) => w.left < c.right - 1 && w.right > c.left + 1 && w.top < c.bottom - 1 && w.bottom > c.top + 1 && w.right <= text.getBoundingClientRect().right + 1))).map(() => ${js(id)} + ': ' + r.dataset.row);
      })`)));
    }
    return wrong;
  };
  const seen = () =>
    app.evaluate(`(() => {
      const box = (s) => { const el = document.querySelector(s); const r = el?.getBoundingClientRect(); return el && !el.hidden && r.width > 1 ? { x: Math.round(r.left), end: Math.round(r.right) } : null; };
      const cut = [...document.querySelectorAll('.topbar button, .composer button, .pane-strip button, #pane-toggle, #sidebar-toggle')].filter((e) => e.offsetParent !== null || getComputedStyle(e).position === 'fixed').filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => e.id || e.className);
      return { side: box('.sidebar'), chat: box('.transcript-wrap'), rail: box('#mod-rail'), pane: box('.side-pane'), window: innerWidth, scroll: document.documentElement.scrollWidth, cut };
    })()`);
  /** What lies over the next one, or past the window's edge */
  const out = (s) => [...[s.side, s.chat, s.rail, s.pane].filter(Boolean).flatMap((b, i, all) => (b.end > (all[i + 1]?.x ?? s.window) + 1 ? [b] : [])), ...s.cut, ...(s.scroll > s.window ? ['scrolls'] : [])];
  const placed = (p) => Boolean(p.is) && p.is.every((v, i) => Math.abs(v - p.want[i]) <= 1);

  try {
    await app.evaluate(`oc.rpc('browser.go', 'http://127.0.0.1:${site.address().port}/')`);
    await app.waitFor(`oc.browser.state().then((s) => s.title === 'Page' && !s.loading)`, 10_000, 'the page');
    await draw();
    let p = await page();
    check('100 %: the page is in its place', (await percent()) === 100 && placed(p), p);
    await menu('Zoom In');
    await draw();
    p = await page();
    check('⌘+ from the menu: 110 %, the page still in its place, its own zoom as it was', (await percent()) === 110 && placed(p) && p.zoom === 100, { percent: await percent(), ...p });

    // ---- The row in Settings is the same thing ----
    const row = `document.querySelector('#sp-row-textSize')`;
    const chosen = () => app.evaluate(`${row}?.querySelector('input:checked')?.closest('label')?.textContent.trim()`);
    await app.evaluate(`window.__oc_debug.settings.open('textSize')`);
    await app.waitFor(`Boolean(${row})`, 5000, 'the row');
    check('Settings → Appearance → Text size shows it', (await chosen()) === '110%', await chosen());
    await app.evaluate(`[...${row}.querySelectorAll('label')].find((l) => l.textContent.trim() === '125%').querySelector('input').click()`);
    await until(async () => (await percent()) === 125);
    check('… and sets it', (await percent()) === 125, await percent());
    await menu('Actual Size');
    await until(async () => (await chosen()) === '100%');
    check('⌘0: 100 %, in the open row too', (await percent()) === 100 && (await chosen()) === '100%', [await percent(), await chosen()]);
    await app.evaluate(`[...${row}.querySelectorAll('label')].find((l) => l.textContent.trim() === '125%').querySelector('input').click()`);
    await until(async () => (await percent()) === 125);
    await picture('1-settings-125');
    await app.evaluate(`document.querySelector('#settings').close()`);

    // ---- In the narrowest window nothing runs out of it ----
    const widths = {};
    for (const [w, h] of [[1440, 900], [1200, 750], [960, 600]]) {
      await resize(w, h);
      widths[w] = await still();
      p = await page();
      check(`125 %, ${w} wide: nothing runs out of the window or lies over another`, !out(widths[w]).length && placed(p), { out: out(widths[w]), ...widths[w], page: p });
      await picture(`2-125-${w}`);
    }
    check('960: the details and then the sidebar step aside for the chat and the pane', !widths[960].rail && !widths[960].side && widths[960].pane && widths[960].chat, widths[960]);
    await app.click('#sidebar-toggle');
    let s = await still();
    check('asked for, the sidebar takes the pane\'s place', s.side && !s.pane && s.chat && !out(s).length, s);
    await picture('3-125-960-sidebar');
    await app.click('#rail-toggle');
    s = await still();
    check('… and the details the sidebar\'s', s.rail && !s.side && !s.pane && !out(s).length, s);
    await app.click('#rail-toggle');
    s = await still();
    check('… which is back when they are closed', s.side && !s.rail && !out(s).length, s);
    await app.click('#pane-toggle');
    s = await still();
    check('the pane again: the sidebar steps aside', s.pane && !s.side && !out(s).length, s);
    await app.evaluate(`window.__oc_debug.settings.open('textSize')`);
    await sleep(500);
    s = await app.evaluate(`(() => { const r = document.querySelector('#settings').getBoundingClientRect(); const cut = [...document.querySelectorAll('#settings button, #settings input, #settings select, #settings h2')].filter((e) => e.offsetParent && e.getBoundingClientRect().width).filter((e) => { const b = e.getBoundingClientRect(); return b.right > innerWidth + 1 || b.left < -1; }).length; return { box: [r.left, r.top, r.right, r.bottom].map(Math.round), window: [innerWidth, innerHeight], cut }; })()`);
    check('Settings fits too', s.box[0] >= 0 && s.box[1] >= 0 && s.box[2] <= s.window[0] && s.box[3] <= s.window[1] && !s.cut, s);
    await picture('4-125-960-settings');
    let wrong = await rowsWrong();
    check('… and in every section no control lies over the words of its row', !wrong.length, wrong);
    await app.evaluate(`window.__oc_debug.settings.open('textSize')`);
    await app.evaluate(`[...${row}.querySelectorAll('label')].find((l) => l.textContent.trim() === '150%').querySelector('input').click()`);
    await until(async () => (await percent()) === 150);
    await draw();
    wrong = await rowsWrong();
    check('150 %: the same in Settings', !wrong.length, wrong);
    await app.evaluate(`document.querySelector('#settings').close()`);
    s = await still();
    p = await page();
    check('150 %, 960 wide: the same', !out(s).length && s.chat && s.pane && placed(p), { out: out(s), ...s, page: p });
    await picture('5-150-960');
    await resize(1440, 900);
    s = await still();
    check('with the room the sidebar is back', s.side && s.pane && !out(s).length, s);

    // ---- Kept ----
    await app.close();
    app = await start();
    await app.waitFor(`document.querySelector('.shell')`, 10_000, 'the window');
    check('started again: as it was left', (await percent()) === 150, await percent());
  } catch (err) {
    check('no crash', false, String(err && err.stack));
  } finally {
    await app.close();
    site.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})();
