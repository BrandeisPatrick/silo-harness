import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { commandArgv, commandIn, repoPrograms, shellStart, splitCommands } from '../permissions';
import { brokenProfile, detectBlock, SANDBOX_EXEC, sandboxArgs, sandboxEnv, siteBlock, type Profile } from '../permissions';
import { machine, quoted } from '../machines';
import { agentEnv, envOf, onMachine, spaceGitEnv, stoppedBy } from '../platform';
import type { SandboxMark } from '../../shared/types';
import { type LiveRun, OutputTail, type RunningCommand } from './running';
import { savedOutputDir, saveOutput } from './saved-output';
import { followEnd, goesOn } from './terminal';
import type { Tool, ToolContext, ToolResult } from './types';
import { truncateMiddle } from './types';

const MAC = process.platform === 'darwin';
/** What commands run in: zsh, which a Mac always has; on Linux bash where there is no zsh (most CI machines), or sh */
const SHELL = MAC ? '/bin/zsh' : (['/bin/zsh', '/bin/bash'].find((s) => existsSync(s)) ?? '/bin/sh');
const SHELL_NAME = path.basename(SHELL);

const EXTRA_PATH = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', `${os.homedir()}/.local/bin`, `${os.homedir()}/.cargo/bin`, '/usr/bin', '/bin', '/usr/sbin', '/sbin'];

/** Output kept per stream; the tool result is cut much shorter than this anyway */
const MAX_BUFFER = 20 * 1024 * 1024;
/**
 * What the result keeps of stdout and stderr together: their start and their end (the notes and the exit code come
 * after). With those it stays within what the model is sent of one result (30,000 characters, sessions/model-view.ts),
 * which would cut it a second time.
 */
export const OUTPUT_BUDGET = 29_300;
/** The folder of saved command output (saved-output.ts savedOutputDir) */
export const COMMAND_OUTPUT = 'command-output';

/**
 * The known sign-ins that wait for the user (a browser, a code, a password prompt), which cannot finish in this
 * tool: its name as the user would type it, or null. Every simple command of the line is looked at.
 */
export function interactiveLogin(command: string): string | null {
  for (const simple of splitCommands(command)) {
    const argv = commandArgv(simple);
    const prog = path.basename(argv[0] ?? '');
    const words = argv.slice(1).filter((a) => !a.startsWith('-'));
    const has = (...o: string[]) => argv.some((a) => o.some((x) => a === x || a.startsWith(x + '=')));
    const seq = (...s: string[]) => words.slice(0, s.length).join(' ') === s.join(' ');
    const anywhere = (...s: string[]) => argv.some((_, i) => argv.slice(i, i + s.length).join(' ') === s.join(' '));
    if (prog === 'aws' && (anywhere('sso', 'login') || anywhere('configure', 'sso') || seq('login'))) return anywhere('configure', 'sso') ? 'aws configure sso' : anywhere('sso', 'login') ? 'aws sso login' : 'aws login';
    if (prog === 'gcloud' && (seq('auth', 'login') || seq('auth', 'application-default', 'login')) && !has('--cred-file')) return `gcloud ${words.slice(0, words[1] === 'login' ? 2 : 3).join(' ')}`;
    if (prog === 'az' && seq('login') && !has('--service-principal', '--identity', '--federated-token')) return 'az login';
    if (prog === 'gh' && seq('auth', 'login') && !has('--with-token')) return 'gh auth login';
    if (prog === 'npm' && (seq('login') || seq('adduser') || seq('add-user'))) return `npm ${words[0]}`;
    if (prog === 'docker' && seq('login') && !has('--password-stdin', '--password', '-p')) return 'docker login';
  }
  return null;
}

/** What the shell's result says when a command is a sign-in that waits for the user */
export function loginRedirect(login: string): string {
  return `Not run: ${login} waits for the user to sign in, which this tool cannot show. Run it with terminal_run, in a terminal the user can type in.`;
}

