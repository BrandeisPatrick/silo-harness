// Live check that a commit stays with its session: "Commit and open pull request" in one project, whose pre-commit hook
// takes a while, and a click on the session of another project meanwhile. The first is committed, pushed and gets its
// pull request; the other project's branch, pull requests and open commit form are left alone. GitHub's tool is a
// stand-in, the remotes are folders. With the mock model.
// Run: npm run build && node test/live/commit-switch.js [screenshot-dir]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { launch, checker, until } = require('./rig.js');

const q = JSON.stringify;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const { check, done } = checker();
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oa-commit-switch-')));
  const make = (name) => {
    const dir = path.join(base, name);
    const remote = path.join(base, `${name}.git`);
    fs.mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.name', 'T');
    git(dir, 'config', 'user.email', 't@example.com');
    fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', `first ${name}`);
    git(base, 'clone', '-q', '--bare', dir, remote);
    git(dir, 'remote', 'add', 'origin', remote);
    git(dir, 'fetch', '-q', 'origin');
    git(dir, 'remote', 'set-url', 'origin', `https://github.com/acme/${name}.git`);
    git(dir, 'remote', 'set-url', '--push', 'origin', remote);
    return { dir, remote };
  };
  const atlas = make('atlas');
  const zephyr = make('zephyr');
  const go = path.join(base, 'go');
  fs.writeFileSync(path.join(atlas.dir, 'README.md'), '# atlas\n\nChanged.\n');
  // The hook waits for the test (20 s at most)
  fs.writeFileSync(path.join(atlas.dir, '.git/hooks/pre-commit'), `#!/bin/sh\ni=0\nwhile [ ! -f ${q(go)} ] && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done\n`, { mode: 0o755 });
  git(zephyr.dir, 'switch', '-q', '-c', 'private-experiment');
  fs.writeFileSync(path.join(zephyr.dir, 'secret-idea.md'), 'not ready\n');
  git(zephyr.dir, 'add', '-A');
  git(zephyr.dir, 'commit', '-qm', 'Not ready to show anyone');
  fs.writeFileSync(path.join(zephyr.dir, 'README.md'), '# zephyr\n\nmore\n');
  const log = path.join(base, 'gh.log');
  const gh = path.join(base, 'gh');
  fs.writeFileSync(gh, `#!${process.execPath}\nconst a = process.argv.slice(2);\nrequire('fs').appendFileSync(${q(log)}, process.cwd() + ' ' + JSON.stringify(a) + '\\n');\nif (a[1] === 'list') console.log('[]');\nelse if (a[1] === 'create') console.log('https://github.com/acme/atlas/pull/12');\nelse process.exit(1);\n`, { mode: 0o755 });
  const ghCalls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.includes('"create"'));

  const app = await launch({ mode: 'bypass', mock: true, project: zephyr.dir, size: { width: 1440, height: 900 }, env: { SILO_HARNESS_GH: gh } });
  const ev = (js) => app.evaluate(js);
  const active = () => ev(`document.querySelector('.session-item.active')?.dataset.id ?? null`);
  const open = async (id) => {
    await app.click(`.session-item[data-id="${id}"]`);
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id === ${q(id)}`, 5000, 'the session on screen');
    await app.settle();
  };
  const openForm = async () => {
    await app.waitFor(`document.querySelector('.commit-open')?.getBoundingClientRect().height > 0`, 10_000, 'the Commit button');
    await app.click('.commit-open');
    await app.waitFor(`document.querySelector('.commit-form')?.hidden === false`, 5000, 'the commit form');
  };
  try {
    await app.send('Work in zephyr');
    await app.waitIdle(15_000);
    const Z = await active();
    await app.click('#new-session-btn');
    await app.waitFor(`document.querySelector('.session-item.active')?.dataset.id !== ${q(Z)}`, 5000, 'the new session');
    await ev(`oc.setConfig({ workingDirectory: ${q(atlas.dir)} })`);
    await app.send('Work in atlas');
    await app.waitIdle(15_000);
    const A = await active();
    await app.key('d', { meta: true, shift: true });
    await openForm();
    await app.fill('#commit-message', 'Change the readme of atlas');
    await app.fill('#commit-branch', 'silo/readme');
    await app.click('.commit-pr');
    await app.waitFor(`document.querySelector('#commit-message').readOnly || document.querySelector('.commit-go').disabled`, 5000, 'the commit to start');

    await open(Z);
    await openForm();
    await app.fill('#commit-message', 'My careful message for zephyr');
    await app.screenshot(path.join(shots, 'commit-switch-other.png'));
    fs.writeFileSync(go, '');
    await until(() => ghCalls().length > 0, 20_000).catch(() => undefined);
    await app.settle();
    check('the commit is made in its own project', git(atlas.dir, 'log', '--format=%s', '-1') === 'Change the readme of atlas');
    check('its branch is pushed', git(atlas.remote, 'branch', '--format=%(refname:short)').split('\n').includes('silo/readme'));
    check('… and the pull request is for it', ghCalls().length === 1 && ghCalls()[0].startsWith(atlas.dir) && ghCalls()[0].includes('silo/readme'), ghCalls());
    check("the other project's private branch stays private", !git(zephyr.remote, 'branch', '--format=%(refname:short)').includes('private-experiment'));
    const form = await ev(`({ open: !document.querySelector('.commit-form').hidden, message: document.querySelector('#commit-message').value, off: document.querySelector('#commit-message').readOnly })`);
    check('the commit form open there stays as it was', form.open && form.message === 'My careful message for zephyr' && !form.off, form);
    check('nothing about it is said in the other session', !/pull request|Committed/i.test(await ev(`document.querySelector('#messages').innerText + (document.querySelector('.commit-bar')?.hidden ? '' : document.querySelector('.commit-bar .du-said').textContent)`)));
    await open(A);
    await app.waitFor(`/pull request #12/i.test(document.querySelector('#messages').innerText)`, 5000, 'the line about the pull request').catch(() => undefined);
    const said = await ev(`document.querySelector('#messages').innerText`);
    check('the session it belongs to says what became of it', /pull request #12/i.test(said), said);
    await app.screenshot(path.join(shots, 'commit-switch-own.png'));
    check('no page errors', app.errors().length === 0, app.errors());
  } catch (err) {
    check(`crashed: ${err.stack ?? err}`, false);
    await app.screenshot(path.join(shots, 'crash.png')).catch(() => undefined);
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
  console.log(`\nScreenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
