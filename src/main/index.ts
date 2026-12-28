// The main process entry: build the App, register the core IPC, run the feature setups, open the window.
// Features never edit this file; they get `app` in their setup function (see docs/architecture.md).
// First: the space this window is for, then what older versions left under the app's older names, before any other module
// reads a folder.
import { setAppDataDir } from './permissions';
import './config/space-at-launch';
import './config/carry-over';
import './config/one-window';
import './config/reset-at-launch';
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, systemPreferences, webContents } from 'electron';
import path from 'node:path';
import { envOf, folderAsked, projectFolder, spaceName } from './platform';
import type { AgentEvent, BrowserState, McpServerInfo } from '../shared/types';
import { McpManager, PROJECT_FILE } from './mcp';
import { FileTokenStore, myServers } from './mcp';
import { ARTIFACT_SCHEME, ArtifactStore, serveArtifactRequest } from './outputs';
import { loadConfig, policy, saveConfig, serverRefused } from './config';
import { NO_TABS, SessionTabs } from './browser';
import { BrowserController, browserSession, openChatLink, setupBrowser, zoomMenuItems } from './browser/setup';
import { cleanSavedOutput, COMMAND_OUTPUT, savedOutputDir, TerminalManager } from './tools';
import { createApp, createClosing, createTextSize, windowButtonsAt, type AppHost } from './app';
import { pluginServers } from './workspace';
import { registerCoreIpc } from './app/setup';
import { setupSettings } from './config/setup';
import { setupRecords } from './records/setup';
import { setupChatCards } from './outputs/setup';
import { setupHooks } from './hooks/setup';
import { setupParts } from './parts/setup';
import { setupWorkspace } from './workspace/setup';
import { setupMcp } from './mcp/setup';
import { setupHistory } from './history/setup';
import { setupContext } from './agent/setup';
import { setupAutoBlocks, setupTools } from './agent/setup';
import { setupCommandEnds } from './agent';
import { setupImages } from './outputs/setup';
import { MOD_SCHEME, MOD_SCHEME_PRIVILEGES, setupMods } from './mods/setup';
import { setupSchedules } from './schedules/setup';
import { setupSubagents } from './subagents/setup';
import { setupFlows } from './flows/setup';
import { setupCases } from './cases/setup';
import { setupRemote } from './remote/setup';
import { setupPower } from './schedules/setup';
import { setupDreaming } from './dreaming/setup';
import { useChatGptFile } from './providers';
import { setupPlugins } from './plugins/setup';
import { setupProviders } from './providers/setup';
import { setupCommit, setupFolders, setupMachines, setupNetwork, setupUpdates, setupVoice, setupWorktrees, windowNetwork } from './app';
import { setupGoal, setupPrompt, setupTiming } from './agent/setup';
import { setupCost } from './providers/setup';
import { setupReport } from './history/setup';
import { finishReset, resetNotices, setupReset } from './config';
import { setupSpaces } from './spaces/setup';

let host: AppHost | null = null;
let win: BrowserWindow | null = null;
let textSize: ReturnType<typeof createTextSize> | null = null;
/** The window's browser tabs, a set per session (session-tabs.ts) */
let browsers: SessionTabs<BrowserController> | null = null;
/** The tabs of the session on screen; `create` makes them when it has none */
const frontBrowser = (create = false): BrowserController | null => browsers?.current(create) ?? null;
/** Blocked project MCP servers the user was told about, as "<cwd>:<name>" */
const notifiedBlocked = new Set<string>();

const APP_NAME = 'Silo Harness';
/** What the window and its notifications are called: in a space, its name too, since other windows are open beside it */
const WINDOW_NAME = spaceName() ? `${APP_NAME} (${spaceName()})` : APP_NAME;
// Packaged builds keep build/icon.png outside the asar (see asarUnpack) so native APIs can read it.
const ICON_PATH = path.join(app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked'), 'build', 'icon.png');

/** Brand the process: Dock icon, menu-bar name and About panel (packaged builds get these from Info.plist). */
function applyBranding(): void {
  app.setName(APP_NAME);
  const icon = nativeImage.createFromPath(ICON_PATH);
  if (process.platform === 'darwin' && !icon.isEmpty()) app.dock?.setIcon(icon);
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
    iconPath: ICON_PATH,
    credits: 'Open-source agentic coding assistant with a built-in browser. Runs on Ollama or Portkey.',
  });
}