/** The hint after a result, before its exit code: a timeout, or a missing timeout command on macOS */
function hintFor(code: string | number, stderr: string, timeout: number): string | null {
  if (typeof code === 'string' && code.startsWith('killed (timeout')) return `[timed out: raise timeout_ms (up to 600000, now ${timeout}), or run it with terminal_run]`;
  if (/command not found: g?timeout\b/.test(stderr)) return "[macOS has no timeout: use this tool's timeout_ms]";
  return null;
}

/** stdout and stderr cut to OUTPUT_BUDGET together, each keeping its start and end, then a hint, then the exit code (or the `end` in its place), which is never cut. */
export function shellResult(stdout: string, stderr: string, code: string | number, hint: string | null = null, end = exitLine(code)): string {
  const total = stdout.length + stderr.length;
  if (total > OUTPUT_BUDGET) {
    // stderr gets its share, at least 6,000 characters when it has them (a failing build's errors)
    const errBudget = Math.min(stderr.length, Math.max(6000, Math.floor((OUTPUT_BUDGET * stderr.length) / total)));
    stdout = truncateMiddle(stdout, OUTPUT_BUDGET - errBudget);
    stderr = truncateMiddle(stderr, errBudget);
  }
  return joined(stdout, stderr, end, hint);
}

const exitLine = (code: string | number): string => `[exit code: ${code}]`;

function joined(stdout: string, stderr: string, end: string, hint: string | null): string {
  let out = stdout;
  if (stderr) out += (out ? '\n' : '') + '[stderr]\n' + stderr;
  if (hint) out += `${out.endsWith('\n') || !out ? '' : '\n'}${hint}`;
  return out + `${out.endsWith('\n') || !out ? '' : '\n'}${end}`;
}

function buildPath(from: NodeJS.ProcessEnv): string {
  const current = (from.PATH ?? '').split(':').filter(Boolean);
  const merged = [...current];
  for (const p of EXTRA_PATH) if (!merged.includes(p)) merged.push(p);
  return merged.join(':');
}

/** What a shell run printed and how it ended: an exit code, or why it was stopped */
export interface ShellRun {
  stdout: string;
  stderr: string;
  code: string | number;
  /** It printed more than MAX_BUFFER: the end is missing */
  cut?: boolean;
  /** The user put it in the background: it goes on, and this is what it takes to follow it. `code` says nothing then */
  left?: RunningCommand;
  /** What the result ends with in place of the exit code */
  end?: string;
}

/** What a run tells while it goes on (ToolContext.live) */
type Live = ToolContext['live'];

/** The guard's shell options, set before the command: after zsh's login profile has run */
const OPTIONS: Record<string, string> = {
  zsh: 'setopt nonomatch; cdpath=(); unsetopt cdablevars; ',
  bash: 'unset CDPATH; shopt -u cdable_vars nullglob failglob extglob; ',
  sh: 'unset CDPATH; ',
};

/**
 * The program and arguments that run one command line. bash and sh keep the environment they are given: on a CI
 * machine it is the job's, and /etc/profile would set another PATH. `set`: variables set after the login profile, which
 * may name a proxy, or settings for git, of its own.
 */
function shellArgv(command: string, set: Record<string, string> = {}): string[] {
  return [SHELL, SHELL_NAME === 'zsh' ? '-lc' : '-c', `${OPTIONS[SHELL_NAME]}${exported(set)}${command}`];
}

const exported = (set: Record<string, string>): string => Object.entries(set).map(([k, v]) => `export ${k}=${quoted(v)}; `).join('');

let withoutSecrets = false;

/** From now on no command gets the variables named like a secret, as those in the shell sandbox do not (`silo run --no-secrets`) */
export function keepSecretsFromCommands(): void {
  withoutSecrets = true;
}

/**
 * Runs one command line in the shell (SHELL), in `cwd`, in its own process group, with no stdin; `sandbox` runs it through
 * /usr/bin/sandbox-exec with that profile and an environment without secret-named variables. A stop (the signal) or
 * the timeout ends it and everything it started. `from`: the environment to start with (envOf the session's config).
 * `live` hears what it prints, and may take it out of the call (ShellRun.left): then neither a stop nor the timeout ends it.
 */
