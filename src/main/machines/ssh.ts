// One other machine, reached with the Mac's own ssh: its config, keys, agent and known hosts, and nothing of our own. One
// connection per machine carries everything (an ssh control socket); it is a child of the app and ends with it. Nothing
// is installed there: commands go to its sh as a script on stdin, files over SFTP (sftp.ts).

import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asRefusal, envVar, noteHome, noteShell, validHost } from '../platform';
import { Sftp } from './sftp';

/** What went wrong with a machine, in words for the user and the model */
export class MachineError extends Error {}

export interface MachineFacts {
  home: string;
  /** Its uname: Linux, Darwin … */
  system: string;
  /** What commands run in */
  shell: string;
  /** ripgrep's path there, when it has it */
  rg: string | null;
}

export interface MachineRun {
  stdout: string;
  stderr: string;
  /** The exit code, or null: it was stopped, or the connection was lost (`lost`) */
  code: number | null;
  lost?: boolean;
  stopped?: 'signal' | 'timeout';
}

export interface MachineRunOptions {
  timeout: number;
  signal?: AbortSignal;
  /** Output kept per stream */
  max?: number;
  input?: string;
  /** Hears both streams as they come */
  print?(text: string): void;
}

const CONNECT_TIMEOUT = 15;
/** A connection nobody uses is closed */
const IDLE = 15 * 60_000;
/** Commands at a time on one connection: sshd allows 10 sessions, and the connection itself and SFTP hold two */
const AT_ONCE = 7;
/** Files the user has their own ssh settings in; a test has its own */
const configFile = (): string[] => (envVar('SSH_CONFIG') ? ['-F', envVar('SSH_CONFIG')!] : []);

/** A word for a POSIX shell, as it is */
export const quoted = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** Never a prompt (nobody would see it), never the user's own forwards or remote command on these connections */
const OPTIONS = ['BatchMode=yes', `ConnectTimeout=${CONNECT_TIMEOUT}`, 'ServerAliveInterval=15', 'ServerAliveCountMax=3', 'ClearAllForwardings=yes', 'RemoteCommand=none', 'RequestTTY=no', 'PermitLocalCommand=no', 'EscapeChar=none'];

/** Bytes a socket's path may have on a Mac (104 with the NUL at its end; Linux allows 108) */
const LONGEST = 103;
/** ssh makes the socket as <path>.<16 characters> and then gives it its name */
const SUFFIX = 17;

let sockets: string | null = null;
/** A control socket for one connection, in this run's own folder that nobody else can read. A long TMPDIR leaves no room for it: /tmp then */
function newSocket(): string {
  const name = randomBytes(4).toString('hex');
  // (macOS clears its temp folders of what nobody used for days)
  if (!sockets || !fs.existsSync(sockets)) {
    const at = path.join(os.tmpdir(), 'silo-ssh-');
    sockets = fs.mkdtempSync(Buffer.byteLength(path.join(`${at}123456`, name)) + SUFFIX <= LONGEST ? at : '/tmp/silo-ssh-');
  }
  return path.join(sockets, name);
}

/** ssh's own words, as what the user can do about them */
export function plainError(host: string, stderr: string): string {
  const said = stderr.split('\n').map((l) => l.trim()).filter((l) => l && !/^(Warning: Permanently added|\*\*|Pseudo-terminal)/.test(l));
  const has = (re: RegExp) => said.some((l) => re.test(l));
  const once = `Connect once in a terminal, with: ssh ${host}`;
  if (has(/REMOTE HOST IDENTIFICATION HAS CHANGED/)) return `The key of ${host} is another than the one this Mac knows. It may be a new machine under the same name, or someone in between. ${once}`;
  if (has(/Host key verification failed|No .* host key is known/i)) return `This Mac has not met ${host} yet. ${once}, and check its key.`;
  if (has(/Permission denied|Too many authentication failures/i)) return `${host} did not accept a key. Silo cannot type a password: it needs a key, in the ssh agent when it has a passphrase. ${once}`;
  if (has(/Could not resolve hostname|Name or service not known/i)) return `There is no machine called ${host}.`;
  if (has(/timed out|No route to host|Host is down|Network is unreachable/i)) return `${host} does not answer.`;
  if (has(/Connection refused/i)) return `${host} refuses SSH connections. (On a Mac: System Settings, General, Sharing, Remote Login.)`;
  return `Could not connect to ${host}${said.length ? `: ${said[said.length - 1].replace(/^ssh: /, '')}` : '.'}`;
}

