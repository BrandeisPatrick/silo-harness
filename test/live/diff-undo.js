// Live check of Undo on one change of the Diff pane, in a git repository with changes: the button on the line under the
// pointer and the lines it marks, that change alone undone on disk, Put it back, the last change of the last file, a file
// that changed since, and the keyboard alone. No model.
// Run: npm run build && node test/live/diff-undo.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, checker } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const OLD = `import { clientIp } from './ip';

const hits = new Map();
const MAX = 50;

export function rateLimit(req, res, next) {
  const key = clientIp(req);
  hits.set(key, (hits.get(key) ?? 0) + 1);
  next();
}
`;
const NEW = OLD.replace('const MAX = 50;\n', 'const MAX = 100;\nconst WINDOW_MS = 60_000;\n').replace('  next();\n', '  if (hits.get(key) > MAX) return tooMany(res);\n  next();\n');

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-du-')));
  const file = path.join(project, 'src/rate-limit.js');
  const read = () => fs.readFileSync(file, 'utf8');
  fs.mkdirSync(path.join(project, 'src'));
  fs.writeFileSync(file, OLD);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'first');
  fs.writeFileSync(file, NEW);
  const app = await launch({ mode: 'bypass', mock: true, project, size: { width: 1440, height: 860 }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const line = (text) => `[...document.querySelectorAll('#change-detail .line[data-i]')].find((l) => l.querySelector('.tx').textContent.includes(${js(text)}))`;
  const button = `document.querySelector('.du-undo')`;
  const over = async (text) => {
    const at = await ev(`(() => { const r = ${line(text)}.getBoundingClientRect(); return { x: r.left + 200, y: r.top + r.height / 2 }; })()`);
    for (const dx of [-3, 0]) await app.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + dx, y: at.y });
    await app.settle();
  };
  const bar = () => ev(`(() => { const b = document.querySelector('.du-bar'); return !b || b.hidden || !b.getBoundingClientRect().height ? null : b.querySelector('.du-said').textContent; })()`);
  const stat = () => ev(`document.querySelector('#change-list .change-stat')?.textContent ?? ''`);
  try {
    await app.key('d', { meta: true, shift: true });
    await app.waitFor(line('WINDOW_MS'), 10_000, 'the diff');
    await over('const key');
    check('nothing to undo on an unchanged line', (await ev(`!${button}`)) && (await bar()) === null);

    await over('WINDOW_MS');
    check('on a changed line stands Undo, at its end', await ev(`${line('WINDOW_MS')}.contains(${button}) && getComputedStyle(${button}).opacity === '1' && ${button}.getAttribute('aria-label') === 'Undo this change (3 lines)'`), await ev(`${button}?.outerHTML`));
    const at = await ev(`(() => { const r = ${button}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await app.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    await app.settle();
    const marked = await ev(`[...document.querySelectorAll('.du-part .tx')].map((t) => t.textContent)`);
    check('… and it marks the lines it is about', js(marked) === js(['const MAX = 50;', 'const MAX = 100;', 'const WINDOW_MS = 60_000;']), marked);
    await ev(`${button}.focus({ focusVisible: true })`); // (the pictures lose the pointer when the theme changes)
    await app.screenshotThemes(path.join(shots, 'diff-undo'));
    await app.realClick(button);
    await app.waitFor(`!${line('WINDOW_MS')}`, 5000, 'the diff without the change');
    check('a click undoes that change alone', read() === NEW.replace('const MAX = 100;\nconst WINDOW_MS = 60_000;\n', 'const MAX = 50;\n') && (await stat()) === '+1', [read(), await stat()]);
    check('… and the pane says so', (await bar()) === 'Undid a change in rate-limit.js', await bar());
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'diff-undone'));
    await app.realClick(`document.querySelector('.du-back')`);
    await app.waitFor(line('WINDOW_MS'), 5000, 'the change again');
    check('Put it back: the file is as the agent left it', read() === NEW && (await bar()) === null);

    // Changed since the diff was drawn
    await over('tooMany');
    fs.writeFileSync(file, NEW.replace('tooMany(res)', 'tooMany(res, key)'));
    await app.realClick(button);
    await app.waitFor(line('tooMany(res, key)'), 5000, 'the diff of the file now');
    check('a file that changed since: not touched, said, and drawn again', read().includes('tooMany(res, key)') && (await ev(`document.body.innerText.includes("has changed since")`)) && (await bar()) === null);
    fs.writeFileSync(file, NEW);
    await ev(`window.__oc_debug.emit({ type: 'changes_updated', count: 1 })`);
    await app.waitFor(`!${line('res, key')}`, 5000, 'the first text');

    // The keyboard alone: the line's +, Tab, Undo; then the last change
    await ev(`document.querySelector('.dc-add').focus()`);
    const onLine = () => ev(`document.activeElement.closest('.line')?.querySelector('.tx').textContent ?? ''`);
    for (let i = 0; i < 20 && !(await onLine()).includes('tooMany'); i++) await app.key('ArrowDown');
    await app.key('Tab');
    check('with the keyboard: ↓ to the line, Tab to its Undo', await ev(`document.activeElement === ${button} && ${line('tooMany')}.contains(${button}) && document.querySelectorAll('.du-part').length === 1`));
    await app.key('Enter');
    await app.waitFor(`!${line('tooMany')}`, 5000, 'the change gone');
    check('… Enter undoes it, and the focus stays in the diff', !read().includes('tooMany') && read().includes('WINDOW_MS') && (await ev(`document.activeElement.matches('.dc-add')`)), await ev(`document.activeElement.className`));
    await over('WINDOW_MS');
    await app.realClick(button);
    await app.waitFor(`!document.querySelector('#changes-empty').hidden`, 5000, 'no changes');
    check('the last change undone: no changes left, and it can still be put back', read() === OLD && (await bar()) === 'Undid a change in rate-limit.js');
    await app.settle();
    await app.screenshot(path.join(shots, 'diff-undone-last.png'));
    await app.realClick(`document.querySelector('.du-back')`);
    await app.waitFor(line('WINDOW_MS'), 5000, 'the last change again');
    check('… Put it back brings the file back to the list', read() === NEW.replace('  if (hits.get(key) > MAX) return tooMany(res);\n', '') && (await stat()) === '+2 −1', await stat());
    check('no errors in the window', app.errors().length === 0, app.errors());
  } finally {
    await app.close();
    fs.rmSync(project, { recursive: true, force: true });
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
