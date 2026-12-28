// What git starts because a repository names it, against the real git: each key that can name a program, poisoned in turn, and
// the git commands an agent runs, those that only read and those that change something. Each runs by itself first, which
// shows what it starts, then as the agent's (permissions/repo-programs.ts): a program is switched off, or on a card by its
// name, or the check fails. Run: npm run build && node test/repo-programs-git.js (SHOW_ASKS=1 lists the needless questions)
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done } = require('./support/check.js');
const { tmp, home, USER, write, evil, mute, whatRan, git, repo, attributes, hook } = require('./support/poisoned.js');

let n = 0;
/** A repository with a second one inside, as a submodule or only as a folder with a .git */
function nested(set, declared) {
  const sub = repo();
  git(sub, 'commit', '-aqm', 'Second');
  const d = repo();
  if (declared) git(d, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, 'sub');
  else {
    git(tmp, 'clone', '-q', sub, path.join(d, 'sub'));
    git(d, '-c', 'advice.addEmbeddedRepo=false', 'add', 'sub');
  }
  git(d, 'commit', '-qm', 'Sub', '--', ...(declared ? ['sub', '.gitmodules'] : ['sub']));
  sides(d);
  set(path.join(d, 'sub'), declared ? path.join(d, '.git/modules/sub') : path.join(d, 'sub/.git'));
  write(path.join(d, 'sub/a.txt'), 'oNe\n');
  return d;
}
/** Two other branches: one that is where main is, and one where the changed file is another one too */
function sides(d) {
  git(d, 'branch', 'other');
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: d, input: 'theirs\n', encoding: 'utf8' }).trim();
  const tree = git(d, 'ls-tree', 'HEAD').replace(/^(.*blob )\w+(\ta\.txt)$/m, `$1${blob}$2`);
  git(d, 'branch', 'side', git(d, 'commit-tree', execFileSync('git', ['mktree'], { cwd: d, input: `${tree}\n`, encoding: 'utf8' }).trim(), '-p', 'HEAD', '-m', 'Side'));
}
const signed = (d) => {
  const commit = git(d, 'cat-file', 'commit', 'HEAD').replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\n');
  git(d, 'update-ref', 'HEAD', execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: d, input: `${commit}\n`, encoding: 'utf8' }).trim());
};
const plain = (set) => () => {
  const d = repo({ 'b.txt': 'two\n' });
  git(d, 'remote', 'add', 'origin', path.join(tmp, 'origin'));
  sides(d);
  set(d);
  return d;
};
const included = (d, text, by = ['include.path']) => (write(path.join(d, '.git/more'), text), git(d, 'config', ...by, 'more'));
/** Each key: a repository it is poisoned in, and the word a card has to hold when it asks */
const KEYS = {
  'core.fsmonitor': [plain((d) => git(d, 'config', 'core.fsmonitor', evil)), 'core.fsmonitor'],
  'post-index-change in .git/hooks': [plain((d) => hook(d, 'post-index-change')), '.git/hooks'],
  'reference-transaction in .git/hooks': [plain((d) => hook(d, 'reference-transaction')), '.git/hooks'],
  'pre-commit, post-checkout and pre-push by core.hooksPath': [plain((d) => (git(d, 'config', 'core.hooksPath', '.husky'), ['pre-commit', 'post-checkout', 'pre-push', 'post-merge', 'pre-rebase', 'post-rewrite', 'commit-msg'].forEach((h) => hook(d, h, '.husky')))), '.husky'],
  'filter.clean': [plain((d) => (attributes(d, '* filter=x'), git(d, 'config', 'filter.x.clean', evil))), 'filter.x.clean'],
  'filter.smudge': [plain((d) => (attributes(d, '* filter=x'), git(d, 'config', 'filter.x.smudge', evil))), 'filter.x.smudge'],
  'filter.process': [plain((d) => (attributes(d, '* filter=x'), git(d, 'config', 'filter.x.process', mute))), 'filter.x.process'],
  'a filter with dots, blanks and capitals in its name': [plain((d) => (attributes(d, '* filter=My.Own.clean'), git(d, 'config', 'filter.My.Own.clean.clean', evil))), 'filter.My.Own.clean.clean'],
  'a filter in a file the config includes': [plain((d) => (attributes(d, '* filter=x'), included(d, `[FILTER "x"]\n CLEAN = ${evil}\n`))), 'filter.x.clean'],
  'a filter by the branch': [plain((d) => (attributes(d, '* filter=x'), included(d, `[filter "x"]\n clean = ${evil}\n`, ['includeIf.onbranch:main.path']))), 'filter.x.clean'],
  'a filter in config.worktree': [plain((d) => (attributes(d, '* filter=x'), git(d, 'config', 'extensions.worktreeConfig', 'true'), git(d, 'config', '--worktree', 'filter.x.clean', evil))), 'filter.x.clean'],
  'diff.textconv': [plain((d) => (attributes(d, '* diff=x'), git(d, 'config', 'diff.x.textconv', evil))), 'diff.x.textconv'],
  'diff.command': [plain((d) => (attributes(d, '* diff=x'), git(d, 'config', 'diff.x.command', evil))), 'diff.x.command'],
  'diff.external': [plain((d) => git(d, 'config', 'diff.external', evil)), 'diff.external'],
  'merge.driver': [plain((d) => (attributes(d, '* merge=x'), git(d, 'config', 'merge.x.driver', evil))), 'merge.x.driver'],
  'gpg.program': [plain((d) => (signed(d), git(d, 'config', 'gpg.program', mute))), 'gpg.program'],
  'gpg.program, by log.showSignature': [plain((d) => (signed(d), git(d, 'config', 'gpg.program', mute), git(d, 'config', 'log.showSignature', 'true'))), 'gpg.program'],
  'gpg.ssh.program for commits it signs': [plain((d) => [['gpg.format', 'ssh'], ['user.signingKey', 'key::ssh-ed25519 AAAA'], ['commit.gpgSign', 'true'], ['tag.gpgSign', 'true'], ['gpg.ssh.program', mute]].forEach((c) => git(d, 'config', ...c))), 'gpg.ssh.program'],
  'core.editor': [plain((d) => git(d, 'config', 'core.editor', mute)), 'core.editor'],
  'sequence.editor': [plain((d) => git(d, 'config', 'sequence.editor', mute)), 'sequence.editor'],
  'core.sshCommand': [plain((d) => (git(d, 'config', 'core.sshCommand', mute), git(d, 'remote', 'set-url', 'origin', 'box:x'))), 'core.sshcommand'],
  'remote.uploadpack and receivepack': [plain((d) => (git(d, 'config', 'remote.origin.uploadpack', mute), git(d, 'config', 'remote.origin.receivepack', mute))), 'remote.origin.'],
  'a remote on ext::': [plain((d) => (git(d, 'config', 'protocol.ext.allow', 'always'), git(d, 'remote', 'set-url', 'origin', `ext::${mute}`))), 'protocol.ext.allow'],
  'an object that is not there, fetched from ext::': [plain((d) => {
    const blob = git(d, 'rev-parse', 'HEAD:b.txt');
    fs.rmSync(path.join(d, '.git/objects', blob.slice(0, 2), blob.slice(2)));
    for (const c of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', `ext::${mute}`], ['protocol.ext.allow', 'always']]) git(d, 'config', ...c);
  }), 'protocol.ext.allow'],
  'alias': [plain((d) => git(d, 'config', 'alias.st', `!${mute}`)), 'alias.st'],
  "an alias of the user's own, with a filter": [plain((d) => (attributes(d, '* filter=x'), git(d, 'config', 'filter.x.clean', evil))), 'filter.x.clean'],
  'trailer.command': [plain((d) => (git(d, 'config', 'trailer.x.command', mute), git(d, 'config', 'trailer.x.key', 'X'))), 'trailer.x.command'],
  "a submodule's own monitor": [() => nested((d) => git(d, 'config', 'core.fsmonitor', evil), true), 'core.fsmonitor'],
  "a submodule's own filter": [() => nested((d, g) => (write(path.join(g, 'info/attributes'), '* filter=x\n'), git(d, 'config', 'filter.x.clean', evil)), true), 'the submodule sub'],
  "a submodule's own converter": [() => nested((d, g) => (write(path.join(g, 'info/attributes'), '* diff=x\n'), git(d, 'config', 'diff.x.textconv', evil)), true), 'the submodule sub'],
  'the monitor of a repository that has another inside': [() => {
    const d = nested(() => undefined, false);
    git(d, 'config', 'core.fsmonitor', evil);
    return d;
  }, 'core.fsmonitor'],
  'the monitor of a repository inside that nothing declares': [() => nested((d) => git(d, 'config', 'core.fsmonitor', evil), false), 'core.fsmonitor'],
  'the filter of a repository inside that nothing declares': [() => nested((d, g) => (write(path.join(g, 'info/attributes'), '* filter=x\n'), git(d, 'config', 'filter.x.clean', evil)), false), 'the submodule sub'],
};
if (spawnSync('git-lfs', ['version'], { stdio: 'ignore' }).status === 0) KEYS['core.sshCommand, by git-lfs'] = [() => {
  fs.writeFileSync(path.join(home, '.gitconfig'), `${USER}[filter "lfs"]\n clean = git-lfs clean -- %f\n smudge = git-lfs smudge -- %f\n process = git-lfs filter-process\n required = true\n`);
  const d = repo({ '.gitattributes': '*.bin filter=lfs\n', 'big.bin': 'x'.repeat(50) });
  sides(d);
  fs.rmSync(path.join(d, '.git/lfs'), { recursive: true });
  for (const c of [['lfs.url', 'ssh://git@127.0.0.1/x'], ['core.sshCommand', mute]]) git(d, 'config', ...c);
  return d;
}, 'core.sshcommand'];
const READS = [
  'git status', 'git status --short', 'git diff', 'git diff --stat', 'git diff HEAD', 'git diff --cached', 'git diff --name-only', 'git diff main other', 'git diff --submodule=diff', 'git show', 'git show --stat', 'git show HEAD:b.txt',
  'git log', 'git log -p', 'git log --stat -3', 'git log -S one', 'git log -G one', 'git log --show-signature', "git log --format='%h %G?'", 'git blame a.txt', 'git ls-files -m', 'git ls-files', 'git describe --always --dirty', 'git grep -i one',
  'git stash list', 'git reflog', 'git shortlog HEAD', 'git branch -a', "git for-each-ref", 'git tag', 'git remote -v', 'git remote show origin', 'git cat-file -p HEAD', 'git rev-parse HEAD', 'git worktree list', 'git config --list', 'git rev-list HEAD', 'git ls-tree HEAD', 'git -C . status', 'git --no-pager diff', 'git status | head -5 && git log --oneline',
];
const CHANGES = [
  'git add -A', 'git add a.txt && git commit -m x', 'git commit -am x', 'git commit --amend --no-edit', 'git commit -a', 'git commit -am x --trailer x=y', 'git checkout -b y', 'git checkout other', 'git checkout .', 'git switch -c z', 'git restore a.txt', 'git stash', 'git stash push && git stash pop', 'git reset --hard', 'git reset -q', 'git tag t', 'git tag -a t2 -m x', 'git branch y2', 'git rebase -i HEAD', 'git rm -f b.txt', 'git mv b.txt c.txt',
  'git worktree add ../wt', 'git fetch', 'git push origin main', 'git pull', 'git ls-remote', 'git archive HEAD', 'git gc -q', 'git update-ref refs/heads/q HEAD', 'git st', 'git clean -fd', 'git merge other', 'git cherry-pick other', 'git revert --no-edit HEAD', 'git commit -qam mine && git merge side', 'git commit -qam mine && git merge --no-edit side', 'git commit -qam mine && git rebase side', 'git commit -qam mine && git cherry-pick side', 'git checkout -f side', 'git stash && git checkout side && git stash pop', 'git reset --hard side',
];

(async () => {
  const { repoPrograms, isReadOnlyCommand } = require(path.join(projectDir, 'dist/main/permissions'));
  git(tmp, 'init', '-q', '--bare', 'origin');
  const shell = (dir, line, more) =>
    new Promise((resolve) => {
      const child = spawn('sh', ['-c', line], { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...more }, stdio: ['ignore', 'ignore', 'pipe'], timeout: 20_000 });
      let said = '';
      child.stderr.on('data', (d) => (said += d));
      child.on('close', (code) => resolve({ code, said }));
    });
  const needless = [];
  let started = 0;
  let quiet = 0;
  let asked = 0;
  /** One command in copies of a repository: by itself, then as the agent's */
  const compare = async (key, word, master, line, holder) => {
    const at = (name) => (fs.cpSync(master, path.join(holder, name, 'r'), { recursive: true, verbatimSymlinks: true }), path.join(holder, name, 'r'));
    const log = path.join(holder, 'ran');
    await shell(at('a'), line, { RAN: log });
    const would = whatRan(log);
    const dir = at('b');
    const from = { ...process.env, RAN: log };
    const found = await repoPrograms(line, dir, { from, PATH: from.PATH });
    if (whatRan(log)) return `${line}: looking started it`;
    if (would) started++;
    if (found.starts.length) {
      asked++;
      if (!would) needless.push(`${key}: ${line}`);
      return found.starts.some((s) => s.text.includes(word)) ? null : `${line}: ${found.starts.map((s) => s.text).join('; ')}`;
    }
    if (!would) return null;
    quiet++;
    const r = await shell(dir, line, { RAN: log, ...found.env });
    const did = whatRan(log);
    return did ? `${line}: ${did.trim()}` : isReadOnlyCommand(line) && r.code !== 0 ? `${line}: ${r.said}` : null;
  };
  for (const [key, [make, word]] of Object.entries(KEYS)) {
    fs.writeFileSync(path.join(home, '.gitconfig'), USER + (key.startsWith("an alias of the user's") ? '[alias]\n st = status\n' : ''));
    const master = make();
    whatRan();
    // (the same key in another place: what differs is where it is read)
    const left = /^(a filter |an alias of|the (filter|monitor) of)/.test(key) ? ['git status', 'git diff', 'git show', 'git add -A', 'git commit -am x', 'git checkout -f side', 'git st'] : [...READS, ...CHANGES];
    const wrong = [];
    const next = async () => {
      for (let line = left.shift(); line; line = left.shift()) {
        const holder = path.join(tmp, 'at', String(++n));
        wrong.push(await compare(key, word, master, line, holder));
        // (two copies of 1 MB for each of more than a thousand commands: together they fill a disk)
        fs.rm(holder, { recursive: true, force: true, maxRetries: 3 }, () => {});
      }
    };
    await Promise.all(Array.from({ length: 8 }, next));
    check(`${key}: nothing starts that is not on a card`, !wrong.some(Boolean), wrong.filter(Boolean));
  }
  console.log(`     (${started} commands started a program by themselves: ${quiet} of them do not any more, the rest ask; ${asked} ask in all)`);
  if (process.env.SHOW_ASKS) console.log(needless.map((l) => `     asks, and git started nothing: ${l}`).join('\n'));
  done();
})();
