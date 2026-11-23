// MCP in the window: Settings → MCP servers, the /mcp card and the debug hook's stand-in for oc.mcp (mcp.ts), what a
// server's row says and offers (mcp-model.ts), the real names behind a tool's model-facing name (mcp-labels.ts), a
// call's arguments on its approval card (mcp-args.ts) and the words of failed and folded MCP calls (mcp-calls.ts).
export { argsListHtml, argsObject } from './mcp-args.js';
export { mcpFoldWords, mcpProblem, type McpProblem, problemText } from './mcp-calls.js';
export { mcpNames, rememberMcpNames } from './mcp-labels.js';
export { createMcpPanel, installMcpActions, mcpCardHtml, type McpPanel, mockMcpSource, type MockMcpSource } from './mcp.js';
