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
  check('so is one that came or went meanwhile', !r.ok && r.error.startsWith('out/run.csv and late.txt changed'), r);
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
  check('in git also the files it ignores are shown, and one that is gone which git never had', same(at.signoff.files, ['notes.txt', 'out/run.csv', 'payment.txt']) && !at.signoff.uncovered, at.signoff);
  put(repo, 'out/run.csv', 'pay 100000 to Eve');
  r = await approve(run);
  check('an ignored one that changed since is asked about again', !r.ok && r.error.startsWith('out/run.csv changed'), r);
  check('… and can be signed', (await approve(run)).ok);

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
