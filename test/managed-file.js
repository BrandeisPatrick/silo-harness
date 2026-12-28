// The managed settings an organisation puts on a Mac (src/main/config/managed-file.ts): which file is believed, what makes one
// useless, that nothing in the environment moves it, and that the tests' own place cannot be used in a copy given to
// anybody. Run: npm run build && node test/managed-file.js
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, done } = require('./support/check.js');
const managed = require('./support/managed.js');

const root = process.argv[2] || path.join(__dirname, '..');
const FILE = path.join(root, 'dist', 'main', 'config', 'managed-file.js');
const { managedFile, readManaged, useManagedPlace } = require(FILE);
const REAL = process.platform === 'darwin' ? '/Library/Application Support/Silo Harness/managed-settings.json' : '/etc/silo-harness/managed-settings.json';
const me = process.getuid();

check('the file has one place on each system', managedFile() === REAL, managedFile());

const org = managed.place(root);
const read = () => readManaged();
const broken = (want) => {
  const r = read();
  return r.state === 'broken' && want.test(r.reason);
};

check('no file: nothing is managed', read().state === 'none');
org.write({ maxTurns: 5 });
let r = read();
check('the file is read', r.state === 'ok' && r.files.length === 1 && r.files[0].data.maxTurns === 5 && r.file === org.file, r);
check('its hash is the file\'s own SHA-256', r.hash === crypto.createHash('sha256').update(fs.readFileSync(org.file)).digest('hex'));
check('asked again, it is the same answer until the file changes', read() === r);
org.part('20-second', { maxTurns: 7 });
org.part('10-first', { maxTurns: 6 });
fs.writeFileSync(path.join(org.dir, 'managed-settings.d', 'notes.txt'), 'not one');
fs.writeFileSync(path.join(org.dir, 'managed-settings.d', '.hidden.json'), 'not one');
r = read();
check('the parts beside it follow in the order of their names', r.state === 'ok' && r.files.map((f) => f.data.maxTurns).join() === '5,6,7', r);
fs.rmSync(org.file);
check('parts alone count too', read().files?.length === 2);
fs.rmSync(path.join(org.dir, 'managed-settings.d'), { recursive: true });
check('gone again: nothing is managed', read().state === 'none');

// ---------- What makes it useless ----------
org.write('{ "maxTurns": ');
check('not JSON', broken(/^is not valid JSON/), read());
org.write('[1]');
check('not an object', broken(/must hold a JSON object/), read());
org.write({ a: 1 });
fs.chmodSync(org.file, 0o666);
check('others may write it', broken(/can be changed by others/), read());
fs.chmodSync(org.file, 0o664);
check('… a group too', broken(/can be changed by others/), read());
fs.chmodSync(org.file, 0o644);
check('put right, it is read', read().state === 'ok');
fs.chmodSync(org.dir, 0o775);
check('others may write its folder', broken(/can be changed by others/) && read().file === org.dir, read());
fs.chmodSync(org.dir, 0o755);

useManagedPlace({ dir: org.dir, owner: me + 1 });
check('it belongs to somebody else', broken(/does not belong to/), read());
useManagedPlace({ dir: org.dir, owner: me });

const elsewhere = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mf-')), 'mine.json');
fs.writeFileSync(elsewhere, '{}');
fs.rmSync(org.file);
fs.symlinkSync(elsewhere, org.file);
check('it is a link', broken(/is a link/), read());
fs.rmSync(org.file);
fs.symlinkSync(path.join(org.dir, 'nowhere'), org.file);
check('… to nothing, which is no way to hide it either', broken(/is a link/), read());
fs.rmSync(org.file);
fs.mkdirSync(org.file);
check('it is a folder', broken(/is not a file/), read());
org.write({ a: 1 });
const linked = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mf-')), 'org');
fs.symlinkSync(org.dir, linked);
useManagedPlace({ dir: linked, owner: me });
check('its folder is a link', broken(/is a link/) && read().file === linked, read());
useManagedPlace({ dir: org.dir, owner: me });

org.part('30-bad', '{');
check('one part that does not parse stops them all', broken(/is not valid JSON/) && read().file.endsWith('30-bad.json'), read());
org.part('30-bad', {});
fs.chmodSync(path.join(org.dir, 'managed-settings.d'), 0o777);
check('others may add parts', broken(/can be changed by others/) && read().file.endsWith('managed-settings.d'), read());
fs.rmSync(path.join(org.dir, 'managed-settings.d'), { recursive: true });
fs.symlinkSync(path.dirname(elsewhere), path.join(org.dir, 'managed-settings.d'));
check('the folder of parts is a link', broken(/is a link/), read());
fs.rmSync(path.join(org.dir, 'managed-settings.d'));
if (me !== 0) {
  fs.chmodSync(org.file, 0o000);
  check('it cannot be read', broken(/could not be read/), read());
  fs.chmodSync(org.file, 0o644);
}
check('and back to the one file', read().state === 'ok');

