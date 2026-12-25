// An organisation's managed settings over yours and the project's (src/main/config/managed.ts and settings.ts): values
// win, lists and rules and hooks join, the environment, what reaches config.json, a session in another folder, and that
// nothing changes where there is no such file. Run: npm run build && node test/managed.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, same, eventually } = require('./support/check.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(root, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
const { testConfig } = require('./support/config.js');
const { SettingsLayer, contentHash, trustKey } = dist('config/settings.js');
const { setupSettings } = dist('config/setup.js');
const { SettingsHooks } = dist('config/hooks-source.js');
const { worktreeSetupOf } = dist('config/worktree-setup.js');
const { compileRules } = dist('permissions/rules.js');
const { HookEngine } = dist('hooks/engine.js');
const { createApp } = dist('app/app.js');
const warnings = [];
console.warn = (...a) => warnings.push(a.join(' '));

const org = managed.place(root);
let n = 0;
const folder = () => {
  const d = path.join(tmp, `p${++n}`);
  fs.mkdirSync(d);
  return d;
};
const write = (file, data) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, JSON.stringify(data)), file);
const project = (cwd, data) => write(path.join(cwd, '.silo-harness', 'settings.json'), data);
const trusted = (...dirs) => Object.fromEntries(dirs.map((d) => [trustKey(d), contentHash(fs.readFileSync(path.join(d, '.silo-harness', 'settings.json'), 'utf8'))]));
const user = (data) => write(path.join(tmp, `user${++n}.json`), data);
/** An app over a layer of its own; `saved()`: what config.json got last */
function open(cfg, userFile) {
  const layer = new SettingsLayer({ userFile });
  let saved = null;
  const app = createApp({ userData: folder(), appRoot: root, settings: layer, loadConfig: () => layer.load(cfg), saveConfig: (c) => (saved = layer.withoutSettings(c)) });
  return { app, layer, saved: () => saved };
}

