// The core IPC channels the window's preload calls (window.oc). Everything acts on the session on screen
// (app.runtime.foregroundId()) unless a call names its session or its approval/queue item; the generic 'rpc' channel
// dispatches to the handlers features register with app.rpc.handle.

import { app as electronApp, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig, ApprovalScope, Bounds, BrowserState, ChangeEntry, ChangePart, ImageAttachment, McpScope, McpServerInfo, ModelCapabilities, ProjectRules, RuleEntry, RuleList, StoredRules } from '../../shared/types';
import { normalizeStoredRules, parseRule, storedLists } from '../permissions';
import { mustBeHere, projectFolder } from '../platform';
import type { AppHost } from './app';
import { inWindow } from './text-size';
import { ARTIFACT_SCHEME } from '../outputs';
import type { BrowserController } from '../browser';
import { diffOf, listChanges, putChangeBack, revertChange, undoChangePart } from '../workspace';
import { indexThere, searchFiles } from '../workspace';
import { fileToOpen } from '../machines';
import { appendInstruction } from '../workspace';
import { acceptFromWindow, activeModel, keepTypedKeys, listOllamaModels, modelCapabilities, ollamaOf, resolveProvider, windowConfig } from '../providers';
import { claudeRows, policy, settingsLayer } from '../config';
import { contextLimit } from '../providers';
import { filesBack, keptNote, rewindSession, rewindTalk, type Session, toMeta, toTranscript, undoneNote, undoTurn } from '../sessions';
import { skillKey } from '../agent';
import { loadSkills, toInfo } from '../workspace';
import type { HistoryService } from './services';

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGES = 8;
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** Only well-formed, bounded image attachments reach the model. */
export function validateAttachments(raw: unknown): ImageAttachment[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('attachments must be a list');
  if (raw.length > MAX_IMAGES) throw new Error(`At most ${MAX_IMAGES} images per message.`);
  return raw.map((a, i) => {
    const x = a as Partial<ImageAttachment>;
    const mime = String(x.mime ?? '');
    const dataUrl = String(x.dataUrl ?? '');
    if (!IMAGE_MIMES.has(mime)) throw new Error(`Attachment ${i + 1}: unsupported image type ${mime || '(none)'}.`);
    if (!dataUrl.startsWith(`data:${mime};base64,`)) throw new Error(`Attachment ${i + 1}: not a ${mime} data URL.`);
    if (dataUrl.length > MAX_IMAGE_BYTES * 1.4) throw new Error(`Attachment ${i + 1} is too large (limit 4 MB).`);
    return {
      id: String(x.id ?? `img-${i + 1}`).slice(0, 64),
      name: String(x.name ?? 'image').slice(0, 200),
      mime,
      dataUrl,
      width: Math.max(0, Math.floor(Number(x.width) || 0)),
      height: Math.max(0, Math.floor(Number(x.height) || 0)),
      size: Math.max(0, Math.floor(Number(x.size) || 0)),
    };
  });
}

export interface CoreIpcDeps {
  /** The tabs of the session in front; `create` makes them when it has none */
  browser: (create?: boolean) => BrowserController | null;
  /** The window's pane: its slot and visibility (for every session's tabs) and the state it shows */
  pane: () => { setBounds(b: Bounds): void; setVisible(v: boolean): void; state(): BrowserState } | null;
}

