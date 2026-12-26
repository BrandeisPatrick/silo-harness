// Who made a plugin (docs/plugins.md#signing-one, src/main/plugins/signature.ts): silo plugin sign writes a signature over
// its files; the review says whose key it is, by what the marketplace names; an update has to keep the key.
// Run: npm run build && node test/plugin-sign.js
const { execFileSync, spawnSync } = require('node:child_process');
const { generateKeyPairSync, sign } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-sign-')));
const web = path.join(tmp, 'web');
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
process.env.SILO_HARNESS_USER_DATA = path.join(tmp, 'data');
// github.com is a folder here, as in test/plugins.js
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
process.env.GIT_ALLOW_PROTOCOL = 'file:https';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[url "file://${web}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n`);
const { check, done, same } = require('./support/check.js');
const { signedBy, gatePlugins } = require(path.join(projectDir, 'dist/main/workspace/index.js'));
const { Plugins } = require(path.join(projectDir, 'dist/main/plugins/index.js'));

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)), file);
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
const commit = (dir, files = {}) => {
  for (const [f, t] of Object.entries(files)) write(path.join(dir, f), t);
  if (!fs.existsSync(path.join(dir, '.git'))) git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
};
const silo = (...args) => {
  const r = spawnSync(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'plugin', ...args], { encoding: 'utf8', cwd: tmp });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
};
const FILE = '.silo-signature.json';
const manifest = (version) => ({ name: 'tools', version, description: 'x' });
const hook = (text) => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/h.js"' }] }] }, description: text });

