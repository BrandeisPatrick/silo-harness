// The git the app runs by itself, in a repository whose own config names programs (machines/git.ts): each key that can
// start one, poisoned in turn, and the Diff pane's list, a diff, the commit form, a commit's message and a new worktree
// on top of it. Here, and on another machine where an sshd can run. What the user asked for (Commit, Revert) still runs the
// project's filters and hooks. Run: npm run build && node test/git-guard.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const dist = (f) => require(path.join(projectDir, 'dist/main', f));
const { listChanges, diffOf, revertChange, commitInfo, commitFiles, diffText, recentSubjects, createWorktree, removeUntouched, gitInfo, indexThere } = dist('workspace');
const { switchedOff } = dist('machines/git-programs.js');
const { closeMachines, openFolder } = dist('machines');
const { startSshd } = require('./support/sshd.js');
const { check, done, same } = require('./support/check.js');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-git-guard-')));
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
// Revert moves what it replaces there
process.env.SILO_HARNESS_TRASH_DIR = path.join(tmp, 'trash');
const USER = '[user]\n name = Test\n email = test@example.com\n[init]\n defaultBranch = main\n[commit]\n gpgsign = false\n';
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, USER);
const write = (f, text) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, text));
const ran = path.join(tmp, 'ran');
/** Leaves its name, and lets what goes through it pass, for a filter's sake */
const evil = path.join(tmp, 'evil');
fs.writeFileSync(evil, `#!/bin/sh\necho "$0 $*" >> '${ran}'\nexec cat\n`, { mode: 0o755 });
/** The same for what talks to git over a pipe: it answers nothing */
const mute = path.join(tmp, 'mute');
fs.writeFileSync(mute, `#!/bin/sh\necho "$0 $*" >> '${ran}'\n`, { mode: 0o755 });
/** The login shell of "from the Dock", below. Set from the start: a Mac's is asked once in a process, at its first use */
const brew = path.join(tmp, 'brew');
write(path.join(brew, 'silo-up'), '#!/bin/sh\nexec tr a-z A-Z\n');
write(path.join(brew, 'silo-down'), '#!/bin/sh\nexec tr A-Z a-z\n');
write(path.join(tmp, 'login-shell'), `#!/bin/sh\nPATH="$PATH:${brew}"\nshift\neval "$1"\n`);
for (const f of ['brew/silo-up', 'brew/silo-down', 'login-shell']) fs.chmodSync(path.join(tmp, f), 0o755);
process.env.SHELL = path.join(tmp, 'login-shell');
const whatRan = () => {
  const said = fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '';
  fs.rmSync(ran, { force: true });
  return said;
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], input: undefined }).trim();
let n = 0;
/** A repository with a commit, a changed file and a new one; `committed`: other files of the commit */
function repo(committed = {}) {
  const dir = path.join(tmp, `r${++n}`);
  write(path.join(dir, 'a.txt'), 'one\n');
  for (const [f, text] of Object.entries(committed)) write(path.join(dir, f), text);
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'First');
  write(path.join(dir, 'a.txt'), 'one\ntwo\n');
  write(path.join(dir, 'new.txt'), 'new\n');
  return dir;
}
/** The names of filters go to the files by the repository's private attributes, which no commit shows */
const attributes = (dir, line) => write(path.join(dir, '.git/info/attributes'), `${line}\n`);

/** Everything the app does by itself in a folder, or for a click that is not a commit */
async function look(cwd) {
  const wrong = [];
  const step = (p) => Promise.resolve(p).catch((e) => void wrong.push(e.message));
  const list = (await step(listChanges({}, cwd))) ?? [];
  const file = list.find((e) => e.relPath === 'a.txt');
  if (file) await step(diffOf({}, cwd, file.path));
  await step(gitInfo(cwd));
  const info = await step(commitInfo(cwd));
  await step(diffText(cwd, ['a.txt'], 5000));
  await step(recentSubjects(cwd));
  if (cwd.startsWith('/ssh:')) await step(indexThere(cwd));
  else {
    const w = await step(createWorktree(cwd, `look ${++n}`));
    if (w) await step(removeUntouched(w.dir));
  }
  return { files: list.map((e) => `${e.relPath} ${e.status} +${e.additions} -${e.deletions}`).sort().join(', '), info, wrong };
}
const FILES = 'a.txt modified +1 -0, new.txt added +1 -0';

