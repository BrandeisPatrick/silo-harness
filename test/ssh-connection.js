// The one connection to another machine (src/main/machines/ssh.ts), against a real sshd: its socket's path stays within what
// a Mac allows, a command stopped while it waits for its turn never runs, and the idle close spares what is in use (a Terminal
// tab, a long transfer). The 15 idle minutes are 1.5 s here. Skipped where no sshd can run.
// Run: npm run build && node test/ssh-connection.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const later = global.setTimeout;
const IDLE = 1500;
global.setTimeout = Object.assign((f, ms, ...a) => later(f, ms === 15 * 60_000 ? IDLE : ms, ...a), later);
const { closeMachines, diskOf, machine } = require(path.join(projectDir, 'dist/main/machines'));
const { TerminalManager } = require(path.join(projectDir, 'dist/main/tools/terminal-manager.js'));
const { startSshd } = require('./support/sshd.js');
const { check, done, eventually, sleep } = require('./support/check.js');

const socketOf = (m) => /^ControlPath="(.*)"$/.exec(m.argv([]).find((a) => a.startsWith('ControlPath=')))[1];
/** What macOS allows a socket's path, its closing NUL aside; ssh first makes it under a name with 17 characters more */
const fits = (socket) => Buffer.byteLength(socket) + 17 <= 103;

(async () => {
  const sshd = await startSshd({ hosts: ['box', 'far'] });
  if (!sshd) return process.exit(0);
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-ssh-test-')));

  // ---- The socket's path ----
  const before = process.env.TMPDIR;
  for (const [what, name] of [['a long TMPDIR', 'l'.repeat(90)], ['one that is long in bytes', 'ü'.repeat(40)]]) {
    process.env.TMPDIR = path.join(tmp, name);
    fs.mkdirSync(process.env.TMPDIR);
    const m = machine('box');
    const r = await m.run('echo there', { timeout: 5000 }).catch((e) => e.message);
    const dir = path.dirname(socketOf(m));
    check(`${what}: the connection works, its socket in a folder of its own under /tmp`, r.stdout === 'there\n' && dir.startsWith('/tmp/') && fits(socketOf(m)) && (fs.statSync(dir).mode & 0o777) === 0o700, { r, socket: socketOf(m) });
    closeMachines();
    check('… which is gone after it', !fs.existsSync(dir));
  }
  process.env.TMPDIR = path.join(tmp, 's');
  fs.mkdirSync(process.env.TMPDIR);
  const box = machine('box');
  await box.run('true', { timeout: 5000 });
  check('otherwise it is in TMPDIR', socketOf(box).startsWith(process.env.TMPDIR + path.sep) && fits(socketOf(box)), socketOf(box));
  box.close();
  fs.rmSync(path.dirname(socketOf(box)), { recursive: true });
  const back = await box.run('echo back', { timeout: 5000 }).catch((e) => e.message);
  check('a folder that was cleaned away meanwhile (macOS does that) is made again', back.stdout === 'back\n', back);
  if (before === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = before;

  // ---- Stop, while a command waits for its turn (7 at a time) ----
  const ran = (n) => fs.existsSync(path.join(tmp, n));
  const release = path.join(tmp, 'release');
  const busy = Array.from({ length: 7 }, () => box.run(`while [ ! -e '${release}' ]; do sleep 0.05; done`, { timeout: 20_000 }));
  await sleep(300);
  const stop = new AbortController();
  const waiting = box.run(`touch '${path.join(tmp, 'stopped')}'`, { timeout: 9000, signal: stop.signal });
  const next = box.run(`touch '${path.join(tmp, 'next')}'; echo next`, { timeout: 9000 });
  const late = new AbortController();
  const atOnce = box.run(`touch '${path.join(tmp, 'late')}'`, { timeout: 9000, signal: late.signal });
  await sleep(100);
  stop.abort();
  const s = await Promise.race([waiting, sleep(1000)]);
  check('a waiting command that is stopped answers at once', s?.stopped === 'signal' && s.code === null, s ?? 'nothing for 1 s');
  fs.writeFileSync(release, '');
  await Promise.all(busy);
  check('… and never runs; the one behind it does', (await next).stdout === 'next\n' && !ran('stopped'));
  late.abort();
  await atOnce;
  const seven = await Promise.all(Array.from({ length: 8 }, (_, i) => box.run(`echo ${i}`, { timeout: 5000 })));
  check('… and no turn is lost by it', seven.map((r) => r.stdout.trim()).join('') === '01234567');
  const already = await box.run(`touch '${path.join(tmp, 'already')}'`, { timeout: 5000, signal: AbortSignal.abort() });
  check('one stopped before it began does not run', already.stopped === 'signal' && !ran('already'));

  // ---- What counts as use ----
  const open = (m) => fs.existsSync(socketOf(m));
  const tabs = new TerminalManager({ dataDir: path.join(tmp, 'zsh'), cwd: () => `/ssh:box:${tmp}`, shell: '/bin/bash' });
  const tab = tabs.create(100, 30);
  await sleep(500);
  tabs.write(tab.id, 'i=0; while :; do i=$((i+1)); echo tick $i; sleep 0.2; done\r');
  await sleep(IDLE * 2.5);
  check('a Terminal tab there keeps the connection while no command runs', open(box) && tabs.get(tab.id).exitCode === undefined && /tick/.test(await tabs.read(tab.id, 5)), tabs.get(tab.id));
  tabs.close(tab.id);
  check('… and once it is closed the connection goes after its idle time', open(box) && (await eventually(() => !open(box), IDLE * 3)));
  const own = tabs.create(100, 30);
  await sleep(300);
  tabs.write(own.id, 'exit\r');
  await eventually(() => tabs.get(own.id).exitCode !== undefined, 5000);
  await box.run('true', { timeout: 5000 });
  check('… also after one whose shell ended by itself', await eventually(() => !open(box), IDLE * 3));
  tabs.closeAll();

  // A read that takes long: the server there cannot open a pipe until somebody writes to it (and then says that it is no file)
  const pipe = path.join(tmp, 'pipe');
  execFileSync('mkfifo', [pipe]);
  const { disk } = diskOf(`/ssh:far:${tmp}`);
  await disk.stat(tmp);
  const slow = disk.read(pipe).then(() => 'read', (e) => e.message);
  await sleep(IDLE * 2.5);
  fs.closeSync(fs.openSync(pipe, 'w'));
  check('a file asked for keeps it too, until the answer comes from there', /failed there/.test(await slow), await slow);
  check('… and not after that', await eventually(() => !open(machine('far')), IDLE * 3));

  closeMachines();
  sshd.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
  done();
})().catch((e) => {
  console.log('FAIL', e.stack);
  process.exit(1);
});
