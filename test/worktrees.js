// Git worktrees for sessions, with real git in a temp folder: the path helpers, making, listing and removing one, what
// a session in one keeps of its project (rules, trust, hooks, recent folders), the window's calls, /worktree,
// session_spawn with worktree and session_merge after it, a deleted session's worktree, the copies .worktreeinclude
// asks for and the setup command (/worktree setup, settings.json). No model: the mock's.
// Run: npm run build && node test/worktrees.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { projectFolder, worktreeOf } = dist('platform/worktree-path.js');
const wt = dist('workspace/worktrees.js');
const { createApp } = dist('app/app.js');
const { setupWorktrees, worktreePrompt } = dist('app/worktrees.js');
const { setupSubagents } = dist('subagents/setup.js');
const { SettingsHooks } = dist('config/hooks-source.js');
const { SettingsLayer } = dist('config/settings.js');
const { worktreeSetupOf } = dist('config/worktree-setup.js');
const { withRecentDir, withWorkDir } = dist('config/config.js');
const { searchFiles } = dist('workspace/files.js');
const { glob, grep, setRipgrep } = dist('tools/fs.js');
const { startMock } = require('./support/mock-model.js');
const { check, done, waitFor, eventually } = require('./support/check.js');
const { testConfig } = require('./support/config.js');

const crypto = require('node:crypto');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-worktrees-'));
process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'home-config');
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n name = Test\n email = test@example.com\n[init]\n defaultBranch = main\n[commit]\n gpgsign = false\n');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const write = (f, text) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, text));
function repo(name, files = { 'a.txt': 'one\n' }) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q');
  for (const [f, text] of Object.entries(files)) write(path.join(dir, f), text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'first');
  return dir;
}
const refusal = (p) => p.then(() => null, (e) => (e instanceof wt.WorktreeError ? e.message : `not a WorktreeError: ${e.stack}`));

