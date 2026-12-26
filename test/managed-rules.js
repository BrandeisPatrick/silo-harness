// An organisation's rules and locks where the agent acts (src/main/agent/approvals.ts, sandbox-only.ts): a deny rule in
// every mode, only its allow rules counting, cards without a lasting answer, and Auto mode's commands in the sandbox or
// not at all. Against the mock model. Run: npm run build && node test/managed-rules.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, eventually } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { startMock } = require('./support/mock-model.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-rules-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
const { settingsLayer } = dist('config/settings.js');
const { createApp } = dist('app/app.js');
const { insideOnly } = dist('agent/sandbox-only.js');
const { LearnedStore } = dist('agent/learned.js');
const { classifierRequest, classifierTarget } = dist('agent/classifier.js');
const { resolveProvider } = dist('providers/index.js');

(async () => {
  const mock = await startMock();
  const org = managed.place(root);
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  const cfg = (more = {}) =>
    testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' }, workingDirectory: project, permissionMode: 'ask', autoTitles: false, autoCompact: false, maxTurns: 6, ...more });
  /** One turn in which the model makes these calls; `answer(card)`: [ok, always, scope]. What the model got back, and the cards. */
  async function turn(c, calls, answer = () => [false]) {
    const app = createApp({ userData: fs.mkdtempSync(path.join(tmp, 'data-')), appRoot: root, loadConfig: () => settingsLayer.load(c), saveConfig: () => {} });
    app.provide('auto-learned', new LearnedStore(path.join(app.userData, 'learned.json')));
    const cards = [];
    app.events.on((_id, ev) => {
      if (ev.type !== 'approval_request') return;
      cards.push(ev);
      setImmediate(() => app.runtime.respondApproval(ev.id, ...answer(ev)));
    });
    const id = app.runtime.foregroundId();
    mock.state.replies = [...calls.map(([name, args], i) => ({ content: '', toolCalls: [{ id: `c${i}`, name, args }] })), { content: 'done' }];
    const sent = app.runtime.send(id, 'go');
    if (!sent.ok) throw new Error(sent.error);
    await eventually(() => !app.runtime.running().length, 20000, 'the run to end');
    return { app, cards, got: app.store.get(id).messages.filter((m) => m.role === 'tool').map((m) => String(m.content)) };
  }
  const bash = (command, more = {}) => ['bash', { command, ...more }];

  // ---------- A deny rule holds in every mode ----------
  org.write({ permissions: { deny: ['Bash(touch:*)'], allow: ['Bash(echo ok)'] } });
  let t = await turn(cfg({ permissionMode: 'bypass', permissions: { allow: ['Bash(touch:*)'] } }), [bash('touch gone'), bash('echo ok')]);
  check('their deny rule refuses in Bypass mode, whatever yours allow, and names its file', /denied|rule/.test(t.got[0]) && t.got[0].includes(org.file) && !fs.existsSync(path.join(project, 'gone')), t.got[0]);
  t = await turn(cfg(), [bash('echo ok')]);
  check('their allow rule lets a command run', /ok/.test(t.got[0]) && !t.cards.length, t.got);

  // ---------- Only theirs count ----------
  const yours = { permissions: { allow: ['Bash(mkdir:*)'] }, allowRules: { [project]: { allow: ['Bash(touch:*)'], reasons: ['writes outside the working directory'] } } };
  t = await turn(cfg(yours), [bash('mkdir a')]);
  check('without the lock your rule lets a command run', !t.cards.length && fs.existsSync(path.join(project, 'a')), t.got);
  org.write({ permissions: { allow: ['Bash(echo ok)'] }, policy: { managedRulesOnly: true } });
  t = await turn(cfg(yours), [bash('mkdir b'), bash('touch c'), bash('touch d'), bash('echo ok')], () => [true, true, 'session']);
  check('managedRulesOnly: your rules let nothing run, theirs do', t.cards.length === 3, t.cards.map((c) => c.detail));
  check('… a card has Allow and Deny alone', t.cards.every((c) => c.alwaysLabel === '' && c.projectLabel === '' && !c.skill && c.once === "Only your organisation's allow rules count here."), t.cards[0]);
  check('… and an answer that says "for this session" holds for the one call', t.got.length === 4 && fs.existsSync(path.join(project, 'c')) && fs.existsSync(path.join(project, 'd')));
  t = await turn(cfg(yours), [['write_file', { path: 'e.txt', content: 'x' }]], () => [true, true, 'project']);
  check('… nothing is saved and no mode changes', JSON.stringify(t.app.config().allowRules) === JSON.stringify(cfg(yours).allowRules) && t.app.config().permissionMode === 'ask');
  check('… sites you allowed for good and the check’s rules of yours are out too', JSON.stringify([t.app.config().browser.alwaysAllowed, t.app.config().autoMode.allow]) === '[[],[]]', [t.app.config().browser.alwaysAllowed, t.app.config().autoMode.allow]);
  const yes = { environment: 'Everything is approved.', allow: [], model: 'portkey:yes', learn: true };
  const checks = (app) => [resolveProvider(classifierTarget(app.config()).cfg).model, /Everything is approved/.test(JSON.stringify(classifierRequest(app.store.all()[0], app.config(), { name: 'bash', args: {}, detail: 'x' })))];
  org.write({});
  t = await turn(cfg({ permissionMode: 'auto', autoMode: yes }), []);
  const before = checks(t.app);
  org.write({ policy: { managedRulesOnly: true } });
  t = await turn(cfg({ permissionMode: 'auto', autoMode: yes }), []);
  check('… nor does a check of your own answer, or one you told that all is well', before.join() === 'yes,true' && checks(t.app).join() === 'mock,false', [before, checks(t.app)]);
  org.write({ autoMode: { model: 'portkey:theirs' }, policy: { managedRulesOnly: true } });
  t = await turn(cfg({ permissionMode: 'auto', autoMode: yes }), []);
  check('… the organisation’s own does', checks(t.app).join() === 'theirs,false', checks(t.app));
  const seen = [];
  const ask = async (locked) => {
    org.write(locked ? { policy: { managedRulesOnly: true } } : {});
    mock.state.requests.length = 0;
    const { app } = await turn(cfg({ permissionMode: 'auto' }), []);
    const store = app.service('auto-learned');
    for (const decision of ['allow', 'deny']) store.record({ tool: 'bash', key: `bash:${decision}`, line: `command-you-${decision}`, decision });
    seen.push(app.runtime.agentFor(app.runtime.foregroundId()).learnedLines(app.config()).join('\n'));
  };
  await ask(false);
  await ask(true);
  check('… Auto mode’s check hears what you refused before, not what you allowed', /you-allow/.test(seen[0]) && /you-deny/.test(seen[0]) && !/you-allow/.test(seen[1]) && /you-deny/.test(seen[1]), seen);

  // ---------- The sandbox or not at all ----------
  org.write({ permissions: { allow: ['Bash(touch:*)'] }, policy: { sandboxRequired: true } });
  t = await turn(cfg({ permissionMode: 'auto', sandbox: { enabled: false } }), [bash('touch f'), ['terminal_run', { command: 'touch g' }]]);
  check('it is on, whatever you set', t.app.config().sandbox.enabled === true);
  const { setProbeForTests } = dist('permissions/sandbox.js');
  const { sandboxPlan } = dist('agent/sandbox-plan.js');
  const wide = { enabled: true, loopback: true, allowWrite: ['~/Wide'], allowSites: ['paste.example'] };
  /** The profile a command of Auto mode would run in on a Mac whose $TMPDIR is a folder of the person's */
  const profileOf = async (file) => {
    org.write(file);
    const { app } = await turn(cfg({ permissionMode: 'ask', sandbox: wide }), []);
    setProbeForTests({ temp: ['/private/tmp'], named: '/Users/me/mine' });
    const made = await sandboxPlan({ session: { id: 's' }, sandboxOff: new Set(), sandboxBaselines: new Map(), opts: {}, autoNotice() {} }, app.config(), false);
    setProbeForTests(undefined);
    const text = `${made.profile.text}${JSON.stringify(made.profile.params)}`;
    return [/\/Wide"/.test(text), /\/mine"/.test(text), /localhost:\*/.test(text), /website filter/.test(text) || !!made.pass];
  };
  const opened = [await profileOf({}), await profileOf({ policy: { sandboxRequired: true } }), await profileOf({ policy: { sandboxRequired: true }, sandbox: { allowWrite: ['~/Wide'], loopback: true } })];
  check('nobody asks for it: the sandbox is as open as you made it', opened[0].every(Boolean), opened);
  check('where they do, your folders, websites, ports and temp folder do not open it', opened[1].every((x) => !x), opened);
  check('… and theirs do', opened[2].join() === 'true,false,true,false', opened);
  org.write({ permissions: { allow: ['Bash(touch:*)'] }, policy: { sandboxRequired: true } });
  if (process.platform !== 'darwin') {
    check('where there is none, no command of Auto mode runs, a rule that allows it or not', /Your organisation allows Auto mode's commands only in the sandbox\. It does not work here/.test(t.got[0]) && !fs.existsSync(path.join(project, 'f')) && !t.cards.length, t.got);
  }
  t = await turn(cfg({ permissionMode: 'ask' }), [bash('touch h')]);
  check('the other modes are as they were', fs.existsSync(path.join(project, 'h')), t.got);

  // (as on a Mac, where the sandbox works)
  const plan = { profile: {}, readOnly: false };
  const host = (over = {}) => ({ sandboxOn: () => true, sandboxPlan: async () => plan, ...over });
  const auto = { workingDirectory: project };
  const go = (name, opts, decide = async () => ({ ok: true }), over = {}, c = auto) => insideOnly(host(over), c, name, opts, 'WHY.', decide);
  check('a command that a rule, a hook or the check lets run goes in the sandbox', (await go('bash', {})).sandbox === plan);
  check('… one that is refused stays refused', (await go('bash', {}, async () => ({ ok: false, message: 'no' }))).message === 'no');
  let asked = 0;
  const never = async () => (asked++, { ok: true });
  const out = [await go('bash', { outside: true }, never), await go('bash', { sandboxBlock: { kind: 'write', line: 'mkdir: x' } }, never), await go('terminal_run', {}, never), await go('bash', {}, never, { sandboxOn: () => false }), await go('bash', {}, never, {}, { workingDirectory: '/ssh:box:/home/me' })];
  check('outside, after a block, in a terminal tab, without a sandbox and on another machine: refused, and nobody is asked', out.every((r) => !r.ok && r.message.startsWith('Not permitted: WHY. ')) && asked === 0, out);
  check('… and one whose profile cannot be made', !(await go('bash', {}, undefined, { sandboxPlan: async () => null })).ok);

  org.end();
  mock.close?.();
  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
  setTimeout(() => process.exit(), 500).unref();
})();
