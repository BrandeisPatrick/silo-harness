// A session that works in other folders too (Session.folders): which folder can be added, how the permission rules, the
// sandbox, the instructions, @ mentions, the changes and commits treat them, the card that offers a file's repository,
// /add-dir, forks and sub-sessions, and silo run --add-dir. Run: npm run build && node test/folders.js
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-folders-')));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
// (the home folder is looked up at every call)
const home = path.join(tmp, 'home');
process.env.HOME = home;
const { check, done, same: equal, eventually } = require('./support/check.js');
const same = (name, got, want) => check(name, equal(got, want), got);
const { startMock } = require('./support/mock-model.js');
const { testConfig } = require('./support/config.js');
const { withFolder, repositoryOf } = dist('workspace/folders.js');
const { alwaysAskReason, guardCommand, guardWrite, protectedWrite, profileFor, leadsOut } = dist('permissions/index.js');
const { decideApproval } = dist('agent/permissions.js');
const { loadInstructions, instructionsPrompt } = dist('workspace/instructions.js');
const { searchFiles } = dist('workspace/files.js');
const { expandMentions } = dist('workspace/mentions.js');
const { diffOf, listChanges, revertChange } = dist('workspace/changes.js');
const { classifierRequest } = dist('agent/classifier.js');
const { createApp } = dist('app/app.js');
const { setupCommit } = dist('app/commit.js');
const { setupFolders } = dist('app/folders.js');
const { acceptFromWindow } = dist('providers/providers.js');
const { readStoredConfig } = dist('config/config.js');

const put = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text), file);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
function repo(dir, files) {
  for (const [f, text] of Object.entries(files)) put(path.join(dir, f), text);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'First');
  return dir;
}

