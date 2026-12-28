// MCP servers: their configs and the project's .mcp.json (config.ts), those of plugins (plugin-servers.ts), the servers there should be (wanted.ts), the manager that connects them and calls their
// tools (manager.ts), what the user changes of them (edit.ts), your own in a space that shares them (mine.ts), what a project folder's sessions have of them (view.ts), what a call's result becomes (results.ts), OAuth sign-in and the token store (mcp-auth.ts), and
// the server and tool names a call carries for the window (mcp-names.ts).
export { configVars, PROJECT_FILE, targetOf } from './config';
export { McpManager } from './manager';
export { FileTokenStore, type TokenStore } from './mcp-auth';
export { myServers } from './mine';
export { withMcpNames } from './mcp-names';
export { approvalDetail } from './results';
export { type McpToolRef, type McpTools, type ModServer, sessionServers } from './view';
export { pluginOptionVars, pluginServerConfig, pluginServerName, pluginVars } from './plugin-servers';
