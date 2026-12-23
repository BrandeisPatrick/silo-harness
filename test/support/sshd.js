// A real sshd for the SSH tests: this machine reached as another one, on a port of its own, as the user who runs the test.
// Its keys, known hosts and ssh config are in a temp folder; nobody's ~/.ssh is read or written. Null when it cannot run here.

const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const SSHD = ['/usr/sbin/sshd', '/usr/local/sbin/sshd', '/opt/homebrew/sbin/sshd'].find((p) => fs.existsSync(p));
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** `hosts`: names it answers to. Sets SILO_HARNESS_SSH_CONFIG for this process and what it starts. */
async function startSshd({ hosts = ['box'], env = {} } = {}) {
  if (!SSHD) return null;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silo-sshd-')));
  const at = (n) => path.join(dir, n);
  const keygen = (file, ...more) => execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', file, ...more]);
  keygen(at('host'));
  keygen(at('me'));
  keygen(at('stranger'));
  fs.copyFileSync(at('me.pub'), at('authorized'));
  const port = await freePort();
  const sftp = ['/usr/lib/openssh/sftp-server', '/usr/libexec/sftp-server', '/usr/libexec/openssh/sftp-server', '/usr/lib/ssh/sftp-server'].find((p) => fs.existsSync(p));
  const conf = (more = '') => `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${at('host')}\nAuthorizedKeysFile ${at('authorized')}\nPidFile none\nStrictModes no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n${process.getuid() === 0 ? '' : 'UsePAM no\n'}${sftp ? `Subsystem sftp ${sftp}\n` : 'Subsystem sftp internal-sftp\n'}${Object.keys(env).length ? `SetEnv ${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ')}\n` : ''}${more}`;
  fs.writeFileSync(at('sshd_config'), conf());
  fs.writeFileSync(at('known'), hosts.map((h) => `[127.0.0.1]:${port},${h} ${fs.readFileSync(at('host.pub'), 'utf8')}`).join(''));
  fs.writeFileSync(at('empty'), '');
  const entry = (name, more) => `Host ${name}\n  HostName 127.0.0.1\n  Port ${port}\n  User ${os.userInfo().username}\n  IdentitiesOnly yes\n  IdentityAgent none\n${more}`;
  fs.writeFileSync(
    at('config'),
    hosts.map((h) => entry(h, `  HostKeyAlias ${h}\n  IdentityFile ${at('me')}\n  UserKnownHostsFile ${at('known')}\n`)).join('') +
      entry('unmet', `  IdentityFile ${at('me')}\n  UserKnownHostsFile ${at('empty')}\n`) +
      entry('locked', `  HostKeyAlias ${hosts[0]}\n  IdentityFile ${at('stranger')}\n  UserKnownHostsFile ${at('known')}\n`) +
      `Host closed\n  HostName 127.0.0.1\n  Port 1\nHost *.example wild-*\n  User nobody\n`,
  );
  if (process.getuid() === 0) fs.mkdirSync('/run/sshd', { recursive: true });
  let log = '';
  let child = null;
  const up = async () => {
    child = spawn(SSHD, ['-D', '-e', '-f', at('sshd_config')], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (d) => (log += d));
    for (let i = 0; i < 100; i++) {
      const ok = await new Promise((resolve) => {
        const s = net.connect(port, '127.0.0.1', () => (s.destroy(), resolve(true)));
        s.on('error', () => resolve(false));
      });
      if (ok) return true;
      if (child.exitCode !== null) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  process.env.SILO_HARNESS_SSH_CONFIG = at('config');
  if (!(await up())) {
    console.log(`(no sshd can run here: ${log.trim().split('\n').pop()})`);
    fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
  return {
    dir,
    port,
    config: at('config'),
    log: () => log,
    /** Cuts every connection, as a network that is gone; `again` starts it for the next one */
    async drop(again = true) {
      child.kill('SIGKILL');
      try {
        // The children that serve the connections
        execFileSync('pkill', ['-KILL', '-f', `sshd.*${dir}`], { stdio: 'ignore' });
      } catch {
        /* none left */
      }
      for (const line of execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+sshd(-session)?: /.exec(line);
        if (m && before.has(Number(m[1])) === false) try { process.kill(Number(m[1]), 'SIGKILL'); } catch { /* gone */ }
      }
      if (again) await up();
    },
    stop() {
      child?.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** sshd processes that were there before this one started: somebody else's, never touched */
const before = new Set(
  execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => /^\s*(\d+)\s+.*sshd/.exec(l)?.[1])
    .filter(Boolean)
    .map(Number),
);

module.exports = { startSshd };
