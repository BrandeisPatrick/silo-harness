// The agent's side of the Agent Client Protocol, version 1 (agentclientprotocol.com): what an editor asks for, and
// which of its sessions is meant. The sessions are kept in <folder>/<session>/, apart from the app's own: the app may
// be running, and it holds its sessions in memory.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { McpServerConfig } from '../../shared/types';
import type { AppHost } from '../app';
import { siloCommand } from '../platform';
import { type Connection, INVALID_PARAMS, INVALID_REQUEST, NO_METHOD, NOT_FOUND, type Params, RpcError, SIGN_IN } from './connection';
import { type EditorAbilities, EditorSession } from './session';

export type { EditorAbilities };

const VERSION = 1;
/** How many conversations are kept */
/** How many sessions are kept, when nobody says (EditorServerOptions.most) */
export const KEEP_SESSIONS = 200;
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ABOUT = 'about.json';

/** What a session is opened with */
export interface OpenSession {
  /** Its own folder, where the conversation is kept */
  dir: string;
  cwd: string;
  folders: string[];
  /** MCP servers the editor passes on, by name */
  servers: Record<string, McpServerConfig>;
  can: EditorAbilities;
}

export interface OpenedSession {
  app: AppHost;
  servers: Promise<string[]>;
}

export interface EditorServerOptions {
  /** Where the sessions are kept */
  dir: string;
  version: string;
  /** Builds the app of one session. Throws when no model is set up (the message says what to do) */
  open(o: OpenSession): OpenedSession;
  /** Throws as `open` does when no model is set up */
  check(): void;
  /** How many sessions are kept */
  most?(): number;
}

interface About {
  cwd: string;
  title?: string;
  updatedAt: string;
  folders?: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const pairs = (v: unknown): Record<string, string> => Object.fromEntries((Array.isArray(v) ? v : []).filter(isRecord).map((e) => [String(e.name), String(e.value ?? '')]));

function folder(v: unknown, what: string): string {
  if (typeof v !== 'string' || !path.isAbsolute(v)) throw new RpcError(INVALID_PARAMS, `${what} has to be an absolute path.`);
  if (!fs.statSync(v, { throwIfNoEntry: false })?.isDirectory()) throw new RpcError(INVALID_PARAMS, `There is no folder ${v}.`);
  // As the editor writes it, so that the files Silo names are the ones it knows
  return path.resolve(v);
}

/** The editor's MCP servers in the words of Silo's settings */
function serversOf(v: unknown): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = {};
  for (const s of Array.isArray(v) ? v : []) {
    if (!isRecord(s) || !s.name) continue;
    if ((s.type === 'http' || s.type === 'sse') && typeof s.url === 'string') out[String(s.name)] = { type: s.type, url: s.url, headers: pairs(s.headers) };
    else if (typeof s.command === 'string') out[String(s.name)] = { command: s.command, args: Array.isArray(s.args) ? s.args.map(String) : [], env: pairs(s.env) };
  }
  return out;
}

export class EditorServer {
  private ready = false;
  private can: EditorAbilities = { questions: false, notices: false, compaction: false };
  private readonly sessions = new Map<string, EditorSession>();
  private link: Connection | null = null;

  constructor(private readonly opts: EditorServerOptions) {}

  /** The connection it answers on, made with this server as its handlers */
  attach(link: Connection): void {
    this.link = link;
  }

  notify(method: string, params: Params): void {
    if (method === 'session/cancel') this.sessions.get(String(params.sessionId))?.cancel();
  }

  request(method: string, p: Params): unknown {
    if (method === 'initialize') return this.initialize(p);
    if (!this.ready) throw new RpcError(INVALID_REQUEST, 'Say initialize first.');
    switch (method) {
      case 'authenticate':
        // Silo has no sign-in of its own: a model set up since is all it takes
        return this.checkModel();
      case 'session/new':
        return this.create(p);
      case 'session/load':
      case 'session/resume':
        return this.reopen(p, method === 'session/load');
      case 'session/list':
        return { sessions: this.list(p.cwd) };
      case 'session/close':
        return this.close(String(p.sessionId));
      case 'session/delete':
        return this.delete(String(p.sessionId));
      case 'session/prompt':
        return this.session(p).prompt(p.prompt);
      case 'session/set_mode':
        this.session(p).setMode(p.modeId);
        return {};
      case 'session/set_config_option': {
        const s = this.session(p);
        s.setOption(p.configId, p.value);
        return { configOptions: s.configOptions() };
      }
    }
    throw new RpcError(NO_METHOD, `Silo does not know ${method}.`);
  }

  /** The editor is gone: everything ends */
  async end(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }

