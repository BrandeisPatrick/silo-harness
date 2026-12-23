// Live check of a session that works in two repositories, with the mock model: the card for a file of the other one offers
// to work there, the next edit there runs, the top bar and the Environment panel name both, @ finds its files, the Diff
// pane shows and commits either, /add-dir adds one and the folder menu removes it.
// Run: npm run build && node test/live/folders.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, checker } = require('./rig.js');

const { check, done } = checker();
const js = (v) => JSON.stringify(v);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  // A home folder of its own, so that the paths read as they do on a Mac: ~/Code/shop-web
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-folders-')));
  const repo = (name, files) => {
    const dir = path.join(home, 'Code', name);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'First');
    return dir;
  };
  const web = repo('shop-web', { 'src/cart.ts': "export const total = (c) => fetch('/cart/total', c);\n" });
  const api = repo('shop-api', { 'src/cart.ts': 'export function total(items) {\n  return sum(items);\n}\n', 'src/coupon.ts': 'export const coupons = [];\n' });
  repo('shop-docs', { 'README.md': '# Docs\n' });

  const app = await launch({ mode: 'acceptEdits', mock: true, project: web, size: { width: 1440, height: 900 }, env: { HOME: home }, args: (process.env.SILO_LIVE_ARGS || '').split(' ').filter(Boolean) });
  const ev = (x) => app.evaluate(x);
  const text = (sel) => ev(`document.querySelector(${js(sel)})?.innerText ?? null`);
  const shown = (sel) => ev(`(() => { const e = document.querySelector(${js(sel)}); return !!e && e.getBoundingClientRect().height > 0; })()`);
  const menu = () => ev(`[...document.querySelectorAll('.folder-menu [role^="menuitem"]')].map((i) => i.innerText.replace(/\\s+/g, ' ').trim())`);
  const pick = (word) => app.realClick(`[...document.querySelectorAll('.folder-menu [role^="menuitem"]')].find((i) => i.innerText.includes(${js(word)}))`);
  let n = 0;
  const edit = (file, from, to) => ({ content: '', toolCalls: [{ id: `e${++n}`, name: 'edit_file', args: { path: file, old_string: from, new_string: to } }] });
  const read = (file) => ({ content: '', toolCalls: [{ id: `r${++n}`, name: 'read_file', args: { path: file } }] });
  try {
    // ---------- 1. The card ----------
    app.mock.state.replies.push(
      { ...read(path.join(api, 'src/cart.ts')), content: 'The total is worked out in the API, so the coupon goes there first.' },
      edit(path.join(api, 'src/cart.ts'), 'return sum(items);', 'return sum(items) - discount(items);'),
      { ...read(path.join(api, 'src/coupon.ts')) },
      edit(path.join(api, 'src/coupon.ts'), 'export const coupons = [];', 'export const coupons = [];\nexport const discount = (items) => items.length > 3 ? 5 : 0;'),
      { ...read('src/cart.ts') },
      edit('src/cart.ts', "fetch('/cart/total', c)", "fetch('/cart/total?coupon=1', c)"),
      { content: 'The API takes the coupon off, and the page asks for it.' },
    );
    await app.send('Take the coupon off in the cart, in the API and on the page');
    await app.waitFor(`Boolean(document.querySelector('.approval:not(.decided)'))`, 20_000, 'the card');
    await app.settle();
    await ev(`document.querySelector('.approval:not(.decided) .btn.more').click()`);
    const answers = await app.waitFor(`(() => { const l = [...document.querySelectorAll('[role^="menuitem"]')].map((i) => i.innerText); return l.length && l; })()`, 4000, 'the wider answers');
    check('a file of the other repository: the card offers to work there', answers.some((a) => a.includes('Add ~/Code/shop-api to this session')), answers);
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'folder-card'));
    await app.realClick(`[...document.querySelectorAll('[role^="menuitem"]')].find((i) => i.innerText.includes('Add ~/Code/shop-api'))`);
    await app.waitIdle();
    check('… and then no more questions', fs.readFileSync(path.join(api, 'src/coupon.ts'), 'utf8').includes('discount') && fs.readFileSync(path.join(web, 'src/cart.ts'), 'utf8').includes('coupon=1') && (await app.count('.approval:not(.decided)')) === 0);
    const row = await ev(`[...document.querySelectorAll('#messages *')].some((e) => e.textContent === 'Added ~/Code/shop-api to this session' || e.innerText?.includes('Added ~/Code/shop-api to this session'))`);
    check("the call's row says what was answered", row || (await ev(`document.querySelector('#messages').textContent.includes('Added ~/Code/shop-api to this session')`)));

    // ---------- 2. Where it shows ----------
    check('the top bar names both', (await text('#cwd-btn')).replace(/\s+/g, ' ') === '~/Code/shop-web + shop-api', await text('#cwd-btn'));
    const rail = await app.waitFor(`document.querySelector('iframe.mod-frame') && true`, 8000, 'the Environment panel').then(() => app.frameEval('environment', 'document.body.innerText'));
    check('the Environment panel too', /shop-web/.test(rail) && /shop-api/.test(rail), rail);
    await app.realClick(`document.querySelector('#cwd-btn')`);
    await app.waitFor(`document.querySelectorAll('.folder-menu [role^="menuitem"]').length === 4`, 4000, 'the folder menu');
    check('its menu: the other folder to remove, one more to add, another working folder, here or on another machine', js(await menu()) === js(['~/Code/shop-api Remove', 'Also work in another folder…', 'Choose another folder…', 'On another machine…']), await menu());
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'folder-menu'));
    await app.key('Escape');

    // ---------- 3. @ ----------
    await app.fill('#input', 'Look at @coup');
    await app.waitFor(`[...document.querySelectorAll('[role="option"]')].some((o) => /coupon\\.ts/.test(o.innerText))`, 6000, 'the file menu');
    const hits = await ev(`[...document.querySelectorAll('[role="option"]')].map((o) => o.innerText.replace(/\\s+/g, ' ').trim())`);
    check('@ finds its files', hits.some((h) => /coupon\.ts/.test(h) && /\.\.\/shop-api\/src/.test(h)), hits);
    await app.key('Enter');
    check('… and names them from the working directory', (await ev(`(document.querySelector('#input').value ?? document.querySelector('#input').innerText)`)).includes('@../shop-api/src/coupon.ts'));
    await app.fill('#input', '');

    // ---------- 4. The Diff pane ----------
    await app.key('d', { meta: true, shift: true });
    await app.waitFor(`document.querySelectorAll('.change-row').length >= 3 || document.querySelectorAll('.change-base').length >= 3`, 8000, 'the changed files');
    const names = await ev(`[...document.querySelectorAll('.change-base')].filter((e) => e.getBoundingClientRect().height).map((e) => (e.parentElement.innerText.replace(/\\s+/g, ' ').trim()))`);
    check('the Diff pane lists both repositories, its own first', names.length === 3 && !names[0].includes('shop-api') && names.slice(1).every((x) => x.includes('shop-api')), names);
    await app.waitFor(`document.querySelector('.commit-open')?.getBoundingClientRect().height > 0`, 8000, 'the Commit button');
    await app.realClick(`document.querySelector('.commit-open')`);
    await app.waitFor(`!document.querySelector('.commit-form').hidden`, 3000, 'the form');
    check('the commit form asks which repository', (await shown('.commit-repository')) && js(await ev(`[...document.querySelectorAll('#commit-repository option')].map((o) => o.textContent + (o.selected ? '*' : ''))`)) === js(['shop-web (1 file)*', 'shop-api (2 files)']), await text('.commit-repository'));
    await ev(`(() => { const s = document.querySelector('#commit-repository'); s.value = ${js(api)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await app.waitFor(`document.querySelectorAll('.commit-file').length === 2`, 4000, 'the files of the other repository');
    await app.fill('#commit-message', 'Take the coupon off the total');
    await app.settle();
    await app.screenshotThemes(path.join(shots, 'folder-commit'));
    await app.realClick(`document.querySelector('.commit-go')`);
    await app.waitFor(`document.querySelector('.commit-form').hidden`, 10_000, 'the commit');
    check('it commits there and only there', git(api, 'log', '-1', '--format=%s') === 'Take the coupon off the total' && git(api, 'status', '--porcelain') === '' && git(web, 'log', '-1', '--format=%s') === 'First' && git(web, 'status', '--porcelain') !== '');

    // ---------- 5. Adding and removing ----------
    await app.fill('#input', '/add-dir ~/Code/shop-docs');
    await app.key('Enter');
    await app.waitFor(`document.querySelector('#cwd-btn').innerText.includes('2 folders')`, 6000, 'the second folder');
    check('/add-dir adds one', (await ev(`document.querySelector('#messages').textContent`)).includes('This session works in ~/Code/shop-docs too.'));
    await app.realClick(`document.querySelector('#cwd-btn')`);
    await app.waitFor(`document.querySelectorAll('.folder-menu [role^="menuitem"]').length === 5`, 4000, 'both in the menu');
    await pick('shop-api');
    await app.waitFor(`document.querySelector('#cwd-btn').innerText.includes('+ shop-docs')`, 6000, 'one folder less');
    check('the menu removes one', !(await menu()).length);
    check('nothing went wrong in the window', !app.errors().length, app.errors());
  } catch (err) {
    console.error('CRASH', err);
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
    app.kill();
    process.exit(1);
  }
  app.kill();
  process.exit(done() ? 1 : 0);
})();
