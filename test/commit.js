// Committing from the Diff pane and opening a pull request, without the window: real repositories in a temporary folder,
// a remote that is a folder, a fake gh and the mock model. Run: npm run build && node test/commit.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { startMock } = require('./support/mock-model.js');
const { check, done } = require('./support/check.js');
const { testConfig } = require('./support/config.js');
const { commitInfo, commitFiles, diffText, looksSecret, pushBranch } = dist('workspace/commit.js');
const { listChanges } = dist('workspace/changes.js');
const { noteChange } = dist('sessions');
const { cleanCommitMessage } = dist('agent/commit-message.js');

// Nothing of the machine's own git settings
process.env.GIT_CONFIG_GLOBAL = path.join(os.tmpdir(), `silo-commit-gitconfig-${process.pid}`);
process.env.GIT_CONFIG_NOSYSTEM = '1';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-commit-')));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const fails = (p) => p.then(() => null, (e) => e);
let n = 0;
/** A repository with one commit, and a remote it was cloned from */
const repo = (files = { 'a.txt': 'one\n', 'b.txt': 'one\n', 'gone.txt': 'x\n' }) => {
  const seed = path.join(tmp, `seed-${++n}`);
  const bare = path.join(tmp, `github.com/acme/tool-${n}.git`);
  const dir = path.join(tmp, `work-${n}`);
  fs.mkdirSync(seed);
  git(seed, 'init', '-q');
  for (const [f, t] of Object.entries(files)) put(seed, f, t);
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'Add the first files');
  git(tmp, 'clone', '-q', '--bare', seed, bare);
  git(tmp, 'clone', '-q', bare, dir);
  return dir;
};