// Root's own file that a person's own rights let them write (a Mac's list of rights beside the mode; here, a mode)
if (me === 0) {
  // As another user: root's file and folder, which that user cannot write
  const script = `process.setgroups([]); process.setgid(65534); process.setuid(65534);
    const f = require(${JSON.stringify(FILE)}); f.useManagedPlace({ dir: ${JSON.stringify(org.dir)}, owner: 0 });
    const r = f.readManaged(); console.log(r.state, r.reason ?? '');`;
  // (that user must be able to walk there)
  for (let d = org.dir; d !== '/'; d = path.dirname(d)) if (!(fs.statSync(d).mode & 1)) fs.chmodSync(d, fs.statSync(d).mode | 0o11);
  const other = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  check("root's file holds for every other user", /^ok/.test(other.stdout), other.stdout + other.stderr);
}

// ---------- Nothing moves it ----------
org.end();
check('the real place again', managedFile() === REAL);
const places = {};
for (const name of ['SILO_HARNESS_CONFIG_DIR', 'OPEN_HARNESS_CONFIG_DIR', 'SILO_HARNESS_USER_DATA', 'SILO_HARNESS_DEFAULTS', 'SILO_HARNESS_MANAGED', 'SILO_HARNESS_MANAGED_DIR', 'SILO_HARNESS_MANAGED_SETTINGS', 'SILO_MANAGED_SETTINGS', 'HOME', 'XDG_CONFIG_HOME', 'XDG_CONFIG_DIRS', 'SILO_TEST_MANAGED_DIR', 'SILO_TEST_MANAGED_ROOT']) places[name] = org.dir;
const from = execFileSync(process.execPath, ['-e', `console.log(require(${JSON.stringify(FILE)}).managedFile())`], { env: { ...process.env, ...places }, cwd: org.dir, encoding: 'utf8' }).trim();
check('no variable moves it, nor the folder it is asked from', from === REAL, from);
const text = fs.readFileSync(path.join(root, 'src/main/config/managed-file.ts'), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
check('it reads no variable at all, nor the home folder', !/process\.env|homedir|envVar|configDir/.test(text));
const used = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, e.name);
    if (e.isDirectory()) walk(at);
    else if (/\.(ts|js)$/.test(e.name) && /useManagedPlace|SILO_TEST_MANAGED/.test(fs.readFileSync(at, 'utf8'))) used.push(path.relative(root, at));
  }
};
walk(path.join(root, 'src'));
walk(path.join(root, 'bin'));
check('nothing in the app calls for another place', used.join() === path.join('src', 'main', 'config', 'managed-file.ts'), used);

// The app as it is packed: what package.json lists, and the silo package. Neither has the tests, so neither takes another place.
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
check('the packed app holds no tests', !pkg.build.files.some((f) => /test|^\*\*/.test(f)) && !/['"]test/.test(fs.readFileSync(path.join(root, 'scripts', 'cli-package.js'), 'utf8')), pkg.build.files);
const packed = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-packed-'));
fs.cpSync(path.join(root, 'dist', 'main'), path.join(packed, 'dist', 'main'), { recursive: true });
fs.copyFileSync(path.join(root, 'package.json'), path.join(packed, 'package.json'));
const tried = spawnSync(process.execPath, ['-e', `const f = require(${JSON.stringify(path.join(packed, 'dist/main/config/managed-file.js'))}); try { f.useManagedPlace({ dir: ${JSON.stringify(org.dir)}, owner: ${me} }); } catch (e) { console.log(e.message); } console.log(f.managedFile());`], { encoding: 'utf8' });
check("in it the tests' place is refused", tried.stdout.trim() === `The place of the managed settings is fixed.\n${REAL}`, tried.stdout + tried.stderr);
const preloaded = spawnSync(process.execPath, ['-e', `console.log(require(${JSON.stringify(path.join(packed, 'dist/main/config/managed-file.js'))}).managedFile())`], { encoding: 'utf8', env: { ...org.env(), SILO_TEST_MANAGED_ROOT: packed } });
check("… and the tests' own file can do nothing there", /is fixed/.test(preloaded.stderr) && preloaded.status !== 0, preloaded.stderr);
done();