/** Everything a stream says after the line that marks where our script starts (a login script may print before it) */
class Marked {
  private head = '';
  seen = false;
  text = '';
  cut = false;
  constructor(private readonly mark: string, private readonly max: number, private readonly print?: (text: string) => void) {}
  push(d: string): void {
    if (!this.seen) {
      this.head += d;
      const at = this.head.indexOf(this.mark);
      if (at < 0) return void (this.head = this.head.slice(-65_536));
      this.seen = true;
      d = this.head.slice(at + this.mark.length).replace(/^\n/, '');
      this.head = '';
    }
    // (the mark comes a second time, before the exit code)
    if (this.print && d) this.print(d.split(`\n${this.mark}`)[0]);
    if (this.text.length < this.max) this.text += d;
    else this.cut = true;
  }
  /** What came, when the mark never did: ssh's own errors */
  get before(): string {
    return this.head;
  }
}

/** Why there is no work on other machines here, or null (config/gates.ts says it) */
let refuses: () => string | null = () => null;
export const gateMachines = (gate: typeof refuses): void => void (refuses = gate);
const mustAllow = (): void => {
  const no = refuses();
  if (no) throw asRefusal(new MachineError(no), no);
};

export class Machine {
  private master: ChildProcess | null = null;
  private connecting: Promise<MachineFacts> | null = null;
  private files: Promise<Sftp> | null = null;
  private idle: NodeJS.Timeout | null = null;
  /** The sessions taken by commands, and the commands that wait for one */
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  /** Terminal tabs on the connection */
  private held = 0;
  private busy: () => boolean = () => false;
  private socket: string;

  constructor(readonly host: string) {
    if (!validHost(host)) throw new MachineError(`${host} is not a machine's name. Use one from ~/.ssh/config, or user@host.`);
    this.socket = newSocket();
  }

  /** ssh's arguments for one more session on the connection; a terminal's own (`tty`) may ask for what it needs */
  argv(remote: string[], tty = false): string[] {
    mustAllow();
    const options = tty ? OPTIONS.filter((o) => !/^(BatchMode|RequestTTY|EscapeChar)/.test(o)) : OPTIONS;
    return [...configFile(), ...options.flatMap((o) => ['-o', o]), '-o', 'ControlMaster=no', '-o', `ControlPath="${this.socket}"`, ...(tty ? ['-t'] : []), '--', this.host, ...remote];
  }

  /** Connects when it is not connected; every use waits for this */
  async connect(): Promise<MachineFacts> {
    mustAllow();
    this.touch();
    this.connecting ??= this.open().catch((err: unknown) => {
      this.connecting = null;
      throw err;
    });
    return this.connecting;
  }

