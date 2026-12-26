// Terminal pane backend: shell tabs on pseudo-terminals (node-pty), a headless xterm per tab that keeps the
// screen so the agent can read it, and zsh shell integration (OSC 133 prompt/command markers) so a run knows
// when its command finished and with which exit code. Tabs are app-wide and outlive renderer reloads.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Terminal as HeadlessTerminal, type IMarker } from '@xterm/headless';
import type { TerminalTabInfo } from '../../shared/types';
import { programsOf } from '../permissions';
import { machine, quoted } from '../machines';
import { AGENT_SESSION, agentEnv, agentSession, onMachine, shownPath, spaceGitEnv, tilde } from '../platform';
import type { RunningCommand } from './running';
import { isPlainShell, markedLine, shellAtPrompt } from './terminal-mark';

/** What a tab needs of its program: a pseudo-terminal, or a command that bash started (adopt) */
type IPty = Pick<import('node-pty').IPty, 'pid' | 'write' | 'resize' | 'kill' | 'onData' | 'onExit'>;

export interface TerminalManagerOptions {
  /** Where the zsh startup shim lives (userData/zsh); created on first use */
  dataDir: string;
  /** Working directory for new tabs */
  cwd: () => string;
  /** Shell to run; defaults to $SHELL or /bin/zsh */
  shell?: string;
}

export interface RunResult {
  /** What the command printed (screen lines), without the echoed command line */
  output: string;
  /** True when shell integration reported the command finished (or the shell exited) */
  finished: boolean;
  exitCode?: number;
  elapsedMs: number;
  /** False for shells without integration: output was captured once it went quiet */
  integration: boolean;
  /** Set when it still runs: how it ends, or null when it is interrupted or its tab closes (whoever did that knows) */
  ended?: Promise<CommandEnd | null>;
}

/** The end of a command that ran on after run() gave up waiting */
export interface CommandEnd {
  command: string;
  output: string;
  exitCode?: number;
  elapsedMs: number;
}

/** Raw bytes kept per tab so a fresh xterm (after a reload) can replay what the tab showed. */
const HISTORY_LIMIT = 256 * 1024;
const SCROLLBACK = 5000;
/** Without shell integration a command counts as done once output stops for this long. */
const QUIET_MS = 600;
const DEFAULT_TIMEOUT = 15_000;

interface Pending {
  command: string;
  startedAt: number;
  /** Row of the prompt line the command was typed on (fallback start when no OSC 133;C arrives) */
  promptRow: IMarker | undefined;
  resolve: (r: RunResult) => void;
  timer: NodeJS.Timeout;
  quietTimer?: NodeJS.Timeout;
}

/** What tells a command's output from the rest of its tab */
type Ran = Pick<Pending, 'command' | 'startedAt' | 'promptRow'>;

/** How an agent's command carries its session in a tab of the user's (terminal-mark.ts); its own tab has it already */
type Mark = 'hook' | 'line' | 'has it';

interface Tab {
  info: TerminalTabInfo;
  pty: IPty;
  screen: HeadlessTerminal;
  history: string[];
  historyBytes: number;
  /** Seen an OSC 133 marker from this shell */
  integration: boolean;
  /** A tab of the user's with zsh: the file that names the session of an agent's command about to be typed (terminal-mark.ts) */
  typed?: string;
  /** A command that bash started and that goes on here: the tab is its own and ends with it, and no marker in its output counts */
  adopted?: string;
  /** Row where the running command's output starts (OSC 133;C) */
  outputStart: IMarker | undefined;
  /** A title the running program set (OSC 0/2) */
  osTitle: string;
  lastOutputAt: number;
  waiters: Set<() => void>;
  pending: Pending | null;
  /** The command run() left running, until it ends */
  left: { run: Ran; tell: (end: CommandEnd | null) => void } | null;
  /** Resolves at the shell's first prompt (zsh marker), or shortly after its first output for other shells */
  ready: Promise<void>;
  markReady: () => void;
  seenOutput: boolean;
}