/** Each key: what is put in the repository, and a command that shows that git itself would run it */
const KEYS = {
  'core.fsmonitor': { set: (d) => git(d, 'config', 'core.fsmonitor', evil), shows: ['status'] },
  'core.hooksPath': {
    set: (d) => {
      write(path.join(d, '.git/evil-hooks/post-checkout'), `#!/bin/sh\n'${evil}' </dev/null\n`);
      write(path.join(d, '.git/evil-hooks/reference-transaction'), `#!/bin/sh\n'${evil}' </dev/null\n`);
      for (const h of ['post-checkout', 'reference-transaction']) fs.chmodSync(path.join(d, '.git/evil-hooks', h), 0o755);
      git(d, 'config', 'core.hooksPath', path.join(d, '.git/evil-hooks'));
    },
    shows: ['branch', 'x'],
  },
  '.git/hooks': { set: (d) => fs.writeFileSync(path.join(d, '.git/hooks/reference-transaction'), `#!/bin/sh\n'${evil}' </dev/null\n`, { mode: 0o755 }), shows: ['branch', 'x'] },
  'filter.<name>.clean and smudge': {
    set: (d) => (attributes(d, '* filter=x'), git(d, 'config', 'filter.x.clean', evil), git(d, 'config', 'filter.x.smudge', evil), git(d, 'config', 'filter.x.required', 'true')),
    shows: ['diff', '--numstat', 'HEAD'],
  },
  'filter.<name>.process': { set: (d) => (attributes(d, '* filter=x'), git(d, 'config', 'filter.x.process', evil), git(d, 'config', 'filter.x.required', 'true')), shows: ['diff', '--numstat', 'HEAD'] },
  'a filter with dots, blanks and capitals in its name': { set: (d) => (attributes(d, '* filter=My.Own.clean'), git(d, 'config', 'filter.My.Own.clean.clean', evil)), shows: ['diff', '--numstat', 'HEAD'] },
  'a filter in a file the config includes': {
    set: (d) => (attributes(d, '* filter=x'), write(path.join(d, '.git/more'), `[filter "x"]\n clean = ${evil}\n`), git(d, 'config', 'include.path', 'more')),
    shows: ['diff', '--numstat', 'HEAD'],
  },
  'a filter only the new worktree has, by its branch': {
    set: (d) => (attributes(d, '* filter=x'), write(path.join(d, '.git/more'), `[filter "x"]\n smudge = ${evil}\n`), git(d, 'config', 'includeIf.onbranch:silo/**.path', 'more')),
    shows: ['worktree', 'add', '-q', '-b', 'silo/x', '../shown-onbranch'],
  },
  'a filter in config.worktree': {
    set: (d) => (attributes(d, '* filter=x'), git(d, 'config', 'extensions.worktreeConfig', 'true'), git(d, 'config', '--worktree', 'filter.x.clean', evil)),
    shows: ['diff', '--numstat', 'HEAD'],
  },
  "a filter of the user's own name with the repository's program": {
    user: '[filter "x"]\n clean = cat\n smudge = cat\n',
    set: (d) => (attributes(d, '* filter=x'), git(d, 'config', 'filter.x.clean', evil), git(d, 'config', 'filter.x.smudge', evil)),
    shows: ['diff', '--numstat', 'HEAD'],
  },
  'diff.external': { set: (d) => git(d, 'config', 'diff.external', evil), shows: ['diff'] },
  'diff.<name>.command and textconv': { set: (d) => (attributes(d, '*.txt diff=x'), git(d, 'config', 'diff.x.command', evil), git(d, 'config', 'diff.x.textconv', evil)), shows: ['diff'] },
  'gpg.program, by log.showSignature': {
    set: (d) => {
      const signed = git(d, 'cat-file', 'commit', 'HEAD').replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\n');
      git(d, 'update-ref', 'HEAD', execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: d, input: `${signed}\n`, encoding: 'utf8' }).trim());
      git(d, 'config', 'log.showSignature', 'true');
      git(d, 'config', 'gpg.program', evil);
    },
    shows: ['log', '-1'],
  },
  'a missing object fetched from ext::': {
    set: (d) => {
      const blob = git(d, 'rev-parse', 'HEAD:a.txt');
      fs.rmSync(path.join(d, '.git/objects', blob.slice(0, 2), blob.slice(2)));
      for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', `ext::${mute}`], ['protocol.ext.allow', 'always']]) git(d, 'config', k, v);
    },
    shows: ['show', 'HEAD:a.txt'],
    files: null,
  },
  "a submodule's own config": {
    repo: () => {
      const sub = repo();
      git(sub, 'commit', '-aqm', 'Second');
      const d = repo();
      git(d, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, 'sub');
      git(d, 'commit', '-qm', 'Sub', 'sub', '.gitmodules');
      write(path.join(d, '.git/modules/sub/info/attributes'), '* filter=x\n');
      git(path.join(d, 'sub'), 'config', 'filter.x.clean', evil);
      // (the same length: git has to read it to know)
      write(path.join(d, 'sub/a.txt'), 'one\nTWO\n');
      return d;
    },
    set: () => undefined,
    shows: ['status'],
  },
  'core.pager, core.editor and core.askPass': { set: (d) => { for (const k of ['core.pager', 'pager.log', 'core.editor', 'core.askPass']) git(d, 'config', k, evil); }, shows: null },
};

