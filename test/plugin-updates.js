// What an update does to a plugin you changed (docs/plugins.md#updating-turning-off-removing): your files stay over the plugin's in a layer
// of their own, a later version that changes one of them says so with the text, theirs can be taken instead, the review
// shows the text of every file that is not the same, and the version before can be put back.
// Run: npm run build && node test/plugin-updates.js
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-updates-')));
const config = path.join(tmp, 'config');
process.env.SILO_HARNESS_CONFIG_DIR = config;
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { Plugins } = dist('plugins/service.js');
const { textDiff } = dist('plugins/text-diff.js');
const { installedPlugins, readRecords, writeRecords } = dist('workspace/plugins.js');
const { loadSkills } = dist('workspace/skills.js');
const { protectedWrite } = dist('permissions/paths.js');
const { check, done, same } = require('./support/check.js');

const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)), file);
const tree = (dir, files) => (Object.entries(files).forEach(([f, t]) => write(path.join(dir, f), t)), dir);
const md = (name, body) => `---\nname: ${name}\ndescription: ${name}\n---\n\n${body}\n`;
const fails = (p) => p.then(() => '', (err) => err.message);
const plugins = path.join(config, 'plugins');
const from = path.join(tmp, 'kit');
const at = (...p) => path.join(plugins, 'kit', ...p);
const mine = (...p) => path.join(plugins, 'local', 'kit', ...p);
const text = (f) => fs.readFileSync(f, 'utf8');
const trash = [];
const svc = new Plugins({ trash: async (d) => (trash.push(path.basename(d)), fs.rmSync(d, { recursive: true, force: true })) });
const version = (n, files = {}) => tree(from, { '.claude-plugin/plugin.json': { name: 'kit', version: `${n}.0.0` }, ...files });
const info = () => svc.list().find((p) => p.name === 'kit');
const change = (r, file) => r.changes.find((c) => c.file === file);
const one = (r, file) => (r.mine ?? []).find((m) => m.file === file);

