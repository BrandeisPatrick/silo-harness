// An organisation's word on the records (docs/enterprise.md, docs/records.md): nobody turns its audit log off or keeps
// less of it, how long sessions and runs are kept at most, and that the log names the organisation when it refused or
// allowed a call. In the app's layer, with the silo command, and in a space.
// Run: npm run build && node test/managed-records.js
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { startMock } = require('./support/mock-model.js');
const managed = require('./support/managed.js');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-records-')));
const home = path.join(tmp, 'home');
const cwd = path.join(home, 'project');
fs.mkdirSync(cwd, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(SILO|OPEN)_HARNESS_|^SILO_SPACE$|^XDG_DATA_HOME$/.test(k)) delete process.env[k];
process.env.HOME = home;
const { SettingsLayer } = dist('config/settings.js');
const { auditOn } = dist('records/audit-on.js');
const { mostRuns, retentionOf } = dist('records/retention.js');
const { stageReset, markReset } = dist('config/reset.js');
const { forgetPolicy } = dist('config/policy.js');

const org = managed.place(root);
const write = (file, data) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, JSON.stringify(data)), file);
let n = 0;
/** What is in force with these settings of your own, and the layer it is from */
const force = (data, cfg = testConfig({ workingDirectory: cwd })) => {
  const layer = new SettingsLayer({ userFile: write(path.join(tmp, `user${++n}.json`), data) });
  return { cfg: layer.load(cfg), layer };
};