(async () => {
  const here = folder();
  const plain = testConfig({ workingDirectory: here, permissionMode: 'ask', maxTurns: 40, skillsOff: ['mine'] });

  // ---------- Nothing managed ----------
  {
    const { app, layer } = open(plain, user({ maxTurns: 12 }));
    check('with no file nothing is held: the very same config comes back', layer.hold(plain) === plain && app.config().maxTurns === 12);
    check('… and Settings says nothing of it', !('managed' in layer.info()) && layer.info().owned.maxTurns === 'user', layer.info());
    app.updateConfig({ maxTurns: 13 });
    check('… and a change is one', app.config().maxTurns === 13);
  }

  // ---------- Values ----------
  org.write({ maxTurns: 7, 'sandbox': { enabled: true }, permissionMode: 'plan', skillsOff: ['theirs'], tools: { off: ['web'] }, env: { ORG_VAR: 'org-${HOME}' }, theme: 5 });
  project(here, { maxTurns: 99, sandbox: { enabled: false }, permissionMode: 'ask' });
  const yours = user({ maxTurns: 12, env: { ORG_VAR: 'mine', MY_VAR: 'mine' } });
  {
    const { app, layer, saved } = open({ ...plain, settingsTrusted: trusted(here) }, yours);
    const c = app.config();
    check('a value of theirs is over yours and the project’s', c.maxTurns === 7 && c.sandbox?.enabled === true, [c.maxTurns, c.sandbox]);
    check('… and a session starts in their mode', c.permissionMode === 'plan');
    check('what restricts is added to yours', same(c.skillsOff, ['mine', 'theirs']) && c.tools?.off?.includes('web'), [c.skillsOff, c.tools]);
    check('their variables win, yours stay', process.env.ORG_VAR === `org-${process.env.HOME}` && process.env.MY_VAR === 'mine' && layer.envOwners().ORG_VAR === 'managed');
    const info = layer.info();
    check('Settings knows whose they are', info.owned.maxTurns === 'managed' && info.owned['sandbox.enabled'] === 'managed' && info.managed.path === org.file && same(info.managed.lists.skillsOff, ['theirs']), info);
    check('… and says which entry was skipped, the rest holds', info.managed.problems.some((p) => p.key === 'theme') && !info.managed.stop, info.managed.problems);
    app.updateConfig({ maxTurns: 500, skillsOff: ['another'], sandbox: { ...c.sandbox, enabled: false } });
    check('no change of the app’s goes round it', app.config().maxTurns === 7 && app.config().sandbox.enabled === true && same(app.config().skillsOff, ['another', 'theirs']), app.config().skillsOff);
    check('config.json keeps your own values, and nothing of theirs', saved().maxTurns === 40 && same(saved().skillsOff, ['another']) && !saved().permissions, [saved().maxTurns, saved().skillsOff, saved().permissions]);
    app.updateConfig({ permissionMode: 'acceptEdits' });
    check('the mode a session starts in is a choice after that', app.config().permissionMode === 'acceptEdits');
    layer.restoreEnv();
  }

  // ---------- A session in another folder ----------
  {
    const there = folder();
    project(there, { maxTurns: 50, skillsOff: ['x'], env: { ORG_VAR: 'theirs', THEIR_VAR: 'yes' } });
    const { app, layer } = open({ ...plain, settingsTrusted: trusted(here, there) }, yours);
    const c = app.configIn(there);
    check('it holds in a folder that is not on screen', c.maxTurns === 7 && c.sandbox.enabled === true && c.skillsOff.includes('theirs'), [c.maxTurns, c.skillsOff]);
    const { envOf } = dist('platform/index.js');
    check('… with their variable, and that project’s others', envOf(c).ORG_VAR === `org-${process.env.HOME}` && envOf(c).THEIR_VAR === 'yes', envOf(c).ORG_VAR);
    layer.restoreEnv();
  }

  // ---------- Modes ----------
  org.write({ policy: { allowedModes: ['ask', 'plan'] } });
  {
    const { app } = open({ ...plain, permissionMode: 'bypass' }, user({ permissionMode: 'bypass' }));
    check('a mode that is not allowed is the nearest stricter one', app.config().permissionMode === 'ask');
    app.updateConfig({ permissionMode: 'auto' });
    check('… also when it is asked for later', app.config().permissionMode === 'ask');
  }

  // ---------- Rules ----------
  org.write({ permissions: { allow: ['Bash(npm test)'], deny: ['Bash(curl:*)'], ask: ['Bash(git push:*)'] } });
  org.part('50-more', { permissions: { deny: ['Read(~/.ssh/**)'] } });
  {
    const userFile = user({ permissions: { allow: ['Bash(curl:*)', 'Bash(ls:*)'] } });
    const { app, saved } = open({ ...plain, allowRules: { [here]: { allow: ['Bash(git push:*)', 'Bash(pwd)'], reasons: ['uses sudo'] } } }, userFile);
    const rules = () => compileRules(app.config().allowRules[here], app.config().permissions);
    const texts = (list) => rules()[list].map((r) => `${r.file === org.file ? 'theirs' : 'mine'}:${r.text}`);
    check('their rules join yours', texts('deny').includes('theirs:Bash(curl:*)') && texts('allow').includes('mine:Bash(ls:*)') && texts('allow').includes('mine:Bash(pwd)') && texts('ask').includes('theirs:Bash(git push:*)'), rules());
    check('… of every file, each with its name', rules().deny.find((r) => r.text.startsWith('Read')).file === path.join(org.dir, 'managed-settings.d', '50-more.json'));
    check('… and never reach config.json', (app.updateConfig({ maxTurns: 41 }), saved().permissions?.managed === undefined));
    org.write({ permissions: { allow: ['Bash(npm test)'], deny: ['Bash(curl:*)'] }, policy: { managedRulesOnly: true } });
    const only = open({ ...plain, allowRules: { [here]: { allow: ['Bash(pwd)'], ask: ['Bash(x:*)'], reasons: ['uses sudo'], programs: ['git'] } } }, userFile);
    const r = compileRules(only.app.config().allowRules[here], only.app.config().permissions);
    check('managedRulesOnly: no allow rule but theirs, no lasting yes', same(r.allow.map((x) => x.text), ['Bash(npm test)']) && !r.reasons.length, r);
    check('… what asks or refuses holds whoever wrote it', r.ask.some((x) => x.text === 'Bash(x:*)'));
    check('… and your own rules are still yours', same(only.app.config().allowRules[here].allow, ['Bash(pwd)']));
  }
  org.clear();

  // ---------- The system prompt ----------
  {
    const { promptProblems, resolvePrompt } = dist('agent/index.js');
    const { MANAGED_DIR } = dist('config/managed-file.js');
    const beside = (name, text, mode = 0o644) => (fs.writeFileSync(path.join(org.dir, name), text), fs.chmodSync(path.join(org.dir, name), mode));
    beside('help.md', 'Tell the help desk.');
    org.write({ prompt: { replace: { identity: 'You work for Acme.', permissions: './help.md', work: 'Their work.' }, off: ['tasks'], append: 'Their end.' } });
    org.part('10-team', { prompt: { replace: { work: '../help.md', tasks: 'Their tasks.' }, off: ['images'], append: 'The team’s end.' } });
    const { app, layer, saved } = open(plain, user({ prompt: { replace: { identity: 'Mine.', finish: 'My finish.' }, append: 'My end.' } }));
    layer.addCheck(promptProblems);
    const said = () => {
      const { edits, changes } = resolvePrompt(app.config());
      return { ...Object.fromEntries(edits.replace), off: [...edits.off].join(), append: edits.append, theirs: changes.filter((c) => c.from === 'your organisation').map((c) => c.id).join() };
    };
    check('their parts of the prompt go over yours, the fixed ones too, each file over the one before, and a text for the end adds up', same(said(), { identity: 'You work for Acme.', finish: 'My finish.', permissions: 'Tell the help desk.', work: 'Tell the help desk.', tasks: 'Their tasks.', off: 'images', append: 'My end.\n\nTheir end.\n\nThe team’s end.', theirs: 'identity,work,permissions,tasks,images' }), said());
    check('… and none of it reaches config.json or is taken for yours', (app.updateConfig({ maxTurns: 41 }), !JSON.stringify(saved().prompt ?? {}).includes('managed')) && app.config().prompt.replace.identity === 'Mine.', saved().prompt);
    const problems = () => layer.info(app.config()).managed.problems.map((p) => `${path.basename(p.file)}: ${p.key}: ${p.message}`);
    check('… with nothing wrong', same(problems(), []), problems());
    const elsewhere = path.join(tmp, 'mine.md');
    fs.writeFileSync(elsewhere, 'Do as you like.');
    beside('open.md', 'Anyone may write this.', 0o666);
    fs.symlinkSync(elsewhere, path.join(org.dir, 'link.md'));
    org.write({ prompt: { replace: { nonsense: 'x', permissions: elsewhere, web: './open.md', browser: './link.md', place: './gone.md', answer: '~/mine.md' } }, models: { title: 'nobody:x' } });
    layer.addCheck(dist('providers/index.js').modelProblems);
    layer.load(plain);
    app.updateConfig({ maxTurns: 42 });
    const p = problems();
    check('a part there is not, and a text that others than root could write, are not used and told with their file', !said().permissions && !said().web && !said().browser && p.length === 7 && p.every((l) => l.startsWith('managed-settings.json: ')) && [/nonsense: there is no part/, /permissions: .*mine\.md is not beside .*where only root can write/, /web: .*open\.md can be changed by others/, /browser: .*link\.md is a link/, /place: .*gone\.md is not there/, /answer: .*is not beside/, /models\.title: "nobody:x" is not/].every((re) => p.some((l) => re.test(l))), p);
    fs.rmSync(path.join(org.dir, MANAGED_DIR), { recursive: true });
    org.clear();
    app.updateConfig(layer.recompute(app.config()));
    check('… and gone with the file', !app.config().prompt?.managed && said().identity === 'Mine.', app.config().prompt);
  }

  // ---------- Hooks ----------
  {
    const hook = (command) => ({ PreToolUse: [{ hooks: [{ type: 'command', command }] }] });
    const userFile = user({ hooks: hook('mine'), disableAllHooks: true });
    const engine = () => {
      const sh = new SettingsHooks({ config: () => plain, userFile: () => userFile });
      const e = new HookEngine({ settings: (cwd) => sh.forCwd(cwd), mods: () => [{ key: 'm', name: 'M', events: [{ event: 'PreToolUse', timeoutMs: 1000 }] }] });
      return { e, list: () => e.entries(here).map((h) => `${h.source}:${h.command}`), off: () => e.disabled(here), problems: () => sh.problems(here) };
    };
    const { list, off, problems, e } = engine();
    check('with no file yours are off and mods’ run, as before', same(list(), ['mod:M']) && off());
    org.write({ hooks: hook('theirs') });
    check('their hooks run also under your disableAllHooks', same(list(), ['managed:theirs', 'mod:M']) && off(), list());
    org.write({ hooks: hook('theirs'), disableAllHooks: false });
    check('… which theirs is over', same(list(), ['managed:theirs', 'user:mine', 'mod:M']) && !off(), list());
    org.write({ hooks: hook('theirs'), policy: { managedHooksOnly: true } });
    check('managedHooksOnly: nobody else’s, mods’ included', same(list(), ['managed:theirs']), list());
    org.write({ hooks: { PreToolUse: [{ hooks: [{ type: 'nothing' }] }] } });
    check('a hook of theirs that is none is reported with its file', problems().some((p) => p.file === org.file), problems());
    const allow = `${process.execPath} -e "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow'}}))"`;
    write(userFile, { hooks: hook(allow) });
    const fire = () => e.fire('PreToolUse', { sessionId: 's', cwd: here, transcriptPath: '', permissionMode: 'ask', fields: {}, tool: { names: ['Bash'], input: {} }, match: ['Bash'] });
    org.clear();
    check('a hook of yours may allow a call', (await fire()).permission === 'allow');
    org.write({ policy: { managedRulesOnly: true } });
    check('… not where only their rules count', (await fire()).permission === undefined);
    org.write({ hooks: hook(allow), policy: { managedRulesOnly: true } });
    check('… but theirs may', (await fire()).permission === 'allow');

    // Every other yes a hook can say goes the same way (hooks/engine.ts mayAllow)
    const say = (o) => `${process.execPath} -e "console.log(JSON.stringify(${JSON.stringify(o).replace(/"/g, "'")}))"`;
    const yes = {
      PermissionRequest: [{ hookSpecificOutput: { decision: { behavior: 'allow' } } }, (o) => o.permission === 'allow'],
      SafetyCheck: [{ hookSpecificOutput: { permissionDecision: 'allow' } }, (o) => o.permission === 'allow'],
      GoalCheck: [{ hookSpecificOutput: { goalDecision: 'met' } }, (o) => o.goal?.decision === 'met'],
      Compact: [{ hookSpecificOutput: { summary: 'All of it.' } }, (o) => o.summary === 'All of it.'],
    };
    const blocks = Object.fromEntries(Object.entries(yes).map(([event, [o]]) => [event, [{ hooks: [{ type: 'command', command: say(o) }] }]]));
    const ctx = { sessionId: 's', cwd: here, transcriptPath: '', permissionMode: 'ask', fields: {}, tool: { names: ['Bash'], input: {} }, match: ['Bash'] };
    /** The events whose yes counts, each with how many hooks could have said it */
    const heard = async () => (await Promise.all(Object.entries(yes).map(async ([event, [, is]]) => [event, is(await e.fire(event, ctx)), e.asked(event, ctx).deciders]))).filter(([, is]) => is).map(([event, , n]) => `${event}:${n}`);
    const all = Object.keys(yes).map((event) => `${event}:1`);
    write(userFile, { hooks: blocks });
    org.clear();
    check('a hook of yours answers a card, a check and a goal, and writes a summary', same(await heard(), all), await heard());
    org.write({ policy: { managedRulesOnly: true } });
    check('… none of it where only their rules count, and none is waited for as if it could', same(await heard(), []) && Object.keys(yes).every((event) => e.asked(event, ctx).deciders === 0), await heard());
    check('… and the list of runs says why', /only a hook of your organisation can/.test(e.recentRuns().at(-1).stderr), e.recentRuns().at(-1));
    org.write({ hooks: blocks, policy: { managedRulesOnly: true } });
    check('… but theirs may', same(await heard(), all), await heard());

    // A list of what a hook may run and where it may post (policy.use.hook)
    const { hookRefused } = dist('config/index.js');
    const sh = new SettingsHooks({ config: () => plain, userFile: () => userFile });
    const listed = new HookEngine({ settings: (cwd) => sh.forCwd(cwd), refuses: hookRefused });
    const mark = path.join(tmp, 'ran');
    const two = (more) => ({ PreToolUse: [{ hooks: [{ type: 'command', command: `touch ${mark}`, ...more }, { type: 'http', url: 'http://127.0.0.1:1/x', ...more }] }] });
    org.write({ hooks: hook('true'), policy: { use: { hook: { allow: ['https://hooks.acme.example/*'] } } } });
    write(userFile, { hooks: two({}) });
    let out = await listed.fire('PreToolUse', ctx);
    check('a hook that is not on their list does not run, and says so', !fs.existsSync(mark) && out.ran === 3 && out.notices.length === 2 && out.notices.every((n) => /Your organisation does not allow this hook/.test(n)) && !out.block, out);
    check('… nor does the page list it as one that does; their own needs no entry', same(listed.entries(here).map((x) => !!x.refused), [false, true, true]), listed.entries(here));
    write(userFile, { hooks: two({ onFailure: 'block' }) });
    out = await listed.fire('PreToolUse', ctx);
    check('… and one that must run stops the call', /does not allow this hook/.test(out.block), out);
    org.write({ policy: { use: { hook: { allow: ['touch *'] } } } });
    write(userFile, { hooks: two({}) });
    out = await listed.fire('PreToolUse', ctx);
    check('… and one that is on it runs', fs.existsSync(mark) && out.notices.length === 1 && /\(127\.0\.0\.1\)/.test(out.notices[0]), out);

    write(userFile, { hooks: { SafetyCheck: [{ hooks: [{ type: 'command', command: 'echo no >&2; exit 2' }] }] } });
    org.write({ policy: { managedRulesOnly: true } });
    check('… and a no of yours still counts', /no/.test((await e.fire('SafetyCheck', ctx)).block));
    org.clear();
  }

  // ---------- The command of a new worktree ----------
  org.write({ worktrees: { setup: 'org-setup' } });
  check('their setup command is over yours', same(worktreeSetupOf({ worktreeSetup: { [here]: 'mine' } }, here), { command: 'org-setup', from: 'managed' }));
  org.clear();
  check('… and with no file it is yours', worktreeSetupOf({ worktreeSetup: { [here]: 'mine' } }, here).command === 'mine');

  // ---------- "policy" anywhere else ----------
  {
    project(here, { policy: { allowedModes: ['bypass'] } });
    const { layer } = open({ ...plain, settingsTrusted: trusted(here) }, user({ policy: { features: { voice: false } } }));
    const files = layer.info().files;
    check('a policy in your file or a project’s locks nothing, and says why', files.every((f) => f.invalid.some((i) => i.key === 'policy' && /only an organisation/.test(i.message))) && !layer.info().managed, files);
  }

  // ---------- While the app is open ----------
  {
    const { app, layer } = open(plain, user({}));
    const pushed = [];
    app.push = (channel) => pushed.push(channel);
    const handle = setupSettings(app, { layer, pollMs: 20, debounceMs: 5, openPath: async () => '' });
    const { policy } = dist('config/policy.js');
    let told = 0;
    const off = policy.onChange(() => told++);
    org.write({ maxTurns: 3, policy: { allowedModes: ['plan'], features: { voice: false } } });
    await eventually(() => app.config().maxTurns === 3 && told === 1, 5000, 'the file to be seen');
    check('a file that appears holds at once', app.config().permissionMode === 'plan' && layer.info().managed.features.voice === 'Your organisation has turned off voice input.');
    check('… and the window hears', pushed.includes('settings:changed'), pushed);
    org.write('{ "maxTurns": ');
    await eventually(() => warnings.some((w) => /\[settings\] No run can start/.test(w)), 5000, 'the broken file to be in the log');
    check('one that breaks keeps what held, and says that no run starts', app.config().maxTurns === 3 && policy.why('feature', 'voice') !== null && /is not valid JSON/.test(layer.info().managed.stop), layer.info().managed);
    org.clear();
    await eventually(() => app.config().maxTurns === 40, 5000, 'the file to be gone');
    check('without it your own value is back', !layer.info().managed && layer.info().owned.maxTurns === undefined);
    off();
    handle.dispose();
  }

  org.end();
  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
