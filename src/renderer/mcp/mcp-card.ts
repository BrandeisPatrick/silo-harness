// The /mcp notice card: its markup, and what its links and a failed call's row do.

import type { McpApi, McpServerInfo } from '../../shared/types';
import { escapeHtml } from '../dom.js';
import { cleanServers, mcpKey, type McpPanel } from './mcp.js';
import { callServer } from './mcp-labels.js';
import { primaryAction, shownName, statusText, statusTone } from './mcp-model.js';

/**
 * The body of the /mcp card: one line per server (dot, name, status words with the count, and its action as a link:
 * Sign in, Retry, or Trust, which opens Settings at that row), or how to add one. The links send an "mcp-action"
 * event (see installMcpActions).
 */
export function mcpCardHtml(servers: McpServerInfo[], note?: string): string {
  const list = cleanServers(servers);
  let html = '<div class="md"><p><strong>MCP servers</strong></p>';
  if (note) html += `<p>${escapeHtml(note)}</p>`;
  if (!list.length) return html + '<p>No servers yet. Add one in Settings → MCP servers.</p></div>';
  html += '</div><ul class="mcp-card-list">';
  for (const s of list) {
    const p = primaryAction(s);
    const action = p?.kind === 'cancel' ? null : p;
    const link = action
      ? `<button type="button" class="link-btn mcp-card-action" data-action="${action.kind}" data-name="${escapeHtml(s.name)}" data-scope="${s.scope}">${escapeHtml(action.label)}</button>`
      : '';
    html +=
      `<li class="mcp-card-item" data-name="${escapeHtml(s.name)}" data-status="${s.status}"><span class="mcp-dot ${s.status}" aria-hidden="true"></span>` +
      `<span class="mcp-card-name">${escapeHtml(shownName(s))}</span>${s.scope === 'project' ? '<span class="mcp-scope project">project</span>' : s.plugin ? `<span class="mcp-scope plugin">${escapeHtml(s.plugin.name)}</span>` : ''}` +
      `<span class="mcp-card-status tone-${statusTone(s.status)}">${escapeHtml(statusText(s))}</span>${link}</li>`;
  }
  return html + '</ul>';
}

export interface McpActionsOptions {
  source: () => McpApi;
  servers: () => McpServerInfo[];
  /** Opens Settings at MCP servers */
  openSettings: () => void;
  panel: McpPanel;
  cleanError: (err: unknown) => string;
  /** Where a failure is said (the row's own line stays as it was) */
  notify: (message: string) => void;
}

/**
 * Answers the "mcp-action" events of the /mcp card's links and of a failed call's row: Sign in and Retry act on the
 * server (only on that click), Trust and "Open MCP servers" open Settings at the row (Trust with its confirmation open).
 */
export function installMcpActions(root: HTMLElement | Document, o: McpActionsOptions): void {
  const handle = async (ev: Event) => {
    const d = (ev as CustomEvent).detail as { action?: string; server?: string; scope?: string } | undefined;
    const name = typeof d?.server === 'string' ? d.server : '';
    if (!name) return;
    const find = () => o.servers().find((x) => x.name === name && (!d?.scope || x.scope === d.scope)) ?? o.servers().find((x) => x.name === name || callServer(x) === name);
    if (!find()) await o.panel.refresh();
    const s = find();
    const api = o.source();
    try {
      if (d?.action === 'sign-in' && s && s.status === 'needs-auth') await api.signIn(s.name, s.scope);
      else if (d?.action === 'retry' && s) await api.reconnect(s.name, s.scope);
      else {
        o.openSettings();
        // After Settings has opened and re-read the list
        if (s) window.setTimeout(() => o.panel.showRow(mcpKey(s), d?.action === 'trust'), 250);
      }
    } catch (err) {
      o.notify(`Couldn't ${d?.action === 'retry' ? 'reconnect' : 'sign in to'} ${name}: ${o.cleanError(err)}`);
    }
  };
  root.addEventListener('mcp-action', (ev) => void handle(ev));
  // The /mcp card's links
  root.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest?.<HTMLButtonElement>('.mcp-card-action');
    if (!btn) return;
    btn.dispatchEvent(new CustomEvent('mcp-action', { bubbles: true, detail: { action: btn.dataset.action, server: btn.dataset.name, scope: btn.dataset.scope } }));
  });
}
