// The MCP servers you have outside every space, for a space whose space.json shares them ("useMine": ["mcp"]): read from
// the config.json there, never written. A server of the space's own by the same name goes first, which is also how one of
// yours is turned off here (edit.ts). Their sign-ins are not shared: each space signs in for itself.

import path from 'node:path';
import type { McpServerConfig } from '../../shared/types';
import { currentSpace, isRecord, outerDataDir, readJson } from '../platform';

export function myServers(): Record<string, McpServerConfig> {
  if (!currentSpace()?.useMine.includes('mcp')) return {};
  try {
    const cfg = readJson(path.join(outerDataDir(), 'config.json'));
    return isRecord(cfg) && isRecord(cfg.mcpServers) ? (cfg.mcpServers as Record<string, McpServerConfig>) : {};
  } catch {
    console.warn('[mcp] your own servers are left out: the config.json outside the space is not JSON');
    return {};
  }
}
