// MCP servers: their configs and the project's .mcp.json (config.ts), the manager that connects them and calls their
// tools (manager.ts), what a call's result becomes (results.ts), OAuth sign-in and the token store (mcp-auth.ts), and
// the server and tool names a call carries for the window (mcp-names.ts).
export { loginPath, PROJECT_FILE } from './config';
export { McpManager, type McpToolRef } from './manager';
export { FileTokenStore } from './mcp-auth';
export { withMcpNames } from './mcp-names';
