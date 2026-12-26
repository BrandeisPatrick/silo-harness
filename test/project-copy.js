// A copy of a project that nothing leads back from (src/main/workspace/copy.ts): the files as they are now, the same
// commits and branches, no remote, and nothing done in it reaches the project. Run: npm run build && node test/project-copy.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { copyAgain, copyProject } = require(path.join(projectDir, 'dist/main/workspace'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-copy-')));
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, files) => Object.entries(files).forEach(([f, t]) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), t)));
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const is = (...p) => fs.existsSync(path.join(...p));
let n = 0;
const place = () => (fs.mkdirSync(path.join(tmp, `copy${++n}`)), path.join(tmp, `copy${n}`));
const fails = (p) => p.then(() => '', (err) => err.message);

(async () => {
  // ---------- A repository ----------
  const repo = path.join(tmp, 'repo');
  const far = path.join(tmp, 'far.git');
  fs.mkdirSync(repo);
  git(tmp, 'init', '-q', '-b', 'main', '--bare', far);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'The project');
  write(repo, { 'a.txt': 'one', 'gone.txt': 'x', 'web/b.txt': 'two', '.gitignore': '.env\nnode_modules/\n', '.worktreeinclude': '.env\n', '.silo-harness/cases/claim.md': 'the right answer', 'run.sh': '#!/bin/sh\n' });
  fs.chmodSync(path.join(repo, 'run.sh'), 0o755);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'first');
  git(repo, 'remote', 'add', 'origin', far);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'checkout', '-qb', 'fix');
  write(repo, { 'a.txt': 'one\nof fix' });
  git(repo, 'commit', '-qam', 'second');
  // Not committed: a change, a new file, one deleted; and what git ignores
  write(repo, { 'web/b.txt': 'two, changed', 'new file.txt': 'new', '.env': 'KEY=1', 'node_modules/x/index.js': 'x', '.claude/worktrees/w/a.txt': 'of a worktree' });
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '/.claude/worktrees/\n');
  fs.rmSync(path.join(repo, 'gone.txt'));
  fs.symlinkSync('a.txt', path.join(repo, 'near'));
  fs.symlinkSync(path.join(repo, 'web'), path.join(repo, 'whole'));
  fs.symlinkSync('../outside', path.join(repo, 'away'));
  const cases = path.join(repo, '.silo-harness/cases');
  const before = git(repo, 'for-each-ref');

  const c = await copyProject(path.join(repo, 'web'), place(), { without: [cases] });
  check('the files as they are now, not as they were committed', read(c.root, 'web/b.txt') === 'two, changed' && read(c.root, 'new file.txt') === 'new' && !is(c.root, 'gone.txt'));
  check('… and the folder that was asked for', c.dir === path.join(c.root, 'web') && c.git);
  check('what git ignores is not there, but for what .worktreeinclude names', !is(c.root, 'node_modules') && !is(c.root, '.claude') && read(c.root, '.env') === 'KEY=1');
  check('a program stays one', (fs.statSync(path.join(c.root, 'run.sh')).mode & 0o111) !== 0);
  check('the folder with the right answers stays out', !is(c.root, '.silo-harness/cases'));
  check('git says the same of both, and nothing of what stayed out', git(c.root, 'status', '--porcelain') === git(repo, 'status', '--porcelain'), git(c.root, 'status', '--porcelain').split('\n'));
  check('the same branch, commits and other branches', git(c.root, 'log', '--oneline', '--decorate=no') === git(repo, 'log', '--oneline', '--decorate=no') && git(c.root, 'branch', '--show-current') === 'fix' && /of fix/.test(git(c.root, 'diff', 'origin/main', '--', 'a.txt')) && git(c.root, 'config', 'user.name') === 'The project');
  check('a link within the project leads into the copy, one that leaves it where it led', fs.readlinkSync(path.join(c.root, 'near')) === 'a.txt' && fs.realpathSync(path.join(c.root, 'whole')) === path.join(c.root, 'web') && fs.readlinkSync(path.join(c.root, 'away')) === path.join(tmp, 'outside'));
  check('there is no remote to push to', git(c.root, 'remote') === '');

  const second = await copyAgain(c, path.join(tmp, 'again'));
  write(c.root, { 'web/b.txt': 'worked on', 'made.txt': 'x' });
  git(c.root, 'add', '-A');
  git(c.root, 'commit', '-qm', 'in the copy');
  git(c.root, 'branch', '-D', 'main');
  check('a commit in the copy is in the copy alone', git(repo, 'for-each-ref') === before && read(repo, 'web/b.txt') === 'two, changed' && !is(repo, 'made.txt'));
  check('… and it has the case\'s folder as it was', /the right answer/.test(git(c.root, 'show', 'HEAD:.silo-harness/cases/claim.md')));
  check('a second copy of the copy is one of its own', read(second.root, 'web/b.txt') === 'two, changed' && git(second.root, 'branch', '--list', 'main') !== '' && fs.realpathSync(path.join(second.root, 'whole')) === path.join(second.root, 'web') && second.dir === path.join(second.root, 'web'));

  // What a project's owner keeps to themself is ignored by git, and still part of how the agent works there
  write(repo, { '.gitignore': '.env\nnode_modules/\n.silo-harness/\n', '.silo-harness/flows/triage.md': 'a flow', 'data/claim.pdf': 'a claim' });
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '/data/\n');
  const own = await copyProject(repo, place(), { without: [cases], also: [path.join(repo, '.silo-harness'), path.join(repo, 'data/claim.pdf'), path.join(repo, 'not there'), path.join(tmp, 'plain')] });
  check('files that are named come along also when git ignores them', read(own.root, '.silo-harness/flows/triage.md') === 'a flow' && read(own.root, 'data/claim.pdf') === 'a claim' && !is(own.root, '.silo-harness/cases') && !is(own.root, 'node_modules'));
  fs.rmSync(path.join(repo, 'data'), { recursive: true });

  // ---------- Other repositories ----------
  const w = path.join(repo, '.claude/worktrees/w2');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', w, 'main');
  write(w, { 'side.txt': 's' });
  const ofW = await copyProject(w, place());
  check('a project that is a worktree itself', read(ofW.root, 'side.txt') === 's' && git(ofW.root, 'branch', '--show-current') === 'side' && read(ofW.root, 'a.txt') === 'one');
  git(repo, 'checkout', '-q', '--detach');
  check('no branch', git((await copyProject(repo, place())).root, 'branch', '--show-current') === '');
  const fresh = path.join(tmp, 'fresh');
  fs.mkdirSync(fresh);
  git(fresh, 'init', '-q', '-b', 'trunk');
  write(fresh, { 'a.txt': 'a' });
  const ofFresh = await copyProject(fresh, place());
  check('no commit yet', read(ofFresh.root, 'a.txt') === 'a' && git(ofFresh.root, 'status', '--porcelain') === '?? a.txt' && git(ofFresh.root, 'branch', '--show-current') === 'trunk');
  const shallow = path.join(tmp, 'shallow');
  git(tmp, 'clone', '-q', '--depth', '1', `file://${repo}`, shallow);
  const ofShallow = await copyProject(shallow, place());
  check('a repository with only its last commit', git(ofShallow.root, 'log', '--oneline').split('\n').length === 1 && git(ofShallow.root, 'fsck', '--connectivity-only') === '');
  const outer = path.join(tmp, 'outer');
  fs.mkdirSync(outer);
  git(outer, 'init', '-q');
  git(outer, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', far, 'lib');
  write(outer, { 'lib/a.txt': 'changed inside' });
  const ofOuter = await copyProject(outer, place());
  check('a repository in it comes as its files, with no way back to it', read(ofOuter.root, 'lib/a.txt') === 'changed inside' && !is(ofOuter.root, 'lib/.git'));

  // ---------- No repository ----------
  const plain = path.join(tmp, 'plain');
  write(plain, { 'letters/one.md': '1', '.silo-harness/cases/c.md': 'x', '.silo-harness/flows/f.md': 'f' });
  const ofPlain = await copyProject(plain, place(), { without: [path.join(plain, '.silo-harness/cases')] });
  check('a folder without git is copied as it is', read(ofPlain.root, 'letters/one.md') === '1' && is(ofPlain.root, '.silo-harness/flows/f.md') && !is(ofPlain.root, '.silo-harness/cases') && !ofPlain.git && !is(ofPlain.root, '.git'));
  const home = os.homedir;
  os.homedir = () => plain;
  check('the home folder is no project', /is not a project but your home folder, which is not copied/.test(await fails(copyProject(plain, place()))));
  os.homedir = () => path.join(plain, 'letters');
  check('… nor what has it in it', /has your home folder in it/.test(await fails(copyProject(plain, place()))));
  os.homedir = home;

  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((err) => {
  console.log('CRASH', err && err.stack);
  process.exit(1);
});