/** Whether the window's chrome is dark: the theme setting, or the system's when it follows that. */
function darkChrome(): boolean {
  const theme = host?.config().theme;
  return theme === 'dark' || (theme !== 'light' && nativeTheme.shouldUseDarkColors);
}

/** Window chrome colour before the renderer paints; matches the renderer's --bg tokens so launch does not flash. */
function windowBackground(): string {
  return darkChrome() ? '#262624' : '#faf9f5';
}

/**
 * Live tests (test/live) drive the real app over the DevTools protocol. With SILO_HARNESS_LIVE_TEST set the window is
 * never shown and the app keeps out of the Dock, so a test run does not take over the screen; it still lays out and
 * paints, which is what screenshots need.
 */
const LIVE_TEST = Boolean(process.env.SILO_HARNESS_LIVE_TEST);

function createWindow(): void {
  const icon = nativeImage.createFromPath(ICON_PATH);
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: WINDOW_NAME,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: windowButtonsAt(textSize?.now() ?? 100),
    backgroundColor: windowBackground(),
    icon,
    show: !LIVE_TEST,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !LIVE_TEST,
      zoomFactor: (textSize?.now() ?? 100) / 100,
    },
  });
  // (the page names the session in it; in a space the app's name there has the space's beside it)
  if (WINDOW_NAME !== APP_NAME) win.on('page-title-updated', (e, title) => (e.preventDefault(), win?.setTitle(title.replace(APP_NAME, WINDOW_NAME))));
  // A link in the chat: the default browser, or a tab of the pane when Settings → Browser says so (browser/setup.ts)
  win.webContents.setWindowOpenHandler(({ url }) => {
    openChatLink(host!, () => frontBrowser(true), url);
    return { action: 'deny' };
  });
  win.webContents.on('console-message', (event) => {
    const { level, message, lineNumber, sourceId } = event as unknown as { level: string; message: string; lineNumber: number; sourceId: string };
    if (level === 'error' || level === 'warning' || process.argv.includes('--dev')) console.log(`[renderer:${level}] ${message} (${sourceId}:${lineNumber})`);
  });
  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
  win.webContents.on('did-navigate', () => textSize?.apply());
  void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  const w = win;
  const a = host!;
  a.setWindow(w);
  // Each session has its own tabs; the pane shows the set of the session in front.
  const sendState = (state: BrowserState) => {
    if (!w.isDestroyed()) w.webContents.send('browser:state', state);
  };
  const sets: SessionTabs<BrowserController> = new SessionTabs(a.runtime.foregroundId(), {
    make: (session, inFront) =>
      new BrowserController(w, {
        inFront,
        onState: (state) => sendState({ ...state, session }),
        onPopups: (popups) => a.push('browser:popups', popups),
        onFocusUrl: () => a.push('browser:focus-url', null),
        onFindOpen: () => a.push('browser:find-open', null),
        onFound: (result) => a.push('browser:found', result),
        dark: darkChrome,
      }),
  });
  browsers = sets;
  // The session on screen starts with a blank tab, as every session does when it comes forward
  sets.current(true);
  const offFront = a.runtime.onForeground((id) => sets.setFront(id));
  const offForget = a.runtime.onForget((id) => sets.close(id));
  const servers = a.mcp;
  const term = a.terminal!;
  const onServers = (list: McpServerInfo[]) => {
    if (w.isDestroyed()) return;
    w.webContents.send('mcp:servers', list);
    // Project servers never run until the user enables them: say so once per server.
    const cwd = projectFolder(a.config().workingDirectory);
    const fresh = list.filter((s) => s.status === 'blocked' && !notifiedBlocked.has(`${cwd}:${s.name}`));
    if (!fresh.length || w.webContents.isLoading()) return;
    for (const s of fresh) notifiedBlocked.add(`${cwd}:${s.name}`);
    const names = fresh.map((s) => s.name).join(', ');
    const ev: AgentEvent = { type: 'error', kind: 'notice', message: `This project's ${PROJECT_FILE} adds ${fresh.length === 1 ? 'an MCP server' : 'MCP servers'}, off until you enable ${fresh.length === 1 ? 'it' : 'them'} in Settings → MCP servers: ${names}.` };
    w.webContents.send('agent:event', ev, a.runtime.foregroundId());
  };
  servers?.on('servers', onServers);
  if (servers) w.webContents.once('did-finish-load', () => onServers(servers.list()));
  // A reset refused or not finished at this launch (config/reset.ts): said once
  w.webContents.once('did-finish-load', () => {
    for (const message of resetNotices.splice(0)) w.webContents.send('agent:event', { type: 'error', kind: 'notice', message } satisfies AgentEvent, a.runtime.foregroundId());
  });
  const onTermData = (id: string, data: string) => {
    if (!w.isDestroyed()) w.webContents.send('terminal:data', id, data);
  };
  const onTermTabs = (tabs: unknown) => {
    if (!w.isDestroyed()) w.webContents.send('terminal:tabs', tabs);
  };
  term.on('data', onTermData);
  term.on('tabs', onTermTabs);
  w.on('close', (e) => closing.windowClose(e));
  w.on('closed', () => {
    term.off('data', onTermData);
    term.off('tabs', onTermTabs);
    servers?.off('servers', onServers);
    offFront();
    offForget();
    a.setWindow(null);
    win = null;
    browsers = null;
  });
}