  /** The first session: it holds the connection, says what is there and then waits for its stdin to close, with the app */
  private open(): Promise<MachineFacts> {
    this.socket = newSocket();
    const mark = `silo-${randomBytes(9).toString('hex')}`;
    const args = [...configFile(), ...OPTIONS.flatMap((o) => ['-o', o]), '-o', 'ControlMaster=yes', '-o', 'ControlPersist=no', '-o', `ControlPath="${this.socket}"`, '--', this.host, 'exec sh -s'];
    const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.master = child;
    child.stdin.on('error', () => undefined);
    child.stdin.write(`{
case "\${SHELL##*/}" in zsh|bash) s=$SHELL;; *) s=$(command -v bash || command -v sh);; esac
r=$(command -v rg || { for d in "$HOME/.cargo/bin" /opt/homebrew/bin /usr/local/bin; do [ -x "$d/rg" ] && echo "$d/rg" && break; done; })
printf '%s\\n' '${mark}' "$HOME" "$(uname -s)" "$s" "$r" '${mark}'
cat >/dev/null
exit
}
`);
    return new Promise((resolve, reject) => {
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new MachineError(`${this.host} does not answer.`));
      }, (CONNECT_TIMEOUT + 10) * 1000);
      child.stdout.setEncoding('utf8').on('data', (d: string) => {
        if (out === 'done') return;
        out += d;
        const m = new RegExp(`${mark}\\n([^]*?)\\n${mark}`).exec(out);
        if (!m) return;
        clearTimeout(timer);
        out = 'done';
        const [home, system, shell, rg] = m[1].split('\n');
        if (!home?.startsWith('/')) reject(new MachineError(`${this.host} has no home folder for you.`));
        else {
          const dir = home.replace(/(.)\/+$/, '$1');
          noteHome(dir);
          noteShell(shell || '/bin/sh');
          resolve({ home: dir, system, shell: shell || '/bin/sh', rg: rg || null });
        }
      });
      child.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-20_000)));
      child.on('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(new MachineError(e.code === 'ENOENT' ? 'There is no ssh command here.' : e.message));
      });
      child.on('close', () => {
        clearTimeout(timer);
        if (this.master === child) this.forget();
        reject(new MachineError(plainError(this.host, err)));
      });
    });
  }

  private forget(): void {
    this.master = null;
    this.connecting = null;
    void this.files?.then((f) => f.close(), () => undefined);
    this.files = null;
  }

  /** Starts the idle time again. What is in use when it is over keeps the connection: a command, a file on its way, a terminal */
  private touch(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => (this.running || this.held || this.busy() ? this.touch() : this.close()), IDLE);
    this.idle.unref();
  }

  /** Keeps the connection for a terminal, until the function it returns is called */
  hold(): () => void {
    this.held++;
    let over = false;
    return () => {
      if (over) return;
      over = true;
      this.held--;
      this.touch();
    };
  }

  /** Files over SFTP, on the same connection */
  async sftp(): Promise<Sftp> {
    await this.connect();
    if (this.files) return this.files;
    const child = spawn('ssh', [...this.argv([]).slice(0, -2), '-s', '--', this.host, 'sftp'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const started = Sftp.start(child, this.host);
    this.files = started;
    const over = () => {
      if (this.files === started) this.files = null;
    };
    child.on('close', over);
    started.then((f) => (this.busy = () => f.busy), over);
    return started;
  }

  /**
   * Runs a script in the machine's sh. The script is what sh reads on stdin, so nothing of it is in a list of processes
   * or read by another shell first. Stdin stays open while it runs: when it closes (Stop, the timeout, the app gone, the
   * connection lost) a watcher there ends all the script started.
   */
  async run(script: string, o: MachineRunOptions): Promise<MachineRun> {
    const stopped: MachineRun = { stdout: '', stderr: '', code: null, stopped: 'signal' };
    if (!(await this.turn(o.signal))) return stopped;
    try {
      await this.connect();
      return o.signal?.aborted ? stopped : await this.runNow(script, o);
    } finally {
      // The next one takes this one's place
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
      this.touch();
    }
  }

  /** Takes one of the connection's sessions, when there is one; false when Stop came first */
  private async turn(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    if (this.running < AT_ONCE) return !!++this.running;
    return new Promise((resolve) => {
      const next = () => {
        signal?.removeEventListener('abort', leave);
        resolve(true);
      };
      const leave = () => {
        this.waiting.splice(this.waiting.indexOf(next), 1);
        resolve(false);
      };
      this.waiting.push(next);
      signal?.addEventListener('abort', leave, { once: true });
    });
  }

  private runNow(script: string, o: MachineRunOptions): Promise<MachineRun> {
    const mark = `silo-${randomBytes(9).toString('hex')}`;
    const max = o.max ?? 20 * 1024 * 1024;
    const child = spawn('ssh', this.argv(['exec sh -s']), { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = new Marked(mark, max, o.print);
    const err = new Marked(mark, max, o.print);
    child.stdout.setEncoding('utf8').on('data', (d: string) => out.push(d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => err.push(d));
    child.stdin.on('error', () => undefined);
    // (printf's %b: any byte, a NUL between two paths too)
    const input = o.input === undefined ? '' : `printf '%b' '${[...Buffer.from(o.input, 'utf8')].map((b) => (/[\w ./:=,@+-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `\\0${b.toString(8).padStart(3, '0')}`)).join('')}' | `;
    child.stdin.write(`{
printf '%s\\n' ${mark}; printf '%s\\n' ${mark} >&2
exec 3<&0 </dev/null
(trap '' TERM HUP; cat <&3 >/dev/null; kill -TERM -$$ || kill -TERM $$; sleep 2; kill -KILL -$$ || kill -KILL $$) >/dev/null 2>&1 &
w=$!
exec 3<&-
${input}(
${script}
)
c=$?
kill -KILL $w >/dev/null 2>&1
printf '\\n%s %s\\n' ${mark} "$c" >&2
exit "$c"
}
`);
    return new Promise((resolve, reject) => {
      let stopped: MachineRun['stopped'];
      let settled = false;
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', onAbort);
        if (!out.seen && !err.seen && !stopped) return reject(new MachineError(plainError(this.host, err.before)));
        // The last line of our own: the script came to its end, with this code
        const end = err.text.lastIndexOf(`\n${mark} `);
        const ended = end >= 0 ? Number(/^\n\S+ (\d+)/.exec(err.text.slice(end))?.[1]) : NaN;
        const stderr = end >= 0 ? err.text.slice(0, end) + err.text.slice(end).replace(/^\n\S+ \d+\n?/, '') : err.text;
        if (stopped) return resolve({ stdout: out.text, stderr, code: null, stopped });
        if (!Number.isNaN(ended)) return resolve({ stdout: out.text, stderr, code: ended });
        // (a stream cut at `max` lost that line with the rest)
        resolve(err.cut && code !== null && code !== 255 ? { stdout: out.text, stderr, code } : { stdout: out.text, stderr, code: null, lost: true });
      };
      const stop = (why: 'signal' | 'timeout') => {
        if (stopped || settled) return;
        stopped = why;
        // The end of its stdin is what the watcher there waits for; ssh itself is given up on after its grace
        child.stdin.end();
        setTimeout(() => child.kill('SIGKILL'), 3500).unref();
        setTimeout(() => finish(null), 4000).unref();
      };
      const timer = setTimeout(() => stop('timeout'), o.timeout);
      const onAbort = () => stop('signal');
      o.signal?.addEventListener('abort', onAbort, { once: true });
      child.on('error', (e) => reject(new MachineError(e.message)));
      child.on('close', (code) => finish(code));
    });
  }

  /** Ends the connection and all that runs over it */
  close(): void {
    if (this.idle) clearTimeout(this.idle);
    const m = this.master;
    this.forget();
    m?.stdin?.end();
    m?.kill();
  }
}

const machines = new Map<string, Machine>();

/** The machine of that name; the same one, and its connection, for all who ask */
export function machine(host: string): Machine {
  let m = machines.get(host);
  if (!m) machines.set(host, (m = new Machine(host)));
  return m;
}

/** At quit */
export function closeMachines(): void {
  for (const m of machines.values()) m.close();
  machines.clear();
  if (sockets) fs.rmSync(sockets, { recursive: true, force: true });
  sockets = null;
}
