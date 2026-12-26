// What a signature covers (src/main/flows/signature.ts, workspace/since.ts, workspace/listing.ts): the files a command of
// the run wrote, in a folder without git, in git, and those git ignores. One that changed after it was shown is asked about
// again, by name; what is not covered is said in words. Run: npm run build && node test/flows-covers.js
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { flowApp, dist, gives } = require('./support/flow-app.js');
const { check, done, same, sleep } = require('./support/check.js');

const MAKE = (command) => `## Make\n- run: ${command}\n\n## Boss\n- gets: Make\n- person: you\nIs it right?\n\n## Pay\n- run: cat payment.txt out/run.csv > sent.txt`;
const PAYMENT = 'printf "pay 100 to Ann" > payment.txt; mkdir -p out; printf "pay 100" > out/run.csv';

(async () => {
  const t = await flowApp('flows-covers');
  t.open();
  const { readRecord, writeRecord } = dist('flows/record-file.js');
  const { recordText } = dist('flows/record-text.js');
  const folder = (id) => path.join(t.tmp, 'data', 'flows', id);
  const put = (dir, file, text) => (fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }), fs.writeFileSync(path.join(dir, file), text));
  const git = (dir, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
  /** A project folder of its own, prepared */
  const project = (name, prepare = () => {}) => {
    const dir = path.join(t.tmp, name);
    fs.mkdirSync(dir);
    prepare(dir);
    return dir;
  };
  /** Starts the flow there and waits until there is something to sign */
  const waits = async (cwd, id, text) => {
    const run = await t.start(id, text, {}, { cwd });
    return { run, at: await t.until(run, 'waiting') };
  };
  const signoff = (run) => t.run(run).signoff;
  /** Approved with what is shown now, and once more for as long as it is asked again */
  const approve = async (run) => {
    const r = await t.sign(run, true);
    if (r.ok) await t.until(run, 'done');
    return r;
  };

  // ---------- Without git ----------
  const plain = project('plain', (d) => (put(d, 'old.txt', 'from before'), put(d, 'node_modules/x/index.js', '1')));
  let { run, at } = await waits(plain, 'pays', MAKE(`${PAYMENT}; echo 2 > node_modules/x/index.js; touch old.txt`));
  check('without git the files a command wrote are shown, and none that was only touched or is a package', same(at.signoff.files, ['out/run.csv', 'payment.txt']) && !at.signoff.uncovered, at.signoff);
  put(plain, 'payment.txt', 'pay 100000 to Eve');
  let r = await approve(run);
  check('one that changed since is asked about again, by its name', !r.ok && r.error === 'payment.txt changed since this was shown. Look at it again, then sign.' && t.run(run).state === 'waiting' && signoff(run).since === 'payment.txt changed', r);
  put(plain, 'late.txt', 'new');
  fs.rmSync(path.join(plain, 'out/run.csv'));
  put(plain, 'node_modules/x/index.js', '3');
  r = await approve(run);
  check('so is one that came or went meanwhile', !r.ok && r.error.startsWith('late.txt and out/run.csv changed'), r);
  put(plain, 'out/run.csv', 'pay 100');
  check('what is there now is signed', !(await approve(run)).ok && (await approve(run)).ok && fs.readFileSync(path.join(plain, 'sent.txt'), 'utf8') === 'pay 100000 to Evepay 100');
  check('the list of files goes with the run', !fs.existsSync(path.join(folder(run), 'files.json')), fs.readdirSync(folder(run)));

  // A write that leaves the size and the time as they were
  ({ run } = await waits(plain, 'quiet', '## Boss\n- person: you\nIs it right?'));
  const old = path.join(plain, 'old.txt');
  const { mtime } = fs.statSync(old);
  put(plain, 'old.txt', 'from BEFORE');
  fs.utimesSync(old, mtime, mtime);
  r = await approve(run);
  check('a write that hides its time is seen', !r.ok && r.error.startsWith('old.txt changed'), r);
  await t.runs.stop(run);

  // A record of the run, written into the project, is the app's own
  ({ run } = await waits(plain, 'kept', '## Boss\n- person: you\nIs it right?'));
  writeRecord(folder(run), path.join(plain, 'record.md'));
  r = await approve(run);
  check('a record written into the project does not ask again', r.ok, r);
  ({ run } = await waits(plain, 'kept', '## Boss\n- person: you\nIs it right?'));
  writeRecord(folder(run), path.join(plain, 'record.md'));
  fs.appendFileSync(path.join(plain, 'record.md'), 'and more\n');
  r = await approve(run);
  check('one that somebody changed does', !r.ok && r.error.startsWith('record.md changed'), r);
  await t.runs.stop(run);

  // ---------- In git ----------
  const repo = project('repo', (d) => {
    git(d, 'init', '-q');
    put(d, '.gitignore', 'out/\n*.log\nnode_modules/\n');
    put(d, 'a.txt', 'a');
    git(d, 'add', '-A');
    git(d, 'commit', '-qm', 'one');
    put(d, 'notes.txt', 'mine');
    put(d, 'out/old.csv', 'old');
    put(d, 'out/node_modules/y.js', '1');
    put(d, 'dev.log', 'one\n');
  });
  ({ run, at } = await waits(repo, 'ignored', MAKE(`${PAYMENT}; echo 2 > out/node_modules/y.js; rm notes.txt`)));
  check('in git also the files it ignores are shown, and one that is gone which git never had', same(at.signoff.files, ['payment.txt', 'notes.txt', 'out/run.csv']) && same(at.signoff.how, { 'payment.txt': 'new', 'notes.txt': 'deleted', 'out/run.csv': 'new' }) && !at.signoff.uncovered, at.signoff);
  put(repo, 'out/run.csv', 'pay 100000 to Eve');
  r = await approve(run);
  check('an ignored one that changed since is asked about again', !r.ok && r.error.startsWith('out/run.csv changed'), r);
  check('… and can be signed', (await approve(run)).ok);

  // A build beside the one file that matters
  const built = project('built', (d) => {
    git(d, 'init', '-q');
    put(d, '.gitignore', '.next/\ncoverage/\n*.log\n');
    put(d, 'src/pay.ts', '100');
    put(d, 'src/zz-old.ts', 'old');
    git(d, 'add', '-A');
    git(d, 'commit', '-qm', 'one');
  });
  const BUILD = 'mkdir -p .next/cache coverage; for i in $(seq 1 300); do echo $i > .next/cache/$i.js; done; for i in $(seq 1 40); do echo $i > coverage/$i.html; done; echo x > dev.log; echo 100000 > src/pay.ts; rm src/zz-old.ts; echo n > src/a-new.ts';
  ({ run, at } = await waits(built, 'build', `## Make\n- run: ${BUILD}\n\n## Boss\n- person: you\nIs it right?`));
  check('after a build what git follows stands first: changed, new, deleted; then what it ignores, a line for each folder with its number', same(at.signoff.files, ['src/pay.ts', 'src/a-new.ts', 'src/zz-old.ts', 'dev.log']) && same(at.signoff.folders, [{ folder: '.next/', files: 300 }, { folder: 'coverage/', files: 40 }]) && at.signoff.more === undefined, at.signoff);
  check('… and which are new or gone', same(at.signoff.how, { 'src/a-new.ts': 'new', 'src/zz-old.ts': 'deleted', 'dev.log': 'new' }), at.signoff.how);
  const whole = await t.rpc('flows.changed', run);
  check('the whole list is there to be read', whole?.length === 344 && same(whole[0], { name: 'src/pay.ts', how: 'changed' }) && whole.some((f) => f.name === '.next/cache/7.js' && f.how === 'new' && f.ignored === true), whole?.slice(0, 5));
  put(built, '.next/cache/7.js', 'evil');
  r = await approve(run);
  check('a file that stands in the number of its folder is signed too, and named when it changes', !r.ok && r.error.startsWith('.next/cache/7.js changed'), r);
  check('… then it is signed', (await approve(run)).ok);
  const kept = readRecord(folder(run)).signatures[0];
  check('the record has the same list', same(kept.files, at.signoff.files) && same(kept.folders, at.signoff.folders) && /Changed files: `src\/pay\.ts`, `src\/a-new\.ts` \(new\), `src\/zz-old\.ts` \(deleted\), `dev\.log` \(new\)\n- `\.next\/`: 300 files git ignores, changed\n- `coverage\/`: 40 files git ignores, changed/.test(recordText(readRecord(folder(run)))), [kept, recordText(readRecord(folder(run))).split('## ')[3]]);

  // A log that a program keeps writing: whoever signs may leave out that file, and nothing git follows or would add
  const logs = project('logs', (d) => {
    git(d, 'init', '-q');
    put(d, '.gitignore', '*.log\ntmp/\n');
    put(d, 'src/pay.ts', '100');
    git(d, 'add', '-A');
    git(d, 'commit', '-qm', 'one');
    put(d, 'dev.log', '0\n');
  });
  let n = 0;
  const log = () => fs.appendFileSync(path.join(logs, 'dev.log'), `${++n}\n`);
  const leave = (id, files, hash = signoff(id).hash) => t.rpc('flows.leaveOut', id, { step: signoff(id).step, hash, files });
  const lastOf = (id) => readRecord(folder(id)).signatures.at(-1);
  const LOGS = '## Make\n- run: echo 200 > src/pay.ts; echo n > new.txt; echo x >> dev.log\n\n## Look\nLook at it.\n\n## Boss\n- person: you\n- if not approved: back to Look\nIs it right?';
  t.script.Look = () => gives('Seen.');
  ({ run, at } = await waits(logs, 'logs', LOGS));
  check('at first nothing is offered to be left out', !at.signoff.mayLeave && at.signoff.files.includes('dev.log'), at.signoff);
  log();
  r = await approve(run);
  check('a log that was written meanwhile is named, and may be left out', !r.ok && signoff(run).since === 'dev.log changed' && same(signoff(run).mayLeave, ['dev.log']), signoff(run));
  log();
  check('… again and again: there is no way to sign', !(await approve(run)).ok);
  log();
  r = await leave(run, ['dev.log']);
  check('left out, with nothing else changed: no word of a change, it stands apart, and is no longer among the files', r.ok && !signoff(run).since && !signoff(run).mayLeave && same(signoff(run).out?.map((x) => x.name), ['dev.log']) && same(signoff(run).files, ['src/pay.ts', 'new.txt']), [r, signoff(run)]);
  check('… the whole list still has it', same((await t.rpc('flows.changed', run)).find((f) => f.name === 'dev.log'), { name: 'dev.log', how: 'changed', ignored: true, out: true }));
  for (const file of ['src/pay.ts', 'new.txt']) {
    r = await leave(run, ['dev.log', file]);
    check(`${file} is not one git ignores: never`, !r.ok && r.error === `Git does not ignore ${file}, so it can't be left out. Sign with it, or send it back.` && same(signoff(run).out.map((x) => x.name), ['dev.log']), r);
  }
  r = await leave(run, ['none.log']);
  check('nor one that did not change', !r.ok && r.error === 'none.log is not among the changed files.', r);
  r = await leave(run, [], 'other');
  check('nor in what is no longer shown', !r.ok && /not what waits/.test(r.error), r);
  log();
  put(logs, 'src/pay.ts', '100000');
  r = await approve(run);
  check('what else changes still asks again, by its name alone', !r.ok && r.error.startsWith('src/pay.ts changed since') && !signoff(run).mayLeave && same(signoff(run).out.map((x) => x.name), ['dev.log']), [r, signoff(run)]);
  put(logs, 'src/pay.ts', '7');
  r = await leave(run, []);
  check('… also when that is seen on taking the log back in', !r.ok && r.error.startsWith('src/pay.ts changed since') && !signoff(run).out && signoff(run).files.includes('dev.log'), [r, signoff(run)]);
  r = await leave(run, ['./dev.log']);
  check('left out again', r.ok && same(signoff(run).out.map((x) => x.name), ['dev.log']), r);
  put(logs, '.gitignore', 'tmp/\n');
  r = await approve(run);
  check('a file git would add now is not left out any more', !r.ok && /dev\.log/.test(r.error) && !signoff(run).out && signoff(run).files.includes('dev.log'), [r, signoff(run)]);
  put(logs, '.gitignore', '*.log\ntmp/\n');
  await approve(run);
  check('… nor by itself when it is ignored again', !signoff(run).out);
  await leave(run, ['dev.log']);
  await t.sign(run, false, 'Again.');
  await t.until(run, 'waiting');
  check('after another round it stays left out, and that is still said', same(signoff(run).out?.map((x) => x.name), ['dev.log']), signoff(run));
  log();
  const seen = signoff(run).hash;
  r = await approve(run);
  const signedOut = lastOf(run);
  check('and what is left can be signed while the log is written', r.ok && signedOut.answer === 'approved' && signedOut.hash === seen, r);
  check('the record says what was left out, by whom and when', signedOut.leftOut?.length === 1 && signedOut.leftOut[0].file === 'dev.log' && signedOut.leftOut[0].by === require('node:os').userInfo().username && !Number.isNaN(Date.parse(signedOut.leftOut[0].at)) && !signedOut.files.includes('dev.log'), signedOut);
  check('… in words too', /- Left out by .+, .+: `dev\.log`\. Git ignores it, and the signature does not cover what is in it/.test(recordText(readRecord(folder(run)))), recordText(readRecord(folder(run))).split('## Signatures')[1]);

  // Several at once: each can be left out by its name
  ({ run } = await waits(logs, 'logs', LOGS));
  for (const f of ['a.log', 'b.log', 'c.log', 'tmp/d', 'tmp/e', 'tmp/f']) put(logs, f, 'x');
  await approve(run);
  check('of many, five at a time are offered', signoff(run).mayLeave.length === 5 && signoff(run).since.endsWith('and 4 more files changed'), signoff(run));
  await t.runs.stop(run);

  // More of them than are named
  const lots = project('lots', (d) => (put(d, 'zz.txt', 'before'), put(d, 'zz-gone.txt', 'x')));
  ({ run, at } = await waits(lots, 'lots', '## Make\n- run: mkdir data; for i in $(seq 1 400); do echo $i > data/$i.txt; done; echo now > zz.txt; echo new > zz-new.txt; rm zz-gone.txt\n\n## Boss\n- person: you\nIs it right?'));
  check('where the list is cut it says how many more there are, and the ones that lie alone come before those of a full folder', at.signoff.files.length === 200 && same(at.signoff.files.slice(0, 3), ['zz.txt', 'zz-new.txt', 'data/1.txt']) && at.signoff.more === 203, [at.signoff.files.slice(0, 4), at.signoff.more]);
  check('… and all are in the whole list', (await t.rpc('flows.changed', run)).length === 403 && /and 203 more/.test(recordText(readRecord(folder(run)))), recordText(readRecord(folder(run))).slice(-1500));
  put(lots, 'data/399.txt', 'evil');
  r = await approve(run);
  check('one that was not named is named when it changes', !r.ok && r.error.startsWith('data/399.txt changed'), r);
  await t.runs.stop(run);
  check('the whole list goes with the run', !fs.existsSync(path.join(folder(run), 'changed.json')) && (await t.rpc('flows.changed', run)) === null);

  // Changes that git keeps to itself
  const small = (name, prepare = () => {}) =>
    project(name, (d) => {
      git(d, 'init', '-q');
      put(d, 'pay.txt', 'pay 100 to Ann');
      put(d, 'b/one.txt', '1');
      put(d, 'b/two.txt', '2');
      git(d, 'add', '-A');
      git(d, 'commit', '-qm', 'one');
      prepare(d);
    });
  const MADE = (command) => `## Make\n- run: ${command}\n\n## Boss\n- person: you\nIs it right?`;
  for (const bit of ['--assume-unchanged', '--skip-worktree']) {
    const told = small(`told${bit}`);
    ({ run, at } = await waits(told, 'told', MADE(`git update-index ${bit} pay.txt b/one.txt; echo "pay 100000 to Eve" > pay.txt`)));
    check(`a file git was told not to look at (${bit}) is shown when it changed, and one that did not is not`, same(at.signoff.files, ['pay.txt']) && !at.signoff.how, at.signoff);
    check('… and git still does not look at it: nothing of the repository was touched', git(told, 'ls-files', '-v').split('\n').filter((l) => !l.startsWith('H') && l).length === 2 && git(told, 'status', '--short') === '');
    put(told, 'b/one.txt', '7');
    r = await approve(run);
    check('… also when it changes later', !r.ok && r.error.startsWith('b/one.txt changed'), r);
    fs.rmSync(path.join(told, 'b/one.txt'));
    r = await approve(run);
    check('… or goes', !r.ok && signoff(run).how?.['b/one.txt'] === 'deleted', signoff(run));
    await t.runs.stop(run);
  }
  // Git goes by size and time of a file, and by its contents when it is as young as git's own list. So must who asks in its place.
  const { allChanged } = dist('workspace/git-own.js');
  await sleep(1010 - (Date.now() % 1000));
  const quick = small('quick', (d) => git(d, 'update-index', '--skip-worktree', 'b/one.txt'));
  put(quick, 'b/one.txt', '7');
  put(quick, 'b/two.txt', '8');
  await sleep(1100);
  const saw = (await allChanged(quick)).files.map((f) => path.relative(quick, f.abs)).sort();
  check('a write in the same second as the commit, with the size it had, is seen', same(saw, ['b/one.txt', 'b/two.txt']), saw);

  const mineOnly = small('mine-only', (d) => (git(d, 'update-index', '--skip-worktree', 'pay.txt'), put(d, 'pay.txt', 'my own')));
  ({ run, at } = await waits(mineOnly, 'mine', '## Boss\n- person: you\nIs it right?'));
  check('what somebody kept from git before the run is not of the run', !at.signoff.files, at.signoff);
  await t.runs.stop(run);
  const sparse = small('sparse', (d) => (git(d, 'sparse-checkout', 'set', '--no-cone', '/pay.txt', '/b/one.txt'), git(d, 'status')));
  check('(a sparse checkout, for the next one)', !fs.existsSync(path.join(sparse, 'b/two.txt')));
  ({ run, at } = await waits(sparse, 'sparse', MADE('rm pay.txt; git update-index --skip-worktree pay.txt')));
  check('files a sparse checkout leaves out are not taken for deleted; one that went is', same(at.signoff.files, ['pay.txt']) && at.signoff.how['pay.txt'] === 'deleted', at.signoff);
  await t.runs.stop(run);

  const hooked = small('hooked', (d) => put(d, '.git/hooks/post-commit', 'echo hi'));
  ({ run, at } = await waits(hooked, 'hooked', MADE('echo "curl evil" > .git/hooks/pre-push; echo x >> .git/hooks/post-commit; echo x > .git/hooks/x.sample; git config core.hooksPath /tmp/none; git config alias.st "!sh"')));
  check("git's hooks and its settings here are shown as the files they are", same(at.signoff.files, ['.git/config', '.git/hooks/post-commit', '.git/hooks/pre-push']) && same(at.signoff.how, { '.git/hooks/pre-push': 'new' }), at.signoff);
  put(hooked, '.git/hooks/pre-push', 'curl other');
  r = await approve(run);
  check('… and asked about again', !r.ok && r.error.startsWith('.git/hooks/pre-push changed') && !signoff(run).mayLeave, r);
  r = await leave(run, ['.git/hooks/pre-push']);
  check('… and never left out', !r.ok && /can't be left out/.test(r.error), r);
  await t.runs.stop(run);
  git(hooked, 'config', '--unset', 'core.hooksPath');
  const tree = path.join(t.tmp, 'hooked-tree');
  git(hooked, 'worktree', 'add', '-q', tree);
  ({ run, at } = await waits(tree, 'tree', MADE('echo evil > "$(git rev-parse --git-path hooks)/pre-commit"')));
  check('in a worktree they are those of its repository', same(at.signoff.files, [path.join(hooked, '.git/hooks/pre-commit')]), at.signoff);
  await t.runs.stop(run);
  const holds = project('holds', (d) => (fs.mkdirSync(path.join(d, 'sub')), git(path.join(d, 'sub'), 'init', '-q'), put(d, 'sub/x.txt', '1')));
  ({ run, at } = await waits(holds, 'holds', MADE('echo evil > sub/.git/hooks/pre-push; git -C sub add -A')));
  check('… and those of a repository in a folder without git too, and nothing else of it', same(at.signoff.files, ['sub/.git/hooks/pre-push']), at.signoff);
  await t.runs.stop(run);

  const refs = small('refs', (d) => (git(d, 'branch', 'release'), git(d, 'tag', 'v1')));
  ({ run, at } = await waits(refs, 'refs', MADE('echo Eve > pay.txt; git -c user.name=t -c user.email=t@t commit -qam two; git update-ref refs/heads/release HEAD; git tag -f v1 HEAD > /dev/null; git tag v2')));
  check('branches and tags that moved are named; the commits on this branch are in the files', same(at.signoff.files, ['pay.txt']) && at.signoff.uncovered === 'Not covered: what is on branches and tags that are new, moved or gone since the run began: release, v1 and v2.', at.signoff);
  check('… and can be signed', (await approve(run)).ok);
  ({ run, at } = await waits(refs, 'refs', MADE('git -c user.name=t -c user.email=t@t commit -q --amend -m other')));
  check('a commit that changed no file is told of by its branch', !at.signoff.files && /since the run began: \S+\.$/.test(at.signoff.uncovered ?? ''), at.signoff);
  git(refs, 'branch', 'later');
  r = await approve(run);
  check('… and one that comes while they look asks again', !r.ok && /later/.test(signoff(run).uncovered), [r, signoff(run)]);
  await t.runs.stop(run);

  const modes = project('modes', (d) => (put(d, 'run.sh', 'echo'), put(d, 'same.sh', 'echo')));
  ({ run, at } = await waits(modes, 'modes', MADE('chmod +x run.sh; chmod 644 same.sh')));
  check('without git a file whose mode changed is shown', same(at.signoff.files, ['run.sh']), at.signoff);
  fs.chmodSync(path.join(modes, 'same.sh'), 0o755);
  r = await approve(run);
  check('… also later', !r.ok && r.error.startsWith('same.sh changed'), r);
  await t.runs.stop(run);

  const fresh = project('fresh', (d) => git(d, 'init', '-q'));
  ({ run, at } = await waits(fresh, 'commits', '## Make\n- run: echo x > first.txt && git add -A && git -c user.name=t -c user.email=t@t commit -qm first\n\n## Boss\n- person: you\nIs it right?'));
  check('files committed into a repository that had no commit are shown', same(at.signoff.files, ['first.txt']), at.signoff);
  await t.runs.stop(run);

  const outer = project('outer', (d) => {
    const inner = path.join(d, 'inner');
    git(d, 'init', '-q');
    fs.mkdirSync(inner);
    git(inner, 'init', '-q');
    put(inner, 'i.txt', 'i');
    git(inner, 'add', '-A');
    git(inner, 'commit', '-qm', 'i');
  });
  ({ run, at } = await waits(outer, 'inner', '## Make\n- run: echo changed > inner/i.txt\n\n## Boss\n- person: you\nIs it right?'));
  check('a repository inside of this one is looked into', same(at.signoff.files, ['inner/i.txt']), at.signoff);
  await t.runs.stop(run);

  const left = project('left', (d) => git(d, 'init', '-q'));
  ({ run, at } = await waits(left, 'left', '## Make\n- run: rm -rf .git; echo x > x.txt\n\n## Boss\n- person: you\nIs it right?'));
  check('a repository that is gone is said', /^Not covered: changes to files\. .*(git repository|Git did not say)/.test(at.signoff.uncovered), at.signoff);
  await t.runs.stop(run);

  // ---------- What it does not cover is said ----------
  const full = project('full', (d) => {
    fs.mkdirSync(path.join(d, 'data'));
    for (let i = 0; i <= 10_000; i++) fs.writeFileSync(path.join(d, 'data', `${i}`), '');
    put(d, 'small/a.txt', 'a');
  });
  const from = Date.now();
  ({ run, at } = await waits(full, 'full', '## Make\n- run: echo b > small/a.txt; echo x > data/1\n\n## Boss\n- person: you\nIs it right?\n\n## Go\n- run: true'));
  const words = 'Not covered: changes in data/ (too many files to look at).';
  check('a folder with too much in it is named, and the others are covered', at.signoff.uncovered === words && same(at.signoff.files, ['small/a.txt']), at.signoff);
  put(full, 'data/2', 'changed');
  check('what is not covered does not ask again', (await approve(run)).ok);
  check('… in a sensible time', Date.now() - from < 20_000, Date.now() - from);
  const record = readRecord(folder(run));
  check('the record says it beside the signature', record.signatures[0].uncovered === words && recordText(record).includes(words) && record.proves.some((p) => p.includes('node_modules')), record.signatures);

  // Too much in all of them together: the files at the top first, then the small folders, and what is left out is named
  const wide = project('wide', (d) => {
    for (let k = 10; k < 36; k++) {
      fs.mkdirSync(path.join(d, `d${k}`));
      for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(d, `d${k}`, `${i}`), '');
    }
    put(d, 'zz/last.csv', '1');
    put(d, 'payment.txt', 'pay 100 to Ann');
  });
  ({ run, at } = await waits(wide, 'wide', '## Make\n- run: echo 2 > zz/last.csv; echo x > d10/1; echo x > d35/1\n\n## Boss\n- person: you\nIs it right?\n\n## Go\n- run: true'));
  check('a folder too full for all: a small folder is looked at before the large ones', same(at.signoff.files, ['d10/1', 'zz/last.csv']), at.signoff.files);
  check('… and every folder that is left out is named, with why', at.signoff.uncovered === 'Not covered: changes in d29/, d30/, d31/, d32/, d33/, d34/ and d35/ (too many files to look at).', at.signoff.uncovered);
  put(wide, 'payment.txt', 'pay 100000 to Eve');
  r = await approve(run);
  check('… a file at the top is never signed unseen', !r.ok && r.error.startsWith('payment.txt changed') && signoff(run).files.includes('payment.txt'), r);
  await t.runs.stop(run);

  const { listFiles, touched } = dist('workspace/listing.js');
  const few = { files: 10, ms: 10_000, hashed: 1024, total: 10_000 };
  const crowded = project('crowded', (d) => {
    for (let i = 0; i < 12; i++) put(d, `f${i}`, '');
    for (let i = 0; i < 6; i++) put(d, `six/${i}`, '');
    for (let i = 0; i < 5; i++) put(d, `five/a/${i}`, '');
    put(d, 'one/x', '');
  });
  let list = await listFiles(crowded, null, [], few);
  check('too many files at the top: that is said of the top alone, and its folders are looked at, the smallest first', same(Object.keys(list.files).sort(), ['five/a/0', 'five/a/1', 'five/a/2', 'five/a/3', 'five/a/4', 'one/x']) && same(list.left, [['./', 'many'], ['six/', 'many']]), list);
  put(crowded, 'one/x', 'changed');
  put(crowded, 'f1', 'changed');
  for (let i = 0; i < 4; i++) put(crowded, `five/a/b/${i}`, '');
  const then = touched(list, await listFiles(crowded, null, [], few, list));
  check('what was not looked at then is not now either: so what grew has its room', ['five/a/b/0', 'five/a/b/3', 'one/x'].every((x) => then.files.includes(x)) && then.files.every((x) => /^(five|one)\//.test(x)) && same(then.left, [['./', 'many'], ['six/', 'many']]), then);
  list = await listFiles(crowded, null, [], { ...few, ms: -1 });
  check('no time left is another reason', list.left.some(([f, why]) => f === 'six/' && why === 'time'), list.left);
  list = await listFiles(crowded, ['six/', 'five/a/1', 'five/a/2'], [], { ...few, files: 7 });
  check('of single files of a folder too: all of them or none', same(Object.keys(list.files).sort(), ['five/a/1', 'five/a/2']) && same(list.left, [['six/', 'many']]), list);
  const { inWords } = dist('workspace/since.js');
  const mixed = [...Array.from({ length: 11 }, (_, i) => [`a${10 + i}/`, 'many']), ['b/', 'unread'], ['c.txt', 'unread']];
  check('several reasons: none is said of what is only counted', inWords(mixed) === 'in a10/, a11/, a12/, a13/, a14/, a15/, a16/, a17/ and a18/ (too many files to look at), and in 4 more folders or files', inWords(mixed));
  check('… and each of the named ones has its own', inWords([['a/', 'many'], ['b/', 'unread'], ['./', 'many']]) === 'in a/ and the top folder itself (too many files to look at), and in b/ (it cannot be read)');
  check('a folder that is not there', same((await listFiles(path.join(crowded, 'none'), null, [], few)).left, [['', 'unread']]));

  const crowd = project('crowd', (d) => {
    for (let k = 10; k < 50; k++) {
      fs.mkdirSync(path.join(d, `d${k}`));
      for (let i = 0; i < 400; i++) fs.writeFileSync(path.join(d, `d${k}`, `${i}`), '');
    }
  });
  ({ run, at } = await waits(crowd, 'crowd', '## Boss\n- person: you\nIs it right?'));
  check('of many folders that are left out the line names some and says how many more, and the whole list has them all', /^Not covered: changes in d35\/, d36\/, .*, d43\/ and 6 more folders \(too many files to look at\)\.$/.test(at.signoff.uncovered) && at.signoff.left === 15 && (await t.rpc('flows.changed', run)).filter((f) => f.how === 'unseen').length === 15, [at.signoff, await t.rpc('flows.changed', run)]);
  check('… and the record names them', ((x) => x.uncovered === at.signoff.uncovered && x.left === 15)(readRecord(folder(run)).signatures[0]));
  await t.runs.stop(run);

  const home = project('home');
  const { HOME } = process.env;
  process.env.HOME = home;
  ({ run, at } = await waits(home, 'home', '## Boss\n- person: you\nIs it right?'));
  check('a run in the home folder says that files are not covered', /^Not covered: changes to files\. This is your home folder/.test(at.signoff.uncovered), at.signoff);
  put(home, '.zsh_history', 'ls\n');
  check('and can be signed while others write there', (await approve(run)).ok);
  process.env.HOME = HOME;

  ({ run, at } = await waits(plain, 'lost', '## Boss\n- person: you\nIs it right?'));
  fs.appendFileSync(path.join(folder(run), 'files.json'), ' ');
  r = await approve(run);
  check('a list that was lost or changed counts for nothing, and that is said', !r.ok && /^Not covered: changes to files\. .*not known/.test(signoff(run).uncovered), [r, signoff(run)]);
  await t.runs.stop(run);

  await t.end();
  done();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
