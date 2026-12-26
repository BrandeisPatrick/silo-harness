// The plugins an organisation requires (docs/enterprise.md): got at the start and by `silo plugin update`, with its yes
// to what they change; nobody switches one off, removes it or puts another in its place; one that cannot be had is said
// once and the app goes on, or no run starts (`failClosed`). A folder of repositories stands in for github.com.
// Run: npm run build && node test/managed-plugins.js
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, eventually, same } = require('./support/check.js');
const managed = require('./support/managed.js');
const { startMock } = require('./support/mock-model.js');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-plugins-')));
const config = path.join(tmp, 'config');
const web = path.join(tmp, 'web');
const project = path.join(tmp, 'project');
fs.mkdirSync(project);
process.env.SILO_HARNESS_CONFIG_DIR = config;
process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
process.env.GIT_ALLOW_PROTOCOL = 'file:https';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n`);
console.warn = () => {};

const dist = (f) => require(path.join(root, 'dist/main', f));
const { Plugins } = dist('plugins/index.js');
const { setupPlugins } = dist('plugins/setup.js');
const { setText } = dist('plugins/terminal.js');
const { setupSettings } = dist('config/setup.js');
const { policy, settingsLayer } = dist('config/index.js');
const { readRecords, pluginsDir } = dist('workspace/index.js');
const { createApp } = dist('app/index.js');
const { ArtifactStore } = dist('outputs/artifacts.js');
const { testConfig } = require('./support/config.js');

const write = (dir, files) => Object.entries(files).forEach(([f, t]) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), typeof t === 'string' ? t : JSON.stringify(t))));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
/** A repository of github.com's stand-in, with these files committed */
const repo = (name, files, tag) => {
  const dir = path.join(web, name);
  write(dir, files);
  if (!fs.existsSync(path.join(dir, '.git'))) git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
  if (tag) git(dir, 'tag', tag);
};
const plugin = (name, version, more = {}) => ({ '.claude-plugin/plugin.json': { name, version, description: 'A test.' }, [`skills/${name}-skill/SKILL.md`]: `---\nname: ${name}-skill\ndescription: Version ${version}\n---\nDo it.\n`, ...more });
const no = (work) => work.then(() => '', (err) => err.message);
const wipe = () => fs.rmSync(path.join(config, 'plugins'), { recursive: true, force: true });

(async () => {
  const org = managed.place(root);
  const requires = (required, more = {}) => org.write({ plugins: { required, ...more } });
  repo('acme/tools', plugin('tools', '1.0.0', { 'settings.json': { permissions: { allow: ['Bash(acme:*)'] }, browser: { alwaysAllowed: ['acme.example'] }, maxTurns: 30 } }), 'v1');
  repo('acme/tools', plugin('tools', '2.0.0'), 'v2');
  repo('other/tools', plugin('tools', '9.0.0'));
  repo('acme/market', { '.claude-plugin/marketplace.json': { name: 'market', owner: { name: 'Acme' }, plugins: [{ name: 'one', source: './one' }, { name: 'two', source: './two' }] }, 'one/skills/a/SKILL.md': '---\nname: a\ndescription: a\n---\na', 'two/skills/b/SKILL.md': '---\nname: b\ndescription: b\n---\nb' });

  // ---------- Getting them ----------
  const svc = new Plugins({ trash: async (d) => fs.rmSync(d, { recursive: true, force: true }), keychain: () => false });
  const heard = [];
  const get = (o) => svc.getRequired((text) => heard.push(text), o);
  const one = (name) => svc.list().find((p) => p.name === name);
  check('no managed file: nothing is due, and a plugin of yours is yours', !svc.due() && !(await get()) && !(await no(svc.fetch('acme/tools').then((g) => svc.install(g.review.token)))) && !one('tools').required && !(await no(svc.setEnabled('tools', false))) && !(await no(svc.remove('tools'))) && !svc.list().length, svc.list());

  requires([{ source: 'acme/tools', ref: 'v1', agreed: ['permissions.allow'] }]);
  check('one is required: it is due', svc.due() && policy.info().lacks.length === 1 && policy.info().locks.some((l) => l.key === 'plugins.required' && /github\.com\/acme\/tools @ v1/.test(l.text)), policy.info());
  check('… and that alone keeps no run from starting', policy.why('run') === null);
  check('it is got', (await get()) === true && one('tools')?.version === '1.0.0' && one('tools').enabled && one('tools').required === true && !heard.length && !svc.due() && !policy.info().lacks, [heard, svc.list()]);
  const sets = () => Object.fromEntries(one('tools').sets.filter((s) => s.asks).map((s) => [s.key, !!s.agreed]));
  check('what they said yes to needs none here, and the rest waits for yours', same(sets(), { 'permissions.allow': true, 'browser.alwaysAllowed': false }) && same(Object.keys(readRecords().tools.agreed), ['permissions.allow']), sets());
  check('it is there: nothing is fetched again', (await get()) === false);
  await svc.agree('tools', 'browser.alwaysAllowed', true);
  const whose = async () => (await svc.report())[0].yes.map((y) => `${y.key} ${y.by}`).sort().join();
  check('whose each yes is, in the table and in the text', (await whose()) === 'browser.alwaysAllowed you,permissions.allow organisation' && /\(your organisation said yes\)/.test(setText(one('tools').sets.find((s) => s.key === 'permissions.allow'))) && /\(you said yes\)/.test(setText(one('tools').sets.find((s) => s.key === 'browser.alwaysAllowed'))), await whose());
  await svc.agree('tools', 'browser.alwaysAllowed', false);

  const KEEP = 'Your organisation requires the plugin tools, so it stays, and stays on.';
  check('it is not switched off', (await no(svc.setEnabled('tools', false))) === KEEP && one('tools').enabled);
  check('… nor removed', (await no(svc.remove('tools'))) === KEEP && !!one('tools'));
  check('… nor is their yes taken back; yours is yours', /said yes to "permissions\.allow"/.test(await no(svc.agree('tools', 'permissions.allow', false))) && !(await no(svc.agree('tools', 'browser.alwaysAllowed', true))) && !(await no(svc.agree('tools', 'browser.alwaysAllowed', false))));
  let got = await svc.fetch('other/tools');
  check('… nor does another of that name take its place', /requires the plugin tools from github\.com\/acme\/tools @ v1, so another one/.test(await no(svc.install(got.review.token))) && one('tools').version === '1.0.0');
  svc.cancel(got.review.token);
  const records = path.join(pluginsDir(), '.installed.json');
  const raw = JSON.parse(fs.readFileSync(records, 'utf8'));
  raw.plugins.tools.enabled = false;
  fs.writeFileSync(records, JSON.stringify(raw));
  check('switched off by hand: it is on again at the next start', svc.due() && /It is switched off/.test(policy.info().lacks[0]) && (await get()) && one('tools').enabled, policy.info().lacks);

  repo('acme/tools', { 'settings.json': { permissions: { allow: ['Bash(acme:*)', 'Bash(acme2:*)'] }, browser: { alwaysAllowed: ['acme.example'] }, maxTurns: 30 } }, 'v3');
  requires([{ source: 'acme/tools', ref: 'v3', agreed: ['permissions.allow'] }]);
  check('they name another version: it is got, with their yes to what it changes now', svc.due() && (await get()) && one('tools').version === '2.0.0' && sets()['permissions.allow'] && one('tools').source === 'github.com/acme/tools @ v3', one('tools'));
  check('… and nobody goes back to the version before', (await no(svc.rollback('tools'))) === KEEP);
  requires([{ source: 'acme/tools', ref: 'v3', agreed: ['permissions.allow', 'browser.alwaysAllowed'] }]);
  check('they say yes to more: that needs no fetching', svc.due() && (await get()) && sets()['browser.alwaysAllowed']);

  requires([{ source: 'acme/tools', agreed: ['permissions.allow'] }]);
  await get();
  repo('acme/tools', { 'settings.json': { permissions: { allow: ['Bash(acme3:*)'] }, autoMode: { allow: ['Anything'] } } });
  let review = await svc.check('tools');
  check('an update of it asks for no yes they gave, but for the rest: also for a limit it no longer sets', review.sets.filter((s) => s.asks && !s.agreed).map((s) => s.key).join() === 'autoMode.allow,maxTurns' && review.sets.some((s) => s.key === 'permissions.allow' && s.agreed), review.sets);
  await svc.install(review.token);
  check('… and has it', /acme3/.test(readRecords().tools.agreed['permissions.allow'].join()) && !readRecords().tools.agreed['autoMode.allow'], readRecords().tools.agreed);
  org.clear();
  check('no longer required: it is yours to remove', !(await no(svc.remove('tools'))) && !svc.list().length);

  // ---------- A repository with several ----------
  requires([{ source: 'acme/market', name: 'two' }]);
  check('one of a marketplace, by its name', (await get()) && svc.list().map((p) => p.name).join() === 'two' && one('two').required, svc.list());
  wipe();
  requires([{ source: 'acme/market' }]);
  heard.length = 0;
  check('… without the name it says which there are', !(await get()) && /There are 2 plugins there \(one, two\)/.test(heard[0]), heard);
  const folder = path.join(tmp, 'folder');
  write(folder, plugin('local-one', '1.0.0'));
  requires([{ source: folder }]);
  check('a folder will do', (await get()) && one('local-one').required);
  wipe();

  // ---------- What cannot be had ----------
  requires([{ source: 'acme/gone' }, { source: 'acme/tools' }]);
  heard.length = 0;
  check('one that is not there: said once, and the others are got', (await get()) === true && (await get()) === false && heard.length === 1 && /^The plugin github\.com\/acme\/gone, which your organisation requires, is not in use: .*acme\/gone/.test(heard[0]) && !!one('tools'), heard);
  check('… and a run starts', policy.why('run') === null && same(policy.info().lacks, heard));
  requires([{ source: 'acme/gone' }], { failClosed: true });
  check('failClosed: none does', /^No run can start\. The plugin github\.com\/acme\/gone, which your organisation requires, is not in use: /.test(policy.why('run') ?? ''), policy.why('run'));
  await get();
  check('… nor after, with the reason', /^No run can start\. .*acme\/gone.*\.$/.test(policy.why('run') ?? '') && policy.info().stop === policy.why('run'), policy.why('run'));
  repo('acme/gone', plugin('gone', '1.0.0'));
  check('it is there now: a run starts', (await get()) && policy.why('run') === null && !policy.info().stop);
  org.write({ network: { offline: true }, plugins: { required: [{ source: 'acme/late' }] } });
  settingsLayer.load(testConfig());
  heard.length = 0;
  await get();
  check('with network.offline nothing goes to the network by itself', /network\.offline is on in your organisation's settings/.test(heard[0]), heard);
  org.clear();
  settingsLayer.load(testConfig());
  wipe();

  // ---------- What a required one needs ----------
  const kit = (guard, base, more = {}) => ({ '.claude-plugin/marketplace.json': { name: 'kit', owner: { name: 'Acme' }, plugins: [{ name: 'guard', source: './guard' }, { name: 'base', source: './base' }] }, 'guard/.claude-plugin/plugin.json': { name: 'guard', version: guard, dependencies: [{ name: 'base', version: `^${base}` }], ...more }, 'guard/skills/g/SKILL.md': '---\nname: g\ndescription: g\n---\ng', 'base/.claude-plugin/plugin.json': { name: 'base', version: base }, 'base/skills/b/SKILL.md': '---\nname: b\ndescription: b\n---\nb' });
  repo('acme/kit', kit('1.0.0', '1.0.0'));
  requires([{ source: 'acme/kit', name: 'guard' }], { failClosed: true });
  check('what a required one needs comes with it, and is locked like it', (await get()) && one('base').version === '1.0.0' && one('base').required && one('base').neededBy === 'guard' && !one('guard').neededBy && !svc.due(), svc.list());
  const KEEP_BASE = 'The plugin guard, which your organisation requires, needs base, so it stays, and stays on.';
  check('… it is not switched off nor removed', (await no(svc.setEnabled('base', false))) === KEEP_BASE && (await no(svc.remove('base'))) === KEEP_BASE && one('base').enabled, await no(svc.remove('base')));
  const byHand = (change) => {
    const all = JSON.parse(fs.readFileSync(records, 'utf8'));
    change(all.plugins);
    fs.writeFileSync(records, JSON.stringify(all));
  };
  byHand((p) => (p.base.enabled = false));
  check('… off by hand: no run starts, and the next start puts it on', /No run can start\. .*guard.*: It needs base \^1\.0\.0, which is off\.$/.test(policy.why('run') ?? '') && (await get()) && one('base').enabled && policy.why('run') === null, policy.why('run'));
  byHand((p) => delete p.base);
  fs.rmSync(path.join(pluginsDir(), 'base'), { recursive: true, force: true });
  check('… taken away by hand: it is brought again', /needs the plugin base \^1\.0\.0, which is not installed/.test(policy.why('run') ?? '') && (await get()) && one('base')?.enabled && policy.why('run') === null, policy.why('run'));
  repo('acme/kit', { 'base/.claude-plugin/plugin.json': { name: 'base', version: '2.0.0' } });
  let next = await svc.check('base');
  check('… a version of it that will not do does not take its place', /^The plugin guard, which your organisation requires, needs base \^1\.0\.0, so 2\.0\.0 does not take its place\.$/.test(await no(svc.install(next.token))) && one('base').version === '1.0.0', await no(svc.install(next.token)));
  svc.cancel(next.token);
  repo('acme/kit', kit('2.0.0', '2.0.0'));
  next = await svc.check('guard');
  await svc.install(next.token);
  check('… and comes with the version that wants it', one('guard').version === '2.0.0' && one('base').version === '2.0.0' && !svc.due(), svc.list());
  repo('acme/kit', kit('3.0.0', '2.0.0', { dependencies: ['base', 'elsewhere@others'] }));
  next = await svc.check('guard');
  await svc.install(next.token);
  heard.length = 0;
  await get();
  check('one that its marketplace does not have: it says which, once', heard.length === 1 && /needs the plugin elsewhere, which is not installed: it is in the marketplace "others"\.$/.test(heard[0]) && /elsewhere/.test(policy.why('run') ?? ''), heard);
  requires([{ source: 'acme/market', name: 'one' }]);
  check('no longer needed: it is yours', !one('base').required && !(await no(svc.remove('base'))));
  wipe();

  // ---------- One of your own of that name ----------
  org.clear();
  repo('me/tools', plugin('tools', '9.9.9'));
  repo('me/capitals', plugin('Tools', '8.0.0'));
  const said = [];
  const bring = () => svc.getRequired((text) => heard.push(text), { note: (text) => said.push(text) });
  const mine = async (link, name) => {
    await svc.install((await svc.fetch(link)).review.token);
    fs.writeFileSync(path.join(pluginsDir(), name, `skills/${name}-skill/SKILL.md`), `---\nname: x\ndescription: mine\n---\nMine.\n`);
  };
  const kept = () => fs.readdirSync(pluginsDir()).filter((n) => n.includes('.edits-'));
  for (const [link, name] of [['me/tools', 'tools'], ['me/capitals', 'Tools']]) {
    await mine(link, name);
    requires([{ source: 'acme/tools', ref: 'v1' }], { failClosed: true });
    said.length = heard.length = 0;
    const done = await bring();
    check(`yours, ${name}, gives way to the one they require, and that is said, with where your changes are`, done && !heard.length && same(svc.list().map((p) => [p.name, p.version]), [['tools', '1.0.0']]) && said.length === 1 && said[0].startsWith(`Your organisation requires the plugin tools from github.com/acme/tools @ v1. It took the place of yours from github.com/${link}. What you had changed in that is in `) && kept().length === 1 && said[0].includes(kept()[0]) && fs.readFileSync(path.join(pluginsDir(), kept()[0], `skills/${name}-skill/SKILL.md`), 'utf8').includes('Mine.'), [said, heard, kept(), svc.list().map((p) => p.name)]);
    check('… and nothing is said of it again', !(await bring()) && said.length === 1 && policy.why('run') === null);
    org.clear();
    wipe();
  }
  await mine('me/capitals', 'Tools');
  const isAsItWas = () => !said.length && heard.length === 1 && one('Tools')?.version === '8.0.0' && !one('tools') && fs.readdirSync(pluginsDir()).includes('Tools') && fs.readFileSync(path.join(pluginsDir(), 'Tools/skills/Tools-skill/SKILL.md'), 'utf8').includes('Mine.');
  repo('acme/asks', { ...plugin('tools', '1.0.0'), '.claude-plugin/plugin.json': { name: 'tools', version: '1.0.0', userConfig: { url: { type: 'string', title: 'URL', required: true } } } });
  requires([{ source: 'acme/asks' }]);
  said.length = heard.length = 0;
  await bring();
  check('one that needs a setting first leaves yours as it was', isAsItWas(), [said, heard, svc.list().map((p) => [p.name, p.version])]);
  // (only where capitals make two folders: on a Mac this one is the plugin's own)
  if (!fs.existsSync(path.join(pluginsDir(), 'tools'))) {
    fs.mkdirSync(path.join(pluginsDir(), 'tools'));
    requires([{ source: 'acme/tools' }]);
    said.length = heard.length = 0;
    await bring();
    check('… and so does a folder of the name that nobody knows', isAsItWas() && heard[0].endsWith(`${path.join(pluginsDir(), 'tools')} is in the way.`), [said, heard, fs.readdirSync(pluginsDir())]);
    fs.rmdirSync(path.join(pluginsDir(), 'tools'));
  }
  repo('acme/gone', plugin('tools', '1.0.0'));
  requires([{ source: 'acme/gone' }]);
  said.length = heard.length = 0;
  // (its repository goes away between the look and the install)
  const rename = svc.rename;
  let renames = 0;
  svc.rename = function (...a) {
    fs.rmSync(path.join(web, 'acme/gone'), { recursive: true, force: true });
    renames++;
    return rename.apply(this, a);
  };
  await bring();
  delete svc.rename;
  check('one that cannot be put in its place leaves yours as it was', renames === 2 && isAsItWas(), [renames, said, heard, svc.list().map((p) => [p.name, p.version])]);
  org.clear();
  wipe();

  // ---------- The lists ----------
  org.write({ plugins: { required: [{ source: 'https://github.com/acme/tools' }] }, policy: { use: { plugin: { allow: ['github.com/safe/*'] } } } });
  heard.length = 0;
  check('what is required is on the list of what is allowed', (await get()) && !one('tools').refused, heard);
  check('… and nothing else is', /does not allow plugins from github\.com\/other\/tools/.test(await no(svc.fetch('other/tools'))));
  wipe();
  // … that very one: by its name in its marketplace, wherever that one points
  repo('vendor/review', plugin('review', '1.0.0'));
  repo('acme/many', { '.claude-plugin/marketplace.json': { name: 'many', owner: { name: 'Acme' }, plugins: [{ name: 'review', source: { source: 'github', repo: 'vendor/review' } }, { name: 'inside', source: './inside' }, { name: 'other', source: './other' }] }, 'inside/skills/c/SKILL.md': '---\nname: c\ndescription: c\n---\nc', 'other/skills/d/SKILL.md': '---\nname: d\ndescription: d\n---\nd' });
  const closed = (required, plugin = { allow: [] }) => org.write({ plugins: { required, failClosed: true }, policy: { use: { plugin } } });
  const pick = async (name) => svc.fetch('acme/many').then((g) => svc.pick(g.catalog.token, name));
  closed([{ source: 'acme/many', name: 'review' }]);
  check('one whose marketplace points to another repository is let in by its name', (await get()) && one('review')?.enabled && !one('review').refused && policy.why('run') === null, [policy.why('run'), one('review')?.refused]);
  check('… and not from that repository itself, which nobody requires', /does not allow plugins from github\.com\/vendor\/review/.test(await no(svc.fetch('vendor/review'))));
  const listed = (await svc.fetch('acme/many')).catalog;
  const NOT_THAT = 'Your organisation allows only review from github.com/acme/many.';
  check('… nor another one of the same marketplace', (await no(pick('other'))) === NOT_THAT && listed.plugins.map((p) => p.problem ?? '').join() === ['', NOT_THAT, NOT_THAT].join(), [await no(pick('other')), listed.plugins]);
  check('… nor a folder of it by a link', /allows only review from/.test(await no(svc.fetch('https://github.com/acme/many/tree/main/other'))), await no(svc.fetch('https://github.com/acme/many/tree/main/other')));
  org.clear();
  await svc.install((await pick('other')).token);
  closed([{ source: 'acme/many', name: 'review' }]);
  check('… and one that a person has from there is off', one('other').refused === NOT_THAT && !one('review').refused, one('other'));
  closed([{ source: 'acme/many', name: 'review' }], { allow: ['github.com/acme/many'] });
  check('… until its place is on the list: then what that points to has to be, too', !one('other').refused && !one('review').refused);
  closed([{ source: 'acme/many', name: 'review' }], { deny: ['github.com/vendor/*'] });
  check('what is never allowed is not let in by being required', /does not allow plugins from github\.com\/vendor\/review/.test(policy.why('run') ?? ''), policy.why('run'));
  closed([{ source: 'acme/many', name: 'review' }]);
  check('the list says it: none but those that are required', policy.info().locks.find((l) => l.key === 'policy.use.plugin')?.text === 'No plugins but those it requires', policy.info().locks);
  closed([{ source: 'acme/many', name: 'review' }], { allow: ['github.com/safe/*'] });
  check('… or these too', policy.info().locks.find((l) => l.key === 'policy.use.plugin')?.text === 'Only these plugins: github.com/safe/*, and those it requires', policy.info().locks);
  wipe();
  closed([{ source: 'acme/kit', name: 'guard' }]);
  repo('acme/kit', kit('4.0.0', '2.0.0'));
  heard.length = 0;
  await get();
  check('what the required one needs has to be required or allowed as well, and it says so', /It needs the plugin base \^2\.0\.0, which is not installed\. Your organisation allows only guard from github\.com\/acme\/kit\.$/.test(heard[0] ?? '') && heard.length === 1, heard);
  closed([{ source: 'acme/kit', name: 'guard' }, { source: 'acme/kit', name: 'base' }]);
  check('… and is got then', (await get()) && one('base')?.version === '2.0.0' && policy.why('run') === null, policy.why('run'));
  wipe();
  org.write({ plugins: { required: [{ source: 'acme/tools' }], failClosed: true }, policy: { features: { plugins: false } } });
  check('plugins are turned off: it says that they contradict themselves', /has turned off plugins/.test(policy.why('run') ?? ''), policy.why('run'));

  // ---------- A file that is wrong ----------
  const problem = (plugins) => (org.write({ plugins }), policy.info().problems.map((p) => `${p.key}: ${p.message}`).join('\n'));
  for (const [what, plugins, says] of [
    ['a list in its place', [], /^plugins: expected an object/],
    ['a key', { require: [] }, /^plugins\.require: expected "required", "failClosed" or "keys"/],
    ['no list', { required: 'acme/tools' }, /^plugins\.required: expected a list/],
    ['a text in the list', { required: ['acme/tools'] }, /^plugins\.required\[0\]: expected an object/],
    ['no link', { required: [{ source: 'tools' }] }, /^plugins\.required\[0\]\.source: expected a repository/],
    ['another word', { required: [{ source: 'acme/tools', branch: 'x' }] }, /^plugins\.required\[0\]\.branch: expected/],
    ['a branch twice', { required: [{ source: 'https://github.com/acme/tools/tree/main/x', ref: 'v1' }] }, /\.ref: the link names a branch already/],
    ['a yes to one text', { required: [{ source: 'acme/tools', agreed: 'maxTurns' }] }, /\.agreed: expected a list/],
  ]) check(`${what}: said, and a run starts`, says.test(problem(plugins)) && policy.why('run') === null, problem(plugins));
  check('… but none does with failClosed: which plugin it is about is not known', !!problem({ required: ['acme/tools'], failClosed: true }) && /cannot keep a rule of your organisation \("plugins\.required\[0\]"/.test(policy.why('run') ?? ''), policy.why('run'));
  const layer = settingsLayer;
  write(config, { 'settings.json': { plugins: { required: [] } } });
  org.clear();
  layer.load(testConfig());
  check('in your own settings.json it is not a setting', layer.info().files.some((f) => f.invalid?.some((i) => i.key === 'plugins' && /only an organisation/.test(i.message))), layer.info().files);
  fs.rmSync(path.join(config, 'settings.json'));
  wipe();

  // ---------- The app ----------
  requires([{ source: 'acme/tools' }, { source: 'acme/nowhere' }]);
  const events = [];
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: root, loadConfig: () => settingsLayer.load(testConfig({ workingDirectory: project })), saveConfig: () => {}, artifacts: new ArtifactStore({ root: path.join(tmp, 'artifacts'), rendererDir: path.join(root, 'dist/renderer') }) });
  app.events.on((_id, ev) => events.push(ev));
  const settings = setupSettings(app, { pollMs: 50 });
  setupPlugins(app);
  await eventually(() => events.some((e) => e.kind === 'notice'), 20000, 'the notice');
  const list = await app.invokeRpc('plugins.list', []);
  check('the app gets them at its start, and says once what it could not', list.map((p) => `${p.name} ${p.required}`).join() === 'tools true' && events.filter((e) => e.kind === 'notice' && /acme\/nowhere/.test(e.message)).length === 1, [list, events]);
  check('… Settings shows it too', app.windowConfig().managed?.lacks?.length === 1 || policy.info().lacks.length === 1);
  check('… and switches nothing off', (await no(app.invokeRpc('plugins.setEnabled', ['tools', false]))) === KEEP && (await no(app.invokeRpc('plugins.remove', ['tools']))) === KEEP);
  requires([{ source: 'acme/tools' }, { source: 'acme/gone' }]);
  await eventually(() => readRecords().gone, 20000, 'the one that is required now');
  check('the file names another while it is open: it is got', true);
  settings.dispose();
  await app.quit?.();
  wipe();

  // ---------- The command ----------
  const mock = await startMock();
  write(config, { 'settings.json': { provider: 'acme', providers: { acme: { type: 'openai-compatible', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } } });
  const env = org.env({ ...process.env, NODE_OPTIONS: '', SILO_HARNESS_USER_DATA: path.join(tmp, 'data'), HOME: path.join(tmp, 'home') });
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SILO_HARNESS_DEFAULTS']) delete env[k];
  const silo = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] });
      const r = { out: '', err: '' };
      child.stdout.on('data', (d) => (r.out += d));
      child.stderr.on('data', (d) => (r.err += d));
      child.on('close', (code) => resolve({ code, ...r }));
    });
  requires([{ source: 'acme/tools' }]);
  let r = await silo('run', 'say hello');
  check('silo run has them from its first run on', r.code === 0 && !!readRecords().tools && mock.state.requests.some((q) => JSON.stringify(q.payload ?? {}).includes('tools-skill')), r);
  const audit = fs.readdirSync(path.join(tmp, 'data', 'audit')).map((f) => fs.readFileSync(path.join(tmp, 'data', 'audit', f), 'utf8')).join('');
  check('… and the audit log says that it was installed', /"event":"plugin".*"change":"installed"/.test(audit), audit.slice(0, 600));
  r = await silo('plugin', 'remove', 'tools');
  check('silo plugin remove says whose it is', r.code === 1 && r.err.includes(KEEP), r);
  r = await silo('doctor', '--policy');
  check('silo doctor --policy: in place', r.code === 0 && /plugins\.required: .*acme\/tools/.test(r.out) && /ok {5}allowed {2}the plugin acme\/tools/.test(r.out), r);
  requires([{ source: 'acme/tools' }, { source: 'acme/nothing' }]);
  r = await silo('run', 'say hello');
  check('one that cannot be had: said, and the run goes on', r.code === 0 && /silo: The plugin github\.com\/acme\/nothing, which your organisation requires, is not in use/.test(r.err), r);
  requires([{ source: 'acme/tools' }, { source: 'acme/nothing' }], { failClosed: true });
  r = await silo('run', 'say hello');
  check('… with failClosed it ends with 5, and asks no model', r.code === 5 && /No run can start\. .*acme\/nothing/.test(r.err), r);
  r = await silo('doctor', '--policy', '--json');
  const lock = JSON.parse(r.out).locks.find((l) => l.key === 'plugins.required');
  check('silo doctor --policy says so', r.code === 1 && lock.holds === false && lock.tries.map((t) => t.is).join() === 'allowed,refused', lock);
  repo('acme/nothing', plugin('nothing', '1.0.0'));
  r = await silo('plugin', 'update');
  check('silo plugin update gets it', r.code === 0 && /Installed nothing, which your organisation requires\./.test(r.out) && /tools: the newest version/.test(r.out) && !!readRecords().nothing, r);
  r = await silo('plugin', 'remove', 'nothing');
  org.clear();
  await silo('plugin', 'remove', 'tools');
  await silo('plugin', 'install', 'me/tools', '--yes');
  requires([{ source: 'acme/tools' }, { source: 'acme/nothing' }], { failClosed: true });
  r = await silo('plugin', 'update');
  check('… and says it when yours of that name gives way, not that yours is the newest', r.code === 0 && /Installed tools, which your organisation requires\./.test(r.out) && /It took the place of yours from github\.com\/me\/tools\./.test(r.out + r.err) && !/tools: the newest/.test(r.out), r);
  requires([{ source: 'acme/tools', ref: 'v1' }, { source: 'acme/nothing' }], { failClosed: true });
  r = await silo('plugin', 'update');
  check('… and another version they name is an update', r.code === 0 && /Updated tools, which your organisation requires\./.test(r.out) && !/tools: the newest/.test(r.out) && /nothing: the newest/.test(r.out), r);
  requires([{ source: 'acme/tools' }, { source: 'acme/nothing' }], { failClosed: true });
  await silo('plugin', 'update');
  // failClosed is asked for in every command that starts a run or says whether one can
  write(config, { 'cases/one.md': '---\ncontains: hello\n---\nSay hello\n' });
  fs.mkdirSync(path.join(tmp, 'home'), { recursive: true });
  mock.state.replies = [{ content: 'hello' }];
  r = await silo('cases', '--json');
  check('silo cases: they are there, so its tries run', r.code === 0 && /"state": "passed"/.test(r.out), r);
  r = await silo('doctor');
  check('… and silo doctor has nothing against it', r.code === 0 && !/No run can start/.test(r.out), r);
  r = await silo('doctor', '--policy');
  check('… nor silo doctor --policy', r.code === 0 && !/No run can start/.test(r.out), r);
  wipe();
  r = await silo('doctor');
  check('none is there yet: silo doctor says what gets it', r.code === 1 && /No run can start\. The plugin github\.com\/acme\/tools, .*: It was not fetched yet \("silo plugin update" fetches it\)\./.test(r.out), r);
  mock.state.replies = [{ content: 'hello' }];
  r = await silo('cases', '--json');
  check('… and silo cases gets it itself, as silo run does', r.code === 0 && !!readRecords().tools, r);
  await mock.close?.();
  org.end();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})();