(async () => {
  // Not under /tmp: the guard lets every command write there
  const code = path.join(home, 'Code');
  const web = repo(path.join(code, 'web'), { 'src/page.ts': 'page\n', 'AGENTS.md': 'Web rules.\n' });
  const api = repo(path.join(code, 'api'), { 'src/route.ts': 'route\n', 'AGENTS.md': 'Api rules.\n', 'src/AGENTS.md': 'Deeper.\n' });
  const other = repo(path.join(code, 'other'), { 'x.txt': 'x\n' });

  // ---------- 1. Which folder can be added ----------
  same('a folder, from the working directory or ~, in quotes too', [withFolder('../api', web).folders, withFolder('~/Code/api', web).folders, withFolder(`"${api}"`, web).folders], [[api], [api], [api]]);
  check('what is there already, in the folder itself or in another', /works in .*web already/.test(withFolder('src', web).error) && /works in .*api already/.test(withFolder('../api/src', web, [api]).error));
  check('no such folder, a file, nothing', /There is no folder/.test(withFolder('../nope', web).error) && /There is no folder/.test(withFolder('../api/AGENTS.md', web).error) && withFolder(' ', web).error === 'Which folder?');
  check('never the home folder, one above it or a system folder', [home, tmp, '/', '/usr'].every((d) => /too much/.test(withFolder(d, web).error)), [home, tmp, '/', '/usr'].map((d) => withFolder(d, web)));
  same('a folder that holds an added one takes its place', withFolder(code, web, [api]).folders, [code]);
  same("a file's repository, also for a file and a folder that are not there yet", [repositoryOf(path.join(api, 'src/route.ts'), web), repositoryOf('../api/new/deep/a.ts', web), repositoryOf(path.join(home, 'notes.txt'), web)], [api, api, null]);

  // ---------- 2. The permission rules ----------
  const inApi = path.join(api, 'src/route.ts');
  same('a write: outside without the folder, inside with it', [guardWrite(inApi, web), guardWrite(inApi, web, [api]), guardWrite(path.join(other, 'x.txt'), web, [api])], ['writes outside the working directory', null, 'writes outside the working directory']);
  same('its .git and its settings for other tools stay protected', [guardWrite(path.join(api, '.git/config'), web, [api]), protectedWrite(path.join(api, '.vscode/tasks.json'), web, [api]), protectedWrite(path.join(api, 'sub/.mcp.json'), web, [api])], ['modifies the .git directory', 'writes a protected file', 'writes a protected file']);
  // (made-up paths: a command may write anywhere under /tmp, where this test's folders are)
  const [W, A] = ['/Users/me/Code/web', '/Users/me/Code/api'];
  const lines = [
    `echo x > ${A}/a.txt`, 'echo x > ../api/a.txt', `cp src/page.ts ${A}/`, `cd ${A} && touch a.txt`, `rm ${A}/a.txt`, 'rm -rf ../api/dist', `mkdir -p ${A}/a/b`, `sed -i '' s/a/b/ ${A}/src/route.ts`, `echo x | tee ${A}/log`,
  ];
  check('commands: each writes outside without the folder', lines.every((l) => /outside|broad/.test(guardCommand(l, W) ?? '')), lines.map((l) => guardCommand(l, W)));
  check('… and is routine with it', lines.every((l) => guardCommand(l, W, [A]) === null), lines.map((l) => guardCommand(l, W, [A])));
  same('another folder still asks, as does what is flagged anywhere', [guardCommand('rm -rf ../other/dist', W, [A]), guardCommand(`echo x > ${api}/.git/hooks/pre-commit`, web, [api]), guardCommand(`git -C ${api} push`, web, [api])], ['recursive delete of a broad path', 'modifies the .git directory', 'pushes to a remote']);
  same('deleting an added folder itself always asks', [alwaysAskReason(`rm -rf ${api}`, web, [api]), alwaysAskReason('rm -rf ../api/*', web, [api]), alwaysAskReason('rm -rf ../api/dist', web, [api])], ['deletes a critical folder', 'deletes a critical folder', null]);
  const ctx = (mode, folders, more = {}) => ({ mode, cwd: web, folders, rules: undefined, mcp: () => undefined, allowed: { mcp: () => false, reason: () => false, program: () => false }, ...more });
  const edit = (file, c) => decideApproval('edit_file', file, file, {}, c);
  same('Accept edits: an edit there runs, a protected one asks, one elsewhere asks', [edit(inApi, ctx('acceptEdits', [api])).kind, edit(path.join(api, '.vscode/x.json'), ctx('acceptEdits', [api])).custom, edit(path.join(other, 'x.txt'), ctx('acceptEdits', [api])).reason], ['allow', true, 'writes outside the working directory']);
  // A link in the project that leads out of it (a repository can bring one): an edit is judged by where it lands
  const wayOut = path.join(home, 'elsewhere');
  fs.mkdirSync(wayOut, { recursive: true });
  for (const [name, to] of [['way-out', wayOut], ['to-come', path.join(wayOut, 'new.txt')], ['way-in', path.join(web, 'src')]]) fs.symlinkSync(to, path.join(web, name));
  fs.symlinkSync(web, path.join(home, 'web-link'));
  const by = (rel) => edit(path.join(web, rel), ctx('acceptEdits', [])).reason ?? 'runs';
  same('Accept edits: a link out of the project asks, one into it runs', [by('way-out/a.txt'), by('to-come'), by('way-in/a.ts')], ['writes outside the working directory', 'writes outside the working directory', 'runs']);
  same('… and says where it leads', [leadsOut(path.join(web, 'way-out/a.txt'), web), leadsOut(path.join(web, 'src/a.ts'), web)], [path.join(fs.realpathSync(wayOut), 'a.txt'), null]);
  same('… not with that folder added, nor for a project that is opened by a link itself', [guardWrite(path.join(web, 'way-out/a.txt'), web, [wayOut]), guardWrite(path.join(home, 'web-link/src/a.ts'), path.join(home, 'web-link'))], [null, null]);
  for (const name of ['way-out', 'to-come', 'way-in']) fs.unlinkSync(path.join(web, name));
  same('Auto mode: with no check, and without the folder to the check', [edit(inApi, ctx('auto', [api], { auto: 'check' })).kind, edit(inApi, ctx('auto', undefined, { auto: 'check' })).kind], ['allow', 'classify']);
  same('Ask first still asks; plan mode still refuses', [edit(inApi, ctx('ask', [api])).kind, edit(inApi, ctx('plan', [api])).kind], ['ask', 'refuse']);
  const profile = profileFor({ cwd: web, folders: [api, home], settings: { enabled: true, loopback: false, allowWrite: [other] }, temp: [], readOnly: false, deniedPorts: [] });
  check('the sandbox: writable, its .git and protected names not; the home folder is left out', profile.params.EXTRA0 === api && profile.params.EXTRA1 === other && profile.params.EXTRA2 === undefined && profile.text.includes(`^${api}/(.*/)?\\.git(/|$)`), profile.params);

  // ---------- 3. What the model reads ----------
  put(path.join(process.env.SILO_HARNESS_CONFIG_DIR, 'SILOHARNESS.md'), 'My rules.\n');
  const files = loadInstructions(web, { folders: [api, web] });
  same("the user's file, the other folder's, then the project's own; nothing twice", files.map((f) => f.text), ['My rules.', 'Api rules.', 'Web rules.']);
  check('each says what it is for', instructionsPrompt(files).includes(`Instructions from api/AGENTS.md (follow them for work in ${api}):`) && instructionsPrompt(files).includes('Instructions from AGENTS.md (follow them for this project):'), instructionsPrompt(files));
  same('over the budget, the other folder is cut first', loadInstructions(web, { folders: [api], budget: 22 }).map((f) => f.text.split('\n').at(-1)), ['My rules.', 'Web rules.']);
  same('@: files of both, by a path from the working directory', [searchFiles(web, 'route', 5, [api]).map((h) => h.path), searchFiles(web, 'route', 5).length, searchFiles(web, '', 50, [api]).map((h) => h.path).includes('../api')], [['../api/src/route.ts'], 0, true]);
  same('… whose text goes with the message', [expandMentions('See @../api/src/route.ts and @../other/x.txt', web, [api]).mentions, expandMentions('See @../api/src/route.ts', web).mentions], [['../api/src/route.ts'], []]);
  const s0 = { id: 'x', messages: [], folders: [api] };
  const asked = classifierRequest(s0, { workingDirectory: web }, { name: 'bash', detail: 'ls', args: { command: 'ls' } })[1].content;
  check("Auto mode's check is told of the folders and reads their instructions", asked.includes(`other folders of the session: ${api}`) && asked.includes('Api rules.'), asked);

  // ---------- 4. Changes in both repositories ----------
  put(path.join(web, 'src/page.ts'), 'page 2\n');
  put(inApi, 'route 2\n');
  put(path.join(other, 'x.txt'), 'x 2\n');
  same('the changes of both, the own folder first', (await listChanges({ id: 's', folders: [api] }, web)).map((c) => c.relPath), ['src/page.ts', '../api/src/route.ts']);
  same('without the folder, its own only', (await listChanges({ id: 's' }, web)).map((c) => c.relPath), ['src/page.ts']);
  const d = await diffOf({ id: 's', folders: [api] }, web, inApi);
  same("a file's diff is against its own repository", [d.original, d.current, d.status], ['route\n', 'route 2\n', 'modified']);
  process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
  await revertChange({ id: 's', folders: [api] }, web, inApi);
  check('… and so is putting it back', fs.readFileSync(inApi, 'utf8') === 'route\n');
  check('a file of no repository of the session is refused', /not tracked/.test(await revertChange({ id: 's', folders: [api] }, web, path.join(other, 'x.txt')).then(() => '', (e) => e.message)));
  put(inApi, 'route 2\n');

  // ---------- 5. In the app ----------
  const mock = await startMock();
  let cfg = testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'k', model: 'mock' }, workingDirectory: web, permissionMode: 'acceptEdits', autoTitles: false });
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  const pushed = [];
  app.push = (channel, payload) => pushed.push([channel, payload]);
  setupCommit(app, { gh: async () => '', path: async () => process.env.PATH });
  setupFolders(app);
  const rpc = (m, ...a) => app.invokeRpc(m, a);
  const id = app.runtime.create({ cwd: web, foreground: true }).id;
  const session = () => app.store.get(id);
  const events = [];
  let answer = null;
  app.events.on((sid, ev) => {
    events.push(ev);
    if (ev.type === 'approval_request' && answer) setTimeout(() => app.runtime.respondApproval(ev.id, ...answer), 5);
  });
  const cards = () => events.filter((e) => e.type === 'approval_request');
  const write = (n, file) => ({ content: '', toolCalls: [{ id: `w${n}`, name: 'write_file', args: { path: file, content: `new ${n}\n` } }] });
  const run = async (text, ...replies) => {
    events.length = 0;
    mock.state.requests.length = 0;
    mock.state.replies.push(...replies, { content: 'Done.' });
    app.runtime.send(id, text);
    await eventually(() => events.some((e) => e.type === 'run_finished') || (!app.runtime.isRunning(id) && events.length > 3));
    await eventually(() => !app.runtime.isRunning(id));
  };

  answer = [true, true, 'session'];
  await run('Change both', write(1, path.join(api, 'one.txt')), write(2, path.join(api, 'two.txt')), write(3, path.join(other, 'three.txt')));
  same('a card for a file of another repository offers to work there', cards().map((c) => c.alwaysLabel), ['Add ~/Code/api to this session', 'Add ~/Code/other to this session']);
  same('… which that answer does, with no question for the next edit there, and nothing wider', session().folders, [api, other]);
  const notes = mock.state.requests.map((r) => JSON.stringify(r.payload.messages));
  check('the model is told, at the next step', !notes[0].includes('Other folders of this session') && notes[1].includes(`Other folders of this session, to work in as in the working directory (name their files by absolute path): ${api}`), notes[1].slice(-600));
  check("the system prompt has the folder's instructions from then on", !mock.state.requests[0].payload.messages[0].content.includes('Api rules.') && mock.state.requests[1].payload.messages[0].content.includes('Api rules.'));
  check('the window gets the folders with the config', pushed.some(([c, p]) => c === 'config:changed' && p.folders?.includes(api)) && app.windowConfig().folders.length === 2);
  check('they are never stored in the config', !('folders' in cfg) && !('folders' in app.config()), Object.keys(cfg));
  // (as app/setup.ts config:set does it: the window sends its whole copy back with the one field it changes)
  app.updateConfig((c) => ({ ...c, ...acceptFromWindow(c, { ...app.windowConfig(), theme: 'dark' }) }));
  const beside = app.runtime.create({ cwd: web, foreground: false }).id;
  check('… nor when the window sends its copy of the config back, so no other session works in them', app.config().theme === 'dark' && !('folders' in cfg) && app.configFor(beside).folders === undefined, app.configFor(beside).folders);
  const old = path.join(tmp, 'config.json');
  fs.writeFileSync(old, JSON.stringify({ schemaVersion: 2, theme: 'dark', folders: [api] }));
  check('… and folders found in config.json are not read', readStoredConfig(old).theme === 'dark' && !('folders' in readStoredConfig(old)));

  same('remove one', await rpc('folders.remove', other), { ok: true, folders: [api] });
  answer = [true, false, 'once'];
  await run('Again', write(4, path.join(other, 'four.txt')));
  check('… and it asks there again; Allow once adds nothing', cards().length === 1 && session().folders.join() === api, [cards().length, session().folders]);
  await run('Outside any repository', write(5, path.join(home, 'notes.txt')));
  same('a file in no repository has the answer it had', cards().map((c) => c.alwaysLabel), ['Allow this kind of action for this session']);

  const add = app.commands.list().find((c) => c.name === 'add-dir');
  check('/add-dir is in the menu', !!add && add.argsHint === '<folder>', add);
  const said = await rpc('commands.run', 'add-dir', '~/Code/other');
  same('/add-dir <folder>', [said, session().folders], [{ notice: 'This session works in ~/Code/other too.' }, [api, other]]);
  check('… or why not', /works in .*other already/.test((await rpc('commands.run', 'add-dir', '../other')).error));

  const forked = app.store.fork(id);
  check('a fork works in them too, and has a list of its own', forked.folders.join() === session().folders.join() && (app.runtime.setFolders(forked.id, []), session().folders.length === 2 && forked.folders === undefined));
  const fresh = app.runtime.create({ cwd: web, foreground: true }).id;
  check('a new session does not; the window follows', app.store.get(fresh).folders === undefined && app.windowConfig().folders === undefined);
  app.runtime.setForeground(id);
  check('… back and forth', app.windowConfig().folders.length === 2 && pushed.at(-1)[1].folders?.length === 2, pushed.at(-1)?.[1]?.folders);
  app.updateConfig({ workingDirectory: api });
  same('the session moves into one of them: it is no longer another one', [session().cwd, session().folders], [api, [other]]);
  app.updateConfig({ workingDirectory: web });
  app.runtime.setFolders(id, [api, other]);

  // ---------- 6. Commits ----------
  let info = await rpc('commit.info', id);
  same("the session's own repository first; all of them named", [info.root, info.repositories.map((r) => [path.basename(r.root), r.files])], [web, [['web', 1], ['api', 3], ['other', 3]]]);
  info = await rpc('commit.info', id, api);
  same('another one', [info.root, info.files.map((f) => f.path)], [api, ['one.txt', 'src/route.ts', 'two.txt']]);
  let made = await rpc('commit.run', { session: id, root: api, files: ['one.txt', 'two.txt'], message: 'Add two', branch: 'main' });
  same('a commit goes to the one it names', [made.ok, git(api, 'log', '-1', '--format=%s').trim(), git(web, 'log', '-1', '--format=%s').trim()], [true, 'Add two', 'First']);
  made = await rpc('commit.run', { session: id, root: tmp, files: ['x'], message: 'x', branch: 'main' });
  check("never to one that is not the session's", made.ok === false && /does not work in that repository/.test(made.error), made);
  git(web, 'checkout', '-q', '--', '.');
  check('nothing left in its own: the next one with changes', (await rpc('commit.info', id)).root === api);

  // ---------- 7. silo run ----------
  const config = path.join(tmp, 'config');
  put(path.join(config, 'settings.json'), JSON.stringify({ provider: 'acme', providers: { acme: { type: 'openai-compatible', label: 'Acme', baseURL: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-model' } } }));
  const silo = (...args) =>
    new Promise((resolve) => {
      const child = require('node:child_process').spawn(process.execPath, [path.join(projectDir, 'bin/silo.js'), 'run', ...args], { cwd: web, env: { ...process.env, SILO_HARNESS_USER_DATA: path.join(tmp, 'run-data') }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (b) => (out += b));
      child.stderr.on('data', (b) => (err += b));
      child.on('close', (status) => resolve({ status, out, err }));
    });
  mock.state.replies.push(write(8, path.join(api, 'run.txt')), write(9, path.join(other, 'run.txt')), { content: 'Done.' });
  let r = await silo('--mode', 'acceptEdits', '--json', '--add-dir', '../api', 'Change both');
  const out = JSON.parse(r.out);
  same('--add-dir: an edit there runs, one elsewhere does not', [r.status, out.changed.map((f) => path.relative(code, f)), out.refused.length, fs.existsSync(path.join(other, 'run.txt'))], [0, ['api/run.txt'], 1, false]);
  r = await silo('--add-dir', '../nope', 'x');
  check('a folder that is not there: said, exit 2', r.status === 2 && /--add-dir: There is no folder/.test(r.err), r);

  mock.close?.();
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
