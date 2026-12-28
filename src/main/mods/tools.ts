// The tools mods give the agent (contributes.tools, answered by one of the mod's views; docs/mods.md, Tools). To a
// session a mod's tools are those of a server named mod_<id>: they load when needed, and the cards, the permission rules,
// Auto mode's check, Plan mode and custom agents treat them as any server's (mcp/view.ts). The call itself goes the
// way a hook does: to the window, which hands it to the view and brings the answer back.

import { randomUUID } from 'node:crypto';
import type { App } from '../app';
import type { ModInfo, ModPermission, ModToolManifest } from '../../shared/mods';
import type { ModServer } from '../mcp';
import { isRecord } from '../platform';

/** How long a tool may take when its entry does not say */
const TOOL_TIMEOUT_MS = 60_000;
const REPLY_MAX_CHARS = 2000;

/** With one of these a mod's page can change something or send what it was handed away, so its tools are never taken for read-only */
const REACHES_OUT: readonly ModPermission[] = ['network', 'session:send', 'session:control', 'config:write', 'schedules', 'remote'];

/** What a page answered: its result, what its handler threw, or why nothing came */
export interface PageReply {
  result?: unknown;
  error?: string;
  skipped?: string;
}

/** Requests the window hands to a mod's page. Each waits for its answer, its time to run out or its call to be stopped. */
export class PageAsks {
  private readonly waiting = new Map<string, (r: PageReply) => void>();

  constructor(private readonly open: () => boolean) {}

  ask(send: (id: string) => void, timeoutMs: number, signal?: AbortSignal): Promise<PageReply> {
    return new Promise((resolve) => {
      if (!this.open()) return resolve({ skipped: 'the window is not open, so its views are not loaded' });
      if (signal?.aborted) return resolve({ skipped: 'it was stopped' });
      const id = randomUUID();
      const end = (r: PageReply) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stopped);
        this.waiting.delete(id);
        resolve(r);
      };
      const stopped = () => end({ skipped: 'it was stopped' });
      const timer = setTimeout(() => end({ skipped: `did not answer within ${Math.round(timeoutMs / 100) / 10} s` }), timeoutMs);
      signal?.addEventListener('abort', stopped, { once: true });
      this.waiting.set(id, end);
      send(id);
    });
  }

  /** The window's answer to a request; one that no longer waits is dropped. */
  answer(id: unknown, reply: unknown): void {
    const r = isRecord(reply) ? reply : {};
    this.waiting.get(String(id))?.({
      result: r.result,
      ...(typeof r.error === 'string' ? { error: r.error.slice(0, REPLY_MAX_CHARS) } : {}),
      ...(typeof r.skipped === 'string' ? { skipped: r.skipped.slice(0, 300) } : {}),
    });
  }

  close(): void {
    for (const end of [...this.waiting.values()]) end({ skipped: 'the mods were closed' });
  }
}

/** The server its tools belong to, which rules name: a project's or a plugin's mod never shares one with yours of the same id */
export function modServerName(m: Pick<ModInfo, 'id' | 'scope' | 'plugin'>): string {
  return m.scope === 'project' ? `mod_project_${m.id}` : m.scope === 'plugin' ? `mod_plugin_${m.plugin ?? ''}_${m.id}` : `mod_${m.id}`;
}

/** Whether a call of the tool runs without a card: the mod says it only reads, and nothing it was granted reaches further */
export function runsFreely(t: ModToolManifest, m: Pick<ModInfo, 'granted'>): boolean {
  return t.readOnly === true && !m.granted.some((p) => REACHES_OUT.includes(p));
}

/** A handler's answer as the model reads it: text as it is, anything else as JSON */
function textOf(result: unknown): string {
  if (result === undefined || result === null) return 'Done.';
  return typeof result === 'string' ? result : JSON.stringify(result, null, 1);
}

/** The mods that give the agent tools now: on, and with the permission. */
export function modServers(app: App, asks: PageAsks, list: ModInfo[], project: string): ModServer[] {
  return list
    .filter((m) => m.state === 'on' && m.granted.includes('tools') && m.manifest?.contributes?.tools?.length)
    .map((m) => ({
      name: modServerName(m),
      label: m.manifest!.name,
      scope: m.scope === 'project' || m.scope === 'plugin' ? m.scope : 'user',
      folder: m.scope === 'project' ? project : '',
      tools: m.manifest!.contributes!.tools!.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters, readOnly: runsFreely(t, m) })),
      call: async (tool, input, signal, sessionId) => {
        const timeoutMs = (m.manifest!.contributes!.tools!.find((t) => t.name === tool)?.timeout ?? TOOL_TIMEOUT_MS / 1000) * 1000;
        const r = await asks.ask((id) => app.push('mods:tool', { id, mod: m.key, tool, input, sessionId, timeoutMs }), timeoutMs, signal);
        if (r.skipped) throw new Error(`The mod "${m.manifest!.name}" gave no answer: ${r.skipped}.`);
        return { content: [{ type: 'text', text: r.error ?? textOf(r.result) }], isError: r.error !== undefined };
      },
    }));
}
