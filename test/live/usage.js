// Live: Settings → Usage. The totals of the last 7 and 30 days, by project and by model, with the calls that have no
// price named as such, a long list cut short, a call made just now counted, and a day that cannot be read named. In both themes.
// Run: npm run build && node test/live/usage.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker } = require('./rig.js');

const row = (project, model, more = {}) => ({ project, model, purpose: 'turn', calls: 10, unpriced: 0, input: 20_000, cacheRead: 400_000, cacheWrite: 30_000, output: 9_000, usd: 0.5, ...more });
/** The day `ago` days before today, where the computer is */
const day = (ago) => {
  const d = new Date();
  d.setDate(d.getDate() - ago);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-profile-'));
  const dir = path.join(profile, 'usage');
  fs.mkdirSync(dir);
  const home = os.homedir();
  const write = (ago, rows) => fs.writeFileSync(path.join(dir, `${day(ago)}.json`), JSON.stringify({ rows }));
  write(1, [row(`${home}/code/shop`, 'claude-sonnet-5', { calls: 214, usd: 6.42, code: 'ACME-12' }), row(`${home}/code/site`, 'claude-haiku-5-5', { calls: 41, usd: 0.18 }), row(`${home}/code/site`, 'qwen3:8b', { calls: 12, unpriced: 12, usd: 0 })]);
  write(20, Array.from({ length: 11 }, (_, i) => row(`${home}/clients/a-project-with-a-rather-long-name-${i}`, 'claude-sonnet-5', { usd: 1 + i / 10 })));
  const app = await launch({ profile, ownsProfile: true, mock: true, scale: 1 });
  const text = (id) => app.evaluate(`document.querySelector('#sp-row-${id}')?.innerText ?? ''`);
  const rows = (kind) => app.evaluate(`[...document.querySelectorAll('#sp-sec-usage [data-row^="usage-${kind}-"]')].map((r) => r.innerText.replace('Saved', '').replace(/\\s+/g, ' ').trim())`);
  try {
    await app.send('Hello');
    await app.waitIdle();
    await app.openSettings('usage');
    await app.waitFor(`document.querySelector('#sp-row-usage-project-0')`, 5000, 'the projects');
    const total = await text('usage-total');
    check('the last 7 days, a call made just now among them', /\$6\.60 \+ 13 calls without a price · 268 calls · /.test(total), total);
    const projects = await rows('project');
    check('by project, the dearest first, with its cost code', projects.length === 3 && /code\/shop ACME-12 · 214 calls · 459K tokens \$6\.42/.test(projects[0]), projects);
    const models = await rows('model');
    check('by model, and a model without a price says so', models.length === 4 && models.some((m) => /^qwen3:8b .*No price known$/.test(m)), models);
    check('outside a space the heading names none, and there is something to export', (await app.evaluate(`document.querySelector('#sp-sec-usage .sp-title').textContent`)) === 'Usage' && (await app.evaluate(`!document.querySelector('#sp-row-usage-export button').disabled`)));
    await app.screenshotThemes(path.join(shots, 'usage-1-week'));
    await app.evaluate(`[...document.querySelectorAll('#sp-row-usage-total label')].find((l) => /30/.test(l.innerText)).click()`);
    await app.waitFor(`document.querySelector('#sp-row-usage-project-rest')`, 5000, 'the longer list');
    const month = await rows('project');
    check('30 days: eight projects, and the rest in one row', month.length === 9 && /^6 more /.test(month[8]), month);
    await app.screenshotThemes(path.join(shots, 'usage-2-month'));
    fs.writeFileSync(path.join(dir, `${day(2)}.json`), '{"rows":[');
    await app.evaluate(`[...document.querySelectorAll('#sp-row-usage-total label')].find((l) => /7/.test(l.innerText)).click()`);
    await app.waitFor(`/cannot be read/.test(document.querySelector('#sp-row-usage-total').innerText)`, 5000, 'the day that cannot be read');
    const said = await app.evaluate(`document.querySelector('#sp-sec-usage').innerText.match(/[^\\n]*cannot be read[^\\n]*/g)`);
    check('a day that cannot be read is named once, beside the numbers it is missing from', said.length === 1 && said[0].startsWith(`${day(2)}.json cannot be read, so its calls are not in these numbers. To find it: silo usage`) && /268 calls/.test(await text('usage-total')), said);
    await app.screenshotThemes(path.join(shots, 'usage-3-unread'));
    check('no errors in the page', app.errors().length === 0, app.errors());
  } finally {
    await app.close();
  }
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
