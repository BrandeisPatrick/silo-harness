// Live checks of a narrow window: the sidebar, the chat, the details rail and the side pane lie side by side and none is
// cut off, at every width the window can have. Where all of them have no room the details step aside, come back with the
// room, and asked for take the pane's place.
// Run: npm run build && node test/live/narrow-window.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, sleep } = require('./rig.js');

const { check, done } = checker();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-narrow-shots-'));
  fs.mkdirSync(shots, { recursive: true });
  const app = await launch({ mock: true, size: { width: 1440, height: 800 }, scale: 1 });
  /** A hidden window runs its resize observers only when it draws */
  const draw = async () => {
    for (let i = 0; i < 3; i++) await Promise.race([app.cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } }), sleep(400)]);
  };
  const size = async (width) => {
    // Asked for until it holds (a picture taken just before can undo it), then until nothing moves: a busy machine is late
    for (let i = 0, was = ''; i < 25; i++) {
      if ((await app.evaluate('innerWidth')) !== width) await app.cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      await sleep(200);
      await draw();
      const now = await seen();
      if (now.window === width && JSON.stringify(now) === was) return;
      was = JSON.stringify(now);
    }
    throw new Error(`The window does not become ${width} wide.`);
  };
  const click = async (sel) => {
    await app.click(sel);
    await sleep(250);
    await draw();
  };
  const seen = () =>
    app.evaluate(`(() => {
      const box = (s) => { const el = document.querySelector(s); const r = el?.getBoundingClientRect(); return el && !el.hidden && r.width ? { x: Math.round(r.left), w: Math.round(r.width), end: Math.round(r.right) } : null; };
      const pressed = (s) => document.querySelector(s).getAttribute('aria-pressed') === 'true';
      return { chat: box('.transcript-wrap'), rail: box('#mod-rail'), pane: box('.side-pane'), window: innerWidth, railOn: pressed('#rail-toggle'), paneOn: pressed('#pane-toggle'), scroll: document.documentElement.scrollWidth };
    })()`);
  /** What lies over something else or past the window's edge */
  const cut = (s) => [s.chat, s.rail, s.pane].filter(Boolean).flatMap((b, i, all) => (b.end > (all[i + 1]?.x ?? s.window) + 1 ? [b] : []));
  try {
    await app.waitFor(`!document.querySelector('#mod-rail').hidden`, 8000, 'the details');
    const at = {};
    for (const w of [1440, 1280, 1200, 1100, 1024, 960]) {
      await size(w);
      at[w] = await seen();
      if (w !== 1200 && w !== 960) continue;
      await app.screenshot(path.join(shots, `narrow-${w}.png`));
    }
    const wrong = Object.entries(at).filter(([w, s]) => s.window !== Number(w) || cut(s).length || s.scroll > s.window);
    check('nothing is cut off or lies over another, from 1440 to 960', !wrong.length, wrong);
    check('1200: all of them have room', at[1200].rail && at[1200].pane && at[1200].chat.w >= 320 && at[1200].rail.w >= 240, at[1200]);
    check('1100: the details step aside, and their button says so', !at[1100].rail && !at[1100].railOn && at[1100].pane && at[1100].paneOn, at[1100]);
    await size(1440);
    let s = await seen();
    check('they are back with the room', s.rail && s.railOn && s.pane, s);

    await size(1024);
    await click('#rail-toggle');
    s = await seen();
    check('asked for at 1024 they take the place of the pane', s.rail && s.railOn && !s.pane && !s.paneOn && !cut(s).length, s);
    await click('#pane-toggle');
    s = await seen();
    check('… and the pane takes it back', !s.rail && !s.railOn && s.pane && s.paneOn && !cut(s).length, s);
    await click('#pane-toggle');
    s = await seen();
    check('… with the pane closed they are there again', s.rail && s.railOn && !s.pane, s);
    await click('#rail-toggle');
    await click('#pane-toggle');
    await size(1440);
    s = await seen();
    check('closed by hand they stay closed, however wide the window', !s.rail && !s.railOn && s.pane, s);
  } finally {
    await app.close();
  }
  done();
})().catch((err) => {
  console.error('FAIL', err);
  process.exit(1);
});