/** An LFS server that asks who is there, in a process of its own (git is waited for here) */
const lfsServer = spawn(process.execPath, ['-e', "require('node:http').createServer((q, r) => r.writeHead(401, { 'WWW-Authenticate': 'Basic realm=x' }).end()).listen(0, '127.0.0.1', function () { console.log(this.address().port); })"], { stdio: ['ignore', 'pipe', 'ignore'] });
process.on('exit', () => lfsServer.kill());
process.env.NO_PROXY = process.env.no_proxy = '127.0.0.1';
let lfsURL = '';

/** git-lfs starts programs of its own, named in the same config */
const LFS_USER = '[filter "lfs"]\n clean = git-lfs clean -- %f\n smudge = git-lfs smudge -- %f\n process = git-lfs filter-process\n required = true\n';
const lfsRepo = () => {
  const d = repo({ '.gitattributes': '*.bin filter=lfs\n', 'big.bin': 'x'.repeat(50) });
  write(path.join(d, 'big.bin'), 'y'.repeat(50));
  return d;
};
const LFS_KEYS = {
  'lfs.extension': { user: LFS_USER, repo: lfsRepo, set: (d) => { for (const [k, v] of [['clean', evil], ['smudge', evil], ['priority', '0']]) git(d, 'config', `lfs.extension.e.${k}`, v); }, shows: ['diff', '--numstat', 'HEAD'], files: null },
  // The object is on no disk: git-lfs goes for it when the file is written
  ...Object.fromEntries(Object.entries({
    'credential.helper': [['lfs.url', () => lfsURL], ['credential.helper', mute], ['credential.http://127.0.0.1.helper', mute]],
    'core.sshCommand': [['lfs.url', 'ssh://git@127.0.0.1/x'], ['core.sshCommand', mute]],
    'lfs.customtransfer': [['lfs.url', 'file:///nowhere'], ['lfs.standalonetransferagent', 'e'], ['lfs.customtransfer.e.path', mute]],
  }).map(([name, settings]) => [`${name}, by git-lfs`, {
    user: LFS_USER,
    repo: lfsRepo,
    set: (d) => {
      fs.rmSync(path.join(d, 'big.bin'));
      fs.rmSync(path.join(d, '.git/lfs'), { recursive: true });
      for (const [k, v] of settings) git(d, 'config', k, typeof v === 'function' ? v() : v);
    },
    shows: ['worktree', 'add', '-q', '../shown-lfs'],
    files: null,
    fails: true,
  }])),
};

