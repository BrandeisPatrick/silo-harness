// The MCP servers and permission rules sections of Settings: their panels, the list each follows (from the main process,
// or the debug hook's mock), the window's copy of the config fields the main process owns, and the /mcp card.

import type { AppConfig, McpApi, McpServerInfo, RulesApi, SiloHarnessApi } from '../../shared/types';
import { byId as $, cleanError } from '../dom.js';
import { createMcpPanel, installMcpActions, mcpCardHtml, type MockMcpSource } from '../mcp/index.js';
import type { ConfirmOptions } from '../side-pane/index.js';
import { createRulesPanel } from './rules.js';

export interface PanelsDeps {
  /** renderer.ts's shared state: the debug hook's mocks `debugMcp` and `debugRules`, and `config`'s accessor */
  state: { config: AppConfig; debugMcp: MockMcpSource | null; debugRules: RulesApi | null };
  oc: Pick<SiloHarnessApi, 'mcp' | 'getConfig' | 'rules'>;
  confirmAction(opts: ConfirmOptions): Promise<boolean>;
  openSettings(section?: string): void;
  addSystemMessage(text: string, kind?: 'info' | 'error' | 'notice', group?: string): HTMLElement;
  addNode(el: HTMLElement): void;
}

export function createPanels(deps: PanelsDeps) {
  const { state, oc, confirmAction, openSettings, addSystemMessage, addNode } = deps;

  // ---------- MCP servers (Settings section and /mcp) ----------

  let mcpUnsubscribe: (() => void) | null = null;

  function mcpSource(): McpApi {
    return state.debugMcp ?? oc.mcp;
  }

  /**
   * mcpServers, mcpTrusted, allowRules and recentDirs are managed by the main process: keep this window's copy current
   * so saving Settings (or any other setConfig) passes them through unchanged.
   */
  async function syncOwnedConfig(): Promise<void> {
    try {
      const latest = await oc.getConfig();
      if (latest && typeof latest === 'object') {
        state.config = {
          ...state.config,
          mcpServers: latest.mcpServers ?? state.config.mcpServers,
          mcpTrusted: latest.mcpTrusted ?? state.config.mcpTrusted,
          mcpTrustedEntries: latest.mcpTrustedEntries ?? state.config.mcpTrustedEntries,
          allowRules: latest.allowRules ?? state.config.allowRules,
          recentDirs: latest.recentDirs ?? state.config.recentDirs,
        };
      }
    } catch {
      /* the next full read catches up */
    }
  }

  const mcpPanel = createMcpPanel({
    els: {
      list: $('mcp-list'),
      status: $('mcp-status'),
      name: $<HTMLInputElement>('mcp-name'),
      nameLabel: $('mcp-name-label'),
      spec: $<HTMLTextAreaElement>('mcp-spec'),
      env: $<HTMLTextAreaElement>('mcp-env'),
      scope: $<HTMLSelectElement>('mcp-scope'),
      add: $<HTMLButtonElement>('mcp-add-btn'),
      error: $('mcp-add-error'),
    },
    source: mcpSource,
    confirm: confirmAction,
    cleanError,
    onMutated: () => void syncOwnedConfig(),
    projectDir: () => state.config?.workingDirectory ?? '',
  });

  /** Follows the list the source pushes whenever a server's status or tools change (oc.mcp, or the debug mock). */
  function subscribeMcp(): void {
    mcpUnsubscribe?.();
    mcpUnsubscribe = null;
    const off = mcpSource().onServers((list) => {
      mcpPanel.render(list);
      if (!state.debugMcp) void syncOwnedConfig();
    });
    mcpUnsubscribe = typeof off === 'function' ? off : null;
  }

  // The /mcp card's links and a failed MCP call's "Sign in" / "Open MCP servers" (mcp.ts installMcpActions)
  installMcpActions(document, { source: mcpSource, servers: () => mcpPanel.servers(), openSettings: () => openSettings('mcp-section'), panel: mcpPanel, cleanError, notify: (m) => void addSystemMessage(m, 'error') });

  /** /mcp: the servers with their status and tool names (or how to add one), and a way into Settings. */
  async function addMcpCard(): Promise<void> {
    let servers: McpServerInfo[] = mcpPanel.servers();
    let note: string | undefined;
    try {
      servers = await mcpSource().list();
      mcpPanel.render(servers);
    } catch (err) {
      note = `Couldn't load the servers: ${cleanError(err)}`;
    }
    const el = document.createElement('div');
    el.className = 'msg system notice card mcp-card';
    el.innerHTML = `${mcpCardHtml(servers, note)}<div class="mcp-card-foot"><button type="button" class="link-btn mcp-manage">Manage in Settings…</button></div>`;
    el.querySelector<HTMLButtonElement>('.mcp-manage')!.onclick = () => openSettings('mcp-section');
    addNode(el);
  }

  // ---------- Permissions: "Always allow … in this project" rules (Settings section) ----------


  function rulesSource(): RulesApi {
    return state.debugRules ?? oc.rules;
  }

  const rulesPanel = createRulesPanel({
    els: {
      cwd: $('rules-cwd'),
      list: $('rules-list'),
      allow: $('rules-allow'),
      ask: $('rules-ask'),
      deny: $('rules-deny'),
      reasons: $('rules-reasons'),
      addList: $('rules-add-list') as HTMLSelectElement,
      addInput: $('rules-add-input') as HTMLInputElement,
      addBtn: $('rules-add-btn') as HTMLButtonElement,
      addError: $('rules-add-error'),
      managedOnly: $('rules-managed-only'),
      managedFor: $('rules-managed-for'),
      managedFile: $('rules-managed-file'),
      managed: $('rules-managed'),
      fileFor: $('rules-file-for'),
      fileName: $('rules-file-name'),
      file: $('rules-file'),
      globalFor: $('rules-global-for'),
      globalFile: $('rules-global-file'),
      global: $('rules-global'),
      claude: $('rules-claude'),
      plugins: $('rules-plugins'),
      ignored: $('rules-ignored'),
      status: $('rules-status'),
    },
    source: rulesSource,
    cleanError,
    onMutated: () => {
      if (!state.debugRules) void syncOwnedConfig();
    },
    projectDir: () => state.config?.workingDirectory ?? '',
  });

  return { mcpPanel, subscribeMcp, addMcpCard, rulesPanel };
}
