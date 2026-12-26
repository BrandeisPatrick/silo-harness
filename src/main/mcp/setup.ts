// The MCP servers' part of the Customize page. The manager itself is made with the app (index.ts), and app/setup.ts
// answers the window about it.

import type { App } from '../app';
import { count } from '../parts';
import type { McpManager } from './manager';

export function setupMcp(app: App): void {
  const manager = app.service<McpManager>('mcp');
  manager?.on('servers', () => app.parts.changed());
  // (the manager knows the servers of the project on screen)
  const list = () => manager?.list() ?? [];
  app.parts.register({
    id: 'mcp',
    name: 'MCP servers',
    what: 'Tools from other programs and services.',
    group: 'What you can add',
    order: 5,
    opens: { settings: 'mcp' },
    held: { keys: ['policy.use.mcp'] },
    now() {
      const all = list();
      if (!all.length) return { text: 'None yet', from: [] };
      const on = all.filter((s) => s.status === 'connected').length;
      const wait = all.filter((s) => s.status === 'blocked').length;
      const from = (['project', 'user', 'plugin'] as const).filter((scope) => all.some((s) => s.scope === scope));
      return { text: `${count(all.length, 'server')}, ${on} connected${wait ? `, ${wait} not approved yet` : ''}`, from };
    },
    project() {
      const n = list().filter((s) => s.scope === 'project').length;
      return { text: n ? `${count(n, 'server')} in .mcp.json` : '' };
    },
  });
}
