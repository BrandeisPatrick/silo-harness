// MCP servers: their configs, connections, tools and calls (mcp.ts), OAuth sign-in and the token store (mcp-auth.ts),
// and the server and tool names a call carries for the window (mcp-names.ts).
export { loginPath, McpManager, type McpToolRef, PROJECT_FILE } from './mcp';
export { FileTokenStore } from './mcp-auth';
export { withMcpNames } from './mcp-names';