let ptyModule: typeof import('node-pty') | null = null;

/** Loads node-pty on first use, making sure its spawn helper is executable (npm can drop the bit). */
function loadPty(): typeof import('node-pty') {
  if (ptyModule) return ptyModule;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ptyModule = require('node-pty') as typeof import('node-pty');
  try {
    const entry = require.resolve('node-pty').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    const helper = path.join(path.dirname(entry), '..', 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    if (fs.existsSync(helper) && !(fs.statSync(helper).mode & 0o111)) fs.chmodSync(helper, 0o755);
  } catch (err) {
    console.warn('[terminal] could not check node-pty spawn-helper:', err);
  }
  return ptyModule;
}

/** Several lines as one command of the shell */
const asOne = (command: string): string => `eval ${quoted(command)}`;

function programName(command: string): string {
  const p = programsOf(command)[0] ?? command.trim().split(/\s+/)[0] ?? '';
  return path.basename(p);
}

/** The zsh startup shim: runs the user's own startup files, then adds the prompt/command hooks. */
// The variables carry the new names (SILO_HARNESS_…); the old ones (OPEN_HARNESS_…) are set alongside for one release,
// for a user's startup file that reads them.
const ZSHENV = `# Silo Harness terminal: zsh startup shim. It loads your own startup files and adds shell integration
# (prompt and command markers) so the app can tell when a command finished. Nothing is stored here.
SILO_HARNESS_ZDOTDIR="\${ZDOTDIR}"
OPEN_HARNESS_ZDOTDIR="\${ZDOTDIR}"
if [[ -f "\${SILO_HARNESS_USER_ZDOTDIR}/.zshenv" ]]; then
  ZDOTDIR="\${SILO_HARNESS_USER_ZDOTDIR}"
  . "\${SILO_HARNESS_USER_ZDOTDIR}/.zshenv"
  SILO_HARNESS_USER_ZDOTDIR="\${ZDOTDIR}"
  OPEN_HARNESS_USER_ZDOTDIR="\${ZDOTDIR}"
  ZDOTDIR="\${SILO_HARNESS_ZDOTDIR}"
fi
`;
const ZPROFILE = `if [[ -f "\${SILO_HARNESS_USER_ZDOTDIR}/.zprofile" ]]; then
  ZDOTDIR="\${SILO_HARNESS_USER_ZDOTDIR}"
  . "\${SILO_HARNESS_USER_ZDOTDIR}/.zprofile"
  ZDOTDIR="\${SILO_HARNESS_ZDOTDIR}"
fi
`;
const ZSHRC = `if [[ -f "\${SILO_HARNESS_USER_ZDOTDIR}/.zshrc" ]]; then
  ZDOTDIR="\${SILO_HARNESS_USER_ZDOTDIR}"
  . "\${SILO_HARNESS_USER_ZDOTDIR}/.zshrc"
  ZDOTDIR="\${SILO_HARNESS_ZDOTDIR}"
fi
if [[ -o interactive && "\${SILO_HARNESS_TERMINAL:-\${OPEN_HARNESS_TERMINAL}}" == "1" ]]; then
  typeset -g __oc_ran=0 __oc_prompted=0 __oc_typed=0
  __oc_preexec() {
    __oc_ran=1
    # An agent's command, in a tab you opened: it carries the agent's session for this line alone
    if [[ -s "\${SILO_HARNESS_TYPED:-}" ]]; then
      if [[ -z "\${SILO_AGENT_SESSION:-}" ]]; then
        export SILO_AGENT_SESSION="$(<"\$SILO_HARNESS_TYPED")"
        __oc_typed=1
      fi
      : >| "\$SILO_HARNESS_TYPED"
    fi
    printf '\\e]633;E;%s\\a\\e]133;C\\a' "$(print -rn -- "$1" | base64 | tr -d '\\n')"
  }
  __oc_precmd() {
    local __oc_status=$?
    if (( __oc_ran )); then
      printf '\\e]133;D;%s\\a' "$__oc_status"
      __oc_ran=0
    fi
    if (( __oc_typed )); then
      unset SILO_AGENT_SESSION
      __oc_typed=0
    fi
    # (a line that was given up before it ran; what is typed before the first prompt is still to run)
    if (( __oc_prompted )) && [[ -s "\${SILO_HARNESS_TYPED:-}" ]]; then : >| "\$SILO_HARNESS_TYPED"; fi
    __oc_prompted=1
    printf '\\e]7;file://%s%s\\a' "\${HOST}" "\${PWD}"
    printf '\\e]133;A\\a'
  }
  autoload -Uz add-zsh-hook
  add-zsh-hook preexec __oc_preexec
  add-zsh-hook precmd __oc_precmd
fi
# Hand ZDOTDIR back so .zlogin and nested shells use your own files.
ZDOTDIR="\${SILO_HARNESS_USER_ZDOTDIR}"
`;

export class TerminalManager extends EventEmitter {
  private readonly tabs = new Map<string, Tab>();
  private seq = 0;
  private shimDir: string | null = null;
  /** The size the renderer last reported; tabs the agent opens start at this size so nothing re-wraps when the pane fits them */
  private lastSize: { cols: number; rows: number } | null = null;

  constructor(private readonly opts: TerminalManagerOptions) {
    super();
  }

  list(): TerminalTabInfo[] {
    return [...this.tabs.values()].map((t) => ({ ...t.info }));
  }

  get(id: string): TerminalTabInfo | undefined {
    const t = this.tabs.get(id);
    return t ? { ...t.info } : undefined;
  }

  /** The tab the agent's tools use when none is named: the newest one that is still alive. */
  defaultTab(): TerminalTabInfo | undefined {
    const alive = [...this.tabs.values()].filter((t) => t.info.exitCode === undefined);
    const t = alive[alive.length - 1];
    return t ? { ...t.info } : undefined;
  }

  /**
   * Opens a shell tab. Without a size, the last size the renderer reported is used (or 120×30). `cwd` overrides the
   * app's folder: the agent opens its tabs in its own session's folder, which may not be the one on screen, with that
   * session's environment (`from`).
   */
  create(cols?: number, rows?: number, agent = false, cwd = this.opts.cwd(), from: NodeJS.ProcessEnv = process.env): TerminalTabInfo {
    const shellPath = this.opts.shell ?? process.env.SHELL ?? '/bin/zsh';
    const shell = path.basename(shellPath);
    const env = this.environment(shell, from);
    // A tab the user opens is the user's, also in an app that was itself started from a command of an agent
    const session = agent ? agentSession(from) : undefined;
    if (!session) delete env[AGENT_SESSION];
    const id = `tab-${++this.seq}`;
    const wanted = cols && rows ? { cols, rows } : (this.lastSize ?? { cols: 120, rows: 30 });
    const size = { cols: Math.max(2, Math.floor(wanted.cols) || 120), rows: Math.max(1, Math.floor(wanted.rows) || 30) };
    const there = onMachine(cwd);
    const typed = !agent && !there && shell === 'zsh' ? path.join(this.ensureShim(), `typed-${process.pid}-${id}`) : undefined;
    if (typed) {
      // (one that an app which crashed left behind would be taken for the user's first line)
      fs.rmSync(typed, { force: true });
      env.SILO_HARNESS_TYPED = typed;
    }
    // On another machine: ssh itself, in a terminal where it may ask what it has to (a password, a new machine's key)
    // (a commit made there carries the name of the space this window is in, and an agent's tab the agent's session, as here)
    const named = Object.entries({ ...spaceGitEnv(), ...(session ? agentEnv(session) : {}) }).map(([k, v]) => `export ${k}=${quoted(v)} && `).join('');
    const [program, args] = there ? ['ssh', machine(there.host).argv([`${named}cd ${quoted(there.dir)} && exec "$SHELL" -l`], true)] : [shellPath, ['-l']];
    const pty = loadPty().spawn(program, args, { name: 'xterm-256color', cols: size.cols, rows: size.rows, cwd: there ? os.homedir() : cwd, env });
    // (its connection would be closed after a while without an agent's command)
    if (there) pty.onExit(machine(there.host).hold());
    return this.open({ id, title: there?.host ?? shell, cwd: shownPath(cwd), shell: there ? `ssh ${there.host}` : shell, pid: pty.pid, agent, createdAt: Date.now() }, pty, size, typed ? { typed } : {});
  }

  /**
   * Gives a command that bash started a tab of its own, with what it printed so far. It has no keyboard, so of what is
   * typed there only Ctrl-C reaches it. `ended`: as RunResult's.
   */
  adopt(command: string, cwd: string, run: RunningCommand): { id: string; ended: Promise<CommandEnd | null> } {
    const id = `tab-${++this.seq}`;
    const size = this.lastSize ?? { cols: 120, rows: 30 };
    const lines = (text: string): string => text.replace(/\r?\n/g, '\r\n');
    const pty: IPty = {
      pid: run.pid,
      write: (data) => {
        if (!String(data).includes('\x03')) return;
        run.signal('SIGINT');
        // (what a script put in the background with & does not hear a Ctrl-C, and there is no prompt here to go back to)
        setTimeout(() => run.signal('SIGTERM'), 3000).unref();
      },
      resize: () => undefined,
      kill: () => {
        run.signal('SIGTERM');
        setTimeout(() => run.signal('SIGKILL'), 2000).unref();
      },
      onData: (take) => {
        // eslint-disable-next-line no-control-regex
        take(`\x1b[2m$ ${lines(command.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ''))}\x1b[22m\r\n`);
        if (run.printed) take(lines(run.printed));
        run.onData((text) => take(lines(text)));
        return { dispose: () => undefined };
      },
      onExit: (told) => {
        run.onExit((exitCode) => told({ exitCode }));
        return { dispose: () => undefined };
      },
    };
    const info = { id, title: programName(command), cwd: shownPath(cwd), shell: path.basename(this.opts.shell ?? process.env.SHELL ?? '/bin/zsh'), pid: run.pid, agent: true, createdAt: Date.now(), running: command };
    this.open(info, pty, size, { adopted: command, integration: true });
    const tab = this.tabs.get(id)!;
    tab.markReady();
    const ran: Ran = { command, startedAt: run.startedAt, promptRow: tab.screen.registerMarker(0) };
    return { id, ended: new Promise((tell) => (tab.left = { run: ran, tell })) };
  }

  private open(info: TerminalTabInfo, pty: IPty, size: { cols: number; rows: number }, more: Partial<Tab>): TerminalTabInfo {
    const screen = new HeadlessTerminal({ cols: size.cols, rows: size.rows, scrollback: SCROLLBACK, allowProposedApi: true });
    const tab: Tab = {
      info,
      pty,
      screen,
      history: [],
      historyBytes: 0,
      integration: false,
      outputStart: undefined,
      osTitle: '',
      lastOutputAt: 0,
      waiters: new Set(),
      pending: null,
      left: null,
      ready: Promise.resolve(),
      markReady: () => undefined,
      seenOutput: false,
      ...more,
    };
    tab.ready = new Promise<void>((resolve) => {
      tab.markReady = resolve;
    });
    this.tabs.set(info.id, tab);
    this.wire(tab);
    this.emitTabs();
    return { ...tab.info };
  }

  write(id: string, data: string): void {
    const tab = this.tabs.get(id);
    if (tab && tab.info.exitCode === undefined) tab.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.info.exitCode !== undefined) return;
    const c = Math.max(2, Math.floor(cols) || 0);
    const r = Math.max(1, Math.floor(rows) || 0);
    if (!c || !r) return;
    this.lastSize = { cols: c, rows: r };
    if (c === tab.screen.cols && r === tab.screen.rows) return;
    try {
      tab.pty.resize(c, r);
      tab.screen.resize(c, r);
    } catch (err) {
      console.warn('[terminal] resize failed:', err);
    }
  }

  /** Raw output so far (bounded), for replaying into a fresh xterm. */
  history(id: string): string {
    return this.must(id).history.join('');
  }

  close(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    this.tabs.delete(id);
    if (tab.typed) fs.rmSync(tab.typed, { force: true });
    this.settlePending(tab, { finished: tab.info.exitCode !== undefined, exitCode: tab.info.exitCode });
    this.settleLeft(tab, null);
    try {
      if (tab.info.exitCode === undefined) tab.pty.kill();
    } catch {
      /* already gone */
    }
    tab.screen.dispose();
    this.emitTabs();
  }

  closeAll(): void {
    for (const id of [...this.tabs.keys()]) this.close(id);
  }

  /** Sends Ctrl-C to the tab. Returns the command it interrupted, if one was known. */
  interrupt(id: string): string | undefined {
    const tab = this.must(id);
    if (tab.info.exitCode !== undefined) throw new Error(`The shell in ${id} has exited.`);
    const running = tab.info.running;
    this.settleLeft(tab, null);
    tab.pty.write('\x03');
    return running;
  }

  /** The last `lines` screen lines, after waiting up to `waitMs` for new output. */
  async read(id: string, lines = 100, waitMs = 0): Promise<string> {
    const tab = this.must(id);
    if (waitMs > 0 && (await this.waitForOutput(tab, waitMs))) await delay(120);
    await this.settle(tab);
    const buf = tab.screen.buffer.active;
    const end = buf.baseY + buf.cursorY + 1;
    const out: string[] = [];
    for (let y = Math.max(0, end - Math.max(1, lines)); y < end; y++) out.push((buf.getLine(y)?.translateToString(true) ?? '').replace(/\s+$/, ''));
    return trimBlankLines(out).join('\n');
  }

  /**
   * Types the command into the tab and waits for it to finish (zsh integration) or for the timeout.
   * Without integration the command counts as done once output has been quiet for a moment. `by`: the session of the agent whose
   * command it is, which a tab of the user's does not have; with `only` the command is not typed where it cannot carry it.
   */
  async run(id: string, command: string, timeoutMs = DEFAULT_TIMEOUT, by?: { session: string; only?: boolean }): Promise<RunResult> {
    const tab = this.must(id);
    this.mustBeFree(tab);
    await Promise.race([tab.ready, delay(4000)]);
    await this.settle(tab);
    const mark = by && !tab.info.agent ? await this.markIn(tab) : 'has it';
    this.mustBeFree(tab); // (the user types there too)
    if (by?.only && !mark) throw new Error(`What is typed in ${id} now cannot be told from what the user types there.`);
    const line = this.typedAs(tab, command.replace(/\r?\n$/, ''), mark, by?.session ?? '');
    const startedAt = Date.now();
    return new Promise<RunResult>((resolve) => {
      const pending: Pending = {
        command,
        startedAt,
        promptRow: tab.screen.registerMarker(0),
        resolve,
        timer: setTimeout(() => void this.finishRun(tab, 'timeout'), Math.max(500, timeoutMs)),
      };
      tab.pending = pending;
      tab.pty.write(line + '\r');
      if (!tab.integration) this.armQuiet(tab);
    });
  }

  /** Whether an agent's command typed there now would carry its session (terminal-mark.ts) */
  async carries(id: string): Promise<boolean> {
    const tab = this.must(id);
    return tab.info.agent || (await this.markIn(tab)) !== null;
  }

  // ---- internals ----

  /** How an agent's command carries its session in a tab of the user's: by the startup file's hook, in the line, or not */
  private async markIn(tab: Tab): Promise<Mark | null> {
    if (tab.typed && tab.integration) return 'hook';
    return isPlainShell(await shellAtPrompt(tab.pty.pid)) ? 'line' : null;
  }

  private typedAs(tab: Tab, command: string, mark: Mark | null, session: string): string {
    if (mark === 'line') return markedLine(command, session);
    if (mark !== 'hook') return command;
    fs.writeFileSync(tab.typed!, session, { mode: 0o600 });
    // (of several lines each would be a command of its own, and the session is for one)
    return command.includes('\n') ? asOne(command) : command;
  }

  private mustBeFree({ info, pending }: Tab): void {
    if (info.exitCode !== undefined) throw new Error(`The shell in ${info.id} has exited; open a new tab (omit tab_id).`);
    if (pending) throw new Error(`${info.id} is already waiting on a command.`);
    if (info.running) throw new Error(`${info.id} is busy running "${info.running}". Wait for it with terminal_read, interrupt it with terminal_stop, or use another tab.`);
  }

  private must(id: string): Tab {
    const tab = this.tabs.get(id);
    if (!tab) {
      const open = [...this.tabs.keys()];
      throw new Error(`No terminal tab ${id}. ${open.length ? `Open tabs: ${open.join(', ')}.` : 'No tabs are open; omit tab_id to open one.'}`);
    }
    return tab;
  }

  private environment(shell: string, from: NodeJS.ProcessEnv): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(from)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.TERM_PROGRAM = 'Silo Harness';
    // The new name, and the old one for one release (a startup file may test it)
    env.SILO_HARNESS_TERMINAL = '1';
    env.OPEN_HARNESS_TERMINAL = '1';
    env.LANG ||= 'en_US.UTF-8';
    if (shell === 'zsh') {
      const dir = this.ensureShim();
      const user = process.env.ZDOTDIR || os.homedir();
      env.SILO_HARNESS_USER_ZDOTDIR = env.OPEN_HARNESS_USER_ZDOTDIR = user;
      env.SILO_HARNESS_ZDOTDIR = env.OPEN_HARNESS_ZDOTDIR = dir;
      env.ZDOTDIR = dir;
    }
    return env;
  }

  private ensureShim(): string {
    if (this.shimDir) return this.shimDir;
    const dir = path.join(this.opts.dataDir, 'zsh');
    fs.mkdirSync(dir, { recursive: true });
    const files: Record<string, string> = { '.zshenv': ZSHENV, '.zprofile': ZPROFILE, '.zshrc': ZSHRC };
    for (const [name, content] of Object.entries(files)) {
      const p = path.join(dir, name);
      let current = '';
      try {
        current = fs.readFileSync(p, 'utf8');
      } catch {
        /* missing */
      }
      if (current !== content) fs.writeFileSync(p, content);
    }
    this.shimDir = dir;
    return dir;
  }

  private wire(tab: Tab): void {
    const { screen, pty, info } = tab;
    screen.parser.registerOscHandler(133, (data) => {
      this.onMarker(tab, data);
      return true;
    });
    screen.parser.registerOscHandler(633, (data) => {
      if (data.startsWith('E;') && !tab.adopted) {
        try {
          const line = Buffer.from(data.slice(2), 'base64').toString('utf8').trim();
          const agents = tab.pending?.command.trim();
          info.running = (agents && line === asOne(agents) ? agents : line) || '(command)';
        } catch {
          info.running = '(command)';
        }
        this.refreshTitle(tab);
        this.emitTabs();
      }
      return true;
    });
    screen.parser.registerOscHandler(7, (data) => {
      const m = /^file:\/\/[^/]*(\/.*)$/.exec(data);
      if (m) {
        let p = m[1];
        try {
          p = decodeURIComponent(p);
        } catch {
          /* keep raw */
        }
        if (p !== info.cwd) {
          info.cwd = p;
          this.emitTabs();
        }
      }
      return true;
    });
    screen.onTitleChange((t) => {
      tab.osTitle = t.trim();
      this.refreshTitle(tab);
      this.emitTabs();
    });
    pty.onData((data) => {
      screen.write(data);
      tab.history.push(data);
      tab.historyBytes += data.length;
      while (tab.historyBytes > HISTORY_LIMIT && tab.history.length > 1) tab.historyBytes -= tab.history.shift()!.length;
      tab.lastOutputAt = Date.now();
      if (!tab.seenOutput) {
        tab.seenOutput = true;
        if (info.shell !== 'zsh') setTimeout(() => tab.markReady(), 400);
      }
      for (const w of tab.waiters) w();
      tab.waiters.clear();
      if (tab.pending && !tab.integration) this.armQuiet(tab);
      this.emit('data', info.id, data);
    });
    pty.onExit(({ exitCode }) => {
      tab.markReady();
      info.exitCode = exitCode;
      info.running = undefined;
      this.refreshTitle(tab);
      void this.settle(tab).then(() => {
        this.settlePending(tab, { finished: true, exitCode });
        this.settleLeft(tab, tab.adopted && exitCode === 130 ? null : { exitCode });
        this.emit('exit', info.id, exitCode);
        this.emitTabs();
      });
    });
  }

  private onMarker(tab: Tab, data: string): void {
    if (tab.adopted) return;
    const [kind, arg] = data.split(';');
    if (kind === 'A') {
      // Prompt start: idle. (A D is missed when the shell was restarted mid-command.)
      tab.integration = true;
      tab.markReady();
      if (tab.info.running) {
        tab.info.running = undefined;
        this.refreshTitle(tab);
        this.emitTabs();
      }
    } else if (kind === 'C') {
      tab.integration = true;
      tab.outputStart = tab.screen.registerMarker(0);
      if (!tab.info.running) tab.info.running = tab.pending?.command ?? '(command)';
      this.refreshTitle(tab);
      this.emitTabs();
    } else if (kind === 'D') {
      const code = arg !== undefined && arg !== '' ? Number(arg) : undefined;
      tab.info.running = undefined;
      tab.osTitle = '';
      this.refreshTitle(tab);
      const exitCode = Number.isFinite(code) ? code : undefined;
      if (tab.pending) this.settlePending(tab, { finished: true, exitCode });
      // 130: someone pressed Ctrl-C in the tab
      this.settleLeft(tab, exitCode === 130 ? null : { exitCode });
      tab.outputStart = undefined;
      this.emitTabs();
    }
  }

  private refreshTitle(tab: Tab): void {
    const { info } = tab;
    if (tab.adopted) info.title = programName(tab.adopted);
    else info.title = info.exitCode !== undefined ? info.shell : info.running ? tab.osTitle || programName(info.running) || info.shell : tab.osTitle || info.shell;
  }

  private emitTabs(): void {
    this.emit('tabs', this.list());
  }

  /** Parses everything the pty delivered so far (xterm writes are asynchronous). */
  private settle(tab: Tab): Promise<void> {
    return new Promise((resolve) => tab.screen.write('', () => resolve()));
  }

  private waitForOutput(tab: Tab, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        tab.waiters.delete(done);
        resolve(false);
      }, ms);
      const done = () => {
        clearTimeout(t);
        resolve(true);
      };
      tab.waiters.add(done);
    });
  }

  private armQuiet(tab: Tab): void {
    const p = tab.pending;
    if (!p) return;
    if (p.quietTimer) clearTimeout(p.quietTimer);
    p.quietTimer = setTimeout(() => void this.finishRun(tab, 'quiet'), QUIET_MS);
  }

  private async finishRun(tab: Tab, why: 'timeout' | 'quiet'): Promise<void> {
    const p = tab.pending;
    if (!p) return;
    if (why === 'quiet' && tab.integration) return; // a marker will finish it
    await this.settle(tab);
    if (tab.pending !== p) return;
    this.settlePending(tab, { finished: false, exitCode: undefined, quiet: why === 'quiet' });
  }

  /** Resolves the waiting run (if any) with the output captured so far. */
  private settlePending(tab: Tab, how: { finished: boolean; exitCode: number | undefined; quiet?: boolean }): void {
    const p = tab.pending;
    if (!p) return;
    tab.pending = null;
    clearTimeout(p.timer);
    if (p.quietTimer) clearTimeout(p.quietTimer);
    const output = this.capture(tab, p, how.finished, Boolean(how.quiet));
    const runsOn = !how.finished && tab.integration && this.tabs.has(tab.info.id);
    const ended = runsOn ? new Promise<CommandEnd | null>((tell) => (tab.left = { run: p, tell })) : undefined;
    p.resolve({ output, finished: how.finished, exitCode: how.exitCode, elapsedMs: Date.now() - p.startedAt, integration: tab.integration, ...(ended ? { ended } : {}) });
    if (!runsOn) p.promptRow?.dispose();
  }

  /** The command that was left running ended (null: there is nothing to tell). */
  private settleLeft(tab: Tab, end: { exitCode: number | undefined } | null): void {
    const l = tab.left;
    if (!l) return;
    tab.left = null;
    l.tell(end && { command: l.run.command, output: this.capture(tab, l.run, true, false), exitCode: end.exitCode, elapsedMs: Date.now() - l.run.startedAt });
    l.run.promptRow?.dispose();
  }

  /** Screen lines from the start of the command's output to the cursor. */
  private capture(tab: Tab, p: Ran, finished: boolean, quiet: boolean): string {
    const buf = tab.screen.buffer.active;
    let from: number;
    if (tab.outputStart && !tab.outputStart.isDisposed) from = tab.outputStart.line;
    else if (p.promptRow && !p.promptRow.isDisposed) {
      // Skip the echoed command: each of its lines, over as many rows as it takes
      from = p.promptRow.line;
      for (let left = p.command.trimEnd().split('\n').length; left > 0; left--) for (from++; buf.getLine(from)?.isWrapped; ) from++;
    } else from = 0;
    const cursorRow = buf.baseY + buf.cursorY;
    // When finished, the cursor sits on the row the next prompt will use; while running, include the cursor's row.
    const to = (finished && buf.cursorX === 0) || quiet ? cursorRow : cursorRow + 1;
    const lines: string[] = [];
    for (let y = Math.max(0, from); y < to; y++) lines.push((buf.getLine(y)?.translateToString(true) ?? '').replace(/\s+$/, ''));
    // zsh marks output that did not end in a newline with an inverse "%" (PROMPT_EOL_MARK) padded with spaces; drop the mark.
    let lastRow = lines.length - 1;
    while (lastRow >= 0 && !lines[lastRow]) lastRow--;
    if (finished && lastRow >= 0) {
      const last = lines[lastRow];
      const cell = buf.getLine(Math.max(0, from) + lastRow)?.getCell(last.length - 1);
      if (cell && /[%#]/.test(cell.getChars()) && cell.isInverse()) lines[lastRow] = last.slice(0, -1);
    }
    return trimBlankLines(lines).join('\n');
  }
}

function trimBlankLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  let start = 0;
  while (start < end && !lines[start].trim()) start++;
  return lines.slice(start, end);
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Formats the tab list for the agent. */
export function describeTabs(tabs: TerminalTabInfo[], home = os.homedir()): string {
  if (!tabs.length) return 'No terminal tabs are open.';
  return tabs
    .map((t) => {
      const state = t.exitCode !== undefined ? `exited (${t.exitCode})` : t.running ? 'running' : 'idle';
      return `${t.id}  ${t.title}  ${state}  ${tilde(t.cwd, home)}${t.running ? `  (${t.running})` : ''}${t.agent ? '  [opened by the agent]' : ''}`;
    })
    .join('\n');
}