(async () => {
  // ---------- 1. Paths ----------
  const w1 = worktreeOf('/u/me/app/.claude/worktrees/fix-it/packages/web/');
  check('worktreeOf: home, name, root and the folder in the project', JSON.stringify(w1) === JSON.stringify({ home: '/u/me/app', name: 'fix-it', root: '/u/me/app/.claude/worktrees/fix-it', project: '/u/me/app/packages/web' }), w1);
  check('worktreeOf: null elsewhere', [undefined, '', '/u/me/app', '/u/me/app/.claude', '/u/me/app/.claude/worktrees', '/u/me/app/.claude/worktrees/'].every((d) => worktreeOf(d) === null));
  check('projectFolder: the project for a worktree, any other folder as it is', projectFolder('/u/me/app/.claude/worktrees/x') === '/u/me/app' && projectFolder('/u/me/app') === '/u/me/app' && projectFolder('/a/.claude/worktrees/x/.claude/worktrees/y/z') === '/a/z');
  check('worktreeSlug', wt.worktreeSlug('Fix the login redirect!') === 'fix-the-login-redirect' && wt.worktreeSlug('Überprüfe: die Größe') === 'uberprufe-die-gro-e' && wt.worktreeSlug('修复登录') === 'session' && wt.worktreeSlug('a '.repeat(60)).length <= 40 && wt.worktreeSlug('x'.repeat(80)).length === 40 && wt.worktreeSlug('../../etc/passwd') === 'etc-passwd', [wt.worktreeSlug('Überprüfe: die Größe'), wt.worktreeSlug('../../etc/passwd')]);

  // ---------- 2. Making one ----------
  const app1 = repo('app', { 'a.txt': 'one\n', 'packages/web/b.txt': 'two\n', '.gitignore': 'node_modules/\n.env\n' });
  // A hook of the project (husky style) must not run: this is outside the sandbox
  write(path.join(app1, '.hooks/post-checkout'), '#!/bin/sh\ntouch "$HOME_MARK"\n');
  fs.chmodSync(path.join(app1, '.hooks/post-checkout'), 0o755);
  process.env.HOME_MARK = path.join(tmp, 'hook-ran');
  git(app1, 'config', 'core.hooksPath', '.hooks');
  write(path.join(app1, 'a.txt'), 'changed, not committed\n');
  const one = await wt.createWorktree(app1, 'Fix the login redirect!');
  check('it is at .claude/worktrees/<name>, on silo/<name>', one.root === path.join(app1, '.claude/worktrees/fix-the-login-redirect') && one.branch === 'silo/fix-the-login-redirect' && one.dir === one.root && git(one.root, 'branch', '--show-current') === one.branch, one);
  check('it starts from the last commit; what was not committed stays, and is counted', fs.readFileSync(path.join(one.root, 'a.txt'), 'utf8') === 'one\n' && fs.readFileSync(path.join(app1, 'a.txt'), 'utf8') === 'changed, not committed\n' && one.uncommitted === 2, one.uncommitted);
  check("the project's checkout hook did not run", !fs.existsSync(process.env.HOME_MARK));
  const exclude = () => fs.readFileSync(path.join(app1, '.git/info/exclude'), 'utf8');
  check("the worktrees stay out of the project's git status, by its private exclude file", !git(app1, 'status', '--porcelain').includes('.claude') && exclude().split('\n').filter((l) => l === '/.claude/worktrees/').length === 1, exclude());
  const [two, three] = await Promise.all([wt.createWorktree(app1, 'Fix the login redirect'), wt.createWorktree(app1, 'Fix the login redirect')]);
  check('the same title twice at once: names of their own', two.name === 'fix-the-login-redirect-2' && three.name === 'fix-the-login-redirect-3' && exclude().split('\n').filter((l) => l === '/.claude/worktrees/').length === 1, [two.name, three.name]);
  const sub = await wt.createWorktree(path.join(app1, 'packages/web'), 'Web part');
  check('from a folder in the repository: the same folder in the worktree', sub.dir === path.join(app1, '.claude/worktrees/web-part/packages/web') && fs.existsSync(path.join(sub.dir, 'b.txt')) && projectFolder(sub.dir) === path.join(app1, 'packages/web'), sub);
  write(path.join(one.root, 'c.txt'), 'three\n');
  git(one.root, 'add', '-A');
  git(one.root, 'commit', '-qm', 'second');
  const nested = await wt.createWorktree(one.dir, 'From a worktree');
  check('from a worktree: beside it in the project, from its last commit', nested.root === path.join(app1, '.claude/worktrees/from-a-worktree') && fs.existsSync(path.join(nested.root, 'c.txt')), nested);

  // ---------- 3. Where none can be made ----------
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  check('no repository', /not in a git repository/.test(await refusal(wt.createWorktree(plain, 'x'))) && /not in a git repository/.test(await wt.whyNoWorktree(plain)));
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty);
  git(empty, 'init', '-q');
  check('no commit yet', /no commit yet/.test(await wt.whyNoWorktree(empty)), await wt.whyNoWorktree(empty));
  fs.mkdirSync(path.join(app1, 'fresh'));
  check('a folder that is not committed', /fresh is not in the last commit/.test(await wt.whyNoWorktree(path.join(app1, 'fresh'))), await wt.whyNoWorktree(path.join(app1, 'fresh')));
  fs.symlinkSync(path.join(app1, 'packages/web'), path.join(tmp, 'web-link'));
  check('a link into a repository (its rules would not be found)', /is a link into a repository/.test(await wt.whyNoWorktree(path.join(tmp, 'web-link'))), await wt.whyNoWorktree(path.join(tmp, 'web-link')));
  fs.symlinkSync(app1, path.join(tmp, 'app-link'));
  const linked = await wt.createWorktree(path.join(tmp, 'app-link'), 'Through a link');
  check('a link to the repository itself keeps the path the session knows', projectFolder(linked.dir) === path.join(tmp, 'app-link') && fs.existsSync(path.join(linked.dir, 'a.txt')), linked.dir);
  check('a folder that can be', (await wt.whyNoWorktree(app1)) === null);
  const named = repo('named');
  git(named, 'branch', 'silo');
  check('a branch called silo leaves no room for silo/x: silo-x', (await wt.createWorktree(named, 'x')).branch === 'silo-x');

  // ---------- 4. Listing and removing ----------
  const listed = await wt.listWorktrees(app1);
  const info = (n) => listed.find((w) => w.name === n);
  check('listWorktrees: each with its branch', listed.length === 6 && info('web-part').branch === 'silo/web-part', listed.map((w) => w.name));
  check('…and how far it is ahead of the project', info('fix-the-login-redirect').ahead === 1 && info('web-part').ahead === 0 && info('web-part').uncommitted === 0, info('fix-the-login-redirect'));
  check('…the same list from inside one', (await wt.listWorktrees(sub.dir)).length === 6);
  write(path.join(sub.dir, 'new.txt'), 'x');
  const dirty = await refusal(wt.removeWorktree(info('web-part')));
  check('not removed with a file that is not committed', /web-part has 1 file with changes that are not committed/.test(dirty) && fs.existsSync(path.join(sub.dir, 'new.txt')), dirty);
  fs.rmSync(path.join(sub.dir, 'new.txt'));
  const gone = await wt.removeWorktree(info('web-part'));
  check('removed when there is nothing to lose, with its branch', gone.branchDeleted && !fs.existsSync(sub.root) && !git(app1, 'branch', '--list', 'silo/web-part'), gone);
  write(path.join(one.root, '.env'), 'A=1');
  const kept = await wt.removeWorktree(info('fix-the-login-redirect'));
  check('a branch with commits of its own stays when the folder goes, and the ignored files are named', !kept.branchDeleted && kept.ahead === 1 && !fs.existsSync(one.root) && /silo\/fix-the-login-redirect/.test(git(app1, 'branch', '--list', 'silo/*')) && kept.ignored.join() === '.env', kept);
  write(path.join(two.root, 'node_modules/x.js'), '');
  check('removeUntouched: not with a file git ignores', (await wt.removeUntouched(two.root)) === false && fs.existsSync(two.root));
  check('…nor with a commit of its own', (await wt.removeUntouched(nested.root)) === false && fs.existsSync(nested.root));
  check('…but when nothing was done in it', (await wt.removeUntouched(three.root)) === true && !fs.existsSync(three.root));

  // ---------- 5. Searches in the project leave the copies out ----------
  const ctx = (cwd) => ({ cwd, approve: async () => ({ ok: true }) });
  for (const rg of [null, undefined]) {
    setRipgrep(rg);
    const found = (await grep.run({ pattern: 'one|changed, not' }, ctx(app1))).content;
    check(`grep (${rg === null ? 'grep' : 'rg when there is one'}): not in the worktrees`, /^a\.txt:1:/m.test(found) && !found.includes('worktrees'), found);
    const inside = (await grep.run({ pattern: 'one' }, ctx(two.root))).content;
    check('…and in a worktree itself it searches', /^a\.txt:1:one/m.test(inside), inside);
  }
  const globbed = (await glob.run({ pattern: '**/a.txt' }, ctx(app1))).content;
  check('glob: not in the worktrees; in one it looks', globbed.split('\n')[0] === 'a.txt' && !globbed.includes('worktrees') && (await glob.run({ pattern: '**/a.txt' }, ctx(two.root))).content.startsWith('a.txt'), globbed);
  check('the @ index: not in the worktrees', !(await searchFiles(app1, 'a.txt', 50)).some((h) => h.path.includes('worktrees/')) && (await searchFiles(two.root, 'a.txt', 50)).some((h) => h.path === 'a.txt'));

  // ---------- 6. What a session in a worktree keeps of its project ----------
  const settings = JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard' }] }] } });
  write(path.join(app1, '.silo-harness/settings.json'), settings);
  const hash = crypto.createHash('sha256').update(settings).digest('hex');
  const hooksOf = (trusted) => new SettingsHooks({ config: () => ({ settingsTrusted: trusted }), userFile: () => path.join(tmp, 'none.json') }).forCwd(two.dir).sets;
  check("the project's trusted hooks run there, though its settings file is not committed", hooksOf({ [app1]: hash }).length === 1 && hooksOf({}).length === 0, hooksOf({ [app1]: hash }));
  check('the recent folders name the project, once', JSON.stringify(withRecentDir([two.root, app1], two.dir, plain)) === JSON.stringify([app1, plain]), withRecentDir([two.root, app1], two.dir, plain));
  process.env.SILO_HARNESS_WORK_DIR = path.join(tmp, 'silo');
  check('the app opens in the project, not in the worktree it closed in', withWorkDir({ workingDirectory: two.dir }).workingDirectory === app1 && withWorkDir({ workingDirectory: app1 }).workingDirectory === app1);

  // ---------- 7. In the app ----------
  const mock = await startMock();
  const { state } = mock;
  state.summary = '## Result\nDONE';
  let cfg = testConfig({
    provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' },
    workingDirectory: app1, permissionMode: 'bypass', maxTurns: 8, autoTitles: false, autoCompact: false,
    allowRules: { [app1]: { deny: ['Bash(git push:*)'] } },
  });
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => cfg, saveConfig: (c) => (cfg = c) });
  setupSubagents(app);
  setupWorktrees(app);
  const rt = app.runtime;
  const rpc = (m, ...a) => app.invokeRpc(m, a);
  const cmd = (args) => rpc('commands.run', 'worktree', args);
  const idle = () => waitFor(() => rt.running().length === 0, 15000, 'every session to finish');
  const tool = (n) => app.tools.list().find((t) => t.name === n);
  const firstUser = (p) => (p.messages || []).find((m) => m.role === 'user' && !String(m.content).startsWith('[Session context]'));

  const main = rt.foregroundId();
  check('worktrees.unavailable: null in the repository', (await rpc('worktrees.unavailable')) === null);
  const started = await rpc('worktrees.start', main, 'Add a dark theme to the settings page please');
  const themed = app.store.get(main);
  check('worktrees.start: the session on screen works in the new worktree', started.ok && started.branch === 'silo/add-a-dark-theme-to-the-settings-page' && themed.cwd === app.config().workingDirectory && worktreeOf(themed.cwd)?.name === started.name, [started, themed.cwd]);
  check('…once', (await rpc('worktrees.start', main, 'again')).ok === false && /already/.test(await rpc('worktrees.unavailable')));
  check('…and the recent folders have the project', app.config().recentDirs[0] === app1 && !app.config().recentDirs.some((d) => worktreeOf(d)), app.config().recentDirs);
  const prompt = worktreePrompt(themed.cwd);
  check('the prompt names the worktree, its branch and the project, and only there', prompt.includes(themed.cwd) && prompt.includes(started.branch) && prompt.includes(app1) && worktreePrompt(app1) === '', prompt);
  state.replies.push({ toolCalls: [{ id: 'p1', name: 'bash', args: { command: 'git push origin main' } }] }, { content: 'ok' });
  rt.send(main, 'push it');
  await idle();
  const pushed = themed.messages.find((m) => m.role === 'tool')?.content ?? '';
  check("the project's deny rule holds in the worktree", /deny rule Bash\(git push:\*\)/.test(pushed), pushed);
  check('…and the model was told where it works', state.requests.some((r) => (r.payload.messages ?? []).some((m) => String(m.content).startsWith('[Session context]') && m.content.includes('## Git worktree'))));

  // A sub-session with a worktree of its own, from the project's folder
  const parent = rt.create({ cwd: app1, foreground: true }).id;
  check('a new session: the app is back in the project', app.config().workingDirectory === app1);
  const beside = repo('beside', { 's.txt': 'one\n' });
  rt.setFolders(parent, [beside]);
  const asked = [];
  const tctx = { sessionId: parent, cwd: app1, app, approve: async (...a) => (asked.push(a), { ok: true }) };
  state.replies.push({ when: (p) => String(firstUser(p)?.content).includes('BRIEF-A'), content: 'Did A.' });
  const spawned = (await tool('session_spawn').run({ title: 'Part A', prompt: 'BRIEF-A', worktree: true }, tctx)).content;
  await idle();
  const child = app.store.all().find((s) => s.title === 'Part A');
  check('session_spawn with worktree: it works there, the card and the result say so', worktreeOf(child.cwd)?.name === 'part-a' && /^In a git worktree of its own$/m.test(asked[0][1]) && spawned.includes('silo/part-a') && /changed files? in this folder/.test(spawned), spawned);
  check('… and only there: the other folders stay with the session above', rt.get(parent).folders?.[0] === beside && !child.folders?.length, child.folders);
  write(path.join(child.cwd, 'part-a.txt'), 'A');
  git(child.cwd, 'add', '-A');
  git(child.cwd, 'commit', '-qm', 'part a');
  write(path.join(child.cwd, 'more.txt'), 'B');
  const merged = (await tool('session_merge').run({ id: child.id }, tctx)).content;
  check('session_merge names the branch, what is on it and what is not committed', /1 commit to merge, 1 file not committed/.test(merged) && /git merge silo\/part-a/.test(merged) && /Commit those there first/.test(merged), merged);
  state.replies.push({ when: (p) => String(firstUser(p)?.content).includes('BRIEF-B'), content: 'Did B.' });
  await tool('session_spawn').run({ title: 'Part B', prompt: 'BRIEF-B' }, tctx);
  await idle();
  const b = app.store.all().find((s) => s.title === 'Part B');
  const plainMerge = (await tool('session_merge').run({ id: b.id }, tctx)).content;
  check('without worktree: the same folder, and no word of a branch', b.cwd === app1 && !/worktree/.test(plainMerge), plainMerge);
  const nowhere = rt.create({ cwd: plain }).id;
  const before = asked.length;
  const no = (await tool('session_spawn').run({ title: 'C', prompt: 'C', worktree: true }, { ...tctx, sessionId: nowhere, cwd: plain })).content;
  check('no repository: refused before the user is asked', /^Error: This folder is not in a git repository\. Start it without worktree/.test(no) && asked.length === before, no);

  // /worktree
  const list = await cmd('');
  check('/worktree lists them with their sessions', /\*\*part-a\*\*: `silo\/part-a`, 1 commit to merge, 1 file not committed · "Part A"/.test(list.card), list);
  state.replies.push({ when: (p) => String(firstUser(p)?.content).includes('Tidy the readme'), content: 'Tidied.' });
  rt.setMode(parent, 'plan');
  const fresh = await cmd('new Tidy the readme');
  await idle();
  const tidy = app.store.all().find((s) => worktreeOf(s.cwd)?.name === 'tidy-the-readme');
  check('/worktree new starts a session in one, beside this one', /on silo\/tidy-the-readme\./.test(fresh.notice) && !!tidy && tidy.messages.length > 1 && rt.foregroundId() === parent, fresh);
  check('… in the mode of this one', tidy.mode === 'plan' && app.configFor(tidy.id).permissionMode === 'plan', tidy.mode);
  rt.setMode(parent, 'bypass');
  check('/worktree remove refuses open changes', /not committed/.test((await cmd('remove part-a')).error));
  const removed = await cmd('remove tidy-the-readme');
  check('/worktree remove: gone with its branch, its session goes on in the project', /Removed the worktree tidy-the-readme and its branch silo\/tidy-the-readme\./.test(removed.notice) && tidy.cwd === app1, removed);
  check('/worktree remove of one that is not there', /No worktree "zzz"/.test((await cmd('remove zzz')).error) && /Usage/.test((await cmd('remove')).error) && /Usage/.test((await cmd('frob')).error));
  rt.setForeground(main);
  const own = await cmd('remove');
  check('/worktree remove with no name: this session\'s, and the app follows it to the project', /^Removed the worktree add-a-dark-theme/.test(own.notice) && themed.cwd === app1 && app.config().workingDirectory === app1, own);

  // The project opened through a link, as every folder below /var or /tmp is on a Mac
  const alias = path.join(tmp, 'alias');
  fs.symlinkSync(app1, alias);
  const viaLink = rt.create({ cwd: alias }).id;
  rt.setForeground(viaLink);
  const byLink = await rpc('worktrees.start', rt.foregroundId(), 'By another path');
  const lk = app.store.get(viaLink);
  lk.title = 'Linked';
  lk.messages.push({ role: 'user', content: 'hi' });
  check('through a link: the session keeps the path it was opened by', byLink.ok && lk.cwd === path.join(alias, '.claude/worktrees/by-another-path'), lk.cwd);
  const row = (r) => r.card.split('\n').find((l) => l.includes('**by-another-path**')) ?? '';
  const fromLink = row(await cmd(''));
  check('…/worktree lists it as this session\'s, by name', /\(this session\)/.test(fromLink) && /"Linked"/.test(fromLink), fromLink);
  const besideIt = rt.create({ cwd: path.join(app1, '.claude/worktrees/by-another-path') }).id;
  rt.forget(besideIt);
  app.store.delete(besideIt);
  await new Promise((r) => setTimeout(r, 400));
  check('…it stays when a session that named it by its real path is deleted', fs.existsSync(lk.cwd));
  rt.setForeground(parent);
  const fromReal = row(await cmd(''));
  check('…and from the project\'s real path it is listed with its session too', /"Linked"/.test(fromReal) && !/this session/.test(fromReal), fromReal);
  rt.setForeground(viaLink);
  const goneToo = await cmd('remove');
  check('…/worktree remove: the session and the app go on in the project, by the link', /^Removed the worktree by-another-path/.test(goneToo.notice) && lk.cwd === alias && app.config().workingDirectory === alias, [goneToo, lk.cwd, app.config().workingDirectory]);

  // Deleting a session
  rt.setForeground(rt.create({ cwd: app1 }).id);
  const idleStart = await rpc('worktrees.start', rt.foregroundId(), 'Nothing done here');
  const nothing = app.store.get(rt.foregroundId());
  const nothingDir = nothing.cwd;
  rt.setForeground(parent);
  rt.forget(nothing.id);
  app.store.delete(nothing.id);
  check('a deleted session takes its worktree with it when nothing was done there', idleStart.ok && !!(await eventually(() => !fs.existsSync(nothingDir))));
  rt.forget(child.id);
  app.store.delete(child.id);
  await new Promise((r) => setTimeout(r, 400));
  check('…and leaves one with work in it', fs.existsSync(path.join(child.cwd, 'more.txt')));

  // A session whose worktree is gone
  const lost = rt.create({ cwd: path.join(app1, '.claude/worktrees/long-gone') }).id;
  rt.setForeground(rt.create({ cwd: plain }).id);
  rt.setForeground(lost);
  check('a session whose worktree is gone opens in its project', app.store.get(lost).cwd === app1 && app.config().workingDirectory === app1, app.store.get(lost).cwd);

  // ---------- 8. Ready to run: copies of ignored files, and the setup command ----------
  const app8 = repo('ready', { 'a.txt': 'one\n', 'packages/web/b.txt': 'two\n', '.gitignore': 'node_modules/\n.env*\n!.env.example\ncerts/\n*.log\n' });
  write(path.join(app8, '.env'), 'KEY=1');
  write(path.join(app8, 'packages/web/.env.local'), 'KEY=2');
  write(path.join(app8, '.env.example'), 'KEY=');
  write(path.join(app8, 'certs/dev.pem'), 'pem');
  write(path.join(app8, 'big.log'), 'log');
  fs.symlinkSync('certs/dev.pem', path.join(app8, '.env.pem'));
  fs.symlinkSync('../elsewhere', path.join(app8, '.env.shared'));
  write(path.join(app8, 'node_modules/pkg/.env'), 'not asked for by its folder');
  const none = await wt.createWorktree(app8, 'nothing named');
  check('8: without .worktreeinclude nothing is copied', none.copied.length === 0 && !fs.existsSync(path.join(none.root, '.env')) && wt.worktreeNote(none.root) === null, none);
  write(path.join(app8, '.worktreeinclude'), '# what a copy needs\n.env*\n/certs/\n!node_modules/**\n');
  const ready = await wt.createWorktree(app8, 'ready');
  const has = (f) => fs.existsSync(path.join(ready.root, f));
  check('8: the ignored files it names are copied, at any depth, folders too', ready.copied.join() === '.env,.env.pem,.env.shared,certs/dev.pem,packages/web/.env.local' && fs.readFileSync(path.join(ready.root, 'packages/web/.env.local'), 'utf8') === 'KEY=2' && has('certs/dev.pem') && !has('big.log') && !has('node_modules'), ready.copied);
  check('8: a file git does not ignore is not: it would show as a change', !has('.env.example') && git(ready.root, 'status', '--porcelain') === '');
  check('8: a link within the project leads within the copy, one out of it where it led', fs.readlinkSync(path.join(ready.root, '.env.pem')) === 'certs/dev.pem' && fs.readlinkSync(path.join(ready.root, '.env.shared')) === path.join(tmp, 'elsewhere'));
  const second = await wt.createWorktree(ready.root, 'from inside');
  check('8: one made from a worktree gets the project\'s', second.copied.length === 5 && !second.copied.some((f) => f.includes('worktrees')), second.copied);
  check('8: the prompt says what was copied', /but for copies of \.env, \.env\.pem, \.env\.shared, certs\/dev\.pem, packages\/web\/\.env\.local\. Install or build/.test(worktreePrompt(ready.root)), worktreePrompt(ready.root));
  check('8: copies are not work: the worktree still goes', (await wt.removeUntouched(second.root)) === true && !fs.existsSync(second.root));
  write(path.join(ready.root, '.env'), 'KEY=changed');
  check('8: a changed copy is work: it stays', (await wt.removeUntouched(ready.root)) === false && has('.env'));

  app.updateConfig({ workingDirectory: app8 });
  rt.setForeground(rt.create({ cwd: app8 }).id);
  const shown = (await cmd('setup')).card;
  check('8: /worktree setup says what a new one gets', /\*\*Runs first:\*\* nothing/.test(shown) && /\*\*Gets copies of:\*\* `\.env\*`, `\/certs\/`, `!node_modules\/\*\*` \(`\.worktreeinclude`\)/.test(shown), shown);
  const COMMAND = 'mkdir -p node_modules/dep && cp "$SILO_PROJECT_DIR/big.log" node_modules/dep/ && pwd > where.log && echo installed';
  const set = await cmd(`setup ${COMMAND}`);
  check('8: /worktree setup <command> is kept for the project', set.notice.includes(COMMAND) && cfg.worktreeSetup[app8] === COMMAND && (await cmd('setup')).card.includes(COMMAND), cfg.worktreeSetup);
  const events = [];
  const off = app.events.on((id, ev) => events.push(ev));
  const sid = rt.foregroundId();
  const made8 = await rpc('worktrees.start', sid, 'Set me up');
  check('8: the window is told what it has and what runs', made8.ok && made8.extras.startsWith(' It has copies of .env, .env.pem') && made8.extras.includes('” runs there first.'), made8);
  check('8: nothing ran before the first message', !fs.existsSync(path.join(app.store.get(sid).cwd, 'where.log')));
  state.replies.push({ content: 'ok' });
  const seen = state.requests.length;
  rt.send(sid, 'go');
  await idle();
  const s8 = app.store.get(sid);
  const say = (n = seen) => JSON.stringify(state.requests.slice(n).map((r) => r.payload.messages));
  check('8: the command ran in the worktree before the model was asked', fs.readFileSync(path.join(s8.cwd, 'where.log'), 'utf8').trim() === fs.realpathSync(s8.cwd) && fs.existsSync(path.join(s8.cwd, 'node_modules/dep/big.log')) && /ran before your first message: .*exit code 0/.test(say()), say().slice(0, 1500));
  check('8: the session is named after the message, not after the note before it', s8.title === 'go', s8.title);
  check('8: the status line said so', events.some((e) => e.type === 'hook_status' && e.text.startsWith('Setting up the worktree: mkdir')) && !events.some((e) => e.type === 'error'), events.filter((e) => e.type === 'error'));
  check('8: and the prompt, from then on', /setup command ran here when it was made: “mkdir/.test(worktreePrompt(s8.cwd)), worktreePrompt(s8.cwd));
  fs.rmSync(path.join(s8.cwd, 'where.log'));
  fs.writeFileSync(path.join(s8.cwd, 'where.log'), 'x');
  state.replies.push({ content: 'ok' });
  rt.send(sid, 'again');
  await idle();
  check('8: once only', fs.readFileSync(path.join(s8.cwd, 'where.log'), 'utf8') === 'x');

  // It fails: the model gets what it printed, the user a line
  await cmd('setup echo half done; echo no such package >&2; exit 3');
  events.length = 0;
  const failing = await cmd('new Fails to set up');
  await idle();
  const f8 = app.store.all().find((s) => worktreeOf(s.cwd)?.name === 'fails-to-set-up');
  const told = f8.messages.find((m) => String(m.content).startsWith('[Hook '))?.content ?? '';
  check('8: a command that fails: the model is told, with what it printed', /did not succeed: .*exit code 3\..*\nIt printed:\nhalf done\nno such package/s.test(told) && f8.messages.length > 2, told);
  check('8: and the user, in one line', events.some((e) => e.type === 'error' && e.kind === 'notice' && /setup command did not succeed: .*exit code 3\. The agent was told\./.test(e.message)) && /runs there first/.test(failing.notice), failing);

  // Stop while it runs
  await cmd('setup sleep 30');
  rt.setForeground(rt.create({ cwd: app8 }).id);
  const stopId = rt.foregroundId();
  await rpc('worktrees.start', stopId, 'Stopped');
  const t0 = Date.now();
  rt.send(stopId, 'go');
  await waitFor(() => events.some((e) => e.type === 'hook_status' && /sleep 30/.test(e.text)), 5000, 'the setup to start');
  rt.stop(stopId);
  await idle();
  check('8: Stop ends it, and the model learns so with the next message', Date.now() - t0 < 6000 && /stopped by the user/.test(JSON.stringify(app.store.get(stopId).messages)), app.store.get(stopId).messages);

  // Whose command it is
  await cmd('setup off');
  check('8: /worktree setup off', !(app8 in cfg.worktreeSetup) && worktreeSetupOf(cfg, app8) === null, cfg.worktreeSetup);
  const theirs = JSON.stringify({ worktrees: { setup: 'npm ci "${HOME}"' } });
  write(path.join(app8, '.silo-harness/settings.json'), theirs);
  const trusted = { ...cfg, settingsTrusted: { [app8]: crypto.createHash('sha256').update(theirs).digest('hex') } };
  check("8: a project's settings.json names one only once it is trusted, as it stands", worktreeSetupOf(cfg, app8) === null && worktreeSetupOf(trusted, path.join(app8, '.claude/worktrees/x')).command === 'npm ci "${HOME}"' && worktreeSetupOf(trusted, app8).from === 'project', worktreeSetupOf(trusted, app8));
  check('8: yours wins, off included', worktreeSetupOf({ ...trusted, worktreeSetup: { [app8]: 'make deps' } }, app8).command === 'make deps' && worktreeSetupOf({ ...trusted, worktreeSetup: { [app8]: '' } }, app8) === null);
  const layer = new SettingsLayer({ userFile: path.join(tmp, 'none.json') });
  layer.load({ ...cfg, workingDirectory: app8 });
  const file8 = layer.info().files.find((f) => f.scope === 'project');
  check('8: the card that asks for the trust shows the command', file8.keys.join() === 'worktrees.setup' && file8.hookCommands.join() === 'npm ci "${HOME}"' && !file8.invalid.length, file8);
  off();

  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