/** The Dock badge: how many sessions wait for the user (an approval card, a question card or a proposed plan). */
function updateBadge(a: AppHost): void {
  if (process.platform !== 'darwin') return;
  const waiting = a.runtime.list().filter((m) => m.status?.attention).length;
  app.dock?.setBadge(waiting ? String(waiting) : '');
}

/**
 * A macOS notification (and a Dock bounce) when a run ends or waits for approval while the window is in the
 * background or the session is not the one on screen. Clicking it brings that session to the front.
 */
function notify(a: AppHost, sessionId: string, ev: AgentEvent): void {
  const w = a.window();
  if (!w || !a.config().notifications || !Notification.isSupported()) return;
  // A dream says for itself when it has something for the user (dreaming.ts), not every time it ends
  if (a.store.get(sessionId)?.origin === 'dream') return;
  const onScreen = sessionId === a.runtime.foregroundId();
  if (w.isFocused() && onScreen) return;
  const name = a.store.get(sessionId)?.title || 'New session';
  let title: string;
  let body: string;
  if (ev.type === 'run_end') {
    // A step of a flow: the run says when it is over or needs somebody (flows/setup.ts), not each of its steps
    if (a.store.get(sessionId)?.origin === 'flow') return;
    // Stopped, or cut by "Send now" (the next run starts at once): nothing finished
    if (ev.reason === 'aborted' || ev.continued) return;
    // Its sub-sessions still work toward its goal; and what came of the goal is the news when this run settled it
    const goal = a.store.get(sessionId)?.goal;
    if (goal?.waiting === 'sessions') return;
    const settled = goal?.endedAt && Date.now() - goal.endedAt < 10_000;
    title = ev.reason === 'error' ? `${WINDOW_NAME} hit an error` : ev.reason === 'plan' ? `${WINDOW_NAME} has a plan for you` : ev.reason === 'max_turns' ? `${WINDOW_NAME} stopped at the turn limit` : ev.reason === 'loop' ? `${WINDOW_NAME} stopped a repeating call` : ev.reason === 'max_spend' ? `${WINDOW_NAME} stopped at the spending limit` : settled && goal.state === 'met' ? `${WINDOW_NAME} met its goal` : goal?.state === 'paused' ? `${WINDOW_NAME} paused its goal` : `${WINDOW_NAME} finished`;
    body = name;
  } else if (ev.type === 'approval_request') {
    title = `${WINDOW_NAME} needs your approval`;
    body = `${name}: ${ev.detail.split('\n')[0].slice(0, 120)}`;
  } else if (ev.type === 'question_request') {
    title = `${WINDOW_NAME} has a question for you`;
    body = `${name}: ${(ev.questions[0]?.question ?? '').slice(0, 120)}`;
  } else return;
  tellUser(a, sessionId, title, body);
}

