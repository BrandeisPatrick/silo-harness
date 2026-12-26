// What a signature covers (src/main/flows/signature.ts, workspace/since.ts, workspace/listing.ts): the files a command of
// the run wrote, in a folder without git, in git, and those git ignores. One that changed after it was shown is asked about
// again, by name; what is not covered is said in words. Run: npm run build && node test/flows-covers.js
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { flowApp, dist } = require('./support/flow-app.js');
const { check, done, same } = require('./support/check.js');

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
  const words = 'Not covered: changes to files in data/. There is too much to look at, or it cannot be read.';
  check('a folder with too much in it is named, and the others are covered', at.signoff.uncovered === words && same(at.signoff.files, ['small/a.txt']), at.signoff);
  put(full, 'data/2', 'changed');
  check('what is not covered does not ask again', (await approve(run)).ok);
  check('… in a sensible time', Date.now() - from < 20_000, Date.now() - from);
  const record = readRecord(folder(run));
  check('the record says it beside the signature', record.signatures[0].uncovered === words && recordText(record).includes(words) && record.proves.some((p) => p.includes('node_modules')), record.signatures);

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