export function runShell(command: string, cwd: string, opts: { timeout: number; signal?: AbortSignal; sandbox?: Profile; from?: NodeJS.ProcessEnv; env?: Record<string, string>; live?: Live }): Promise<ShellRun> {
  const from = opts.from ?? process.env;
  const { timeout } = opts;
  return new Promise((resolve) => {
    let stopped: 'user' | 'timeout' | null = null;
    let settled = false;
    let stdout = '';
    let stderr = '';
    const startedAt = Date.now();
    const recent = new OutputTail();
    /** Once it goes on in the background: what it prints is no more this call's */
    let take: ((text: string) => void) | null = null;
    const env = { ...(withoutSecrets ? sandboxEnv(from) : from), PATH: buildPath(from), TERM: 'dumb', CI: '1', ...opts.env };
    const argv = shellArgv(command, opts.env);
    // Its own process group, so that stopping the command also stops what it started (a sleep, a build, a server).
    // No stdin: a command that tries to read input sees end-of-file instead of waiting for ever.
    // An unmatched wildcard passes through as in bash (grep --include=*.ts), set after the login profile has run.
    // No cd search path and no cd to a variable's value: `cd sub` goes to ./sub or fails, as the guard reads it
    // (leadingCd), whatever CDPATH or the login profile set
    const child = opts.sandbox
      ? spawn(SANDBOX_EXEC, sandboxArgs(opts.sandbox, argv), { cwd, env: sandboxEnv(env), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (code: string | number, left?: RunningCommand) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      live?.over();
      resolve({ stdout, stderr, code, ...(left ? { left } : {}), ...(stdout.length >= MAX_BUFFER || stderr.length >= MAX_BUFFER ? { cut: true } : {}) });
    };
    const outcome = (code: number | null, signal: NodeJS.Signals | null): string | number =>
      stopped === 'user' ? stoppedBy(opts.signal) : stopped === 'timeout' ? `killed (timeout after ${timeout} ms)` : signal ? `killed (${signal})` : (code ?? 0);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const printed = (d: string): boolean => {
      if (take) take(d);
      else {
        recent.push(d);
        live?.push(d);
      }
      return !take;
    };
    child.stdout.on('data', (d: string) => {
      if (printed(d) && stdout.length < MAX_BUFFER) stdout += d;
    });
    child.stderr.on('data', (d: string) => {
      if (printed(d) && stderr.length < MAX_BUFFER) stderr += d;
    });
    child.on('error', (err) => finish(`could not start (${err.message})`));
    /** The user puts it in the background: the call is over, and the command goes on */
    const leave = () => {
      if (settled || stopped || !child.pid) return;
      const ended = new Promise<number>((told) => child.on('close', (code, signal) => told(code ?? 128 + (signal ? os.constants.signals[signal] : 0))));
      let gone = false;
      void ended.then(() => (gone = true));
      let waiting = '';
      take = (text) => void (waiting += text);
      finish('in the background', {
        pid: child.pid,
        startedAt,
        printed: recent.all(),
        onData: (to) => {
          take = to;
          if (waiting) to(waiting);
          waiting = '';
        },
        onExit: (told) => void ended.then(told),
        signal: (sig) => (gone ? undefined : signalGroup(sig)),
      });
    };
    const live: LiveRun | undefined = opts.live?.(leave);
    // 'close' waits for the output pipes too, so nothing a child printed is lost.
    child.on('close', (code, signal) => finish(outcome(code, signal)));
    const signalGroup = (sig: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, sig);
      } catch {
        child.kill(sig); // the group is already gone
      }
    };
    const stop = (why: 'user' | 'timeout') => {
      if (stopped || settled) return;
      stopped = why;
      signalGroup('SIGTERM');
      // A command that ignores SIGTERM does not get to hold the run open…
      setTimeout(() => signalGroup('SIGKILL'), 2000).unref();
      // …and neither does a process that left the group and still holds the output pipe.
      setTimeout(() => finish(outcome(null, null)), 3500).unref();
    };
    const timer = setTimeout(() => stop('timeout'), timeout);
    // Esc (or Stop from the remote) aborts the run: the command must end with it, not run on to its own finish.
    const onAbort = () => stop('user');
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Runs one command line on another machine, in the user's own shell there as its login profile sets it up, in `dir`. A stop,
 * the timeout or a lost connection ends it and everything it started. This Mac's environment does not go along.
 */
async function runThere(host: string, command: string, dir: string, opts: { timeout: number; signal?: AbortSignal; env: Record<string, string>; live?: Live }): Promise<ShellRun> {
  const m = machine(host);
  const { shell } = await m.connect();
  const name = path.basename(shell);
  const line = `${OPTIONS[name] ?? OPTIONS.sh}${exported(opts.env)}PATH="$PATH:$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin"; ${command}`;
  // (it ends with its connection's session here, so it cannot go on without the call)
  const live = opts.live?.();
  const r = await m.run(`cd ${quoted(dir)} || exit 1\nexport TERM=dumb CI=1\n${quoted(shell)} -lc ${quoted(line)}`, { ...opts, max: MAX_BUFFER, print: (text) => live?.push(text) }).finally(() => live?.over());
  const code = r.stopped === 'signal' ? stoppedBy(opts.signal) : r.stopped ? `killed (timeout after ${opts.timeout} ms)` : r.lost ? `unknown: the connection to ${host} was lost, and the command ended with it` : (r.code ?? 0);
  return { stdout: r.stdout, stderr: r.stderr, code, ...(r.stdout.length >= MAX_BUFFER || r.stderr.length >= MAX_BUFFER ? { cut: true } : {}) };
}

/** A run as the model reads it: the output cut to size, a hint, the exit code; `note` says where the whole of it is */
function rendered(r: ShellRun, timeout: number, note: string | null = null): string {
  return shellResult(r.stdout, r.stderr, r.code, [note, hintFor(r.code, r.stderr, timeout)].filter(Boolean).join('\n') || null, r.end);
}

/**
 * A run as the result of its call. `words` puts what else there is to say around the output. Of one too long for the
 * conversation the whole is kept in a file, once the hooks have seen it (ToolResult.whole).
 */
function resultOf(r: ShellRun, timeout: number, sessionId: string, words: (output: string) => string = (output) => output): Pick<ToolResult, 'content' | 'exit' | 'whole'> {
  const result = { content: words(rendered(r, timeout)), exit: r.code };
  if (r.stdout.length + r.stderr.length <= OUTPUT_BUDGET) return result;
  const text = words(joined(r.stdout, r.stderr, r.end ?? exitLine(r.code), hintFor(r.code, r.stderr, timeout)));
  return { ...result, whole: { text, keep: (whyNot) => words(rendered(r, timeout, whyNot ? `[the whole output (${text.length.toLocaleString('en-US')} characters) is in no file: ${whyNot}]` : savedNote(r, sessionId))) } };
}

/** Puts the whole of a long output into a file; the line that says where */
function savedNote(r: ShellRun, sessionId: string): string | null {
  const whole = joined(r.stdout, r.stderr, r.end ?? exitLine(r.code), null);
  const size = `${whole.length.toLocaleString('en-US')} characters, ${whole.split('\n').length.toLocaleString('en-US')} lines`;
  try {
    const file = saveOutput(whole, { dir: savedOutputDir(COMMAND_OUTPUT), sessionId, name: 'command' });
    return `[${r.cut ? 'it printed too much to keep all of it; the start' : 'the whole output'} (${size}) is in ${file}: read the part you need with grep, or read_file with offset and limit]`;
  } catch (err) {
    console.warn('[shell] could not save a long output:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * A command the user put in the background: a tab of the Terminal pane takes it over, as if terminal_run had left it
 * running there, and the model reads what it printed so far and how to follow it.
 */
function goneOn(command: string, folder: string, r: ShellRun, left: RunningCommand, timeout: number, ctx: ToolContext): Pick<ToolResult, 'content' | 'exit' | 'whole'> {
  const { id, ended } = ctx.terminal.adopt(command, folder, left);
  const { exit: _exit, ...result } = resultOf({ ...r, end: `[the user moved it to the background: it goes on in terminal ${id} — ${goesOn(id, followEnd(ctx, id, ended))}]` }, timeout, ctx.sessionId);
  return result;
}

/** How much of the run inside the sandbox a row keeps, when the command ran again outside */
const FIRST_RUN_KEPT = 4000;

/** What the model reads after Plan mode's read-only sandbox refused something */
export const PLAN_SANDBOX_NOTE = '[sandbox: Plan mode runs commands read-only, with no network; this one hit that limit]';

/** The first line of a result that ran outside after the sandbox blocked it */
export function rerunNote(line: string): string {
  return `[sandbox: blocked (${line}); allowed, ran again outside]`;
}

const describe = (what: string, last: string): string =>
  `Run ${what}; returns stdout, stderr, exit code. It starts in the working directory, so no need to cd there; path starts it in another folder. Edit files with edit_file or write_file, not scripts. Non-interactive only: nothing that waits for input; a sign-in (aws sso login, gh auth login) needs terminal_run. Default timeout 120 s, max 600 s.${last}`;
const BASE_DESCRIPTION = describe(`a ${SHELL_NAME} command`, MAC ? ' To find a file anywhere on this Mac: mdfind -name <name>, not find ~.' : '');

const BASE_PROPERTIES = {
  command: { type: 'string', description: 'The command line to execute' },
  path: { type: 'string', description: 'Folder to start in (default: working directory)' },
  description: { type: 'string', description: 'What the command does, in 5–10 words, for the user (shown when it asks for approval), e.g. "List the files in src"' },
  timeout_ms: { type: 'integer', description: 'Timeout in milliseconds (default 120000)' },
};

/**
 * The bash tool. `sandboxed`: the definition the model gets while the shell sandbox is on (sandbox.enabled), which
 * says what the sandbox allows ('sites': the websites the user listed, too) and takes outside: true. Both run the same way: the approval decides whether a call
 * runs in the sandbox (ApprovalResult.sandbox).
 */
function makeBash(sandboxed: boolean | 'sites' | 'there'): Tool {
  return {
    name: 'bash',
    description: sandboxed === 'there' ? describe('a shell command on the machine this session works on, over SSH', '') : sandboxed
      ? `${BASE_DESCRIPTION} Commands run in a sandbox that writes only in the session's folders and temp folders, with no secrets and ${sandboxed === 'sites' ? 'no network but the websites the user listed (a package registry, say)' : 'no network'}; one that hits it is checked, then run again outside. Set outside: true to skip the sandbox (the command is checked first) when a run failed for lack of access its error did not show.`
      : BASE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: sandboxed && sandboxed !== 'there' ? { ...BASE_PROPERTIES, outside: { type: 'boolean', description: 'Run outside the sandbox; the command is checked first' } } : BASE_PROPERTIES,
      required: ['command'],
    },
    async run(args, ctx) {
      const command = String(args.command ?? '').trim();
      if (!command) throw new Error('command is required');
      // A sign-in that waits for the user cannot finish here (no terminal, no stdin): said at once, before any approval
      const login = interactiveLogin(command);
      if (login) return { content: loginRedirect(login) };
      // Another folder (path) is approved, checked and shown as `cd '<folder>' && <command>` (permissions/paths.ts commandIn)
      const there = onMachine(ctx.cwd);
      const cwd = there?.dir ?? ctx.cwd;
      const folder = there && typeof args.path === 'string' ? args.path.trim().replace(/^~(?=$|\/)/, (await machine(there.host).connect()).home) : args.path;
      const start = shellStart(folder, cwd);
      const judged = commandIn(command, start, cwd);
      const from = envOf(ctx.config);
      // What the repository makes of a command that only reads: switched off (repo.env), or on the card (repo.starts)
      const repo = await repoPrograms(judged, ctx.cwd, there ? {} : { from, PATH: buildPath(from) });
      // Whose command it is, and in a space whose name a commit carries: set again after the login profile, and it goes along to another machine
      const env = { ...agentEnv(ctx.sessionId), ...spaceGitEnv(), ...repo.env };
      const starts = repo.starts.length ? { starts: repo.starts } : {};
      const approval = await ctx.approve('bash', judged, undefined, args.outside === true ? { ...starts, outside: true } : starts);
      if (!approval.ok) return { content: approval.message };
      const timeout = Math.min(Math.max(1000, Number(args.timeout_ms) || 120_000), 600_000);
      if (there) {
        const r = await runThere(there.host, command, start, { timeout, signal: ctx.signal, env, live: ctx.live });
        return resultOf(r, timeout, ctx.sessionId);
      }
      if (start !== path.resolve(cwd) && !(await fs.stat(start).then((st) => st.isDirectory(), () => false))) throw new Error(`path is not a folder: ${start}`);
      const told = (r: ShellRun, words?: (output: string) => string) => (r.left ? goneOn(judged, start, r, r.left, timeout, ctx) : resultOf(r, timeout, ctx.sessionId, words));
      const outside = async () => told(await runShell(command, start, { timeout, signal: ctx.signal, from, env, live: ctx.live }));
      const plan = approval.sandbox;
      if (!plan) return outside();
      const pass = plan.pass?.();
      const inside = await runShell(command, start, { timeout, signal: ctx.signal, sandbox: plan.profile, from, env: { ...env, ...pass?.env }, live: ctx.live }).catch((err) => {
        pass?.close();
        throw err;
      });
      if (inside.left) {
        // (its way to the websites is open for as long as it runs)
        inside.left.onExit(() => pass?.close());
        return { ...told(inside), sandbox: plan.readOnly ? { readOnly: true } : {} };
      }
      pass?.close();
      if (brokenProfile(inside.code, inside.stderr)) {
        // Nothing ran: the sandbox is off for the session, and the call is decided again as without it
        plan.broken();
        const again = await ctx.approve('bash', judged, undefined, starts);
        if (!again.ok) return { content: again.message };
        return outside();
      }
      const mark = (m: SandboxMark): SandboxMark => (plan.readOnly ? { readOnly: true, ...m } : m);
      // A block, unless only lines the login profile prints on its own show it (asked once per session, when needed)
      const site = siteBlock(inside.code, pass?.refused() ?? []);
      let block = site ?? detectBlock(inside.code, inside.stdout, inside.stderr);
      if (block && !site) block = detectBlock(inside.code, inside.stdout, inside.stderr, await plan.baseline().catch(() => []));
      if (!block || ctx.signal?.aborted) return { ...told(inside), sandbox: mark({}) };
      const blocked = { kind: block.kind, line: block.line };
      if (plan.readOnly) return { ...told(inside, (output) => `${output}\n${PLAN_SANDBOX_NOTE}`), sandbox: mark({ blocked }) };
      // Blocked: the check (or a card) decides on a run outside, told what kind of wall the first run hit
      const again = await ctx.approve('bash', judged, undefined, { ...starts, sandboxBlock: blocked });
      if (!again.ok) return { ...told(inside, (output) => `${again.message}\n\n[the run in the sandbox]\n${output}`), exit: undefined, sandbox: { blocked } };
      const out = await runShell(command, start, { timeout, signal: ctx.signal, from, env, live: ctx.live });
      return { ...told(out, (output) => `${rerunNote(block.line)}\n${output}`), sandbox: { blocked, outside: true, first: truncateMiddle(rendered(inside, timeout), FIRST_RUN_KEPT) } };
    },
  };
}

export const bash: Tool = makeBash(false);
/** bash as offered while the shell sandbox is on */
export const sandboxBash: Tool = makeBash(true);
/** …and as offered when the user listed websites it may reach (sandbox.allowSites) */
export const sitesBash: Tool = makeBash('sites');
/** …and in a session that works on another machine: no sandbox there, which is this Mac's */
export const bashThere: Tool = makeBash('there');
