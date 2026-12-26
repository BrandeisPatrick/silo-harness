// An organisation that takes plugins by who signed them (docs/enterprise.md): the keys it names in its own file, in the
// lists of what is allowed and what is not, and for a plugin it requires. A folder of repositories stands in for github.com.
// Run: npm run build && node test/managed-signed.js
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done, same } = require('./support/check.js');
const managed = require('./support/managed.js');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-org-signed-')));
const config = path.join(tmp, 'config');
const web = path.join(tmp, 'web');
process.env.SILO_HARNESS_CONFIG_DIR = config;
process.env.SILO_HARNESS_USER_DATA = path.join(tmp, 'data');
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
process.env.GIT_ALLOW_PROTOCOL = 'file:https';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n`);

const dist = (f) => require(path.join(root, 'dist/main', f));
const { Plugins, signPlugin } = dist('plugins/index.js');
const { policy } = dist('config/index.js');
const { pluginsOn, readRecords } = dist('workspace/index.js');

const write = (dir, files) => Object.entries(files).forEach(([f, t]) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), typeof t === 'string' ? t : JSON.stringify(t))));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const key = (name) => path.join(tmp, 'keys', `${name}.pem`);
const pub = {};
/** A repository of github.com's stand-in with this plugin in it, signed with a key (or none) */
const repo = async (name, version, by, more = {}) => {
  const dir = path.join(web, name);
  const plugin = path.basename(name);
  write(dir, { '.claude-plugin/plugin.json': { name: plugin, version }, [`skills/${plugin}/SKILL.md`]: `---\nname: ${plugin}\ndescription: Version ${version}\n---\nDo it.\n`, ...more });
  if (!fs.existsSync(path.join(dir, '.git'))) git(dir, 'init', '-q');
  fs.rmSync(path.join(dir, '.silo-signature.json'), { force: true });
  if (by) pub[by] = (await signPlugin(dir, key(by), { newKey: !fs.existsSync(key(by)) })).key;
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
};
const no = (work) => work.then(() => '', (err) => err.message);

(async () => {
  await repo('acme/tools', '1.0.0', 'acme');
  await repo('else/tools2', '1.0.0', 'acme');
  await repo('acme/bare', '1.0.0');
  await repo('acme/odd', '1.0.0', 'other');
  write(path.join(web, 'acme/market'), { '.claude-plugin/marketplace.json': { name: 'market', keys: { Acme: pub.other }, plugins: ['tools', 'odd', 'bare'].map((name) => ({ name, source: { source: 'github', repo: `acme/${name}` } })) } });
  git(path.join(web, 'acme/market'), 'init', '-q');
  git(path.join(web, 'acme/market'), 'add', '-A');
  git(path.join(web, 'acme/market'), 'commit', '-q', '-m', 'x');

  const org = managed.place(root);
  const svc = new Plugins({ trash: async (d) => fs.rmSync(d, { recursive: true, force: true }), keychain: () => false });
  const one = (name) => svc.list().find((p) => p.name === name);
  const on = () => pluginsOn().map((p) => p.name).join();
  const get = (link, pick) => svc.fetch(link).then(async (got) => svc.install((got.review ?? (await svc.pick(got.catalog.token, pick))).token));
  const signed = (use, plugins = {}) => org.write({ plugins: { keys: { Acme: pub.acme }, ...plugins }, policy: { use: { plugin: use } } });
  const said = () => policy.info().problems.map((p) => `${p.key}: ${p.message}`).join('\n');
  const wipe = () => fs.rmSync(path.join(config, 'plugins'), { recursive: true, force: true });

  // ---------- 1. Only what we signed ----------
  signed({ allow: [{ signedBy: 'Acme' }] });
  check('1: the form is read, and shown as a lock', !said() && policy.info().locks.some((l) => l.key === 'policy.use.plugin' && l.text === 'Only these plugins: signed by Acme'), [said(), policy.info().locks]);
  check('1: one that is signed goes in, wherever it is from', !(await no(get('else/tools2'))) && on() === 'tools2', on());
  const NOT = 'Your organisation does not allow plugins from github.com/acme/bare that are not signed by Acme.';
  check('1: one that nobody signed does not', (await no(get('acme/bare'))) === NOT && on() === 'tools2');
  check('1: nor one with the key of another, which its marketplace calls Acme', /acme\/(odd|market) that are not signed by Acme\.$/.test(await no(get('acme/market', 'odd'))) && on() === 'tools2');
  const { catalog } = await svc.fetch('acme/market');
  check('1: a list is judged by the place alone, and says what is looked at once one is fetched', catalog.plugins.every((p) => !p.problem) && /signed by Acme\. .*once it is fetched/.test(catalog.note), catalog);
  svc.cancel(catalog.token);
  check('1: … and the one of it that is signed goes in', !(await no(get('acme/market', 'tools'))) && on() === 'tools,tools2', on());

  signed({ allow: ['github.com/acme/bare', { signedBy: 'Acme' }] });
  check('1: beside a place, either will do', !(await no(get('acme/bare'))) && on() === 'bare,tools,tools2' && /not signed by Acme/.test(await no(get('acme/odd'))), on());
  signed({ allow: [{ signedBy: 'Acme' }] });
  check('1: the place is gone from the list: that one is off, with the reason, and nothing of it is deleted', on() === 'tools,tools2' && one('bare').refused === NOT && one('bare').enabled && fs.existsSync(path.join(one('bare').dir, 'skills/bare/SKILL.md')) && !!readRecords().bare, one('bare'));
  check('1: … nor switched on by hand', (await no(svc.setEnabled('bare', true))) === NOT);
  org.clear();
  check('1: … and as it was once the rule is gone', on() === 'bare,tools,tools2' && !one('bare').refused);
  signed({ deny: [{ signedBy: 'Acme' }] });
  check('1: one that signs may be on the other list too', on() === 'bare' && one('tools').refused === 'Your organisation does not allow plugins signed by Acme.' && policy.key(one('tools').refused) === 'policy.use.plugin.deny: signed by Acme', [on(), one('tools')]);

  // ---------- 2. The names ----------
  signed({ allow: [{ signedBy: 'Acne' }] });
  check('2: a name with no key: the entry is skipped and said, and the list still closes the rest', /^policy\.use\.plugin\.allow\[0\]: .*"Acne"/.test(said()) && on() === '', [said(), on()]);
  signed({ deny: [{ signedBy: 'Acne' }] });
  check('2: … in what may not be used it closes them all', /^policy\.use\.plugin\.deny\[0\]: .*no plugin is allowed/.test(said()) && on() === '', said());
  signed({ allow: [{ signedBy: 'Acme', from: 'x' }] });
  check('2: another word beside it is not passed over', /^policy\.use\.plugin\.allow\[0\]: expected/.test(said()) && on() === '', said());
  signed({ allow: [{ signedBy: 'Acme' }] }, { keys: { Acme: [pub.acme, 'nope'] } });
  check('2: a key that is none: its name counts for nothing, and it says which', /^plugins\.keys\.Acme: .*Ed25519/m.test(said()) && on() === '', said());
  signed({ allow: [{ signedBy: 'Acme' }] }, { keys: ['x'] });
  check('2: keys that are none', /^plugins\.keys: expected an object/m.test(said()) && on() === '', said());
  signed({ allow: [{ signedBy: 'toString' }] });
  check('2: a name every object has is no name', !!said() && on() === '');
  org.write({ policy: { use: { plugin: { allow: [{ signedBy: 'Acme' }] } } } });
  org.part('20-keys', { plugins: { keys: { Acme: [pub.other, pub.acme] } } });
  check('2: the keys may stand in another file, and be several', !said() && on() === 'tools,tools2', [said(), on()]);
  org.part('30-keys', { plugins: { keys: { Acme: 'nope' } } });
  check('2: … a later file that breaks a name takes the earlier keys from it too', /^plugins\.keys\.Acme: /m.test(said()) && on() === '', [said(), on()]);
  org.clear();

  // ---------- 3. One that is required ----------
  wipe();
  const heard = [];
  const required = (r, more = {}) => signed({}, { required: [r], ...more });
  const due = async () => ((heard.length = 0), await svc.getRequired((text) => heard.push(text)), heard.join('\n'));
  required({ source: 'acme/bare', signedBy: 'Acme' });
  check('3: one that is not signed as it is to be is not installed, and it says so', /The plugin github\.com\/acme\/bare, .* is not in use: Your organisation requires the plugin from github\.com\/acme\/bare to be signed by Acme, and it is not\.$/.test(await due()) && !svc.list().length, heard);
  required({ source: 'acme/tools', signedBy: 'Acme' });
  check('3: one that is, is', !(await due()) && on() === 'tools' && !policy.info().lacks && /acme\/tools signed by Acme/.test(policy.info().locks.find((l) => l.key === 'plugins.required').text), [heard, policy.info().locks]);
  wipe();
  org.clear();
  await get('acme/bare');
  await get('acme/market', 'odd');
  required({ source: 'acme/bare', signedBy: 'Acme' });
  check('3: one of yours from there that is not: off, and still missing', on() === 'odd' && /requires .* to be signed by Acme, and it is not\.$/.test(one('bare').refused) && policy.key(one('bare').refused) === 'plugins.required' && !(await svc.getRequired(() => {})) && policy.info().lacks[0].includes(one('bare').refused), [on(), one('bare').refused, policy.info().lacks]);
  await repo('acme/bare', '1.1.0', 'acme');
  check('3: … and it is got again once it is signed', !(await due()) && one('bare').version === '1.1.0' && on() === 'bare,odd', heard);
  required({ source: 'acme/market', name: 'tools', signedBy: 'Acme' });
  check('3: one of several: the others from there are not asked for a signature', !(await due()) && on() === 'bare,odd,tools', [on(), heard]);
  required({ source: 'acme/tools', signedBy: 'Acne' }, { failClosed: true });
  check('3: a name with no key: said, and with failClosed no run starts', /^plugins\.required\[0\]\.signedBy: .*"Acne"/.test(said()) && /signedBy/.test(policy.why('run') ?? ''), [said(), policy.why('run')]);

  // ---------- 4. Another key ----------
  wipe();
  signed({ allow: [{ signedBy: 'Acme' }] }, { required: [{ source: 'acme/tools', signedBy: 'Acme' }] });
  await due();
  await repo('acme/tools', '2.0.0', 'new');
  check('4: the organisation has another key: a version with that one takes the place of the signed one', await (async () => {
    signed({ allow: [{ signedBy: 'Acme' }] }, { keys: { Acme: pub.new }, required: [{ source: 'acme/tools', signedBy: 'Acme' }] });
    return on() === '' && !(await due()) && on() === 'tools' && one('tools').version === '2.0.0';
  })(), [on(), heard]);
  check('4: … and nobody goes back to one without it', /not signed by Acme|requires the plugin/.test(await no(svc.rollback('tools'))) && one('tools').version === '2.0.0');
  signed({ allow: [{ signedBy: 'Acme' }] }, { keys: { Acme: pub.new } });
  check('4: … required or not', /not signed by Acme/.test(await no(svc.rollback('tools'))) && one('tools').version === '2.0.0');

  // ---------- 5. silo doctor --policy ----------
  const silo = (...args) => {
    const r = spawnSync(process.execPath, [path.join(root, 'bin/silo.js'), ...args], { cwd: tmp, encoding: 'utf8', env: org.env({ ...process.env, NODE_OPTIONS: '', HOME: path.join(tmp, 'home') }) });
    return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
  };
  const tries = () => silo('doctor', '--policy', '--json').json().locks.find((l) => l.key === 'policy.use.plugin');
  signed({ allow: [{ signedBy: 'Acme' }], deny: ['github.com/evil/*'] });
  let lock = tries();
  check('5: it is tried with a signed one and one that is not', lock.holds && same(lock.tries.map((t) => `${t.is} ${t.what}`), ['allowed https://github.com/not-listed/not-listed, signed by Acme', 'refused github.com/evil/sample, signed by Acme', 'refused https://github.com/not-listed/not-listed, not signed']), lock);
  signed({ deny: [{ signedBy: 'Acme' }] });
  lock = tries();
  check('5: … and the other way round', lock.holds && same(lock.tries.map((t) => `${t.is} ${t.what}`), ['allowed https://github.com/not-listed/not-listed, not signed', 'refused https://github.com/not-listed/not-listed, signed by Acme']), lock);
  signed({ allow: [{ signedBy: 'Acme' }] });
  const r = silo('plugin', 'install', 'acme/market');
  check('5: the terminal says it of a list too', r.code === 0 && /signed by Acme\. .*once it is fetched/.test(r.out), r);

  org.end();
  fs.rmSync(org.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
