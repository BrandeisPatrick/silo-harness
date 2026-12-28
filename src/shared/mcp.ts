/**
 * How an MCP server is reached. The stdio form is what Claude Code's .mcp.json uses, so project files can be shared:
 * { "mcpServers": { "name": { "command": "npx", "args": ["-y", "@scope/server"], "env": { "KEY": "${KEY}" } } } }
 */
export type McpServerConfig =
  | ({ type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; cwd?: string } & McpServerOptions)
  | ({ type: 'http' | 'sse'; url: string; headers?: Record<string, string>; oauth?: McpOAuthConfig } & McpServerOptions);

/** Keys every server entry may have, whatever its transport. */
export interface McpServerOptions {
  disabled?: boolean;
  /** Milliseconds a tool call may take (default 120 000); progress from the server restarts it, up to 10 minutes in all */
  timeout?: number;
  /** Only these tools (exact names) are offered to the model */
  enabledTools?: string[];
  /** These tools are never offered (wins over enabledTools) */
  disabledTools?: string[];
}

/** OAuth sign-in for a remote server (Claude Code's keys). */
export interface McpOAuthConfig {
  /** A client id registered with the authorization server beforehand; without it the app registers itself */
  clientId?: string;
  /** A fixed port for the 127.0.0.1 callback (some pre-registered clients need it); default: a free one */
  callbackPort?: number;
  /** Scopes to ask for; default: what the server advertises */
  scopes?: string[];
}

/** user: stored in the app's settings; project: <workingDirectory>/.mcp.json; plugin: of an installed plugin */
export type McpScope = 'user' | 'project' | 'plugin';

export interface McpToolInfo {
  /** The server's own tool name */
  name: string;
  /** The name the model calls it by: mcp__<server>__<tool> (as in Claude Code) */
  fullName: string;
  description: string;
  /** readOnlyHint from the tool's annotations: such tools run without asking in every mode */
  readOnly: boolean;
  /** destructiveHint === true: auto mode pauses for these like it does for risky commands */
  destructive: boolean;
  /** The tool's `title` (else `annotations.title`), one line, at most 64 characters: for the interface only */
  title?: string;
}

/** The real names behind an MCP tool's model-facing name (mcp__<server>__<tool> is sanitised and may be shortened) */
export interface McpCallNames {
  server: string;
  tool: string;
  title?: string;
}

/**
 * blocked: a project server that the user has not enabled for this working directory yet (it never starts until then).
 * reconnecting: a remote server lost its connection and is being reconnected. needs-auth: a remote server answered
 * 401 and waits for the user to sign in. authorizing: sign-in is waiting for the browser.
 */
export type McpStatus = 'connecting' | 'connected' | 'reconnecting' | 'needs-auth' | 'authorizing' | 'error' | 'disabled' | 'blocked';

export interface McpServerInfo {
  name: string;
  scope: McpScope;
  /** Scope plugin: the plugin, and the server's own name in it (`name` is plugin_<plugin>_<server>) */
  plugin?: { name: string; server: string };
  transport: 'stdio' | 'http' | 'sse';
  /** For display: the command line, or the URL */
  target: string;
  status: McpStatus;
  /** For error: what went wrong (connection failure, the last stderr lines); for blocked: how to enable it */
  error?: string;
  /** Empty unless connected */
  tools: McpToolInfo[];
  /** The server's own name, version and title from the handshake (untrusted text) */
  serverInfo?: { name: string; version: string; title?: string };
  /** The config with every env and header value written as a ${VAR} reference (no secret leaves the main process) */
  config: McpServerConfig;
  /** The ${VAR} references in the config: what reads each (`to`: the host a remote server sends it to) and whether it is set */
  vars?: { name: string; to?: string; set: boolean }[];
  /** Referenced variables that are not set (and have no default) */
  unset?: string[];
  /** Tools the server offers that enabledTools/disabledTools keep from the model */
  hiddenTools?: string[];
  /** The same tools, described, for Settings to list them as off */
  offTools?: McpToolInfo[];
  /** A remote server with OAuth tokens stored */
  signedIn?: boolean;
}

export interface McpApi {
  list(): Promise<McpServerInfo[]>;
  /**
   * Adds a server and connects it. `spec` is a command line ("npx -y @scope/server --flag"), a URL (http transport),
   * or a JSON snippet: {"command": …}/{"type": "http", "url": …}, or a whole {"mcpServers": {…}} block as servers
   * document them (then every server in it is added and `name` is ignored). `env` is for stdio servers (KEY → value).
   * Rejects with a message when the name is taken, the spec cannot be read, or a project file cannot be written.
   * Returns the new list.
   */
  add(name: string, spec: string, scope: McpScope, env?: Record<string, string>, headers?: Record<string, string>, folder?: string): Promise<McpServerInfo[]>;
  remove(name: string, scope: McpScope): Promise<McpServerInfo[]>;
  /** User servers: the disabled flag. Project servers: enabled=true trusts the server for this working directory (status blocked → connecting). */
  setEnabled(name: string, scope: McpScope, enabled: boolean): Promise<McpServerInfo[]>;
  reconnect(name: string, scope: McpScope): Promise<McpServerInfo[]>;
  /** Starts OAuth sign-in for a remote server (opens the browser); returns at once with status authorizing */
  signIn(name: string, scope: McpScope): Promise<McpServerInfo[]>;
  cancelSignIn(name: string, scope: McpScope): Promise<McpServerInfo[]>;
  /** Deletes the server's tokens and client registration */
  signOut(name: string, scope: McpScope): Promise<McpServerInfo[]>;
  /** Turns one tool of a user server off (disabledTools) or back on */
  setToolEnabled(name: string, scope: McpScope, tool: string, enabled: boolean): Promise<McpServerInfo[]>;
  /** A local server's last lines of stderr, secrets cut (for Show log) */
  log(name: string, scope: McpScope): Promise<string[]>;
  /** The full list whenever a server's status or tools change */
  onServers(cb: (servers: McpServerInfo[]) => void): () => void;
}