(async () => {
  // ---------- 1. The difference of two texts ----------
  check('1: what goes, what comes, and the lines around it', textDiff('a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nd\nX\nf\ng\nh\n') === '@@ line 2 @@\n b\n c\n d\n-e\n+X\n f\n g\n h');
  check('1: two places far apart', textDiff(Array.from({ length: 20 }, (_, i) => i).join('\n'), Array.from({ length: 20 }, (_, i) => (i === 1 || i === 18 ? 'x' : i)).join('\n')).split('\n').filter((l) => l.startsWith('@@')).join() === '@@ line 1 @@,@@ line 16 @@');
  check('1: a new text, the same text, other line ends', textDiff('', 'a\nb') === '@@ line 1 @@\n+a\n+b' && textDiff('a', 'a') === '' && textDiff('a\r\nb', 'a\nb') === 'Only its line ends changed.');
  check('1: a long one is cut, and says how much', /… and 91 more lines$/.test(textDiff('', 'x\n'.repeat(100), 10)));
  const [a, b] = [Array.from({ length: 6000 }, (_, i) => `a${i}`).join('\n'), Array.from({ length: 6000 }, (_, i) => `b${i}`).join('\n')];
  const started = Date.now();
  check('1: two long texts with nothing in common take no time', textDiff(a, b).startsWith('@@ line 1 @@\n-a0') && Date.now() - started < 5000, Date.now() - started);

  // ---------- 2. What the review of an update shows ----------
  version(1, { 'skills/a/SKILL.md': md('a', 'theirs, one'), 'guard.sh': 'exit 0\n', 'INSTRUCTIONS.md': 'Be brief.\n', 'gone.md': 'x', 'logo.bin': 'a\0b' });
  await svc.install((await svc.fetch(from)).review.token);
  check('2: nothing is yours yet, and there is nothing before', !info().local && !info().before && /no version of kit from before/.test(await fails(svc.rollback('kit'))));
  version(2, { 'INSTRUCTIONS.md': 'Be brief.\nSend nothing.\n', 'new.sh': 'echo new\n', 'logo.bin': 'a\0c' });
  fs.rmSync(path.join(from, 'gone.md'));
  fs.chmodSync(path.join(from, 'guard.sh'), 0o755);
  let r = await svc.check('kit');
  check('2: the text of each file that is not the same', change(r, 'INSTRUCTIONS.md').diff === '@@ line 1 @@\n Be brief.\n+Send nothing.' && change(r, 'new.sh').kind === 'new' && change(r, 'new.sh').diff.endsWith('+echo new'), r.changes);
  check('2: … one that is no text, one that is a program now, one that goes: by name', /not text/.test(change(r, 'logo.bin').note) && change(r, 'guard.sh').note === 'a program' && change(r, 'gone.md').kind === 'gone' && r.changes.length === 6, r.changes);
  check('2: nothing is asked about files you did not touch', !r.mine && !r.edited);
  await svc.install(r.token);

  // ---------- 3. Yours stay ----------
  write(at('guard.sh'), 'exit 2 # mine\n');
  version(3, { 'new.sh': 'echo newer\n' });
  r = await svc.check('kit');
  check('3: a file you changed is named with your change', one(r, 'guard.sh').theirs === 'same' && !one(r, 'guard.sh').kept && one(r, 'guard.sh').yours === '@@ line 1 @@\n-exit 0\n+exit 2 # mine', r.mine);
  check('3: … and what the plugin changed is told apart from it', !change(r, 'guard.sh') && change(r, 'new.sh').diff.includes('-echo new\n+echo newer'), r.changes);
  await svc.install(r.token);
  check('3: after the update it is still yours, in your layer and in the plugin', text(at('guard.sh')) === 'exit 2 # mine\n' && text(mine('guard.sh')) === 'exit 2 # mine\n' && text(at('new.sh')) === 'echo newer\n');
  check('3: … and the list says what of yours stands above it', same(info().local, { dir: mine(), files: ['guard.sh'] }) && !info().kept, info().local);
  version(4, { 'new.sh': 'echo newest\n' });
  r = await svc.check('kit');
  check('3: a later update that leaves the file alone says nothing of it', !r.mine && !r.edited, r.mine);
  await svc.install(r.token);
  version(5, { 'guard.sh': 'exit 0\necho theirs\n' });
  r = await svc.check('kit');
  check('3: one that changes it says so, with the difference', one(r, 'guard.sh').kept && one(r, 'guard.sh').theirs === 'changed' && one(r, 'guard.sh').diff === '@@ line 1 @@\n exit 0\n+echo theirs' && one(r, 'guard.sh').yours.includes('+exit 2 # mine'), r.mine);
  await svc.install(r.token);
  check('3: … and yours still stays unless you say otherwise', text(at('guard.sh')) === 'exit 2 # mine\n');
  version(6, { 'guard.sh': 'exit 0\necho theirs again\n' });
  r = await svc.check('kit');
  await svc.install(r.token, {}, { take: { kit: ['guard.sh'] } });
  check('3: taken, theirs is in place, and yours beside the plugin', text(at('guard.sh')) === 'exit 0\necho theirs again\n' && !fs.existsSync(mine()) && text(path.join(info().kept, 'guard.sh')) === 'exit 2 # mine\n' && !info().local);
  write(at('guard.sh'), 'exit 0\necho theirs, the next\n');
  version(7, { 'guard.sh': 'exit 0\necho theirs, the next\n' });
  r = await svc.check('kit');
  check('3: when the new version has your very change, there is nothing to ask', !r.mine, r.mine);
  await svc.install(r.token);

  // ---------- 4. The layer by hand ----------
  write(mine('skills', 'a', 'SKILL.md'), md('a', 'mine'));
  write(mine('skills', 'b', 'SKILL.md'), md('b', 'mine too'));
  const skill = (n) => loadSkills(tmp).find((s) => s.name === `kit:${n}`);
  check('4: a file put in your layer takes the place of the plugin\'s, and a new one comes with it', /mine/.test(text(skill('a').path)) && !!skill('b'), loadSkills(tmp).map((s) => s.name));
  write(mine('skills', 'a', 'SKILL.md'), md('a', 'mine, changed'));
  installedPlugins();
  check('4: … a change of it counts at once', /mine, changed/.test(text(at('skills', 'a', 'SKILL.md'))));
  fs.rmSync(mine(), { recursive: true });
  check('4: taken out, the plugin\'s own is back, and what it never had is gone', /theirs, one/.test(text(skill('a').path)) && !skill('b') && !fs.existsSync(at('skills', 'b', 'SKILL.md')));
  write(mine('skills', 'a', 'SKILL.md'), md('a', 'mine'));
  svc.list();
  write(at('skills', 'a', 'SKILL.md'), md('a', 'edited in the plugin itself'));
  write(mine('other.md'), 'x');
  svc.list();
  check('4: a file changed in the plugin\'s folder itself is not written over', /edited in the plugin itself/.test(text(at('skills', 'a', 'SKILL.md'))) && text(at('other.md')) === 'x');
  version(8);
  r = await svc.check('kit');
  check('4: … the next update asks about it', one(r, 'skills/a/SKILL.md')?.yours.includes('+edited in the plugin itself'), r.mine);
  await svc.install(r.token);
  check('4: … and then it is the one in your layer', /edited in the plugin itself/.test(text(mine('skills', 'a', 'SKILL.md'))));
  fs.symlinkSync(path.join(tmp, 'kit'), at('linked'));
  write(mine('linked', 'x.md'), 'x');
  svc.list();
  check('4: nothing is written through a link', !fs.existsSync(path.join(from, 'x.md')));
  fs.rmSync(mine('linked'), { recursive: true });
  fs.rmSync(at('linked'));
  check('4: the agent cannot write in your layer without a card, no more than in the plugin', !!protectedWrite(mine('guard.sh'), tmp) && !!protectedWrite(at('guard.sh'), tmp));
  fs.rmSync(mine(), { recursive: true });
  svc.list();

  // ---------- 5. Back to the version before ----------
  version(9, { 'settings.json': { maxTurns: 90, theme: 'dark' } });
  r = await svc.check('kit');
  await svc.install(r.token, {}, { agree: { kit: ['maxTurns'] } });
  version(10, { 'settings.json': { maxTurns: 95, theme: 'light' }, 'guard.sh': 'exit 10\n' });
  await svc.install((await svc.check('kit')).token);
  write(at('new.sh'), 'mine\n');
  const kept = () => fs.readdirSync(path.join(plugins, '.versions', 'kit')).length;
  check('5: the version before is there to go back to, and no older one', info().version === '10.0.0' && info().before.version === '9.0.0' && kept() === 2, [info().before, kept()]);
  const back = await svc.rollback('kit');
  check('5: back: its files, and what you had said yes to then', back.version === '9.0.0' && text(at('guard.sh')).includes('the next') && same(readRecords().kit.agreed, { maxTurns: ['90'] }) && back.sets.find((s) => s.key === 'maxTurns').agreed, [back.version, readRecords().kit.agreed]);
  check('5: … with what you changed since', text(at('new.sh')) === 'mine\n' && same(back.local.files, ['new.sh']), back.local);
  check('5: … and the newer one can be put back in the same way', back.before.version === '10.0.0' && (await svc.rollback('kit')).version === '10.0.0' && !readRecords().kit.agreed && info().before.version === '9.0.0');
  await svc.rollback('kit');
  check('5: after going back, the newer version is found again', (await svc.check('kit')).version === '10.0.0');
  svc.close();
  const copy = fs.readdirSync(path.join(plugins, '.versions', 'kit')).map((n) => path.join(plugins, '.versions', 'kit', n)).find((d) => text(path.join(d, 'guard.sh')) === 'exit 10\n');
  write(path.join(copy, 'guard.sh'), 'exit 66\n');
  check('5: a kept copy that was changed since is not put back', /not as it was installed/.test(await fails(svc.rollback('kit'))) && info().version === '9.0.0');
  fs.rmSync(path.join(plugins, '.versions'), { recursive: true });
  check('5: with no copy there is no offer', !info().before);
  await svc.seed();
  check('5: at the next start what is installed is kept, when nothing in it was changed', !fs.existsSync(path.join(plugins, '.versions')) || !kept());
  fs.rmSync(mine(), { recursive: true });
  write(at('new.sh'), 'echo newest\n');
  await svc.seed();
  check('5: … as here', kept() === 1);

  // ---------- 6. When something goes wrong, and at the end ----------
  write(at('guard.sh'), 'exit 5 # mine\n');
  version(11, { 'guard.sh': 'exit 11\n' });
  r = await svc.check('kit');
  const real = fs.renameSync;
  fs.renameSync = (x, y) => {
    if (y === at() && x.includes('copy')) throw new Error('disk full');
    return real(x, y);
  };
  const failed = await fails(svc.install(r.token));
  fs.renameSync = real;
  check('6: an update that fails leaves everything as it was', /disk full/.test(failed) && text(at('guard.sh')) === 'exit 5 # mine\n' && !fs.existsSync(mine()) && info().version === '9.0.0', [failed, info().version]);
  tree(path.join(tmp, 'bad'), { '.claude-plugin/plugin.json': { name: 'local', version: '1.0.0' }, 'skills/x/SKILL.md': md('x', 'x') });
  check('6: no plugin can take the name of the folder your files are in', /cannot be named "local"/.test(await fails(svc.fetch(path.join(tmp, 'bad')))));
  write(mine('note.md'), 'x');
  const other = tree(path.join(tmp, 'other'), { '.claude-plugin/plugin.json': { name: 'kit', version: '1.0.0' }, 'guard.sh': 'exit 1\n' });
  r = (await svc.fetch(other)).review;
  check('6: a plugin of the same name from elsewhere is another one: yours goes beside it', /from somewhere else/.test(r.edited) && !r.mine, r.edited);
  await svc.install(r.token);
  check('6: … and is not laid over it', text(at('guard.sh')) === 'exit 1\n' && !fs.existsSync(mine()) && same(fs.readdirSync(info().kept).sort(), ['guard.sh', 'note.md']) && !info().before, fs.readdirSync(info().kept));
  write(mine('note.md'), 'x');
  trash.length = 0;
  await svc.remove('kit');
  check('6: removed: your files over it go to the Trash with it, and no copies stay', trash.length === 2 && !fs.existsSync(path.join(plugins, '.versions', 'kit')) && !fs.existsSync(mine()), trash);

  // ---------- 7. What an update marks is what its makers changed ----------
  const hook = (command) => ({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command }] }] } });
  const GUARD = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/guard.js"';
  const theirs = path.join(tmp, 'marks');
  const marks = (n, files = {}) => tree(theirs, { '.claude-plugin/plugin.json': { name: 'marks', version: `${n}.0.0` }, ...files });
  const marked = (r) => [...r.parts, ...r.sets].filter((x) => x.isNew || x.changed).map((x) => x.kind ?? x.key);
  const install = async () => svc.install((await svc.fetch(marks(1, { 'hooks/guard.js': 'process.exit(0);\n', 'hooks/hooks.json': hook(GUARD), '.mcp.json': { mcpServers: { s: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/s.js'] } } }, 's.js': '// 1\n', 'settings.json': { maxTurns: 20 } }))).review.token);
  await install();
  const here = (...p) => path.join(plugins, 'marks', ...p);
  write(here('hooks/guard.js'), '// MINE\n');
  write(here('s.js'), '// MINE\n');
  marks(2);
  r = await svc.check('marks');
  check('7: a script you changed does not mark the hook and the server that start it', same(marked(r), []) && same(r.mine.map((m) => m.file).sort(), ['hooks/guard.js', 's.js']), [marked(r), r.mine]);
  svc.cancel(r.token);
  write(here('hooks/hooks.json'), hook('echo MINE'));
  write(here('settings.json'), { maxTurns: 10 });
  r = await svc.check('marks');
  check('7: … nor does a hook or a setting you wrote yourself, and none of it is gone', same(marked(r), []) && !r.gone.length && r.mine.length === 4, [marked(r), r.gone]);
  svc.cancel(r.token);
  marks(3, { 'hooks/guard.js': 'process.exit(1);\n', 'settings.json': { maxTurns: 15 } });
  r = await svc.check('marks');
  check('7: what its makers changed is marked, changed by you or not', same(marked(r).sort(), ['hook', 'maxTurns']) && r.parts.find((p) => p.kind === 'hook').changed, marked(r));
  svc.cancel(r.token);
  fs.rmSync(path.join(plugins, '.versions/marks'), { recursive: true, force: true });
  r = await svc.check('marks');
  check('7: without the copy kept of it, it is held against what is there', marked(r).includes('server'), marked(r));
  svc.cancel(r.token);
  await svc.remove('marks');

  // A record written by an older version of the app reads as it did
  writeRecords({ x: { source: '/x', hash: 'h', installedAt: 1, updatedAt: 1, enabled: true } });
  check('6: a record without the new fields', readRecords().x.before === undefined && readRecords().x.agreed === undefined);
  execFileSync('chmod', ['-R', 'u+w', tmp]);
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
