// `${VAR}` and `${VAR:-default}` in strings from settings files, .mcp.json and provider entries. No dependencies, so
// the command-line tool can load it without the rest of the app.

/** Expands `${VAR}` and `${VAR:-default}` against `env` (unset with no default: empty). */
export function expandEnvRefs(s: string, env: NodeJS.ProcessEnv = process.env): string {
  return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, fallback?: string) => env[name] ?? fallback ?? '');
}

/** The variables a session's config comes with, when they are not the app's own (config/settings.ts configIn). A symbol: spread copies keep it, JSON never has it. */
const CONFIG_ENV = Symbol('env');

/** The environment what runs for a session gets: its project's `env` block over the app's, whichever project is on screen. */
export function envOf(cfg: object | null | undefined): NodeJS.ProcessEnv {
  return (cfg as { [CONFIG_ENV]?: NodeJS.ProcessEnv } | null | undefined)?.[CONFIG_ENV] ?? process.env;
}

export function withEnv<T extends object>(cfg: T, env: NodeJS.ProcessEnv): T {
  return { ...cfg, [CONFIG_ENV]: env };
}

/** `cfg` with the environment as it is now, for a run: it keeps that when the window moves to another project. */
export const withEnvKept = <T extends object>(cfg: T): T => withEnv(cfg, { ...envOf(cfg) });

/**
 * Set for every command an agent runs, and so for all that the command starts, here and on another machine: the session it
 * came from (mcp:<name> for an MCP server, which works for several). What only a person may do says no there (`silo run
 * --approve`). Not in the terminal tabs a person opens.
 */
export const AGENT_SESSION = 'SILO_AGENT_SESSION';

export const agentEnv = (session: string): Record<string, string> => ({ [AGENT_SESSION]: session });

/** The session whose command started this process, or one it came from */
export const agentSession = (env: NodeJS.ProcessEnv = process.env): string | undefined => env[AGENT_SESSION] || undefined;

/** A valid environment variable name: letters, digits and _, not starting with a digit. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Variable names that hold a secret by their look: a project's env block may not set them, and a sandboxed command does not get them. */
export const SECRET_ENV_NAME = /(KEY|TOKEN|SECRET|PASSWORD)$/i;