/** The notification itself; a click brings the session to the front */
function tellUser(a: AppHost, sessionId: string | undefined, title: string, body: string): void {
  try {
    const n = new Notification({ title, body, silent: false });
    n.on('click', () => {
      const cur = a.window();
      if (!cur) return;
      cur.show();
      cur.focus();
      if (sessionId && a.store.get(sessionId) && sessionId !== a.runtime.foregroundId()) a.push('sessions:show', sessionId);
    });
    n.show();
    app.dock?.bounce('informational');
  } catch (err) {
    console.warn('[notify] failed:', err);
  }
}

/** The core: config, sessions, runtime, terminal, artifacts and MCP servers, all reached through the App. */
function buildApp(tokens: FileTokenStore): AppHost {
  const userData = app.getPath('userData');
  // config.json there holds every project's permission rules: a write to it by the agent always asks (permissions/paths.ts)
  setAppDataDir(userData);
  useChatGptFile(path.join(userData, 'chatgpt.json'));
  const a = createApp({
    userData,
    appRoot: app.getAppPath(),
    loadConfig,
    saveConfig,
    browser: (sessionId) => browsers?.of(sessionId) ?? null,
    terminal: new TerminalManager({ dataDir: userData, cwd: () => host?.config().workingDirectory ?? userData }),
    artifacts: new ArtifactStore({ root: path.join(userData, 'artifacts'), rendererDir: path.join(__dirname, '..', 'renderer') }),
    mcp: (self) =>
      new McpManager({
        getConfig: () => self.config(),
        saveConfig: (patch) => void self.updateConfig(patch),
        // One set of servers per project: a session in a worktree has its project's (the same trust, the same processes)
        cwd: () => projectFolder(self.config().workingDirectory),
        busy: () => self.runtime.busyFolders(),
        env: (folder) => envOf(self.configIn(folder)),
        plugins: pluginServers,
        mine: myServers,
        refuses: serverRefused,
        version: app.getVersion(),
        // OAuth for remote servers: tokens in a 0600 file in the data folder.
        auth: { store: tokens, openExternal: (url) => shell.openExternal(url) },
      }),
  });
  a.events.on((sessionId, ev) => notify(a, sessionId, ev));
  a.runtime.onStatus(() => updateBadge(a));
  void a.mcp?.reload().catch((err: unknown) => console.warn('[mcp] reload failed:', err));
  return a;
}

/** `file`: the File menu, which has the spaces in it (spaces/setup.ts) */
function buildMenu(file: MenuItemConstructorOptions): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      file,
      { role: 'editMenu' },
      // The View menu's own items, but zoom of our own: a role zooms whichever page has the focus, the Browser pane's
      // included, with steps of its own and nothing kept. A page of the browser zooms as ⌘+ in it does (per site); in
      // the app's window they are Settings → Appearance → Text size.
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          ...zoomMenuItems((wc, change) => (browsers?.all() ?? []).some((c) => c.zoomContents(wc, change)), () => webContents.getFocusedWebContents() ?? win?.webContents ?? null, (change) => textSize?.step(change)),
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
}

app.setName(APP_NAME);
// Artifacts are served on their own scheme so the viewer can load the app's modules like a normal page.
// Mod pages get a scheme of their own, one origin per mod (see mods/serve.ts). Both must be registered here, before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: MOD_SCHEME, privileges: MOD_SCHEME_PRIVILEGES },
]);

