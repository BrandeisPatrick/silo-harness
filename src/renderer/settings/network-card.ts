// Settings → Developer → Network: the way to the network that is in effect (the proxy, the certificates, offline; set in
// settings.json, src/main/platform/network.ts) and Check connections, which really calls everything in use and lists
// what answered, how fast, and what to do about the rest (src/main/app/reach.ts, the same as `silo doctor --reach`).

import type { NetworkStatus, ReachResult } from '../../shared/network';
import { onPush } from '../rpc.js';
import { proxyLine, reachLine } from './model.js';
import { button, busy, card, chip, note, row, type CardEl, type Row } from './ui.js';
import type { Ctx } from './ctx.js';

export function networkCard(ctx: Ctx): { card: CardEl; load(): Promise<void> } {
  let status: NetworkStatus | null = null;
  const proxy: Row = row(
    { id: 'network-proxy', title: 'Proxy', desc: '', keywords: 'network proxy https_proxy no_proxy noProxy internet company corporate firewall connection settings.json' },
    button('Open settings.json', () => void ctx.call('settings.open', 'user').catch((err) => proxy.problem(ctx.cleanError(err))), { icon: 'file' }),
  );
  const authorities = row({ id: 'network-ca', title: 'Certificate authorities', desc: '', keywords: 'network certificate authority ca caFile tls ssl trust company corporate' });
  const client = row({ id: 'network-client', title: 'Client certificate', desc: '', keywords: 'network client certificate mtls clientCert clientKey' });
  const offline = row({ id: 'network-offline', title: 'Offline', desc: 'No update check, web search or CDNs. Commands and MCP servers still connect.', keywords: 'network offline air gapped no internet' });
  offline.el.querySelector('.sp-row-title')!.append(chip('On'));
  const check: Row = row(
    { id: 'network-check', title: 'Check connections', desc: 'Calls everything in use once. The model is asked for one word, which costs a little.', keywords: 'network test connection reach doctor reachable internet proxy certificate troubleshoot' },
    button('Check', (b) => void run(b), { icon: 'plug' }),
  );
  const c = card('Network', proxy, authorities, client, offline, check);
  c.classList.add('sp-net');

  function show(s: NetworkStatus): void {
    status = s;
    proxy.setDesc(proxyLine(s));
    proxy.problem(s.problem ? `${s.problem}.` : null);
    authorities.el.hidden = !s.caFile;
    if (s.caFile) authorities.setDesc(s.caFile.problem ? s.caFile.path : `${s.caFile.count} from ${s.caFile.path}${s.caFile.from === 'network.caFile' ? '' : ` (${s.caFile.from})`}, beside those macOS knows`);
    authorities.problem(s.caFile?.problem ? `${s.caFile.from} cannot be used: ${s.caFile.problem}.` : null);
    client.el.hidden = !s.clientCert;
    client.setDesc(s.clientCert ? `${s.clientCert.path}, for a server that asks for one` : '');
    client.problem(s.clientCert?.problem ? `network.clientCert cannot be used: ${s.clientCert.problem}.` : null);
    offline.el.hidden = !s.offline;
    // Whose they are, when an organisation set them
    for (const [r, field] of [[proxy, 'proxy'], [authorities, 'caFile'], [client, 'clientCert'], [offline, 'offline']] as const) {
      r.control.querySelector('.sp-lock')?.remove();
      if (ctx.ownerOf(`network.${field}`) === 'managed') r.control.querySelector('.sp-saved')!.after(ctx.lock('managed'));
    }
    ctx.refreshSearch();
  }

  // ---------- Check connections ----------

  const results: HTMLElement[] = [];
  function clear(): void {
    for (const el of results.splice(0)) el.remove();
  }
  function add(r: ReachResult): void {
    const el = row({ id: `network-result-${results.length}`, title: r.name, desc: reachLine(r, status?.proxy ?? null), keywords: 'connection check result' });
    el.el.querySelector('.sp-row-title')!.append(chip(r.skipped ? 'Not tried' : r.ok ? 'OK' : 'Failed', r.skipped ? 'neutral' : r.ok ? 'ok' : 'danger'));
    if (r.error) el.problem(r.error);
    results.push(el.el);
    c.body.append(el.el);
  }
  // Each as it is there; the whole list, in its own order, at the end
  let running = false;
  onPush('network:checked', (r) => {
    if (running && r) add(r);
  });
  async function run(b: HTMLButtonElement): Promise<void> {
    check.problem(null);
    clear();
    running = true;
    const label = b.querySelector('span')!;
    label.textContent = 'Checking…';
    try {
      const all = await busy(b, () => ctx.call('network.check'));
      clear();
      all.forEach(add);
    } catch (err) {
      check.problem(ctx.cleanError(err));
    } finally {
      running = false;
      label.textContent = 'Check';
      ctx.refreshSearch();
    }
  }

  async function load(): Promise<void> {
    try {
      show(await ctx.call('network.status'));
      c.hidden = false;
    } catch (err) {
      if (ctx.isUnknown(err)) c.hidden = true;
      else c.body.replaceChildren(note(`Couldn't read the network settings: ${ctx.cleanError(err)}`, 'error'));
    }
  }
  onPush('settings:changed', () => {
    if (c.isConnected) void load();
  });
  return { card: c, load };
}