(async () => {
  // ---------- What wins ----------
  const OFF = { audit: { off: true }, retention: { auditDays: 3 } };
  let f = force(OFF);
  check('nothing managed: your own file turns the log off, and says how long it is kept', !auditOn(f.cfg) && retentionOf(f.cfg).auditDays === 3);
  org.write({ audit: { off: false } });
  f = force(OFF);
  check('the organisation keeps the log: yours does not turn it off, nor keep less of it', auditOn(f.cfg) && retentionOf(f.cfg).auditDays === undefined, f.cfg.retention);
  check('… whatever else changes the settings', auditOn(f.layer.hold({ ...f.cfg, audit: { off: true } })) && retentionOf(f.layer.hold({ ...f.cfg, retention: { auditDays: 1 } })).auditDays === undefined);
  check('… config.json is not told', f.layer.withoutSettings(f.cfg).audit?.off === undefined, f.layer.withoutSettings(f.cfg).audit);
  org.write({ audit: { off: false }, retention: { auditDays: 730 } });
  check('it says for how long: that long, no more and no less', [3, 5000].every((auditDays) => retentionOf(force({ retention: { auditDays } }).cfg).auditDays === 730));
  org.write({ audit: { off: true } });
  check('it wants no log: there is none', !auditOn(force({ audit: { off: false } }).cfg));

  org.write({ retention: { sessionsDays: 90, runsDays: 30, trashDays: 14 } });
  const kept = (own) => {
    const { cfg, layer } = force(own);
    const r = retentionOf(cfg);
    return { sessions: r.sessionsDays, runs: r.runsDays, trash: cfg.historyTrashDays, log: r.auditDays, owned: layer.info().owned['retention.sessionsDays'] };
  };
  let k = kept({});
  check('how long sessions, runs and the trash are kept: its numbers', same([k.sessions, k.runs, k.trash, k.owned], [90, 30, 14, 'managed']), k);
  k = kept({ retention: { sessionsDays: 400, runsDays: 31, trashDays: 90 } });
  check('… are the most: a longer time of yours does not count', same([k.sessions, k.runs, k.trash], [90, 30, 14]), k);
  k = kept({ retention: { sessionsDays: 7, runsDays: 1, trashDays: 0 } });
  check('… a shorter one does', same([k.sessions, k.runs, k.trash, k.owned], [7, 1, 0, 'user']), k);
  k = kept({ historyTrashDays: 3 });
  check('… by its other name too', k.trash === 3, k);
  check('… and the days of the log are yours, where it says nothing of it', kept({ retention: { auditDays: 5 } }).log === 5 && !auditOn(force(OFF).cfg));
  org.write({ retention: { trashDays: 60 } });
  check('what the trash keeps by itself is no wish of yours: 60 days are 60', kept({}).trash === 60 && mostRuns(force({}).cfg, 50) === 50, kept({}));

  // ---------- A full reset ----------
  const reset = () => {
    const data = path.join(tmp, `data${++n}`);
    write(path.join(data, 'config.json'), {});
    write(path.join(data, 'audit', '2026-01-01.jsonl'), {});
    markReset(data, { kind: 'full', settingsJson: false, at: 1 });
    stageReset(data, () => {}, path.join(tmp, `config${n}`));
    return { log: fs.existsSync(path.join(data, 'audit', '2026-01-01.jsonl')), config: fs.existsSync(path.join(data, 'config.json')) };
  };
  org.clear();
  forgetPolicy();
  check('a full reset takes the log with it', same(reset(), { log: false, config: false }));
  org.write({ audit: { off: false } });
  forgetPolicy();
  check('… not one that the organisation keeps', same(reset(), { log: true, config: false }));

  // ---------- The silo command ----------
  const mock = await startMock();
  const env = org.env({ ...process.env, HOME: home, NODE_OPTIONS: '' });
  for (const name of ['ELECTRON_RUN_AS_NODE']) delete env[name];
  const silo = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(root, 'bin', 'silo.js'), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const r = { out: '', err: '' };
      child.stdout.on('data', (d) => (r.out += d));
      child.stderr.on('data', (d) => (r.err += d));
      child.on('close', (code) => resolve({ code, ...r }));
    });
  const acme = { provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } };
  const settings = path.join(home, '.silo-harness', 'settings.json');
  const yours = () => JSON.parse(fs.readFileSync(settings, 'utf8'));
  /** The lines a command left, newest last */
  const lines = async (...space) => JSON.parse((await silo(...space, 'audit', '--json')).out).lines;
  mock.state.fallback = { content: 'hello' };

  write(settings, { ...acme, audit: { off: true } });
  org.clear();
  let r = await silo('run', 'say hello');
  check('silo run, nothing managed and the log off: no line', r.code === 0 && !(await lines()).length, r);
  org.write({ audit: { off: false }, retention: { sessionsDays: 90 } });
  r = await silo('run', 'say hello');
  const said = await lines();
  check('… the organisation keeps one: the run is in it', r.code === 0 && said.some((l) => l.event === 'run.start') && said.some((l) => l.event === 'run.end'), [r, said]);
  for (const [key, value] of [['audit.off', 'true'], ['retention.auditDays', '3'], ['retention.sessionsDays', '400']]) {
    r = await silo('config', 'set', key, value);
    check(`silo config set ${key} ${value}: refused, and nothing is written`, r.code === 5 && /your organisation/.test(r.err) && r.err.includes(org.file) && yours().audit.off === true && !yours().retention, r);
  }
  r = await silo('config', 'set', 'retention.sessionsDays', '7');
  check('… a shorter time for sessions is yours to say', r.code === 0 && yours().retention.sessionsDays === 7, r);
  r = await silo('config', 'set', 'retention.sessionsDays', '400');
  check('… and not a longer one after it', r.code === 5 && /90 days at most/.test(r.err) && yours().retention.sessionsDays === 7, r);
  r = await silo('doctor', '--policy');
  check('doctor --policy names it', r.code === 0 && /audit\.off = false/.test(r.out) && /retention\.auditDays: not set, and nobody else sets it/.test(r.out) && !/null|undefined/.test(r.out), r);

  // ---------- A space ----------
  r = await silo('space', 'new', 'acme');
  const inSpace = path.join(home, '.silo-harness', 'spaces', 'acme', 'settings.json');
  write(inSpace, { ...acme, ...OFF, maxTurns: 99, permissionMode: 'bypass' });
  org.write({ audit: { off: false }, maxTurns: 5, policy: { allowedModes: ['ask'], features: { flows: false } } });
  const before = (await lines()).length;
  r = await silo('--space', 'acme', 'run', 'say hello');
  const theirs = await lines('--space', 'acme');
  check('in a space the same file holds: its run is in its own log, though its settings turn it off', r.code === 0 && theirs.some((l) => l.event === 'run.start') && (await lines()).length === before, [r, theirs]);
  r = await silo('--space', 'acme', 'run', '--mode', 'bypass', 'say hello');
  check('… its modes', r.code === 5 && /does not allow Bypass mode/.test(r.err), r);
  r = await silo('--space', 'acme', 'config', 'get', 'maxTurns');
  check('… its values', r.code === 0 && /^5\b/.test(r.out.trim()), r);
  r = await silo('--space', 'acme', 'config', 'set', 'audit.off', 'true');
  check('… and silo config set in it', r.code === 5 && /your organisation/.test(r.err), r);
  r = await silo('--space', 'acme', 'doctor', '--policy', '--json');
  check('… as its doctor says', r.code === 0 && JSON.parse(r.out).path === org.file && JSON.parse(r.out).locks.length === 2 && JSON.parse(r.out).ok, r);

  mock.close?.();
  org.end();
  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
  setTimeout(() => process.exit(), 500).unref();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