app.whenReady().then(() => {
  if (LIVE_TEST) app.dock?.hide();
  applyBranding();
  // Before the app is built: its MCP servers connect at once, and macOS may know a proxy
  const network = windowNetwork(app, [session.defaultSession, browserSession()]);
  const tokens = new FileTokenStore(path.join(app.getPath('userData'), 'mcp-auth.json'));
  host = buildApp(tokens);
  const a = host;
  textSize = createTextSize(a, () => win);
  powerMonitor.on('resume', () => a.mcp?.woke());
  // Every artifact: response carries the artifact CSP (artifacts.ts): an HTML artifact sends nothing anywhere.
  const serveArtifact = (req: Request): Promise<Response> => serveArtifactRequest(req.url, a.artifacts, (url) => net.fetch(url));
  protocol.handle(ARTIFACT_SCHEME, serveArtifact);
  // The Browser pane has a session of its own (persist:browser): artifacts must be served there too.
  browserSession().protocol.handle(ARTIFACT_SCHEME, serveArtifact);
  registerCoreIpc(a, {
    browser: frontBrowser,
    pane: () => browsers && { setBounds: (b) => browsers?.setBounds(b), setVisible: (v) => browsers?.setVisible(v), state: () => frontBrowser()?.state() ?? { ...NO_TABS, session: browsers?.frontId() } },
  });
  // The features, in this order. Each keeps its code in its own file and never needs to edit this one.
  setupRecords(a, { source: 'app' });
  setupParts(a);
  setupSettings(a);
  setupWorkspace(a);
  setupTools(a);
  setupMcp(a);
  setupHooks(a);
  setupHistory(a);
  setupContext(a);
  setupAutoBlocks(a);
  setupCommandEnds(a);
  setupImages(a);
  setupMods(a);
  setupPlugins(a);
  const schedules = setupSchedules(a);
  setupSubagents(a);
  setupWorktrees(a);
  setupFlows(a, {
    notify: (sessionId, title, body) => {
      const w = a.window();
      if (w && !w.isFocused() && a.config().notifications && Notification.isSupported()) tellUser(a, sessionId, title, body);
    },
    reveal: (file) => shell.showItemInFolder(file),
  });
  setupCases(a, {
    version: app.getVersion(),
    notify: (title, body) => {
      const w = a.window();
      if (w && !w.isFocused() && a.config().notifications && Notification.isSupported()) tellUser(a, undefined, title, body);
    },
  });
  setupCommit(a);
  setupFolders(a);
  setupMachines(a);
  setupVoice(a, { session: session.defaultSession, macOS: process.platform === 'darwin' ? systemPreferences : undefined });
  void cleanSavedOutput(savedOutputDir(COMMAND_OUTPUT));
  setupRemote(a);
  setupPower(a);
  setupDreaming(a);
  setupProviders(a, { openExternal: (url) => shell.openExternal(url) });
  setupBrowser(a, () => browsers);
  setupChatCards(a, () => frontBrowser(true));
  setupUpdates(a);
  setupNetwork(a, network, tokens);
  setupGoal(a);
  setupTiming(a);
  setupPrompt(a);
  setupCost(a);
  setupReport(a);
  setupReset(a);
  setupSpaces(a, buildMenu);
  // What a reset moved aside at this launch (or one before that could not finish) goes to the Trash
  void finishReset(app.getPath('userData'), (line) => console.log(line));
  schedules.start();
  // `silo <folder>` (bin/silo-open.js)
  const folder = folderAsked(process.argv);
  if (folder) a.updateConfig({ workingDirectory: folder });
  createWindow();
  app.on('activate', () => {
    if (!win) createWindow();
    else if (!LIVE_TEST) win.show();
  });
  powerMonitor.on('shutdown', () => closing.now());
});

// The window is gone without its 'close' (its page closed it): on a Mac the app stays, with a new window at the next click
// on its icon; elsewhere nothing is left to answer a question
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') closing.now();
});

const closing = createClosing({
  hides: process.platform === 'darwin',
  hide: () => {
    const w = win;
    if (!w) return;
    // A full-screen window hidden as it is leaves its empty space behind
    if (w.isFullScreen()) {
      w.once('leave-full-screen', () => w.hide());
      w.setFullScreen(false);
    } else w.hide();
  },
  // (nobody can answer in the hidden window of a live test)
  working: () => (LIVE_TEST ? 0 : (host?.runtime.running().length ?? 0)),
  ask: async (message, detail) => {
    const box = { type: 'question' as const, message, detail, buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1 };
    const { response } = await (win?.isVisible() ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box));
    return response === 0;
  },
  // Stop every run, run the features' quit handlers (last registered first), then close terminals and MCP servers
  finish: async () => {
    const a = host;
    if (!a) return;
    await a.runtime.close();
    await a.saveWindow();
    await a.runQuit();
    a.terminal?.closeAll();
    void a.mcp?.close();
  },
  quit: () => app.quit(),
});
app.on('before-quit', (e) => closing.beforeQuit(e));
// Ended from outside (kill, a logout on Linux): it saves what there is and asks nothing
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => closing.now());
