// What an organisation's lists are asked about a program that is about to start, a hook's or an MCP server's, or about
// the address one posts to (policy.use.hook, policy.use.mcp): the command with every setting filled in, the file its name
// leads to, and the variables that would have it run other code than its name says. The caller starts what it asked about.

import type { HookStart, SettingsHookSet } from '../hooks';
import { NETWORK_ENV_NAME, programFile, settingsEnv } from '../platform';
import { policy } from './policy';
import type { McpWhat } from './policy-lists';
import { RUNS_CODE_ENV } from './project-scope';

/** An MCP server that is about to start or to be called (mcp/wanted.ts AsRun) */
interface ServerStart {
  url?: string;
  command?: string;
  args?: readonly string[];
  cwd?: string;
  /** The variables its entry, or its plugin, gives it */
  sets?: Readonly<Record<string, string>>;
  /** The environment it gets those on top of */
  env?: NodeJS.ProcessEnv;
}

/** Of `env`, what decides which code runs. Proxies and certificates are the `network` block's, and run nothing. */
const deciding = (env: Readonly<Record<string, string | undefined>>, names: readonly string[] = Object.keys(env)): Record<string, string> =>
  Object.fromEntries(names.filter((n) => RUNS_CODE_ENV.test(n) && !NETWORK_ENV_NAME.test(n) && env[n] !== undefined).map((n) => [n, env[n]!]));

/** … as far as an `env` block of a settings file or a plugin set it: the organisation's own is its word, and what the shell had is the person's */
function fromSettings(env: NodeJS.ProcessEnv): Record<string, string> {
  const theirs = new Set(policy.files().flatMap((f) => Object.keys((f.data.env ?? {}) as object)));
  return deciding(env, settingsEnv(env).filter((n) => !theirs.has(n)));
}

const started = (at: { command: string; args?: readonly string[]; cwd?: string; line?: true }, env: NodeJS.ProcessEnv, sets: Record<string, string>): McpWhat => {
  const { cwd = '/', ...what } = at;
  return { ...what, env: sets, fileOf: (name) => programFile(name, cwd, sets.PATH ?? env.PATH) };
};

/** Why an organisation's list does not let this hook run (HookEngine's `refuses`), or null. Its own always may. */
export function hookRefused(at: HookStart, source: SettingsHookSet['source'] | 'mod'): string | null {
  if (source === 'managed') return null;
  if ('url' in at) return policy.why('hookTarget', { url: at.url });
  const what = at.line === undefined ? { command: at.program, args: at.args } : { command: at.line, line: true as const };
  return policy.why('hookTarget', started({ ...what, cwd: at.cwd }, at.env, fromSettings(at.env)));
}

/** Why an organisation's list does not let this MCP server be started or called (McpManager's `refuses`), or null */
export function serverRefused(at: ServerStart): string | null {
  if (at.command === undefined) return policy.why('mcp', { url: at.url });
  const env = at.env ?? {};
  return policy.why('mcp', started({ command: at.command, args: at.args, cwd: at.cwd }, env, { ...fromSettings(env), ...deciding(at.sets ?? {}) }));
}