  private initialize(p: Params): Params {
    const client = isRecord(p.clientCapabilities) ? p.clientCapabilities : {};
    const session = isRecord(client.session) ? client.session : {};
    this.can = { questions: isRecord(client.elicitation) && isRecord(client.elicitation.form), notices: isRecord(session.notices), compaction: isRecord(session.compaction) };
    this.ready = true;
    return {
      protocolVersion: VERSION,
      agentInfo: { name: 'silo', title: 'Silo', version: this.opts.version },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        mcpCapabilities: { http: true, sse: true },
        sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {}, additionalDirectories: {} },
      },
      authMethods: [{ id: 'model', name: 'Choose a model in Silo', description: `Open Silo and set one up in Settings → Models (or run "${siloCommand('provider add')}" in a terminal), then come back here.` }],
    };
  }

  // ---------- Sessions ----------

  private session(p: Params): EditorSession {
    const s = this.sessions.get(String(p.sessionId));
    if (!s) throw new RpcError(NOT_FOUND, 'Silo has no such conversation (any more)', { sessionId: p.sessionId });
    return s;
  }

  private dir(id: string): string {
    return path.join(this.opts.dir, id);
  }

  private open(id: string, p: Params): EditorSession {
    const cwd = folder(p.cwd, 'cwd');
    const folders = (Array.isArray(p.additionalDirectories) ? p.additionalDirectories : []).map((f) => folder(f, 'additionalDirectories')).filter((f) => f !== cwd);
    const dir = this.dir(id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let opened: OpenedSession;
    try {
      opened = this.opts.open({ dir, cwd, folders, servers: serversOf(p.mcpServers), can: this.can });
    } catch (err) {
      if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
      throw err instanceof RpcError ? err : new RpcError(SIGN_IN, err instanceof Error ? err.message : String(err));
    }
    const link = this.link!;
    const s: EditorSession = new EditorSession(
      opened.app,
      cwd,
      {
        can: this.can,
        update: (update) => link.notify('session/update', { sessionId: id, update }),
        request: (method, params) => link.request(method, { sessionId: id, ...params }),
        saved: ({ title }) => this.note(id, { cwd, title, updatedAt: new Date().toISOString(), ...(folders.length ? { folders } : {}) }),
      },
      opened.servers,
    );
    this.sessions.set(id, s);
    return s;
  }

  private create(p: Params): Params {
    this.prune();
    const id = randomUUID();
    const s = this.open(id, p);
    setImmediate(() => s.begin());
    return { sessionId: id, modes: s.modes(), configOptions: s.configOptions() };
  }

  private async reopen(p: Params, replay: boolean): Promise<Params> {
    const id = String(p.sessionId);
    if (!ID.test(id) || !this.about(id)) throw new RpcError(NOT_FOUND, 'Silo has no such conversation (any more)', { sessionId: p.sessionId });
    await this.close(id);
    const s = this.open(id, p);
    if (replay) s.replay();
    setImmediate(() => s.begin());
    return { modes: s.modes(), configOptions: s.configOptions() };
  }

  private async close(id: string): Promise<Params> {
    const s = this.sessions.get(id);
    this.sessions.delete(id);
    await s?.close();
    return {};
  }

  private async delete(id: string): Promise<Params> {
    await this.close(id);
    if (ID.test(id)) fs.rmSync(this.dir(id), { recursive: true, force: true });
    return {};
  }

  private checkModel(): Params {
    try {
      this.opts.check();
      return {};
    } catch (err) {
      throw err instanceof RpcError ? err : new RpcError(SIGN_IN, err instanceof Error ? err.message : String(err));
    }
  }

  // ---------- The list ----------

  private about(id: string): About | null {
    try {
      const a = JSON.parse(fs.readFileSync(path.join(this.dir(id), ABOUT), 'utf8')) as About;
      return typeof a.cwd === 'string' && typeof a.updatedAt === 'string' ? a : null;
    } catch {
      return null;
    }
  }

  private note(id: string, about: About): void {
    try {
      fs.writeFileSync(path.join(this.dir(id), ABOUT), JSON.stringify(about));
    } catch {
      /* deleted while it ended */
    }
  }

  private all(): { id: string; about: About }[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.opts.dir).filter((n) => ID.test(n));
    } catch {
      /* none yet */
    }
    return names.flatMap((id) => {
      const about = this.about(id);
      return about ? [{ id, about }] : [];
    }).sort((a, b) => b.about.updatedAt.localeCompare(a.about.updatedAt));
  }

  private list(cwd: unknown): Params[] {
    const here = typeof cwd === 'string' ? path.resolve(cwd) : null;
    return this.all()
      .filter((s) => !here || s.about.cwd === here)
      .map(({ id, about }) => ({ sessionId: id, cwd: about.cwd, ...(about.title ? { title: about.title } : {}), updatedAt: about.updatedAt, ...(about.folders?.length ? { additionalDirectories: about.folders } : {}) }));
  }

  /** The oldest go, past what is kept; one nobody wrote in leaves an empty folder, which goes when a day old */
  private prune(): void {
    for (const { id } of this.all().slice(this.opts.most?.() ?? KEEP_SESSIONS)) if (!this.sessions.has(id)) fs.rmSync(this.dir(id), { recursive: true, force: true });
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.opts.dir).filter((n) => ID.test(n) && !this.sessions.has(n));
    } catch {
      return;
    }
    for (const n of names) {
      const dir = this.dir(n);
      if (!fs.readdirSync(dir).length && Date.now() - fs.statSync(dir).mtimeMs > 86_400_000) fs.rmdirSync(dir);
    }
  }
}