(async () => {
  // ---------- 1. Signing ----------
  const tools = path.join(web, 'acme/tools');
  const key = path.join(tmp, 'keys/acme.pem');
  commit(tools, { '.claude-plugin/plugin.json': manifest('1.0.0'), 'hooks/hooks.json': hook('one'), 'h.js': '// one\n', '.gitignore': 'node_modules\n' });
  let s = silo('sign', tools, '--key-file', key);
  check('1: with no key there it says how to make one', s.code === 1 && /--new-key/.test(s.err) && !fs.existsSync(path.join(tools, FILE)), s);
  s = silo('sign', tools, '--key-file', path.join(tools, 'acme.pem'), '--new-key');
  check('1: a key is not kept in the folder that goes to everyone', s.code === 1 && /outside/.test(s.err) && !fs.existsSync(path.join(tools, 'acme.pem')), s);
  write(path.join(tools, 'node_modules/x/index.js'), 'x');
  s = silo('sign', tools, '--key-file', key, '--new-key');
  check('1: a file that Git leaves out is not what others get, so nothing is signed with it there', s.code === 1 && /node_modules/.test(s.err) && !fs.existsSync(path.join(tools, FILE)), s);
  fs.rmSync(path.join(tools, 'node_modules'), { recursive: true });
  s = silo('sign', tools, '--key-file', key, ...(fs.existsSync(key) ? [] : ['--new-key']));
  const pub = JSON.parse(fs.readFileSync(path.join(tools, FILE), 'utf8')).key;
  check('1: signed: the public key is said, the private one is yours alone to read', s.code === 0 && s.out.includes(pub) && !fs.readFileSync(path.join(tools, FILE), 'utf8').includes('PRIVATE') && (fs.statSync(key).mode & 0o777) === 0o600, s);
  s = silo('sign', tools, '--key-file', key, '--new-key');
  check('1: a key that is there is not written over', s.code === 1 && /there already/.test(s.err), s);
  s = silo('check', tools);
  check('1: … and check finds nothing wrong', s.code === 0, s.out);
  const rsa = write(path.join(tmp, 'keys/rsa.pem'), generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
  check('1: another kind of key is refused in words', /Ed25519/.test(silo('sign', tools, '--key-file', rsa).err));

  // ---------- 2. Whose it is ----------
  commit(tools);
  const svc = new Plugins({ dir: path.join(tmp, 'config/plugins'), trash: async (d) => fs.rmSync(d, { recursive: true, force: true }) });
  const look = async (link) => {
    const got = await svc.fetch(link);
    const review = got.review ?? (await svc.pick(got.catalog.token, 'tools'));
    return review;
  };
  let r = await look('https://github.com/acme/tools');
  check('2: signed with a key that nobody here names', r.signed?.key === pub && !r.signed.by && !r.problems.length, [r.signed, r.problems]);
  svc.cancel(r.token);
  const market = path.join(web, 'acme/market');
  const list = (keys, more = {}) => commit(market, { '.claude-plugin/marketplace.json': { name: 'acme', keys, plugins: [{ name: 'tools', source: { source: 'github', repo: 'acme/tools' }, ...more }, { name: 'other', source: './other' }] }, 'other/skills/a/SKILL.md': '---\nname: a\ndescription: x\n---\nx' });
  list({ 'The tools team': pub, Broken: 'nope' });
  r = await look('https://github.com/acme/market');
  check('2: a marketplace names its keys, and the review says whose it is', r.signed?.by === 'The tools team' && !r.problems.length, [r.signed, r.problems]);
  s = silo('install', 'https://github.com/acme/market', '--pick', 'tools');
  check('2: … and the terminal', /signed by The tools team/.test(s.out) && /not signed/.test(silo('install', 'https://github.com/acme/market', '--pick', 'other').out), s.out);
  await svc.install(r.token, {}, {});
  check('2: … and so does the list', svc.list()[0].signed.by === 'The tools team' && same(silo('list', '--json').json().plugins[0].signed, { key: pub, by: 'The tools team' }));

  list({ 'The tools team': pub }, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'evil' }] }] } });
  r = await look('https://github.com/acme/market');
  check('2: what a marketplace adds of its own is not in the signature: it counts as not signed', !r.signed && r.problems.some((p) => /signature/.test(p) && /marketplace/.test(p)), [r.signed, r.problems]);
  await svc.install(r.token, {}, {}).then(() => check('2: … and does not take the place of the signed one', false), (err) => check('2: … and does not take the place of the signed one', /signed/.test(err.message), err.message));
  list({ 'The tools team': pub });

  // ---------- 3. An update keeps the key ----------
  commit(tools, { 'h.js': '// two\n', '.claude-plugin/plugin.json': manifest('1.1.0') });
  s = silo('check', tools);
  check('3: a file changed after it was signed: check says so', s.code === 1 && s.out.includes(FILE) && /sign it again/i.test(s.out), s.out);
  r = await svc.check('tools');
  check('3: … and so does the review of the update', !r.signed && r.problems.some((p) => /does not fit/.test(p)), [r.signed, r.problems]);
  const no = await svc.install(r.token, {}, {}).then(() => '', (err) => err.message);
  check('3: … which does not go in: the one it has is signed', /not signed with the key of the version you have/.test(no) && svc.list()[0].version === '1.0.0', no);
  fs.rmSync(path.join(tools, FILE));
  commit(tools);
  s = silo('update', 'tools', '--yes');
  check('3: nor one with the signature taken out, with --yes too', s.code !== 0 && /not signed with the key/.test(s.err + s.out) && svc.list()[0].version === '1.0.0', s);
  const other = path.join(tmp, 'keys/other.pem');
  silo('sign', tools, '--key-file', other, '--new-key');
  commit(tools);
  s = silo('update', 'tools', '--yes');
  check('3: nor one with the key of another', s.code !== 0 && /not signed with the key/.test(s.err + s.out) && svc.list()[0].version === '1.0.0', s);
  silo('sign', tools, '--key-file', key);
  commit(tools);
  s = silo('update', 'tools', '--yes');
  check('3: signed again with its own, it goes in', s.code === 0 && svc.list()[0].version === '1.1.0' && svc.list()[0].signed.key === pub, s);

  // ---------- 4. For an organisation's rule ----------
  const recordOf = () => JSON.parse(fs.readFileSync(path.join(tmp, 'config/plugins/.installed.json'), 'utf8')).plugins.tools;
  check('4: whose of some keys signed it (signedBy)', signedBy(recordOf(), { Acme: ['x', pub] }) === 'Acme' && signedBy(recordOf(), { Else: [pub.replace(/.(?=.=$)/, (c) => (c === 'A' ? 'B' : 'A'))] }) === null && signedBy({}, { Acme: [pub] }) === null && signedBy(recordOf(), {}) === null);
  const seen = [];
  gatePlugins(({ got }) => (seen.push(got && 'signed' in got), got && !signedBy(got, { Acme: [pub] }) ? 'Your organisation allows only plugins signed by Acme.' : null));
  r = await look('https://github.com/acme/market');
  check('4: the gate is asked again once it is known who signed it, and lets this one in', r.signed?.key === pub && !svc.list()[0].refused, svc.list()[0].refused);
  svc.cancel(r.token);
  const plain = await svc.fetch('https://github.com/acme/market').then((got) => svc.pick(got.catalog.token, 'other')).then(() => '', (err) => err.message);
  check('4: … and not one that nobody signed', /signed by Acme/.test(plain), plain);
  gatePlugins(() => null);

  // ---------- 5. Nothing to be had by a crafted file ----------
  const forged = path.join(tmp, 'forged');
  const mine = generateKeyPairSync('ed25519');
  for (const [what, text] of Object.entries({ 'no JSON': '{', 'no key': { signature: 'x' }, 'a key of another kind': { key: generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), signature: 'x' }, 'a signature of something else': { key: mine.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), signature: sign(null, Buffer.from('else'), mine.privateKey).toString('base64') } })) {
    fs.rmSync(forged, { recursive: true, force: true });
    write(path.join(forged, '.claude-plugin/plugin.json'), { name: 'forged' });
    write(path.join(forged, FILE), text);
    r = await look(forged);
    check(`5: ${what}: not signed, and it says why`, !r.signed && r.problems.some((p) => p.includes(FILE)), [r.signed, r.problems]);
    svc.cancel(r.token);
  }

  // ---------- 6. A key that is lost ----------
  const called = (withdrawn) => commit(market, { '.claude-plugin/marketplace.json': { name: 'acme', keys: { 'The tools team': pub }, withdrawn, plugins: [{ name: 'tools', source: { source: 'github', repo: 'acme/tools' } }, { name: 'other', source: './other' }] } });
  const fails = (work) => work.then(() => '', (err) => err.message);
  const tools1 = () => svc.list().find((p) => p.name === 'tools');
  await svc.remove('tools');
  await svc.install((await look('https://github.com/acme/market')).token);
  called({ [pub]: '2999-01-01', nonsense: '2026-01-01' });
  check('6: a date that is to come holds nobody up yet', !(await fails(svc.check('tools').then((x) => svc.cancel(x.token)))) && !tools1().problems.length);
  called({ [pub]: '2026-12-01' });
  await svc.fetch('https://github.com/acme/market').then((got) => svc.cancel(got.catalog.token));
  check('6: once its marketplace is looked at, the installed one says so, and what to do', tools1().problems.some((p) => /^The key that signed it was called back on 2026-12-01\. .*install it again/.test(p)) && tools1().enabled, tools1().problems);
  check('6: … in the terminal too', /Problem: The key that signed it was called back on 2026-12-01/.test(silo('list').out));
  commit(tools, { 'h.js': '// theirs\n', '.claude-plugin/plugin.json': manifest('1.2.0') });
  silo('sign', tools, '--key-file', key);
  commit(tools);
  const BACK = /tools is signed with a key that its marketplace called back on 2026-12-01, so it is not installed\./;
  check('6: an update signed with it is refused', BACK.test(await fails(svc.check('tools'))) && tools1().version === '1.1.0');
  s = silo('update', '--yes');
  check('6: … by the command as well', s.code === 1 && BACK.test(s.err) && tools1().version === '1.1.0', s);
  called({});
  await svc.check('tools').then((x) => svc.install(x.token));
  check('6: the list takes it back: so does the row', !tools1().problems.length && tools1().version === '1.2.0', tools1());
  called({ [pub]: 'soon' });
  check('6: a date that is none calls it back all the same', /called back, so it is not installed/.test(await fails(svc.check('tools'))) && /was called back\. /.test(tools1().problems.join()), tools1().problems);
  check('6: … and nobody goes back to a version that has it', /signed with a key that its marketplace called back/.test(await fails(svc.rollback('tools'))) && tools1().version === '1.2.0');
  await svc.remove('tools');
  check('6: nor does it go in anew', /called back/.test(await fails(look('https://github.com/acme/market'))) && !tools1());
  silo('sign', tools, '--key-file', other);
  commit(tools);
  check('6: with another key it does', !(await fails(look('https://github.com/acme/market').then((x) => svc.install(x.token)))) && !tools1().problems.length);
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
