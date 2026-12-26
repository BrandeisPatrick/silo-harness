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

  // ---------- The log names the organisation ----------
  /** One silo run in which the model makes these calls: the line of each, in order */
  const calls = async (list, ...flags) => {
    for (const [i, [name, args]] of list.entries()) mock.state.replies.push({ content: '', toolCalls: [{ id: `c${Date.now()}${i}`, name, args }] });
    mock.state.replies.push({ content: 'The end.' });
    const had = (await lines()).length;
    r = await silo('run', ...flags, 'go on');
    return (await lines()).slice(had).filter((l) => l.event === 'tool').map((l) => [l.tool, l.decision, l.by, l.rule ?? l.hook]);
  };
  write(settings, { ...acme, permissions: { allow: ['Bash(touch mine.txt)'], deny: ['Bash(cat:*)'] }, tools: { off: ['grep'] } });
  write(path.join(cwd, 'a.txt'), {});
  org.write({
    permissions: { allow: ['Bash(touch theirs.txt)'], deny: ['Bash(curl:*)', 'web_search'], ask: ['Bash(date:*)'] },
    tools: { off: ['glob'] },
    hooks: { PreToolUse: [{ matcher: 'write_file', hooks: [{ type: 'command', command: 'echo "not here" >&2; exit 2' }] }] },
    policy: { features: { flows: false }, use: { web: { deny: ['*.evil.example'] } } },
  });
  let got = await calls([
    ['bash', { command: 'curl https://x.example' }], ['bash', { command: 'cat a.txt' }],
    ['bash', { command: 'touch theirs.txt' }], ['bash', { command: 'touch mine.txt' }], ['bash', { command: 'touch theirs.txt && touch mine.txt' }], ['bash', { command: 'date +%s' }],
    ['write_file', { path: 'b.txt', content: 'b' }],
    ['glob', { pattern: '*' }], ['grep', { pattern: 'x' }], ['web_search', { query: 'x' }], ['flow_start', { name: 'x' }],
    ['web_fetch', { url: 'https://www.evil.example/' }],
    ['read_file', { path: 'a.txt' }],
  ]);
  const want = [
    ['bash', 'refused', 'organisation', 'permissions.deny: Bash(curl:*)'], ['bash', 'refused', 'rule', 'Bash(cat:*)'],
    ['bash', 'allowed', 'organisation', 'permissions.allow: Bash(touch theirs.txt)'], ['bash', 'allowed', 'rule', 'Bash(touch mine.txt)'], ['bash', 'allowed', 'rule', 'permissions.allow: Bash(touch theirs.txt), Bash(touch mine.txt)'], ['bash', 'refused', 'nobody', undefined],
    ['write_file', 'refused', 'organisation', 'echo "not here" >&2; exit 2'],
    ['glob', 'refused', 'organisation', 'tools.off: glob'], ['grep', 'refused', 'settings', undefined], ['web_search', 'refused', 'organisation', 'permissions.deny: web_search'], ['flow_start', 'refused', 'organisation', 'policy.features.flows'],
    ['web_fetch', 'refused', 'organisation', 'policy.use.web.deny: *.evil.example'],
    ['read_file', 'allowed', 'mode', undefined],
  ];
  check('the log says when the organisation refused or allowed a call, and by which entry of its file', same(got, want), got.filter((g, i) => !same(g, want[i])));
  r = await silo('audit');
  check('… in words', r.out.includes('curl https://x.example: refused by your organisation (permissions.deny: Bash(curl:*))') && r.out.includes('refused by your organisation (the hook echo') && r.out.includes('touch theirs.txt: allowed by your organisation (permissions.allow: Bash(touch theirs.txt))'), r.out.split('\n').slice(-15));
  // The same thing refused by the person's settings too: the organisation is the one to name
  write(settings, { ...acme, permissions: { deny: ['Bash(curl:*)', 'Read(~/kept/**)', 'Read(kept/**)', 'Bash(date:*)'] }, tools: { off: ['web_search'] } });
  org.write({ permissions: { deny: ['Bash(curl https://x.example:*)', 'web_search', 'Read(kept/*.txt)'], ask: ['Bash(date:*)'] } });
  write(path.join(cwd, 'kept', 'a.txt'), {});
  got = await calls([['bash', { command: 'curl https://x.example' }], ['web_search', { query: 'x' }], ['read_file', { path: 'kept/a.txt' }], ['bash', { command: 'curl http://x.example' }], ['bash', { command: 'date' }]]);
  check('… and names it where a rule or a setting of yours refuses the same', same(got.map((g) => g[3]), ['permissions.deny: Bash(curl https://x.example:*)', 'permissions.deny: web_search', 'permissions.deny: Read(kept/*.txt)', 'Bash(curl:*)', 'Bash(date:*)']) && same(got.map((g) => g[2]), ['organisation', 'organisation', 'organisation', 'rule', 'rule']), got);
  org.write({ policy: { sandboxRequired: true, use: { web: { allow: ['docs.acme.example'] } } }, network: { offline: true } });
  got = await calls([['bash', { command: 'touch c.txt', outside: true }], ['web_fetch', { url: 'https://example.com/' }]], '--mode', 'auto');
  check('… a command that asks to run outside the sandbox where it must not; and what is offline', same(got[0], ['bash', 'refused', 'organisation', 'policy.sandboxRequired']) && same(got[1], ['web_fetch', 'refused', 'organisation', 'network.offline']), got);

  // ---------- In the app: a person's answer, and a goal's command ----------
  org.write({ permissions: { deny: ['Bash(ls:*)'], ask: ['Bash(date:*)'] } });
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'app-config');
  const { createApp } = dist('app/app.js');
  const { ArtifactStore } = dist('outputs/index.js');
  const { setupAudit } = dist('records/setup.js');
  const { newGoal } = dist('agent/goal.js');
  const { auditLines, auditText } = dist('records/index.js');
  const { eventually } = require('./support/check.js');
  forgetPolicy();
  const userData = path.join(tmp, 'app-data');
  const layer = new SettingsLayer({ userFile: path.join(tmp, 'none.json') });
  const cfg = testConfig({ ...acme, workingDirectory: cwd, permissionMode: 'ask', autoTitles: false, autoCompact: false });
  const app = createApp({ userData, appRoot: root, settings: layer, loadConfig: () => layer.load(cfg), saveConfig: () => {}, artifacts: new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(root, 'dist/renderer') }) });
  setupAudit(app, { source: 'app' });
  const id = app.runtime.foregroundId();
  app.events.on((_sid, ev) => ev.type === 'approval_request' && setTimeout(() => app.runtime.respondApproval(ev.id, true), 5));
  app.store.get(id).goal = newGoal('the file is there', Date.now(), 'ls a.txt');
  mock.state.replies.push({ content: '', toolCalls: [{ id: 'd1', name: 'bash', args: { command: 'date +%Y' } }] }, { content: 'Done.' });
  app.runtime.send(id, 'what year is it');
  await eventually(() => !app.runtime.running().length, 20000, 'the run to end');
  const inApp = auditLines(userData, {}).lines.filter((l) => l.event === 'tool');
  check('a person said yes because the organisation has them asked: both are there', same([inApp[0]?.by, inApp[0]?.decision, inApp[0]?.rule], ['person', 'allowed', 'permissions.ask: Bash(date:*)']) && /asked by your organisation: permissions\.ask: Bash\(date:\*\)/.test(auditText(inApp)), inApp);
  check("a goal's command, which the chat does not show, has its line too", inApp.some((l) => l.target === 'ls a.txt' && l.decision === 'refused' && l.by === 'organisation' && l.rule === 'permissions.deny: Bash(ls:*)'), inApp);

  mock.close?.();
  org.end();
  // (a run that was just stopped may still write its last line)
  for (const dir of [org.dir, tmp]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  done();
  setTimeout(() => process.exit(), 500).unref();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
