// Settings → Appearance → Text size (src/main/app/text-size.ts): the five sizes, the steps of ⌘+, ⌘− and ⌘0, what the
// window is told, and what a settings.json, a project and a plugin may say; and when the sidebar steps aside for it
// (src/renderer/bars/sidebar-room.ts). The window itself: test/live/text-size.js.
// Run: node test/text-size.js (after npm run build)
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { check, done } = require('./support/check.js');

const root = path.join(__dirname, '..');
const dist = (m) => require(path.join(root, 'dist/main', m));
const { createTextSize, inWindow, nextTextSize, textSizeOf, windowButtonsAt } = dist('app/text-size.js');
const { checkSetting, settingsSchema, TEXT_SIZES } = { ...dist('config/settings.js'), ...dist('config/settings-file.js') };
const { PLUGIN_SETS } = dist('config/plugin-scope.js');

(async () => {
  check('five sizes, 100 when none is set or it is none of them', TEXT_SIZES.join() === '90,100,110,125,150' && textSizeOf({}) === 100 && textSizeOf({ textSize: 125 }) === 125 && textSizeOf({ textSize: 400 }) === 100);
  const walk = (from, ...changes) => changes.reduce((s, c) => nextTextSize(s, c), from);
  check('⌘+ and ⌘− go one step and stay at the ends, ⌘0 is 100', walk(100, 'in', 'in') === 125 && walk(150, 'in') === 150 && walk(100, 'out', 'out') === 90 && walk(125, 'reset') === 100);
  check('what the page measured is placed in points of the window', JSON.stringify(inWindow({ x: 100, y: 40, width: 200, height: 300 }, 1.25)) === JSON.stringify({ x: 125, y: 50, width: 250, height: 375 }));
  check('the window buttons stay in the middle of their bar', windowButtonsAt(100).y === 15 && [90, 125, 150].every((s) => Math.abs(windowButtonsAt(s).y + 7 - (22.5 * s) / 100) <= 1), [90, 100, 125, 150].map(windowButtonsAt));

  // ---- The window follows the setting, and the keys change it ----
  const told = [];
  const w = { isDestroyed: () => false, webContents: { setZoomFactor: (f) => told.push(f) } };
  const listeners = [];
  const app = {
    cfg: { textSize: 110 },
    fixed: false,
    config: () => app.cfg,
    onConfig: (cb) => listeners.push(cb),
    updateConfig(change) {
      const prev = app.cfg;
      app.cfg = { ...prev, ...(app.fixed ? {} : change) };
      for (const cb of listeners) cb(app.cfg, prev);
    },
  };
  let win = null;
  const size = createTextSize(app, () => win);
  size.apply();
  check('without a window nothing is told', !told.length && size.now() === 110);
  win = w;
  size.apply();
  size.step('in');
  check('a step is saved and seen at once', app.cfg.textSize === 125 && told[0] === 1.1 && told.at(-1) === 1.25, told);
  app.updateConfig({ textSize: 90 });
  check('Settings changes it the same way', told.at(-1) === 0.9 && size.now() === 90);
  const n = told.length;
  app.updateConfig({ theme: 'dark' });
  check('another setting does not touch it', told.length === n);
  app.fixed = true;
  size.step('in');
  check('held by a settings.json, the keys count for this run and the setting stays', told.at(-1) === 1 && size.now() === 100 && app.cfg.textSize === 90);

  // ---- Who may set it ----
  check('settings.json: one of the five', checkSetting('textSize', 125) === null && /expected one of 90, 100, 110, 125, 150/.test(checkSetting('textSize', 120)) && /got a string/.test(checkSetting('textSize', '125')), checkSetting('textSize', 120));
  check('… and in the schema', JSON.stringify(settingsSchema().properties.textSize.enum) === '[90,100,110,125,150]');
  check('not a project, not a plugin', /may not set how large your text is/.test(dist('config/project-scope.js').yoursAlone('textSize') ?? '') && Boolean(PLUGIN_SETS.textSize.never), PLUGIN_SETS.textSize);

  // ---- The room for it ----
  const { sidebarFits } = await import(pathToFileURL(path.join(root, 'dist/renderer/bars/sidebar-room.js')).href);
  check('the narrowest window has room for the sidebar at 100 %, beside the pane too', sidebarFits(960, true, false) && sidebarFits(960, false, true));
  check('at 125 % and 150 % not beside the pane, but beside the chat', [768, 640].every((x) => !sidebarFits(x, true, false) && sidebarFits(x, false, false) && !sidebarFits(x, false, true)));
  done();
})().catch((e) => {
  console.error('TEST CRASHED', e);
  process.exit(1);
});