(async () => {
  // ---- What there is to commit ----
  check('names that hold secrets, and those that do not', ['.env', 'app/.env.local', 'certs/server.pem', 'id_ed25519', 'config/credentials.json', 'secrets.yml', '.npmrc'].every(looksSecret) && ['.env.example', 'src/secrets.ts', 'environment.ts', 'id_rsa.pub', 'keys.md', 'src/credentials/form.tsx'].every((f) => !looksSecret(f)));
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  check('no repository: nothing', (await commitInfo(plain)) === null);
  const r = repo();
  git(r, 'remote', 'set-url', 'origin', 'git@github.com:acme/tool-1.git');
  put(r, 'a.txt', 'one\ntwo\n');
  put(r, 'b.txt', 'changed\n');
  fs.rmSync(path.join(r, 'gone.txt'));
  put(r, 'neu/ünï côde.txt', 'x\ny\n');
  put(r, '.env', 'KEY=1\n');
  put(r, ':(glob)*.txt', 'odd\n');
  let info = await commitInfo(path.join(r, 'neu'));
  const of = (f) => info.files.find((x) => x.path === f);
  check('every changed file of the repository, from a folder inside it', JSON.stringify(info.files.map((f) => f.path)) === JSON.stringify([':(glob)*.txt', '.env', 'a.txt', 'b.txt', 'gone.txt', 'neu/ünï côde.txt'].sort((a, b) => a.localeCompare(b))), info.files.map((f) => f.path));
  check('… with its lines, and .env marked', of('a.txt').additions === 1 && of('b.txt').deletions === 1 && of('neu/ünï côde.txt').additions === 2 && of('gone.txt').status === 'deleted' && of('.env').secret === true && !of('a.txt').secret, info.files);
  check('the branch, the main one, and where a pull request goes', info.branch === 'main' && info.main === 'main' && info.ahead === 0 && info.github === 'acme/tool-1' && info.unfinished === null && info.hooks.length === 0, info);
  const text = await diffText(r, info.files.map((f) => f.path), 24_000);
  check('the changes for the model: the lines, a new file whole, nothing of .env', text.includes('+two') && text.includes('added neu/ünï côde.txt (+2 −0)\nx\ny') && text.includes('added .env') && !text.includes('KEY=1'), text);
  put(r, 'big.txt', 'z'.repeat(100_000));
  check('… cut to size, every file named', ((t) => t.length < 7000 && t.includes('big.txt') && t.includes('+two'))(await diffText(r, [...info.files.map((f) => f.path), 'big.txt'], 6000)));
  fs.rmSync(path.join(r, 'big.txt'));

  // ---- The commit ----
  // Something else is staged, and part of a file that is ticked
  git(r, 'add', 'b.txt');
  put(r, 'b.txt', 'changed again\n');
  put(r, 'staged.txt', 's\n');
  git(r, 'add', 'staged.txt');
  let c = await commitFiles(r, { files: ['a.txt', 'gone.txt', 'neu/ünï côde.txt', ':(glob)*.txt'], message: '  Say two\n\n# not a comment\nBecause one was not enough.\n', branch: 'main' });
  check('commits the ticked files alone', git(r, 'show', '--no-renames', '--name-only', '-z', '--format=', 'HEAD').split('\0').filter(Boolean).sort().join('|') === [':(glob)*.txt', 'a.txt', 'gone.txt', 'neu/ünï côde.txt'].sort().join('|') && c.files === 4 && c.branch === 'main' && c.hash === git(r, 'rev-parse', '--short', 'HEAD'), [c, git(r, 'show', '--no-renames', '--name-only', '-z', '--format=', 'HEAD')]);
  check('… with the message as it was written', git(r, 'log', '-1', '--format=%B') === 'Say two\n\n# not a comment\nBecause one was not enough.');
  check('… and what else was staged still is', git(r, 'status', '--porcelain') === 'MM b.txt\nA  staged.txt\n?? .env', git(r, 'status', '--porcelain'));
  c = await commitFiles(r, { files: ['b.txt'], message: 'Change b', branch: 'main' });
  check('a file staged in part is committed as it is on disk, as the pane shows it', git(r, 'show', 'HEAD:b.txt') === 'changed again');

  // A new branch
  put(r, 'a.txt', 'three\n');
  check('a name git does not take, or one that is there', /cannot be a branch's name/.test((await fails(commitFiles(r, { files: ['a.txt'], message: 'x', branch: 'no spaces..' }))).message) && /There is a branch other already/.test((git(r, 'branch', 'other'), await fails(commitFiles(r, { files: ['a.txt'], message: 'x', branch: 'other' }))).message) && git(r, 'branch', '--show-current') === 'main');
  c = await commitFiles(r, { files: ['a.txt'], message: 'Say three', branch: 'fix/three' });
  check('another branch name: made there, and main stays', c.branch === 'fix/three' && git(r, 'log', '-1', '--format=%s', 'main') === 'Change b' && git(r, 'log', '-1', '--format=%s', 'fix/three') === 'Say three');
  check('no message, no file', /Write a message/.test((await fails(commitFiles(r, { files: ['.env'], message: ' ', branch: '' }))).message) && /None of these files/.test((await fails(commitFiles(r, { files: ['a.txt', '../x'], message: 'x', branch: '' }))).message));

  // The project's hook says no: everything as it was
  const h = repo({ 'a.txt': 'one\n', '.husky/pre-commit': '#!/bin/sh\necho "lint: a.txt has a tab"\necho "2 problems" >&2\nexit 1\n' });
  fs.chmodSync(path.join(h, '.husky/pre-commit'), 0o755);
  git(h, 'commit', '-qam', 'Make it run');
  git(h, 'config', 'core.hooksPath', '.husky/_');
  fs.mkdirSync(path.join(h, '.husky/_'));
  fs.writeFileSync(path.join(h, '.husky/_/pre-commit'), '#!/bin/sh\nexec "$(dirname "$0")/../pre-commit"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(h, '.husky/_/.gitignore'), '*\n');
  put(h, 'a.txt', 'two\n');
  put(h, 'new.txt', 'n\n');
  const before = [git(h, 'status', '--porcelain'), git(h, 'rev-parse', 'HEAD'), git(h, 'branch')].join('\n');
  const err = await fails(commitFiles(h, { files: ['a.txt', 'new.txt'], message: 'x', branch: 'try-it' }));
  check("a hook that says no: its words, and the repository as it was", err?.output.includes('lint: a.txt has a tab') && err.output.includes('2 problems') && [git(h, 'status', '--porcelain'), git(h, 'rev-parse', 'HEAD'), git(h, 'branch')].join('\n') === before, [err?.message, err?.output, git(h, 'status', '--porcelain'), git(h, 'branch')]);
  put(h, '.husky/pre-commit', '#!/bin/sh\nexit 0\n');
  check('a changed hook of the project is named', (await commitInfo(h)).hooks.join() === '.husky/pre-commit', (await commitInfo(h)).hooks);
  check('… and a hook that says yes lets it through', (await commitFiles(h, { files: ['a.txt', 'new.txt'], message: 'x', branch: 'main' })).files === 2);

  // States git can be in
  const e = path.join(tmp, 'empty');
  fs.mkdirSync(e);
  git(e, 'init', '-q');
  put(e, 'first.txt', '1\n');
  info = await commitInfo(e);
  check('no commit yet: the files, no remote', info.branch === 'main' && info.files.length === 1 && info.github === null && info.main === null, info);
  c = await commitFiles(e, { files: ['first.txt'], message: 'First', branch: 'main' });
  check('… and the first commit', git(e, 'log', '--format=%s') === 'First' && git(e, 'status', '--porcelain') === '');
  git(r, 'checkout', '-q', '--detach');
  put(r, 'a.txt', 'four\n');
  c = await commitFiles(r, { files: ['a.txt'], message: 'Four', branch: '' });
  check('on no branch: committed there', c.branch === null && git(r, 'log', '-1', '--format=%s') === 'Four');
  const m = repo();
  git(m, 'checkout', '-qb', 'side');
  put(m, 'a.txt', 'side\n');
  git(m, 'commit', '-qam', 'side');
  git(m, 'checkout', '-q', 'main');
  put(m, 'a.txt', 'main\n');
  git(m, 'commit', '-qam', 'main');
  await fails(Promise.resolve().then(() => git(m, 'merge', 'side')));
  check('in the middle of a merge: says so, and does nothing', (await commitInfo(m)).unfinished === 'a merge' && /in the middle of a merge/.test((await fails(commitFiles(m, { files: ['a.txt'], message: 'x', branch: '' }))).message));

  // The list of changes: what the session changed and git has now
  const s = { id: 's' };
  const l = repo({ 'a.txt': 'one\n', '.gitignore': 'ignored.txt\n' });
  for (const f of ['a.txt', 'ignored.txt', 'open.txt']) {
    await noteChange(s, null, path.join(l, f), Buffer.from('mine\n'));
    put(l, f, 'mine\n');
  }
  await commitFiles(l, { files: ['a.txt'], message: 'Mine', branch: 'main' });
  const list = await listChanges(s, l);
  check('a committed file stays on the list as committed; an ignored or open one is not', JSON.stringify(list.map((x) => [x.relPath, x.committed ?? false])) === JSON.stringify([['a.txt', true], ['ignored.txt', false], ['open.txt', false]]), list);

  // ---- The push ----
  check('never the main branch', /needs a branch of its own/.test((await fails(pushBranch(l))).message));
  git(l, 'checkout', '-qb', 'feature');
  put(l, 'open.txt', 'more\n');
  await commitFiles(l, { files: ['open.txt'], message: 'Open it\n\nIt was closed.', branch: 'feature' });
  git(l, 'fetch', '-q');
  let p = await pushBranch(l);
  const bare = git(l, 'remote', 'get-url', 'origin');
  check('pushes the branch, with every commit named when there are several', git(bare, 'rev-parse', 'feature') === git(l, 'rev-parse', 'HEAD') && p.main === 'main' && p.title === 'Open it' && p.body === '- Mine\n- Open it', p);
  const two = repo();
  put(two, 'a.txt', '2\n');
  await commitFiles(two, { files: ['a.txt'], message: 'Say 2\n\nIt was 1.', branch: 'two' });
  p = await pushBranch(two);
  check('one commit: its own words', p.title === 'Say 2' && p.body === 'It was 1.' && git(two, 'rev-parse', '--abbrev-ref', 'two@{upstream}') === 'origin/two', p);
  check('nothing ahead: nothing to push', /has no commits that main does not have/.test((git(two, 'checkout', '-q', 'main'), git(two, 'checkout', '-qb', 'same'), await fails(pushBranch(two))).message));

  // ---- The message ----
  const clean = [
    ['Fix the limit', 'Fix the limit'],
    ['```\nFix the limit\n\nIt was 50.\n```', 'Fix the limit\n\nIt was 50.'],
    ['Here is the message:\n\n```text\nFix it\n```', 'Fix it'],
    ['<think>hm</think>\n"Fix the limit"', 'Fix the limit'],
    ['Commit message: **Fix it**', 'Fix it'],
    ['Fix it\nSecond line', 'Fix it\n\nSecond line'],
    ['Fix it\n\nBody.\n\nCo-authored-by: X <x@y>', 'Fix it\n\nBody.'],
    ['Revert "Add x"', 'Revert "Add x"'],
    ['', ''],
  ];
  check("a model's reply as a message", clean.every(([a, b]) => cleanCommitMessage(a) === b), clean.filter(([a, b]) => cleanCommitMessage(a) !== b).map(([a]) => cleanCommitMessage(a)));

  // ---- In the app ----
  process.env.SILO_HARNESS_CONFIG_DIR = path.join(tmp, 'config');
  const { createApp } = dist('app/app.js');
  const { setupCommit } = dist('app/commit.js');
  const mock = await startMock();
  const w = repo();
  put(w, 'a.txt', 'new words\n');
  put(w, '.env', 'KEY=1\n');
  const app = createApp({ userData: path.join(tmp, 'data'), appRoot: projectDir, loadConfig: () => testConfig({ provider: 'portkey', portkey: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'test', model: 'mock' }, workingDirectory: w, permissionMode: 'bypass' }), saveConfig: () => {} });
  const calls = [];
  let gh = async () => '';
  setupCommit(app, { gh: (args, o) => (calls.push([args, o]), gh(args)) });
  const id = app.runtime.create({ cwd: w, foreground: true }).id;
  app.store.rename(id, 'New words');
  const events = [];
  app.events.on((sid, ev) => events.push([sid, ev]));
  const rpc = (m2, ...a) => app.invokeRpc(m2, a);
  info = await rpc('commit.info', id);
  check('commit.info: with whether the model suggests', info.files.length === 2 && typeof info.suggests === 'boolean');
  mock.state.replies.push({ content: 'Use new words', nonStream: true });
  const said = await rpc('commit.suggest', id, ['a.txt', '.env'], w);
  const asked = mock.state.requests.at(-1).payload.messages;
  check("commit.suggest: the session's model reads the changes, the work and how commits are worded", said === 'Use new words' && asked[1].content.includes('+new words') && asked[1].content.includes('The work: New words') && asked[1].content.includes('- Add the first files') && !asked[1].content.includes('KEY=1'), [said, asked[1]?.content]);
  check('… and its tokens are the session\'s', events.some(([sid, ev]) => sid === id && ev.type === 'cost'), events.map(([, ev]) => ev.type));
  let res = await rpc('commit.run', { session: id, root: w, files: ['a.txt'], message: 'Use new words', branch: 'words' });
  check('commit.run: commits, and the window hears of it', res.ok && res.branch === 'words' && events.some(([, ev]) => ev.type === 'changes_updated'), res);
  res = await rpc('commit.run', { session: id, root: w, files: ['a.txt'], message: 'x', branch: '' });
  check('… or says why not', !res.ok && /None of these files/.test(res.error));
  gh = async (args) => (args[1] === 'list' ? '[]' : 'Creating pull request\nhttps://github.com/acme/tool/pull/7\n');
  res = await rpc('commit.pullRequest', id, w);
  const create = calls.at(-1);
  check('commit.pullRequest: pushed, and opened by gh in the repository', res.ok && res.url.endsWith('/pull/7') && !res.existed && create[0].join(' ') === 'pr create --head words --base main --title Use new words --body ' && create[1].cwd === w, [res, create]);
  gh = async (args) => (args[1] === 'list' ? '[{"url":"https://github.com/acme/tool/pull/7"}]' : Promise.reject(new Error('not asked')));
  res = await rpc('commit.pullRequest', id, w);
  check('… the one there is gets the commits', res.ok && res.existed);
  gh = async () => Promise.reject(Object.assign(new Error('x'), { code: 'ENOENT' }));
  res = await rpc('commit.pullRequest', id, w);
  check('… without gh: the push stands, and it says so', !res.ok && res.error === 'words was pushed, but its pull request could not be opened: gh is not installed.', res);
  const both = await Promise.all([rpc('commit.pullRequest', id, w), rpc('commit.run', { session: id, root: w, files: ['.env'], message: 'x', branch: '' })]);
  check('one at a time', both[1].ok === false && /under way/.test(both[1].error), both);

  // The session is named: another one can be on screen by the time a hook has run, with a repository of its own
  const other = repo();
  put(other, 'secret.txt', 'not to be shown\n');
  const there = app.runtime.create({ cwd: other, foreground: true }).id;
  put(w, 'a.txt', 'newer words\n');
  res = await rpc('commit.run', { session: id, root: w, files: ['a.txt'], message: 'Newer words', branch: '' });
  check("a commit goes to the session it was made in, whichever is on screen", res.ok && git(w, 'log', '-1', '--format=%s') === 'Newer words' && git(other, 'log', '-1', '--format=%s') !== 'Newer words', res);
  check('… and the event of it', events.at(-1)[0] === id && events.at(-1)[1].type === 'changes_updated', events.at(-1));
  res = await rpc('commit.pullRequest', id, other);
  check("… never to a repository of the session on screen", !res.ok && /does not work in that repository/.test(res.error), res);
  check('… and its own is asked for by name', (await rpc('commit.info', there)).root === other && (await rpc('commit.info', id)).root === w);
  app.runtime.forget(id);
  app.store.delete(id);
  res = await rpc('commit.run', { session: id, root: w, files: ['a.txt'], message: 'x', branch: '' });
  check('a session that is gone is refused', !res.ok && res.error === 'That session is gone.', res);
  check('… everywhere', /That session is gone/.test((await rpc('commit.info', id).catch((e) => e)).message) && /That session is gone/.test((await rpc('commit.pullRequest', id, w)).error));

  await mock.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(process.env.GIT_CONFIG_GLOBAL, { force: true });
  done();
  process.exit(process.exitCode ?? 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