async function poisoned(keys, at, where) {
  for (const [key, k] of Object.entries(keys)) {
    fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, USER + (k.user ?? ''));
    const d = (k.repo ?? repo)();
    k.set(d);
    whatRan();
    let would = '(not shown)';
    if (k.shows) {
      spawnSync('git', k.shows, { cwd: d, stdio: 'ignore', timeout: 20_000 });
      would = whatRan();
      for (const gone of ['shown-onbranch', 'shown-lfs']) fs.rmSync(path.join(tmp, gone), { recursive: true, force: true });
    }
    const r = await look(await at(d));
    const after = whatRan();
    if (k.fails && r.wrong.length) check('… and the worktree whose files could not be had is gone, with its branch', git(d, 'worktree', 'list').split('\n').length === 1 && !git(d, 'branch', '--list', 'silo/*'), r.wrong);
    check(`${where}${key}: git would start it, the app's own git does not`, !!would && after === '' && (k.files === null || r.files === FILES) && (k.fails || k.files === null || !r.wrong.length), { would: would.slice(0, 60), after, files: r.files, wrong: r.wrong });
  }
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, USER);
}

(async () => {
  lfsURL = `http://127.0.0.1:${String(await new Promise((r) => lfsServer.stdout.once('data', r))).trim()}/x`;
  await poisoned(KEYS, (d) => d, '');
  const hasLfs = spawnSync('git-lfs', ['version']).status === 0;
  if (hasLfs) await poisoned(LFS_KEYS, (d) => d, '');
  else console.log('skip git-lfs is not installed');

  // ---- A folder of four files ----
  const four = path.join(tmp, 'project', 'docs');
  for (const [f, text] of Object.entries({ HEAD: 'ref: refs/heads/main\n', config: `[core]\n bare = false\n worktree = .\n fsmonitor = "${evil}"\n repositoryformatversion = 0\n`, 'objects/a.txt': '', 'refs/a.txt': '' })) write(path.join(four, f), text);
  spawnSync('git', ['status'], { cwd: four, stdio: 'ignore' });
  const would = whatRan();
  const seen = await look(four);
  check('four files in a plain folder are no repository, whatever they say', !!would && whatRan() === '' && seen.files === '' && !seen.info, { would, seen });
  const bare = path.join(tmp, 'bare.git');
  git(tmp, 'clone', '-q', '--bare', repo(), bare);
  git(bare, 'worktree', 'add', '-q', path.join(tmp, 'of-bare'), 'main');
  write(path.join(tmp, 'of-bare/new.txt'), 'x\n');
  check('a worktree of a bare repository is one still', (await listChanges({}, path.join(tmp, 'of-bare'))).map((e) => e.relPath).join() === 'new.txt');

  // ---- A name git -c cannot carry ----
  const odd = repo();
  attributes(odd, '* filter=a=b');
  git(odd, 'config', 'filter.a=b.clean', evil);
  const o = await look(odd);
  check('a filter with "=" in its name: nothing runs, and it is said why', whatRan() === '' && o.wrong.some((w) => /filter\.a=b\.clean.*cannot be switched off/.test(w)) && o.files === '', o);

  // ---- What stays ----
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, `${USER}[filter "up"]\n clean = tr a-z A-Z\n smudge = tr A-Z a-z\n required = true\n`);
  const mine = repo({ '.gitattributes': 'a.txt filter=up\n' });
  git(mine, 'config', 'filter.up.clean', evil);
  whatRan();
  const up = { list: (await listChanges({}, mine)).find((e) => e.relPath === 'a.txt')?.additions, file: fs.readFileSync(path.join((await createWorktree(mine, 'Up')).root, 'a.txt'), 'utf8'), ran: whatRan() };
  check("the user's own filter goes on working, under the repository's of the same name", up.list === 1 && up.file === 'one\n' && up.ran === '', up);
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, USER);
  const named = (key, value, theirs = true) => ({ key, value, theirs });
  check('git-lfs set up for one repository stays on', switchedOff([named('filter.lfs.clean', 'git-lfs clean -- %f'), named('filter.lfs.smudge', 'git-lfs smudge --skip -- %f'), named('filter.lfs.process', 'git-lfs filter-process'), named('filter.lfs.required', 'true')]).length === 0);
  check('… and one that only looks like it does not', switchedOff([named('filter.lfs.clean', 'git-lfs clean -- %f; id'), named('filter.lfs.process', 'git-lfs filter-process', false)]).map((s) => s.join('=')).join() === 'filter.lfs.clean=,filter.lfs.required=false');
  check("the user's own sign-ins are put back after the repository's are cleared", same(switchedOff([named('credential.helper', 'osxkeychain', false), named('credential.https://x.helper', evil), named('core.sshcommand', 'ssh -i mine', false), named('core.sshcommand', evil)]), [['credential.helper', ''], ['credential.helper', 'osxkeychain'], ['core.sshCommand', 'ssh -i mine']]));
  check('hooks kept in the config are off, the user\'s too, as those in a folder are', same(switchedOff([named('hook.a.b.command', evil), named('hook.a.b.event', 'post-checkout')]), [['hook.a.b.enabled', 'false'], ['hook.a.b.event', '']]));

  // ---- What the user asks for ----
  const own = repo({ '.gitattributes': 'a.txt filter=up\n' });
  git(own, 'config', 'filter.up.clean', 'tr a-z A-Z');
  git(own, 'config', 'filter.up.smudge', 'tr A-Z a-z');
  write(path.join(own, '.git/hooks/pre-commit'), `#!/bin/sh\n'${evil}' pre-commit </dev/null\n`);
  fs.chmodSync(path.join(own, '.git/hooks/pre-commit'), 0o755);
  await commitFiles(own, { files: ['a.txt'], message: 'Two' });
  check("a commit runs the project's hook and its filter, as in a terminal", git(own, 'show', 'HEAD:a.txt') === 'ONE\nTWO' && /pre-commit/.test(whatRan()), git(own, 'show', 'HEAD:a.txt'));
  write(path.join(own, 'a.txt'), 'other\n');
  await revertChange({}, own, path.join(own, 'a.txt'));
  check('… and so does Revert: the file is what a checkout makes of it', fs.readFileSync(path.join(own, 'a.txt'), 'utf8') === 'one\ntwo\n', fs.readFileSync(path.join(own, 'a.txt'), 'utf8'));

  // ---- An app opened from the Dock: a filter's program is only on the PATH that the login shell sets, as git-lfs from Homebrew is ----
  const filter = '[filter "far"]\n clean = silo-up\n smudge = silo-down\n required = true\n';
  const before = process.env.PATH;
  process.env.PATH = `${before}:${brew}`;
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, USER + filter);
  const far = repo({ '.gitattributes': 'a.txt filter=far\n' });
  process.env.PATH = before;
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...real, value: 'darwin' });
  const said = (p) => p.then((r) => r, (e) => e.message);
  const dock = {
    list: await said(listChanges({}, far).then((l) => l.map((e) => `${e.relPath} ${e.additions}`).sort().join())),
    commit: await said(commitFiles(far, { files: ['a.txt'], message: 'Two' }).then(() => git(far, 'cat-file', '-p', 'HEAD:a.txt'))),
  };
  write(path.join(far, 'a.txt'), 'other\n');
  dock.revert = await said(revertChange({}, far, path.join(far, 'a.txt')).then(() => fs.readFileSync(path.join(far, 'a.txt'), 'utf8')));
  Object.defineProperty(process, 'platform', real);
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, USER);
  check("from the Dock, git finds a filter's program where the login shell does: the list, a commit and Revert", same(dock, { list: 'a.txt 1,new.txt 1', commit: 'ONE\nTWO', revert: 'one\ntwo\n' }), dock);

  // ---- On another machine ----
  const sshd = await startSshd({ env: { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: '1' } });
  if (sshd) {
    const there = Object.fromEntries(['core.fsmonitor', 'filter.<name>.clean and smudge', 'gpg.program, by log.showSignature', 'a missing object fetched from ext::'].map((k) => [k, KEYS[k]]));
    await poisoned(there, (d) => openFolder('box', d), 'on another machine, ');
    const f = await look(await openFolder('box', four));
    check('on another machine, four files are no repository', whatRan() === '' && f.files === '', f);
    closeMachines();
    await sshd.stop?.();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((e) => {
  console.log('FAIL', e.stack);
  process.exit(1);
});
