// The third entry of src/main: Silo in an editor's own panel (`silo acp`, bin/silo.js), for Zed, the JetBrains IDEs and
// any other editor that speaks the Agent Client Protocol. The editor starts it and talks to it over standard input and
// output; each thread of the panel is a session with an app of its own (headless.ts), so its folder, mode, model and MCP
// servers are its own too. The conversations are kept in <dataDir>/editor/.

import path from 'node:path';
import type { AppConfig, PermissionMode } from '../shared/types';
import { normalizeConfig, policy, readStoredConfig, SettingsLayer } from './config';
import { Connection, EditorServer, INTERNAL, KEEP_SESSIONS, RpcError, type OpenedSession, type OpenSession } from './editors';
import { headlessApp, serverNotices } from './headless';
import { errorMessage, resolveProvider, useChatGptFile, withModel } from './providers';
import { mostRuns } from './records';
import { tidyRecords } from './records/setup';

export interface AcpOptions {
  dataDir: string;
  appRoot: string;
  version: string;
  /** What a new session starts with, instead of what the app has */
  mode?: PermissionMode;
  provider?: string;
  model?: string;
  /** false: no MCP servers of Silo's own (the editor's stay) */
  mcp?: boolean;
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

/** Serves one editor, until it goes away */
export async function serveEditor(o: AcpOptions): Promise<void> {
  useChatGptFile(path.join(o.dataDir, 'chatgpt.json'));
  const dir = path.join(o.dataDir, 'editor');

  /** The settings as they are now. The layer stands in a folder without a project, so each session reads its own project's (App.configIn) */
  const settings = (): { cfg: AppConfig; layer: SettingsLayer } => {
    const layer = new SettingsLayer();
    const stored = { ...readStoredConfig(path.join(o.dataDir, 'config.json')), workingDirectory: dir };
    return { cfg: read(layer, layer.load(stored)), layer };
  };
  /** The files over `current`, and what this start asks for over them */
  const read = (layer: SettingsLayer, current: AppConfig): AppConfig => {
    let cfg = layer.recompute({ ...current, workingDirectory: dir });
    if (o.provider) cfg = { ...cfg, provider: o.provider };
    if (o.model) cfg = withModel(cfg, cfg.provider, o.model);
    return cfg;
  };
  /** Throws what keeps a session from working */
  const mustWork = (cfg: AppConfig): void => {
    const r = resolveProvider(cfg);
    // (not as a sign-in that is missing, which an editor offers a button for)
    const closed = policy.why('run') ?? r.refused;
    if (closed) throw new RpcError(INTERNAL, closed);
    if (r.error) throw new Error(`${r.error} Set it up in Silo (Settings → Models), then try again.`);
    if (!r.model) throw new Error(`No model is set for ${r.label}. Choose one in Silo (Settings → Models), then try again.`);
  };

  const open = (s: OpenSession): OpenedSession => {
    const { cfg: all, layer } = settings();
    const cfg = layer.hold(all);
    mustWork(cfg);
    // What the app was left in, except that nothing goes unasked in a new place unless it is said here
    const mode = o.mode ?? (cfg.permissionMode === 'bypass' ? 'ask' : cfg.permissionMode);
    /** `all` for this thread; `is`: the mode it starts sessions with */
    const here = (all: AppConfig, is: PermissionMode): AppConfig =>
      normalizeConfig({
        ...all,
        workingDirectory: s.cwd,
        permissionMode: is,
        timingLog: false,
        // One of the same name in Silo's own settings stands
        mcpServers: { ...s.servers, ...(o.mcp === false ? {} : all.mcpServers) },
      });
    const app = headlessApp({
      dataDir: o.dataDir,
      appRoot: o.appRoot,
      version: o.version,
      sessionsDir: s.dir,
      settings: layer,
      config: here(cfg, mode),
      again: (now) => here(read(layer, now), now.permissionMode),
      mcp: o.mcp,
      editor: { questions: s.can.questions },
      audit: { source: 'silo acp' },
    });
    const earlier = app.store.all().find((x) => x.messages.length > 0 && !x.parentId);
    if (earlier) {
      earlier.cwd = s.cwd;
      app.runtime.setForeground(earlier.id);
      // A thread without a mode of its own has the one of this start: its sub-sessions get no more than that
      if (!earlier.mode) app.runtime.tightenBelow(earlier.id, mode);
    }
    const id = app.runtime.foregroundId();
    if (s.folders.length || earlier?.folders) app.runtime.setFolders(id, s.folders);
    const servers = (app.mcp?.reload() ?? Promise.resolve()).then(
      () => serverNotices(app),
      (err: unknown) => [`MCP servers: ${errorMessage(err)}`],
    ).then((notes) => {
      // (--mode names one the organisation does not allow: the session has the nearest stricter one)
      const other = policy.dropped(mode);
      return other ? [other, ...notes] : notes;
    });
    tidyRecords(app);
    return { app, servers };
  };

  const server = new EditorServer({
    dir,
    version: o.version,
    open,
    check: () => {
      const { cfg, layer } = settings();
      mustWork(layer.hold(cfg));
    },
    most: () => mostRuns(settings().cfg, KEEP_SESSIONS),
  });
  const link = new Connection((line) => void o.output.write(line), server);
  server.attach(link);
  o.input.setEncoding('utf8');
  o.input.on('data', (chunk: string) => link.data(chunk));
  await new Promise<void>((resolve) => {
    o.input.once('end', resolve);
    o.input.once('close', resolve);
    o.output.once('error', () => resolve());
  });
  link.close();
  await server.end();
}
