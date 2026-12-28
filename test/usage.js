// The usage totals (src/main/records/usage*.ts, docs/records.md): each counted model call is added to its day's sums as it
// is made, by project, cost code, model and purpose, with the price it had then; a deleted session changes nothing;
// several processes add to one file; silo usage prints it. Run: npm run build && node test/usage.js
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { check, done, same, sleep } = require('./support/check.js');
const { runApp } = require('./support/run-app.js');
const { addToDays, readUsage, usageBy, usageDir } = dist('records/usage-file.js');
const { firstDay } = dist('records/usage.js');
const { usageSince } = dist('records/usage-print.js');
const { checkSetting } = dist('config/index.js');
const { yoursAlone } = dist('config/project-scope.js');

const row = (day, project, model, more = {}) => ({ day, project, code: '', model, purpose: 'turn', calls: 1, unpriced: 0, input: 100, cacheRead: 0, cacheWrite: 0, output: 10, usd: 1, ...more });

(async () => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-usage-')));

  // ---------- 1. The files ----------
  const dir = path.join(scratch, 'usage');
  addToDays(dir, [row('2026-01-01', '/a', 'm1'), row('2026-01-02', '/a', 'm2', { usd: 0, unpriced: 1 })]);
  addToDays(dir, [row('2026-01-01', '/a', 'm1'), row('2026-01-01', '/b', 'm1', { code: 'ACME-12', usd: 5 })]);
  const rows = readUsage(dir, '2026-01-01');
  check('a file for each day, a sum for each project, code, model and purpose', same(fs.readdirSync(dir).sort(), ['2026-01-01.json', '2026-01-02.json']) && rows.length === 3 && rows.find((r) => r.project === '/a' && r.day === '2026-01-01').calls === 2, rows);
  check('… readable by the user alone', (fs.statSync(path.join(dir, '2026-01-01.json')).mode & 0o777) === 0o600 && (fs.statSync(dir).mode & 0o777) === 0o700);
  check('summed by project, the dearest first, a code apart', same(usageBy(rows, ['project', 'code']).map((g) => [g.project, g.code, g.calls, g.usd, g.unpriced]), [['/b', 'ACME-12', 1, 5, 0], ['/a', '', 3, 2, 1]]));
  check('only the days asked for', readUsage(dir, '2026-01-02').length === 1 && readUsage(path.join(scratch, 'none'), '2026-01-01').length === 0);
  fs.writeFileSync(path.join(dir, '2026-01-02.json'), 'not json');
  addToDays(dir, [row('2026-01-02', '/c', 'm1')]);
  const { unreadUsage } = dist('records/usage-file.js');
  check('a file that cannot be read is set aside, not lost', readUsage(dir, '2026-01-02').length === 1 && fs.readdirSync(dir).some((n) => n.startsWith('2026-01-02.unreadable-')), fs.readdirSync(dir));
  fs.writeFileSync(path.join(dir, '2026-01-01.json'), '{"rows":[{},]}');
  const names = (since) => (unreadUsage?.(dir, since) ?? []).map((n) => n.replace(/\d{13}/, 'N'));
  check('… and named, that one and one nobody has written to since, while its day is asked for', same([names('2026-01-01'), names('2026-01-02'), names('2026-01-03')], [['2026-01-01.json', '2026-01-02.unreadable-N'], ['2026-01-02.unreadable-N'], []]), names('2026-01-01'));
  const many = path.join(scratch, 'many');
  const writer = `const { UsageCounter } = require(${JSON.stringify(path.join(projectDir, 'dist/main/records/usage.js'))});
    const u = new UsageCounter(${JSON.stringify(many)}, () => new Date(2026, 0, 5));
    for (let i = 0; i < 60; i++) { u.count({ promptTokens: 10, completionTokens: 1, model: 'm', for: 'turn', usd: 0.5 }, { project: '/a' }); u.flush(); }`;
  await Promise.all(Array.from({ length: 6 }, () => new Promise((res) => spawn(process.execPath, ['-e', writer], { stdio: 'inherit' }).on('close', res))));
  check('six processes at once: no call is lost', same(readUsage(many, '2026-01-01').map((r) => [r.calls, r.input, r.usd]), [[360, 3600, 180]]), readUsage(many, '2026-01-01'));
  const now = new Date(2026, 11, 25, 9);
  check('the last days count today', firstDay(7, now) === '2026-12-19' && usageSince('30d', now) === '2026-11-26' && usageSince('1w', now) === '2026-12-19' && usageSince('2026-12-01', now) === '2026-12-01' && usageSince('ever', now) === null);

  // ---------- 2. An app at work ----------
  const t = await runApp(projectDir, 'usage', { prices: { mock: { input: 1000, output: 1000 } }, costCode: 'HOUSE' });
  const { app, rt, state } = t;
  /** What the save dialog answers, and the name it proposed */
  let [chosen, proposed] = [null, ''];
  dist('records/setup.js').setupRecords(app, { source: 'app', chooseUsage: async (name) => ((proposed = name), chosen) });
  const one = async (cwd, model) => {
    const s = rt.create({ foreground: true, cwd });
    if (model) app.updateConfig((c) => ({ ...c, portkey: { ...c.portkey, model } }));
    state.replies.push({ content: '', toolCalls: [t.call('list_dir', { path: '.' })] }, { content: 'done' });
    rt.send(s.id, 'go');
    await t.idle(s.id);
    return s;
  };
  const tree = path.join(t.cwd, '.claude', 'worktrees', 'try');
  fs.mkdirSync(tree, { recursive: true });
  const a = await one(t.cwd);
  await one(tree, 'other-model');
  const totals = await app.invokeRpc('usage.totals', [7]);
  check('what the window is told: all, by project and by model', totals.all.calls === 4 && totals.byProject.length === 1 && totals.byProject[0].project === t.cwd && totals.byProject[0].code === 'HOUSE' && same(totals.byModel.map((g) => [g.model, g.calls, g.unpriced]), [['mock', 2, 0], ['other-model', 2, 2]]), totals);
  check('a worktree counts for its project; a call without a price is counted as one', totals.all.unpriced === 2 && totals.all.usd > 0 && totals.all.input > 0, totals.all);
  // The button in Settings: the days on screen, as the command writes them
  check('Export CSV: the dialog closed, nothing is written', (await app.invokeRpc('usage.export', [7])) === null && proposed === `Silo usage ${totals.since} to ${firstDay(1)}.csv`, proposed);
  chosen = path.join(t.tmp, 'week.csv');
  const written = await app.invokeRpc('usage.export', [7]);
  const csv = fs.readFileSync(chosen, 'utf8');
  check('… else the days shown are, by everything there is', written === chosen && csv.startsWith('day,project,costCode,model,purpose,calls') && csv.endsWith('\n') && csv.trim().split('\n').length === 3 && csv.includes(',HOUSE,mock,turn,2,'), csv);
  addToDays(usageDir(t.tmp), [row(firstDay(9), '/long-ago', 'm1')]);
  await app.invokeRpc('usage.export', [7]);
  check('… and no other day', fs.readFileSync(chosen, 'utf8') === csv && ((await app.invokeRpc('usage.export', [30])), fs.readFileSync(chosen, 'utf8').includes('/long-ago')));
  fs.rmSync(path.join(usageDir(t.tmp), `${firstDay(9)}.json`));
  process.env.SILO_SPACE = 'acme';
  await app.invokeRpc('usage.export', [7]);
  delete process.env.SILO_SPACE;
  check('in a space the file is named after it', proposed.startsWith('Silo usage acme '), proposed);
  chosen = path.join(t.tmp, 'no-such-folder', 'week.csv');
  check('a file that cannot be written is said', (await app.invokeRpc('usage.export', [7]).catch((err) => err.message)).includes('no-such-folder'));
  const usd = totals.byModel[0].usd;
  rt.forget(a.id);
  app.store.delete(a.id);
  app.updateConfig((c) => ({ ...c, prices: { mock: { input: 1, output: 1 } } }));
  check('a deleted session and another price leave the past as it was', (await app.invokeRpc('usage.totals', [7])).byModel[0].usd === usd);
  const text = fs.readdirSync(usageDir(t.tmp)).map((n) => fs.readFileSync(path.join(usageDir(t.tmp), n), 'utf8')).join('');
  check('numbers, folders and names only', !/go|done/.test(text.replace(t.cwd, '')) && Object.keys(JSON.parse(text).rows[0]).every((k) => ['project', 'code', 'model', 'purpose', 'calls', 'unpriced', 'input', 'cacheRead', 'cacheWrite', 'output', 'usd'].includes(k)), text);

  // ---------- 3. costCode ----------
  const bad = ['', '=1+1', 'a\nb', 'x'.repeat(65), '<b>', 'a"b', ' a', 7];
  check('costCode: a short, harmless label', ['ACME-12', 'Shop / phase 2', 'a'].every((v) => checkSetting('costCode', v) === null) && bad.every((v) => checkSetting('costCode', v) !== null), bad.filter((v) => checkSetting('costCode', v) === null));
  check('… which a project may set', yoursAlone('costCode') === null);

  // ---------- 4. silo usage ----------
  const silo = (...args) => {
    const r = spawnSync(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'usage', ...args], { encoding: 'utf8', env: { ...process.env, SILO_HARNESS_USER_DATA: t.tmp, HOME: t.tmp } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  let r = silo();
  check('silo usage: by project, the folder short, what has no price named', r.code === 0 && /^Since \d{4}-\d\d-\d\d\n\nPROJECT +COST CODE +CALLS/.test(r.out) && /~\/project +HOUSE +4 .*\$[\d.,]+ \+ 2 without a price/.test(r.out) && /\nall +4 /.test(r.out), r.out);
  r = silo('--by', 'model,day', '--csv', '--since', '7d');
  const lines = r.out.trim().split('\n');
  check('--csv: a row each, in the order of the days', lines[0] === 'day,model,calls,inputTokens,cacheReadTokens,cacheWriteTokens,outputTokens,usd,callsWithoutPrice' && lines.length === 3 && lines[2].includes('other-model,2,') && lines[2].endsWith(',0,2'), r.out);
  r = silo('--csv');
  check('… by everything there is without --by', r.out.startsWith('day,project,costCode,model,purpose,calls') && r.out.includes(',HOUSE,mock,turn,2,'), r.out);
  r = silo('--json', '--by', 'purpose');
  check('--json', JSON.parse(r.out).groups[0].purpose === 'turn' && JSON.parse(r.out).total.calls === 4, r.out);
  const today = path.join(usageDir(t.tmp), fs.readdirSync(usageDir(t.tmp)).filter((n) => n.endsWith('.json')).at(-1));
  const good = fs.readFileSync(today, 'utf8');
  fs.writeFileSync(today, good.replace(/\]\s*\}\s*$/, ',]}'));
  const bad2 = [silo(), silo('--csv'), silo('--json')];
  check('a day that cannot be read is named, with where it is, and the exit code is 1', bad2.every((x) => x.code === 1) && bad2.slice(0, 2).every((x) => x.err.includes(today) && /not in these numbers/.test(x.err)) && same(JSON.parse(bad2[2].out).unread, [today]) && !bad2[2].err, bad2);
  check('… and the window is told which', same((await app.invokeRpc('usage.totals', [7])).unread, [path.basename(today)]), (await app.invokeRpc('usage.totals', [7])).unread);
  fs.writeFileSync(today, good);
  check('… which is over when the file is whole again', silo().code === 0 && silo().err === '' && (await app.invokeRpc('usage.totals', [7])).unread === undefined);
  const { createSpace, enterSpace } = dist('platform/index.js');
  const outer = process.env.SILO_SPACE;
  const none = (await app.invokeRpc('usage.totals', [7])).space;
  createSpace({ name: 'acme' });
  enterSpace('acme');
  check('the window is told its space, so that the command it names reads the same numbers', none === undefined && (await app.invokeRpc('usage.totals', [7])).space === 'acme', none);
  if (outer === undefined) delete process.env.SILO_SPACE;
  else process.env.SILO_SPACE = outer;
  check('wrong use is said', silo('--by', 'agent').code === 2 && silo('--since', 'monday').code === 2 && silo('more').code === 2);
  await sleep(1);
  t.mock.close?.();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
