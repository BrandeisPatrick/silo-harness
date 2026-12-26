// `silo .` and `silo <folder>` open the window with that folder, in the space the folder belongs to, and any other word
// the command does not know is answered with what to type instead. A stand-in for Electron writes down what it was
// started with, so no window opens here (test/live/silo-open.js opens one).
// Run: npm run build && node test/silo-open.js
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectDir = path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const { folderAsked } = require(path.join(projectDir, 'dist/main/platform/index.js'));
const { launchOf } = require(path.join(projectDir, 'dist/main/spaces/index.js'));

const cli = path.join(projectDir, 'bin/silo.js');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-open-')));
const at = (...p) => path.join(tmp, ...p);
for (const d of ['home', 'web shop/src', 'acme', 'both', 'run', 'exec', 'data']) fs.mkdirSync(at(d), { recursive: true });
fs.writeFileSync(at('README.md'), '# Read\n');

// Electron's own package says where its program is, also in a folder that is named to it
const fake = at('electron', fs.readFileSync(path.join(projectDir, 'node_modules/electron/path.txt'), 'utf8'));
const told = at('told.json');
fs.mkdirSync(path.dirname(fake), { recursive: true });
fs.writeFileSync(fake, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(told)} + '.new', JSON.stringify(process.argv.slice(2)));\nrequire('node:fs').renameSync(${JSON.stringify(told)} + '.new', ${JSON.stringify(told)});\n`, { mode: 0o755 });

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SILO|OPEN_HARNESS|XDG_|ELECTRON_)/.test(k)));
Object.assign(env, { HOME: at('home'), ELECTRON_OVERRIDE_DIST_PATH: at('electron') });
const silo = (args, o = {}) => {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: o.cwd ?? tmp, env: { ...env, ...o.env }, encoding: 'utf8', input: '' });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
/** What the window was started with, after the checkout's own folder; null when none was */
const started = (wait = 5000) => {
  for (const end = Date.now() + wait; Date.now() < end; ) {
    if (fs.existsSync(told)) {
      const args = JSON.parse(fs.readFileSync(told, 'utf8'));
      fs.rmSync(told);
      return args.slice(1);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  }
  return null;
};
const opens = (label, args, want, o) => {
  const r = silo(args, o);
  const got = started();
  check(label, r.code === 0 && same(got, want), { ...r, got });
  return r;
};
const says = (label, args, words, o) => {
  const r = silo(args, o);
  check(label, r.code === 2 && words.every((w) => (w instanceof RegExp ? w.test(r.err) : r.err.includes(w))) && r.err.split('\n').length === 1 && started(150) === null, r);
};

// ---------- A folder ----------
opens('silo . opens the window with the folder it is typed in', ['.'], [`--folder=${at('web shop')}`], { cwd: at('web shop') });
opens('… and says nothing, as it did what it was told', ['web shop/src'], [`--folder=${at('web shop/src')}`]);
opens('a folder by its name, with a slash at its end', ['acme/'], [`--folder=${at('acme')}`]);
opens('… from the folder above', ['..'], [`--folder=${tmp}`], { cwd: at('acme') });
opens('a folder called like a command, by its path', ['./run'], [`--folder=${at('run')}`]);
opens('… and one called like a habit of another tool by its name: it is there', ['exec'], [`--folder=${at('exec')}`]);
const j = opens('--json says which', ['.', '--json'], [`--folder=${tmp}`]);
check('…', same(JSON.parse(j.out || '{}'), { ok: true, folder: tmp, space: null }), j.out);
says('a folder that is not there', ['./nope'], ['There is no folder', at('nope')]);
says('a file is none', ['README.md'], ['README.md is a file', 'silo .']);
says('one at a time', ['acme', 'both'], ['one folder']);

// ---------- In the right space ----------
check('two spaces', [silo(['space', 'new', 'acme']), silo(['space', 'new', 'globex'])].every((r) => r.code === 0));
const works = (space, ...dirs) => {
  const file = at('home/.silo-harness/spaces', space, 'data/folders.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ folders: dirs }));
};
// (a folder in the system's temp folder is nobody's: the spaces work in folders under this home)
const work = (...p) => at('home/work', ...p);
for (const d of ['acme/api', 'both', 'mine']) fs.mkdirSync(work(d), { recursive: true });
works('acme', work('acme'), work('both'));
works('globex', work('both'));
const inAcme = opens("a folder a space works in opens in that space's window", ['.'], ['--space=acme', `--folder=${work('acme/api')}`], { cwd: work('acme/api') });
check('… which is said', /space acme/.test(inAcme.out), inAcme.out);
opens('one that none works in opens outside every space', [work('mine')], [`--folder=${work('mine')}`]);
says('one that two work in: which?', [work('both')], ['acme', 'globex', '--space']);
opens('--space says it', ['--space', 'globex', work('both')], ['--space=globex', `--folder=${work('both')}`]);
opens('… and SILO_SPACE', [work('mine')], ['--space=globex', `--folder=${work('mine')}`], { env: { SILO_SPACE: 'globex' } });
opens('--space alone opens its window, as before', ['--space', 'acme'], ['--space=acme']);

// ---------- Any other word ----------
says('a command that is spelled wrong: the nearest one', ['dotcor'], ['unknown command "dotcor"', 'silo doctor']);
says('… of another', ['provder', 'list'], ['silo provider']);
says('a sentence is for silo run', ['fix the login test'], [`silo run 'fix the login test'`]);
says('… without quotes too', ['fix', "the user's", 'test'], [`silo run 'fix the user'\\''s test'`]);
says('-p, as in Claude Code', ['-p', 'why does it fail?'], [`silo run 'why does it fail?'`]);
says('… and --print', ['--print', 'why does it fail?'], ['silo run']);
says('exec, as in Codex', ['exec', 'fix it'], [`silo run 'fix it'`], { cwd: at('acme') });
says('mcp', ['mcp', 'add', 'x'], ['Settings → MCP servers']);
says('login', ['login'], ['silo provider add']);
says('resume', ['resume'], ['silo run --resume last']);
says('a word like none of them: what there is', ['frobnicate'], ['unknown command "frobnicate"', 'silo --help', "silo run"]);
const none = silo([]);
check('silo alone is the help still', none.code === 0 && /^Usage: silo/m.test(none.out) && /silo <folder>/.test(none.out), none.out.slice(0, 200));

// ---------- What the app is told ----------
const mac = '/Applications/Silo Harness.app/Contents/MacOS/Silo Harness';
check('on a Mac through open, the folder after the space', same(launchOf('acme', { exe: mac, platform: 'darwin', folder: '/w/web shop' }).args, ['-n', '-a', '/Applications/Silo Harness.app', '--args', '--space=acme', '--folder=/w/web shop']));
check('the app reads it', folderAsked(['/x/electron', '/repo', '--space=acme', `--folder=${at('acme')}`]) === at('acme') && folderAsked(['/x/electron', '/repo']) === null);
check('… and takes no folder that is not there, no file and no path that is not whole', [at('nope'), at('README.md'), 'acme', ''].every((f) => folderAsked([`--folder=${f}`]) === null));

fs.rmSync(tmp, { recursive: true, force: true });
done();
