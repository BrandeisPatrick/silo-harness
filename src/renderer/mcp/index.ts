// MCP in the window: Settings → MCP servers and the debug hook's stand-in for oc.mcp (mcp.ts), the /mcp card
// (mcp-card.ts), what a server's row says and offers (mcp-model.ts), the real names behind a tool's model-facing name
// (mcp-labels.ts), a call's arguments on its approval card (mcp-args.ts) and the words of failed and folded MCP calls
// (mcp-calls.ts).
export { argsListHtml, argsObject } from './mcp-args.js';
export { mcpFoldWords, mcpProblem, type McpProblem, problemText } from './mcp-calls.js';
export { mcpNames, rememberMcpNames } from './mcp-labels.js';
export { installMcpActions, mcpCardHtml } from './mcp-card.js';
export { createMcpPanel, type McpPanel, mockMcpSource, type MockMcpSource } from './mcp.js';