export function registerCoreIpc(app: AppHost, deps: CoreIpcDeps): void {
  const { runtime, store } = app;
  const capabilityCache = new Map<string, ModelCapabilities>();
  const fg = () => runtime.foregroundId();
  const fgAgent = () => runtime.agentFor(fg());
  const fgSession = () => {
    const s = store.get(fg());
    if (!s) throw new Error('No conversation');
    return s;
  };
  /** The session a call of the window names: the user may have gone on to another one since, so none is ever guessed */
  const named = (id: unknown): Session => {
    const s = store.get(String(id));
    if (!s) throw new Error('That session is gone.');
    return s;
  };
  const agentOf = (id: unknown) => runtime.agentFor(named(id).id);
  const placeOf = (id: unknown) => {
    const session = named(id);
    return { session, cwd: session.cwd ?? cfg().workingDirectory, folders: session.folders };
  };
  const cfg = () => app.config();
  const reloadMcp = () => void app.mcp?.reload().catch((err: unknown) => console.warn('[mcp] reload failed:', err));
  // (a server the organisation no longer allows ends, one it allows again starts)
  policy.onChange(reloadMcp);

  // The generic channel: features register their methods with app.rpc.handle (see src/shared/rpc.ts).
  ipcMain.handle('rpc', (_e, method: string, ...args: unknown[]) => app.invokeRpc(String(method), args));

  // A project's MCP servers run for the folder on screen, and for a session that works elsewhere (its run starts them,
  // agent.ts, and its end lets them go). The context meter follows the model.
  app.events.on((id, ev) => {
    if (ev.type === 'run_end') app.mcp?.ended(projectFolder(store.get(id)?.cwd ?? cfg().workingDirectory));
  });
  app.onConfig((next, prev) => {
    if (next.workingDirectory !== prev.workingDirectory) reloadMcp();
    if (
      next.workingDirectory !== prev.workingDirectory || next.provider !== prev.provider || activeModel(next) !== activeModel(prev) || contextLimit(next) !== contextLimit(prev) || next.autoCompact !== prev.autoCompact
    ) {
      fgAgent().emitContext();
    }
  });

  // The window's copy of the config has its keys masked (windowConfig); acceptFromWindow keeps the real ones.
  ipcMain.handle('config:get', () => app.windowConfig());
  ipcMain.handle('config:set', (_e, sent: AppConfig) => {
    // Settings chose another mode for new sessions
    if (sent?.permissionMode && sent.permissionMode !== cfg().permissionMode) runtime.keepModes();
    app.updateConfig((current) => {
      const next = acceptFromWindow(current, sent ?? ({} as AppConfig));
      // MCP servers, trust, rules, recents, mods and remote control are changed through their own handlers only: a
      // stale copy sent with the rest of the settings must not undo them (or bring back an approval that was withdrawn).
      const merged = {
        ...current,
        ...next,
        ollama: { ...current.ollama, ...next.ollama },
        portkey: { ...current.portkey, ...next.portkey },
        dreaming: { ...current.dreaming, ...next.dreaming },
        browser: { ...current.browser, ...next.browser },
        webSearch: { ...current.webSearch, ...next.webSearch },
        voice: { ...current.voice, ...next.voice },
        autoMode: { ...current.autoMode, ...next.autoMode } as AppConfig['autoMode'],
        sandbox: { ...current.sandbox, ...next.sandbox },
        limits: { ...current.limits, ...next.limits },
        subagents: { ...current.subagents, ...next.subagents } as AppConfig['subagents'],
        // Named providers change through the files, the command line and providers.setModel only.
        providers: current.providers,
        mcpServers: current.mcpServers,
        mcpTrusted: current.mcpTrusted,
        mcpTrustedEntries: current.mcpTrustedEntries,
        mcpProjectValues: current.mcpProjectValues,
        mcpPluginsOff: current.mcpPluginsOff,
        allowRules: current.allowRules,
        skillTools: current.skillTools,
        // These come from the settings.json files alone
        permissions: current.permissions,
        // The proxy's password is not in the window's copy, and the way to the network is the settings file's alone
        network: current.network,
        recentDirs: current.recentDirs,
        worktreeSetup: current.worktreeSetup,
        flowsTrusted: current.flowsTrusted,
        overPlugins: current.overPlugins,
        casesTrusted: current.casesTrusted,
        settingsTrusted: current.settingsTrusted,
        settingsApproved: current.settingsApproved,
        mods: current.mods,
        remote: current.remote,
      };
      return keepTypedKeys(current, merged);
    });
    return app.windowConfig();
  });
  ipcMain.handle('cwd:choose', async () => {
    const win = app.window();
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: cfg().workingDirectory });
    if (res.canceled || !res.filePaths[0]) return null;
    return app.updateConfig({ workingDirectory: res.filePaths[0] }).workingDirectory;
  });
  // The Ollama of the session on screen (the block, or a named entry of type ollama), else the block's
  ipcMain.handle('models:list', async () => listOllamaModels(ollamaOf(app.configFor(fg())).baseURL));
  ipcMain.handle('models:capabilities', async () => {
    const c = app.configFor(fg());
    const r = resolveProvider(c);
    const key = `${r.name}|${r.baseURL}|${r.model}`;
    const cached = capabilityCache.get(key);
    if (cached) return cached;
    const caps = await modelCapabilities(c);
    if (caps.vision !== null) capabilityCache.set(key, caps);
    return caps;
  });

  ipcMain.handle('chat:send', (_e, session: string, text: string, attachments?: unknown) => {
    let images: ImageAttachment[];
    try {
      named(session);
      images = validateAttachments(attachments);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    return runtime.send(session, String(text ?? ''), images, { origin: 'user' });
  });
  ipcMain.handle('chat:unqueue', (_e, id: string) => runtime.unqueue(String(id)));
  ipcMain.handle('chat:sendNow', (_e, id: string) => runtime.findQueued(String(id))?.sendNow(String(id)) ?? false);
  ipcMain.handle('chat:queue', (_e, session: string) => agentOf(session).queue());
  ipcMain.handle('chat:abort', (_e, session: string) => runtime.stop(named(session).id));
  ipcMain.handle('chat:compact', (_e, session: string, focus?: string) => agentOf(session).compactNow(String(focus ?? '').trim() || undefined));
  ipcMain.handle('chat:context', (_e, session: string) => agentOf(session).contextInfo());

  const scopeOf = (scope: unknown): McpScope => (scope === 'project' || scope === 'plugin' ? scope : 'user');
  const requireMcp = () => {
    if (!app.mcp) throw new Error('No MCP manager');
    return app.mcp;
  };
  ipcMain.handle('mcp:list', () => app.mcp?.list() ?? []);
  ipcMain.handle('mcp:add', (_e, name: string, spec: string, scope: McpScope, env?: unknown, headers?: unknown, folder?: unknown) => {
    if (scope === 'project') mustBeHere(folder, cfg().workingDirectory);
    const cleanEnv: Record<string, string> = {};
    if (env && typeof env === 'object' && !Array.isArray(env)) for (const [k, v] of Object.entries(env as Record<string, unknown>)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) cleanEnv[k] = String(v);
    // Header names are HTTP tokens; a value with a line break is dropped (it could not be sent as one header)
    const cleanHeaders: Record<string, string> = {};
    if (headers && typeof headers === 'object' && !Array.isArray(headers)) for (const [k, v] of Object.entries(headers as Record<string, unknown>)) if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k) && !/[\r\n]/.test(String(v))) cleanHeaders[k] = String(v);
    return requireMcp().add(String(name ?? ''), String(spec ?? ''), scope === 'project' ? 'project' : 'user', cleanEnv, cleanHeaders);
  });
  ipcMain.handle('mcp:remove', (_e, name: string, scope: McpScope) => requireMcp().remove(String(name), scopeOf(scope)));
  ipcMain.handle('mcp:set-enabled', (_e, name: string, scope: McpScope, enabled: boolean) => requireMcp().setEnabled(String(name), scopeOf(scope), Boolean(enabled)));
  ipcMain.handle('mcp:reconnect', (_e, name: string, scope: McpScope) => requireMcp().reconnect(String(name), scopeOf(scope)));
  // Sign-in waits for the browser: the handler returns at once (status "authorizing") and the list follows by push.
  ipcMain.handle('mcp:sign-in', (_e, name: string, scope: McpScope) => {
    const mcp = requireMcp();
    const done = mcp.signIn(String(name), scopeOf(scope));
    done.catch(() => undefined);
    return Promise.race([done, new Promise<McpServerInfo[]>((r) => setImmediate(() => r(mcp.list())))]);
  });
  ipcMain.handle('mcp:cancel-sign-in', (_e, name: string, scope: McpScope) => requireMcp().cancelSignIn(String(name), scopeOf(scope)));
  ipcMain.handle('mcp:set-tool-enabled', (_e, name: string, scope: McpScope, tool: string, enabled: boolean) => requireMcp().setToolEnabled(String(name), scopeOf(scope), String(tool ?? ''), Boolean(enabled)));
  ipcMain.handle('mcp:log', (_e, name: string, scope: McpScope) => requireMcp().log(String(name), scopeOf(scope)));
  ipcMain.handle('mcp:sign-out', (_e, name: string, scope: McpScope) => requireMcp().signOut(String(name), scopeOf(scope)));

  // ---------- Sessions: switching, creating and deleting no longer wait for runs; a running session is not forked, deleted or rewound ----------

  const refuseRunning = (id: string, what: string) => {
    if (runtime.isRunning(id)) throw new Error(`Stop the run first: a running session cannot be ${what}.`);
    if (runtime.isHeld(id)) throw new Error('The files of this session are being put back. Try again in a moment.');
  };
  ipcMain.handle('sessions:list', () => runtime.list(true));
  ipcMain.handle('sessions:current', () => runtime.meta(fg()));
  ipcMain.handle('sessions:create', () => {
    const meta = runtime.create({ foreground: true, cwd: projectFolder(cfg().workingDirectory), origin: 'user' });
    runtime.agentFor(meta.id).emitContext();
    return meta;
  });
  ipcMain.handle('sessions:fork', (_e, id?: string) => {
    const sourceId = id ?? fg();
    refuseRunning(sourceId, 'forked');
    const from = store.get(sourceId);
    const fork = store.fork(sourceId);
    if (from && app.artifacts) {
      app.artifacts.copy(from, fork);
      store.save(fork, false);
    }
    runtime.setForeground(fork.id);
    return runtime.meta(fork.id);
  });
  ipcMain.handle('sessions:switch', (_e, id: string) => {
    const items = app.showSession(String(id));
    runtime.agentFor(String(id)).emitContext();
    return items;
  });
  app.rpc.handle('sessions.filesBack', (session, turn) => {
    const s = named(session);
    return filesBack(s, runtime.agentFor(s.id).cwd(), Math.floor(Number(turn)));
  });
  ipcMain.handle('sessions:rewind', async (_e, session: string, turn: number, agreed?: string[], talkOnly?: boolean) => {
    const s = named(session);
    refuseRunning(s.id, 'rewound');
    const agent = runtime.agentFor(s.id);
    if (agent.compacting) throw new Error('Wait for the compaction to finish, then rewind.');
    const files = Array.isArray(agreed) ? agreed.map(String) : [];
    const to = Math.floor(Number(turn));
    const out = await runtime.hold(s.id, async () => {
      if (talkOnly !== true) return rewindSession(s, agent.cwd(), to, store, files);
      const { text, stay } = await rewindTalk(s, agent.cwd(), to, store);
      if (stay.length) store.append(s, { role: 'user', content: keptNote(stay) });
      return { text, restored: [], deleted: [], skipped: [], changed: [], trashed: [] };
    });
    store.save(s, false);
    agent.notifyChanges();
    agent.emitContext();
    const meta = toMeta(s);
    app.window()?.webContents.send('agent:event', { type: 'session_changed', session: meta }, s.id);
    return { transcript: toTranscript(s), session: meta, ...out };
  });
  app.rpc.handle('approval.undo', (id) => runtime.undoAnswer(String(id)));
  app.rpc.handle('sessions.toBackground', (id, call) => runtime.toBackground(named(id).id, typeof call === 'string' ? call : undefined));
  app.rpc.handle('sessions.undoTurn', async (id, turn, agreed, later) => {
    const s = named(id);
    refuseRunning(s.id, 'changed back');
    const agent = runtime.agentFor(s.id);
    if (agent.compacting) throw new Error('Wait for the compaction to finish.');
    const files = Array.isArray(agreed) ? agreed.map(String) : [];
    const out = await runtime.hold(s.id, () => undoTurn(s, agent.cwd(), Math.floor(Number(turn)), files, later === true));
    const back = [...out.restored, ...out.deleted];
    if (back.length) store.append(s, { role: 'user', content: undoneNote(back, later === true) });
    store.save(s, false);
    agent.notifyChanges();
    return out;
  });
  ipcMain.handle('sessions:delete', (_e, id: string) => {
    const target = String(id);
    refuseRunning(target, 'deleted');
    const onScreen = fg() === target;
    runtime.forget(target);
    store.delete(target);
    app.artifacts?.remove(target);
    if (onScreen) runtime.create({ foreground: true, cwd: projectFolder(cfg().workingDirectory), origin: 'user' });
    return runtime.meta(fg());
  });
  // Allowed during a run: the store hands out the same Session object the agent holds, so the run's own saves keep the new title.
  ipcMain.handle('sessions:rename', (_e, id: string, title: string) => {
    const s = store.rename(String(id), String(title ?? ''));
    const meta = runtime.meta(s.id);
    app.window()?.webContents.send('agent:event', { type: 'session_changed', session: toMeta(s) }, s.id);
    return meta;
  });

  // The app's folder is the folder of the session on screen, so these read it.
  const skills = () => loadSkills(cfg().workingDirectory, app.appRoot).map((s) => toInfo(s, cfg().skillsOff, !!s.allowedTools?.some((r) => cfg().skillTools?.[skillKey(s)]?.includes(r))));
  ipcMain.handle('skills:list', skills);
  app.rpc.handle('skills.forgetTools', (path) => {
    const key = skillKey({ path: String(path ?? '') });
    app.updateConfig((c) => ({ ...c, skillTools: Object.fromEntries(Object.entries(c.skillTools ?? {}).filter(([k]) => k !== key)) }));
    return skills();
  });
  ipcMain.handle('files:search', async (_e, session: string, query: string, limit?: number) => {
    const { cwd, folders } = placeOf(session);
    await indexThere(cwd);
    return searchFiles(cwd, String(query ?? ''), Number(limit) || 50, folders);
  });
  ipcMain.handle('instructions:append', async (_e, session: string, text: string) => {
    const { cwd, session: s } = placeOf(session);
    const added = await appendInstruction(cwd, String(text ?? ''));
    // In the session's log too, so a dream sees what the user asked to remember (and does not propose it again)
    app.service<HistoryService>('history')?.record(s.id, 'memory', { text: String(text ?? '').replace(/\s+/g, ' ').trim(), file: added.path });
    return added;
  });

  const projectRules = (): ProjectRules => {
    const c = cfg();
    const cwd = projectFolder(c.workingDirectory);
    const l = storedLists(c.allowRules?.[cwd]);
    const entries = (list: RuleList, texts: string[]): RuleEntry[] =>
      texts.map((text) => {
        const r = parseRule(text, list);
        return 'error' in r ? { text, error: r.error } : { text };
      });
    const global = c.permissions ?? {};
    const own = global.project;
    return {
      cwd,
      allow: [...entries('allow', l.allow), ...(l.programs ?? []).map((p) => ({ text: `Bash(${p}:*)` })), ...(l.mcp ?? []).map((m) => ({ text: `mcp__${m}` }))],
      ask: entries('ask', l.ask),
      deny: entries('deny', l.deny),
      reasons: l.reasons,
      ...(own ? { file: { file: own.file, ask: entries('ask', own.ask), deny: entries('deny', own.deny) } } : {}),
      ...(settingsLayer.claudeFound().length ? { claude: claudeRows(settingsLayer.claudeFound()) } : {}),
      ...(global.managed ? { managed: { files: global.managed.files.map((m) => ({ file: m.file, allow: entries('allow', m.allow), ask: entries('ask', m.ask), deny: entries('deny', m.deny) })), ...(global.managed.only ? { only: "Only your organisation's allow rules count here." } : {}) } } : {}),
      ...(global.plugins?.length ? { plugins: global.plugins.map((p) => ({ name: p.name, allow: entries('allow', p.allow), ask: entries('ask', p.ask), deny: entries('deny', p.deny) })) } : {}),
      global: { file: settingsLayer.userFile(), allow: entries('allow', global.allow ?? []), ask: entries('ask', global.ask ?? []), deny: entries('deny', global.deny ?? []) },
    };
  };
  const isList = (v: unknown): v is RuleList => v === 'allow' || v === 'ask' || v === 'deny';
  /** Changes the project's stored rules (in today's shape), dropping the folder's entry when nothing is left */
  const changeRules = (change: (r: StoredRules) => StoredRules) =>
    app.updateConfig((c) => {
      const cwd = projectFolder(c.workingDirectory);
      const next = normalizeStoredRules(change(normalizeStoredRules(c.allowRules?.[cwd]) ?? {}));
      const rules = { ...(c.allowRules ?? {}) };
      if (next) rules[cwd] = next;
      else delete rules[cwd];
      return { ...c, allowRules: rules };
    });
  ipcMain.handle('rules:list', () => projectRules());
  ipcMain.handle('rules:check', (_e, list: unknown, text: unknown) => {
    if (!isList(list)) return 'choose allow, ask or deny';
    const r = parseRule(String(text ?? ''), list);
    return 'error' in r ? r.error : list === 'allow' ? policy.why('rule') : null;
  });
  ipcMain.handle('rules:add', (_e, list: unknown, text: unknown, folder?: unknown) => {
    if (!isList(list)) throw new Error('choose allow, ask or deny');
    mustBeHere(folder, cfg().workingDirectory);
    const r = parseRule(String(text ?? ''), list);
    if ('error' in r) throw new Error(r.error);
    const no = list === 'allow' ? policy.why('rule') : null;
    if (no) throw new Error(no);
    changeRules((st) => ({ ...st, [list]: [...new Set([...(st[list] ?? []), r.rule.text])] }));
    return projectRules();
  });
  ipcMain.handle('rules:remove', (_e, kind: string, value?: string) => {
    const v = String(value ?? '');
    changeRules((st) => {
      const r: StoredRules = { ...st };
      if (kind === 'reason') r.reasons = (r.reasons ?? []).filter((p) => p !== v);
      else if (isList(kind)) {
        r[kind] = (r[kind] ?? []).filter((p) => p !== v);
        if (kind === 'allow') {
          r.programs = (r.programs ?? []).filter((p) => `Bash(${p}:*)` !== v);
          r.mcp = (r.mcp ?? []).filter((m) => `mcp__${m}` !== v);
        }
      }
      return r;
    });
    return projectRules();
  });
  ipcMain.handle('approval:response', (_e, id: string, ok: boolean, always?: boolean, scope?: ApprovalScope) => {
    runtime.respondApproval(String(id), Boolean(ok), Boolean(always), scope === 'project' || scope === 'skill' ? scope : 'session');
    return app.windowConfig();
  });
  ipcMain.handle('question:response', (_e, id: string, answers: unknown) => runtime.respondQuestion(String(id), answers === null ? null : answers));
  ipcMain.handle('plan:respond', (_e, id: string, decision: string, edited?: string) => {
    // The plan is on screen, so it is normally the foreground session's; look further in case the window lags behind.
    const planId = String(id);
    const owner = store.get(fg())?.plans?.[planId] ? fg() : runtime.list().find((m) => store.get(m.id)?.plans?.[planId])?.id ?? fg();
    runtime.respondPlan(owner, planId, decision as 'build-ask' | 'build-acceptEdits' | 'keep', typeof edited === 'string' ? edited : undefined);
  });

  ipcMain.handle('changes:list', (_e, id: string) => {
    const { session, cwd } = placeOf(id);
    return listChanges(session, cwd);
  });
  ipcMain.handle('changes:diff', (_e, id: string, p: string) => {
    const { session, cwd } = placeOf(id);
    return diffOf(session, cwd, String(p));
  });
  /** A change of the user's own to the files: the window's counts follow */
  const changing = async (id: string, change: (session: Session, cwd: string) => Promise<ChangeEntry[]>): Promise<ChangeEntry[]> => {
    const { session, cwd } = placeOf(id);
    const list = await change(session, cwd);
    // (what the session left in the file is another now)
    store.save(session, false);
    app.window()?.webContents.send('agent:event', { type: 'changes_updated', count: list.length }, session.id);
    return list;
  };
  ipcMain.handle('changes:revert', (_e, id: string, p: string, agreed?: boolean) => changing(id, (session, cwd) => revertChange(session, cwd, String(p), agreed === true)));
  ipcMain.handle('changes:undo-part', (_e, id: string, p: string, part: ChangePart) => changing(id, (session, cwd) => undoChangePart(session, cwd, String(p), part)));
  ipcMain.handle('changes:put-back', (_e, id: string) => changing(id, putChangeBack));
  ipcMain.handle('changes:open', async (_e, p: string) => {
    const err = await shell.openPath(await fileToOpen(String(p), placeOf(fg()).cwd));
    if (err) throw new Error(err);
  });

  const artifactOf = (id: string) => {
    if (!app.artifacts) throw new Error('No artifact store');
    const info = app.artifacts.get(fgSession(), String(id));
    if (!info) throw new Error(`No artifact ${id} in this conversation.`);
    return info;
  };
  ipcMain.handle('artifacts:list', () => (app.artifacts ? app.artifacts.list(fgSession()) : []));
  ipcMain.handle('artifacts:content', (_e, id: string) => app.artifacts!.content(fgSession(), String(id)));
  ipcMain.handle('artifacts:open', async (_e, id: string) => {
    const info = artifactOf(id);
    await deps.browser(true)?.navigate(info.url);
  });
  ipcMain.handle('artifacts:save-as', async (_e, id: string) => {
    const info = artifactOf(id);
    const win = app.window();
    if (!win) return null;
    const res = await dialog.showSaveDialog(win, { defaultPath: path.join(electronApp.getPath('downloads'), path.basename(info.path)) });
    if (res.canceled || !res.filePath) return null;
    await fs.promises.copyFile(info.path, res.filePath);
    return res.filePath;
  });
  ipcMain.handle('artifacts:reveal', (_e, id: string) => shell.showItemInFolder(artifactOf(id).path));

  const terminal = app.terminal;
  ipcMain.handle('terminal:list', () => terminal?.list() ?? []);
  ipcMain.handle('terminal:create', (_e, cols: number, rows: number) => {
    if (!terminal) throw new Error('No terminal');
    return terminal.create(Number(cols), Number(rows), false);
  });
  ipcMain.handle('terminal:history', (_e, id: string) => terminal?.history(String(id)) ?? '');
  ipcMain.on('terminal:write', (_e, id: string, data: string) => terminal?.write(String(id), String(data)));
  ipcMain.on('terminal:resize', (_e, id: string, cols: number, rows: number) => terminal?.resize(String(id), Number(cols), Number(rows)));
  ipcMain.handle('terminal:close', (_e, id: string) => terminal?.close(String(id)));

  ipcMain.on('browser:bounds', (e, b: Bounds) => deps.pane()?.setBounds(inWindow(b, e.sender.getZoomFactor())));
  ipcMain.on('browser:visible', (_e, v: boolean) => deps.pane()?.setVisible(Boolean(v)));
  ipcMain.handle('browser:state', () => deps.pane()?.state());
  ipcMain.handle('browser:open-external', async (_e, url?: string) => {
    const target = (typeof url === 'string' && url.trim() ? url.trim() : deps.browser()?.state().url) ?? '';
    if (!target || target === 'about:blank') return;
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      console.warn('[browser] not opening an invalid URL externally:', target);
      return;
    }
    if (parsed.protocol === `${ARTIFACT_SCHEME}:`) {
      // An artifact: open the stored file with the default app (a browser for HTML) instead of the viewer URL.
      const r = app.artifacts?.resolve(parsed.href);
      const file = r?.kind === 'file' ? r.path : app.artifacts ? app.artifacts.get(fgSession(), parsed.pathname.split('/').filter(Boolean)[1] ?? '')?.path : undefined;
      if (file) await shell.openPath(file).catch((err: unknown) => console.warn('[artifact] openPath failed:', err));
      return;
    }
    // A local file is shown in the Finder, never opened: a page-made file: tab plus one click must not run anything
    if (parsed.protocol === 'file:') {
      try {
        shell.showItemInFolder(fileURLToPath(parsed.href));
      } catch (err) {
        console.warn('[browser] cannot show that file:', err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      console.warn('[browser] only http and https URLs open externally, not', parsed.protocol);
      return;
    }
    await shell.openExternal(parsed.href).catch((err: unknown) => console.warn('[browser] openExternal failed:', err));
  });
}
