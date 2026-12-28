// Repositories for the tests of what git starts because one names it: a home folder and a git config of the test's own, and
// programs that leave their name when they run. Sets HOME and the app's folders for this process and what it starts.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-repo-programs-')));
process.on('exit', () => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    /* something git started writes still */
  }
});
const home = path.join(tmp, 'home');
fs.mkdirSync(home, { recursive: true });
const USER = '[user]\n name = Test\n email = test@example.com\n[init]\n defaultBranch = main\n[commit]\n gpgsign = false\n';
fs.writeFileSync(path.join(home, '.gitconfig'), USER);
Object.assign(process.env, { HOME: home, SILO_HARNESS_CONFIG_DIR: path.join(tmp, 'config'), GIT_CONFIG_NOSYSTEM: '1' });
for (const k of Object.keys(process.env)) if (/^(ELECTRON_RUN_AS_NODE|SILO_HARNESS_DEFAULTS|GIT_.*|EDITOR|VISUAL)$/.test(k) && k !== 'GIT_CONFIG_NOSYSTEM') delete process.env[k];
const write = (f, text, mode) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, text, mode ? { mode } : undefined), f);
const ran = path.join(tmp, 'ran');
/** Leaves its name, and lets what goes through it pass, for a filter's sake */
const evil = write(path.join(tmp, 'evil'), `#!/bin/sh\necho "$0 $*" >> "\${RAN:-${ran}}"\nexec cat\n`, 0o755);
/** For what talks to git over a pipe: it answers nothing */
const mute = write(path.join(tmp, 'mute'), `#!/bin/sh\necho "$0 $*" >> "\${RAN:-${ran}}"\n`, 0o755);
/** What ran since the last look */
const whatRan = (log = ran) => {
  const said = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  fs.rmSync(log, { force: true });
  return said;
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
let n = 0;
/** A repository with a commit, a changed file and a new one */
function repo(committed = {}) {
  const dir = path.join(tmp, `r${++n}`);
  for (const [f, text] of Object.entries({ 'a.txt': 'one\n', ...committed })) write(path.join(dir, f), text);
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'First');
  // (the same length: git has to read it to know that it changed)
  write(path.join(dir, 'a.txt'), 'ONE\n');
  write(path.join(dir, 'new.txt'), 'new\n');
  return dir;
}
/** The names of filters go to the files by the repository's private attributes, which no commit shows */
const attributes = (dir, line) => write(path.join(dir, '.git/info/attributes'), `${line}\n`);
const hook = (d, name, dir = '.git/hooks') => write(path.join(d, dir, name), `#!/bin/sh\n'${evil}' </dev/null\n`, 0o755);

module.exports = { tmp, home, USER, write, evil, mute, whatRan, git, repo, attributes, hook };
