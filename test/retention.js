// How long things are kept (src/main/records/retention.ts, docs/records.md): nothing set, nothing goes; what is old goes
// to the trash and out of it, runs and days of the audit log go, and what runs, is on screen or waits for somebody
// stays; one line in the audit log. Run: npm run build && node test/retention.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { runApp } = require('./support/run-app.js');

const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => Date.now() - days * DAY;
const uuid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
/** A run's name from that many days ago, as silo run makes them */
const runName = (days, n = 0) => `${new Date(ago(days)).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${String(n).padStart(3, '0')}abcd`;

(async () => {
  const t = await runApp(projectDir, 'retention', { historyTrashDays: 30 });
  const { app, rt, dist, tmp, cwd } = t;
  const { applyRetention } = dist('records/retention.js');
  const { setupAudit } = dist('records/setup.js');
  const { readLog, dayFiles } = dist('records/index.js');
  const { createHistory } = dist('history/service.js');
  const { Journal, newRunId } = dist('flows/journal.js');
  const { parseFlow } = dist('flows/parse.js');
  const { setupFlows } = dist('flows/setup.js');
  const history = createHistory(app, { noticeDelayMs: 5 });
  setupAudit(app, { source: 'app' });
  const keep = (retention) => app.updateConfig({ retention });
  const auditFolder = path.join(tmp, 'audit');
  const lines = () => {
    const out = [];
    const broken = readLog(auditFolder, (l) => out.push(l));
    return { out, broken };
  };

  // ---------- 1. What there is ----------
  const session = (title, days, more = {}) => {
    const s = app.store.get(rt.create({ cwd, title, foreground: false, ...(more.parentId ? { parentId: more.parentId } : {}) }).id);
    app.store.append(s, { role: 'user', content: title });
    app.store.save(s);
    Object.assign(s, more, { updatedAt: ago(days) });
    app.store.save(s, false);
    return s.id;
  };
  const text = '---\nname: a\ndescription: b\n---\n## Write\nWrite.\n\n## You\n- person: you\nGood?';
  const flow = parseFlow(text, { file: '/p/a.md', source: 'project' });
  const flowRun = (root, days, over, sessionId) => {
    const id = newRunId(ago(days) + Math.floor(Math.random() * 1000));
    const j = Journal.create(root, id, text);
    j.add({ t: 'start', id, flow, cwd, answers: {}, limits: {}, ...(sessionId ? { sessionId } : {}) }, ago(days), 0);
    if (over) j.add({ t: 'stop' }, ago(days), 0);
    j.close();
    return id;
  };
  const old = session('old', 100);
  const recent = session('recent', 10);
  const parent = session('parent of a recent one', 100);
  const child = session('its sub-session', 10, { parentId: parent });
  const gone = session('an old family', 100);
  const goneChild = session('its old sub-session', 100, { parentId: gone });
  const onScreen = session('on screen', 100);
  rt.setForeground(onScreen);
  const scheduled = session('a schedule goes on here', 100);
  app.provide('schedules', { list: () => [{ target: 'session', sessionId: scheduled }, { target: 'new' }] });
  const dream = session('a dream with a proposal', 100, { dream: { id: 'd', waiting: 1 } });
  const starter = session('started a flow', 100);
  const flowsRoot = path.join(tmp, 'flows');
  const waits = flowRun(flowsRoot, 100, false, starter);
  const step = session('a step of the waiting run', 100, { flow: { run: waits, step: 'Write', may: 'read' } });
  const over = flowRun(flowsRoot, 100, true);
  const overLately = flowRun(flowsRoot, 5, true);
  const commandFlows = path.join(tmp, 'runs', 'flows');
  const commandWaits = flowRun(commandFlows, 100, false);
  const commandOver = flowRun(commandFlows, 100, true);
  const folder = (root, name, days) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'x.json'), '{}');
    for (const p of [path.join(dir, 'x.json'), dir]) fs.utimesSync(p, ago(days) / 1000, ago(days) / 1000);
    return name;
  };
  const runs = path.join(tmp, 'runs');
  const editor = path.join(tmp, 'editor');
  const oldRun = folder(runs, runName(100), 100);
  const resumed = folder(runs, runName(100, 1), 3);
  const oldCases = folder(path.join(runs, 'cases'), runName(100), 100);
  const newCases = folder(path.join(runs, 'cases'), runName(3), 3);
  const oldChat = folder(editor, uuid(1), 100);
  const chat = folder(editor, uuid(2), 3);
  const other = folder(runs, 'something-else', 100);
  setupFlows(app, { wakeMs: 1e9 });
  const { appendToLog } = dist('records/index.js');
  for (const days of [400, 399, 90, 40]) appendToLog(auditFolder, [{ time: new Date(ago(days)).toISOString(), event: 'mode', value: 'ask' }], new Date(ago(days)));

  const has = (root, name) => fs.existsSync(path.join(root, name));
  const kept = () => app.store.all().map((s) => s.id);

  // ---------- 2. Nothing set ----------
  const before = kept().length;
  let count = applyRetention(app);
  check('nothing set: everything is kept, however old', same(count, {}) && kept().length === before && has(runs, oldRun) && has(editor, oldChat) && has(flowsRoot, over) && dayFiles(auditFolder).length === 4 + (lines().out.length > 4 ? 1 : 0), count);

  // ---------- 3. Sessions ----------
  keep({ sessionsDays: 90 });
  count = applyRetention(app);
  const left = kept();
  check('sessions nothing was written in for so long go to the trash', count.sessions === 3 && !left.includes(old) && left.includes(recent) && same(history.trashList().map((e) => e.id).sort(), [old, gone, goneChild].sort()), [count, history.trashList()]);
  check('… one with a newer sub-session stays, a family goes as one', left.includes(parent) && left.includes(child) && !left.includes(gone) && !left.includes(goneChild));
  check('… the one on screen, one a schedule goes on in, and a dream that waits stay', [onScreen, scheduled, dream].every((id) => left.includes(id)));
  check('… and what a flow that waits for a person needs', left.includes(starter) && left.includes(step));
  await new Promise((r) => setTimeout(r, 1200));
  let log = lines().out;
  check('one line in the audit log, with how many', same(log.filter((l) => l.event === 'retention').map((l) => l.count), [{ sessions: 3 }]) && !log.some((l) => l.event === 'session.delete'), log.slice(-4));
  history.restore(old);
  applyRetention(app);
  check('… and back from the trash, to stay', kept().includes(old));
  app.store.delete(old);

  // A run that goes on
  t.state.replies.push({ content: 'slow', delayMs: 1500 });
  const busy = session('running', 100);
  rt.send(busy, 'go');
  app.store.get(busy).updatedAt = ago(100);
  applyRetention(app);
  check('a session that runs stays', kept().includes(busy));
  rt.stop(busy);
  await t.idle(busy);

  // ---------- 4. The trash ----------
  for (const e of history.trashList()) {
    const f = path.join(tmp, 'trash', e.id, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (e.id !== old) fs.writeFileSync(f, JSON.stringify({ ...meta, deletedAt: ago(31) }));
  }
  keep(undefined);
  count = applyRetention(app);
  check('what was in the trash for historyTrashDays goes for good, as before', count.trash === 2 && same(history.trashList().map((e) => e.id), [old]), count);

  // ---------- 5. Runs ----------
  keep({ runsDays: 30 });
  count = applyRetention(app);
  check('old runs of silo run, silo acp, flows and cases go', count.runs === 5 && !has(path.join(runs, 'cases'), oldCases) && has(path.join(runs, 'cases'), newCases) && !has(runs, oldRun) && !has(editor, oldChat) && !has(flowsRoot, over) && !has(commandFlows, commandOver), count);
  check('… one that was gone on with lately, one that waits, and what is no run stay', has(runs, resumed) && has(editor, chat) && has(flowsRoot, waits) && has(flowsRoot, overLately) && has(commandFlows, commandWaits) && has(runs, other));

  // ---------- 6. The audit log ----------
  keep({ auditDays: 60 });
  count = applyRetention(app);
  await new Promise((r) => setTimeout(r, 1200));
  let { out, broken } = lines();
  check('old days of the log go, and the rest still fits together', count.days === 3 && dayFiles(auditFolder)[0] === `${new Date(ago(40)).toISOString().slice(0, 10)}.jsonl` && broken.length === 0 && same(out.at(-1).count, { days: 3 }), [count, dayFiles(auditFolder), broken]);
  check('… and the line about it says where it was cut, which is all that explains why the first line is not the first', out.at(-1).cut === out[0].prev && !!out[0].prev, [out[0], out.at(-1)]);
  // A line that could not be written explains nothing: the days stay until it can be
  for (const days of [500, 499]) appendToLog(path.join(tmp, 'unsaid', 'audit'), [{ event: 'mode' }], new Date(ago(days)));
  const unsaid = (ok) => applyRetention({ userData: path.join(tmp, 'unsaid'), config: () => ({ retention: { auditDays: 1 } }), service: (n) => (n === 'audit' ? { note: () => {}, noteNow: () => ok } : undefined) });
  check('… and no day goes before that line is written', !unsaid(false).days && dayFiles(path.join(tmp, 'unsaid', 'audit')).length === 2 && unsaid(true).days === 1 && dayFiles(path.join(tmp, 'unsaid', 'audit')).length === 1);
  keep({ auditDays: 20 });
  app.updateConfig((c) => ({ ...c, audit: { off: true } }));
  applyRetention(app);
  app.updateConfig((c) => ({ ...c, audit: undefined }));
  ({ out, broken } = lines());
  check('… nor without it when the log is off', dayFiles(auditFolder).length === 1 && broken.length === 0 && out.filter((l) => l.event === 'retention' && l.cut).length === 2, [dayFiles(auditFolder), broken, out.slice(-3)]);
  const lone = path.join(tmp, 'lone', 'audit');
  appendToLog(lone, [{ event: 'mode' }], new Date(ago(400)));
  applyRetention({ userData: path.join(tmp, 'lone'), config: () => ({ retention: { auditDays: 1 } }), service: () => undefined });
  check('… the newest day stays, whatever its age: the next line carries its hash', dayFiles(lone).length === 1);

  // A gap that was there before the cut is no secret of the cut's
  const gapped = (name, ages, gone) => {
    const dir = path.join(tmp, name, 'audit');
    const full = (n) => ({ time: new Date().toISOString(), user: 'u', source: 'app', ...n });
    for (const days of ages) appendToLog(dir, [full({ event: 'mode' }), full({ event: 'mode' })], new Date(ago(days)));
    for (const days of gone) fs.unlinkSync(path.join(dir, `${new Date(ago(days)).toISOString().slice(0, 10)}.jsonl`));
    const line = (n) => appendToLog(dir, [full(n)]);
    const cut = (auditDays, now) => applyRetention({ userData: path.join(tmp, name), config: () => ({ retention: { auditDays } }), service: (n) => (n === 'audit' ? { note: line, noteNow: line } : undefined) }, now);
    return { dir, cut, broken: () => readLog(dir, () => {}) };
  };
  const { auditText, auditLines } = dist('records/index.js');
  let g = gapped('gap-first', [12, 11, 10, 9, 2], [12, 11]);
  const missed = g.broken();
  const gapCount = g.cut(5);
  check('days taken by hand before a cut: the check says so before it, and after it too', missed.length === 1 && gapCount.days === 2 && g.broken().length === 1 && /already/.test(g.broken()[0].why), [missed, gapCount, g.broken()]);
  check('… in words, with the line of the cut', /removed as too old: 2 days of this log, 1 gap that was in them/.test(auditText(auditLines(path.join(tmp, 'gap-first'), {}).lines)), auditText(auditLines(path.join(tmp, 'gap-first'), {}).lines));
  // (the cut's own line goes for its age one day: the next one takes its word over)
  const day = dayFiles(g.dir).at(-1);
  const old2 = `${new Date(ago(1)).toISOString().slice(0, 10)}.jsonl`;
  fs.renameSync(path.join(g.dir, day), path.join(g.dir, old2));
  appendToLog(g.dir, [{ event: 'mode' }]);
  g.cut(1, Date.now() + 3 * 24 * 3600_000);
  check('… and still after the next one, which took the line of the first with it', !dayFiles(g.dir).includes(old2) && g.broken().length === 1, [dayFiles(g.dir), g.broken()]);
  g = gapped('gap-middle', [12, 11, 10, 9, 2], [10]);
  g.cut(5);
  check('… a day that was missing between them', g.broken().length === 1 && /already/.test(g.broken()[0].why), g.broken());
  g = gapped('gap-last', [12, 11, 10, 9, 2], [9]);
  g.cut(5);
  check('… and the last of them, whose place is still to be seen', g.broken().length === 1, g.broken());
  g = gapped('gap-none', [12, 11, 10, 9, 2], []);
  g.cut(10);
  g.cut(5);
  check('… two cuts of a log that was whole say nothing', g.broken().length === 0 && dayFiles(g.dir).length === 2, [g.broken(), dayFiles(g.dir)]);

  // The logs of removed spaces that an organisation keeps: each whole, when its last day is that old
  const { keepLog } = dist('records/index.js');
  const keeper = path.join(tmp, 'keeper');
  for (const [space, ages] of [['acme', [90, 80]], ['globex', [90, 5]]]) {
    for (const days of ages) appendToLog(path.join(tmp, space, 'audit'), [{ event: 'mode' }], new Date(ago(days)));
    const log = keepLog(space, path.join(tmp, space), keeper);
    appendToLog(path.join(keeper, 'audit'), [{ event: 'space', target: space, change: 'log kept', folder: path.basename(log.movedTo), value: log.lastLine }]);
  }
  const keeps = () => fs.readdirSync(path.join(keeper, 'audit/spaces'));
  const noteIn = (n) => appendToLog(path.join(keeper, 'audit'), [n]);
  const applied = applyRetention({ userData: keeper, config: () => ({ retention: { auditDays: 30 } }), service: (n) => (n === 'audit' ? { note: noteIn, noteNow: noteIn } : undefined) });
  check('the log of a removed space goes whole, once its last day is too old, and a line says so', applied.days === 2 && same(keeps().map((n) => n.split('-')[0]), ['globex']) && !auditLines(keeper, {}).broken.length && auditLines(keeper, {}).lines.at(-1).target === 'acme', [applied, keeps(), auditLines(keeper, {})]);

  // ---------- 7. The settings ----------
  const { checkSetting, SettingsLayer } = dist('config/index.js');
  check('days are whole and at least one; the trash may be 0', checkSetting('retention.sessionsDays', 90) === null && checkSetting('retention.trashDays', 0) === null && [0, 1.5, '30', -1].every((v) => checkSetting('retention.runsDays', v) !== null) && checkSetting('retention.logDays', 1) === 'unknown');
  const mine = path.join(process.env.SILO_HARNESS_CONFIG_DIR, 'settings.json');
  fs.mkdirSync(path.dirname(mine), { recursive: true });
  const load = () => {
    const layer = new SettingsLayer();
    const cfg = layer.load({ ...app.config(), historyTrashDays: 30, retention: undefined });
    return { cfg, info: layer.info() };
  };
  fs.writeFileSync(mine, JSON.stringify({ retention: { trashDays: 7 }, historyTrashDays: 14 }));
  let r = load();
  check('trashDays is historyTrashDays by its other name, and goes over it', r.cfg.historyTrashDays === 7 && r.info.owned.historyTrashDays === 'user', r.info);
  fs.writeFileSync(mine, JSON.stringify({ historyTrashDays: 14 }));
  check('… which keeps working alone', load().cfg.historyTrashDays === 14);
  fs.rmSync(mine);
  fs.mkdirSync(path.join(cwd, '.silo-harness'));
  fs.writeFileSync(path.join(cwd, '.silo-harness', 'settings.json'), JSON.stringify({ retention: { auditDays: 1, trashDays: 0 } }));
  r = load();
  const project = r.info.files.find((f) => f.scope === 'project');
  check("a project's file may not set any of it", project.invalid.some((i) => i.key === 'retention') && r.cfg.historyTrashDays === 30 && !r.cfg.retention, project);
  fs.rmSync(path.join(cwd, '.silo-harness'), { recursive: true });

  // ---------- 8. silo run ----------
  const data = path.join(tmp, 'command');
  const silo = (settings) => {
    fs.writeFileSync(mine, JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${t.mock.port}/v1`, model: 'mock-model' } }, ...settings }));
    t.state.replies.push({ content: 'done' });
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'run', 'hi'], { cwd, env: { ...process.env, SILO_HARNESS_USER_DATA: data, HOME: tmp }, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ code, err }));
    });
  };
  const kinds = () => fs.readdirSync(path.join(data, 'runs')).length;
  for (let i = 0; i < 60; i++) folder(path.join(data, 'runs'), runName(1, i), 1);
  folder(path.join(data, 'runs'), runName(100), 100);
  let s = await silo({ retention: { runsDays: 30 } });
  const noted = [];
  readLog(path.join(data, 'audit'), (l) => noted.push(l));
  check('silo run: with runsDays the days decide, not the number of runs', s.code === 0 && kinds() === 61 && !has(path.join(data, 'runs'), runName(100)) && noted.some((l) => l.event === 'retention' && l.count.runs === 1), [s, kinds(), noted[0]]);
  s = await silo({});
  check('… and without it the newest 50 are kept, as before', s.code === 0 && kinds() === 50, [s, kinds()]);

  history.dispose();
  t.mock.close?.();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
