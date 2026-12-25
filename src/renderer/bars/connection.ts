// The provider connection and the welcome screen's setup strip: whether Ollama answers and has the configured
// model, the banner above the composer when it does not, the strip's lines with their fixes ("Start Ollama", "Pull a
// model", …), the working-directory picker and the welcome screen's folder row with its menu of folders.

import type { AppConfig, ErrorHelp, ProviderView, SiloHarnessApi } from '../../shared/types';
import { byId } from '../dom.js';
import { shortPath, tilde } from '../home.js';
import type { ConfirmOptions } from '../side-pane/index.js';
import { chatGptSignIn, offersChatGpt } from './chatgpt.js';
import { activeProvider, sessionProvider, usesOllama } from './provider-view.js';
import { addErrorHelp, endsWithRunError, settleRunError, syncStart } from './run-error.js';
import { closeMenu, createFolderRow, dirName, folderChoices, menuAnchoredTo, openMachineDialog, openMenu } from '../widgets/index.js';
import { bus } from '../bus.js';
import { rpc } from '../rpc.js';
import { cleanChecks, createSetupStrip, DEFAULT_MODEL, hasModel, isLocalOllama, ollamaAddress, ollamaServeCommand, pullCommand, type SetupChecks, type SetupId, type SetupLine } from './setup.js';
import type { createTerminalPane } from '../side-pane/index.js';

export interface ConnectionDeps {
  /** The window's config, and where a config read or written here is kept */
  config(): AppConfig;
  setConfig(next: AppConfig): void;
  api: Pick<SiloHarnessApi, 'listOllamaModels' | 'chooseDirectory' | 'getConfig' | 'setConfig'>;
  /** The welcome screen (hidden once the conversation has a node) */
  emptyState: HTMLElement;
  /** The top bar's folder chip: its click opens a menu of the session's folders, and errors about them show next to it */
  cwdBtn: HTMLButtonElement;
  /** The model chip: "Choose model" opens its menu */
  modelBtn: HTMLButtonElement;
  /** The Terminal pane, where "Start Ollama" runs `ollama serve` */
  terminalPane(): Pick<ReturnType<typeof createTerminalPane>, 'newTab'>;
  terminalSource(): { write(id: string, data: string): void } | null;
  showPaneTab(tab: 'terminal'): void;
  openSettings(section?: string): void;
  confirmAction(opts: ConfirmOptions): Promise<boolean>;
  dialogOpen(): boolean;
  focusComposer(): void;
  showError(anchor: HTMLElement, message: string): void;
  cleanError(err: unknown): string;
  /** A quiet notice in the transcript; one of a `group` replaces the group's last */
  notice(text: string, group?: string): void;
  /** The config changed here: the top bar, the strip and the folder row follow */
  applyConfigToUi(): void;
  refreshContext(): Promise<void>;
  /** The native browser view, which floats above the page: away while a dialog is open, then back */
  hideBrowser(): void;
  syncBrowser(): void;
  /** Sends a message as if it had been typed */
  send(text: string): void;
  /** The spinners follow "Starting Ollama…" */
  syncSpin(): void;
}

export function createConnection({ config, setConfig, api, emptyState, cwdBtn, modelBtn, terminalPane, terminalSource, showPaneTab, openSettings, confirmAction, dialogOpen, focusComposer, showError, cleanError, notice, applyConfigToUi, refreshContext, hideBrowser, syncBrowser, send, syncSpin }: ConnectionDeps) {
  /** When "Start Ollama" ran `ollama serve` (ms), until Ollama answers or the wait runs out; 0 otherwise */
  let ollamaStartedAt = 0;
  const connBanner = byId('conn-banner');
  const connText = byId('conn-text');
  let lastConnKey = '';
  let connCheck = 0;
  /** What the last finished check found about Ollama (null before the first one, and with Portkey) */
  let ollamaHealth: { reachable: boolean; models: string[] } | null = null;
  /** What starts Ollama here (asked when it does not answer); null: it is not installed */
  let ollamaProgram: string | null = 'ollama';
  /** The banner's text while Ollama is unreachable or the configured model is missing; null when fine */
  let connProblem: string | null = null;

  /**
   * Asks Ollama for its models. Unreachable, or the configured model not downloaded: a banner above the composer
   * (silent otherwise). The same answer drives the setup strip, which takes the banner's place on the welcome screen.
   */
  async function checkConnection(): Promise<void> {
    const my = ++connCheck;
    if (!usesOllama(config())) {
      ollamaHealth = null;
      connProblem = null;
      syncConnection();
      return;
    }
    let models: string[] | null;
    try {
      const list = await api.listOllamaModels();
      models = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      models = null;
    }
    if (!models) ollamaProgram = await rpc('ollama.program').catch(() => 'ollama');
    if (my !== connCheck) return;
    const m = sessionProvider(config()).model;
    if (models) {
      ollamaHealth = { reachable: true, models };
      connProblem = m && models.length && !hasModel(models, m) ? `${m} isn't downloaded. Run: ollama pull ${m}` : null;
    } else {
      ollamaHealth = { reachable: false, models: [] };
      connProblem = noOllama() ? "Ollama isn't installed. Get it at ollama.com, or use another model." : `Can't reach Ollama at ${sessionProvider(config()).baseURL.replace(/\/v1\/?$/, '')}. Run "ollama serve", then retry.`;
    }
    syncConnection();
  }
  byId('conn-retry').onclick = () => void checkConnection();
  byId('conn-settings').onclick = () => openSettings(config().managed?.stop ? 'file-managed' : undefined);

  /** How long "Start Ollama" waits for Ollama to answer before the line offers the button again */
  const START_WAIT_MS = 20_000;
  /** The last "Start Ollama" ran out of time without an answer */
  let ollamaStartFailed = false;
  /** The debug hook's checks, shown instead of the real ones */
  let debugSetup: SetupChecks | null = null;
  let setupTimer: number | undefined;

  const setupStrip = createSetupStrip({
    root: byId('setup-strip'),
    onAction: (id, button) => void setupAction(id, button),
  });

  /** Which checks pass: the debug hook's, or the real ones (unknown counts as fine, so nothing flashes before the first answer). */
  function setupChecks(): SetupChecks {
    if (debugSetup) return debugSetup;
    const h = usesOllama(config()) ? ollamaHealth : null;
    return { ollama: !h || h.reachable, model: !h || !h.reachable || hasModel(h.models, sessionProvider(config()).model) };
  }

  /** The session on screen runs on another provider than the app's */
  const ownProvider = () => sessionProvider(config()).name !== activeProvider(config()).name;

  /** Ollama is expected on this computer and is not installed here */
  const noOllama = (): boolean => ollamaProgram === null && isLocalOllama(sessionProvider(config()).baseURL);

  function ollamaLine(): SetupLine {
    const base = sessionProvider(config()).baseURL;
    const address = ollamaAddress(base);
    // Ollama on another machine cannot be started from here: the fix is the address.
    if (!isLocalOllama(base)) return { id: 'ollama', icon: 'server', title: "Can't reach Ollama", detail: address, action: 'Open settings', actionTip: 'Check the Ollama address' };
    if (noOllama()) return { id: 'ollama', icon: 'server', title: "Ollama isn't installed", detail: 'runs models on this computer', action: 'Get Ollama', actionTip: 'Opens ollama.com in your browser', offer: true };
    if (ollamaStartedAt) return { id: 'ollama', icon: 'server', title: 'Starting Ollama…', detail: address, action: 'Starting…', busy: true };
    const command = ollamaServeCommand(base, ollamaProgram ?? undefined);
    const title = ollamaStartFailed ? "Ollama isn't answering yet" : "Ollama isn't running";
    const detail = ollamaStartFailed ? 'see the Terminal tab' : address;
    // Without the app's terminal the line shows the command to run instead.
    if (!terminalSource()) return { id: 'ollama', icon: 'server', title, detail, action: 'Start Ollama', command, commandNote: 'Run it in a terminal.' };
    return { id: 'ollama', icon: 'server', title, detail, action: 'Start Ollama', actionTip: `Runs ${command}` };
  }

  function modelLine(): SetupLine {
    const model = sessionProvider(config()).model.trim();
    const models = ollamaHealth?.reachable ? ollamaHealth.models : [];
    if (!model && models.length) {
      return { id: 'model', icon: 'download', title: 'No model selected', detail: `${models.length} downloaded`, action: 'Choose model' };
    }
    return {
      id: 'model',
      icon: 'download',
      title: model ? `${model} isn't downloaded` : 'No model downloaded yet',
      action: 'Pull a model',
      command: pullCommand(model),
      commandNote: 'Run it in a terminal.',
    };
  }

  /** The strip's lines: Ollama and the model with the Ollama provider, what a key or model lacks with any other. */
  function setupLines(): SetupLine[] {
    const checks = setupChecks();
    const lines: SetupLine[] = [];
    const active = sessionProvider(config());
    const gone = Boolean(active.error?.startsWith('There is no provider'));
    if (active.type === 'ollama') {
      if (!checks.ollama) lines.push(ollamaLine());
      if (!checks.model) lines.push(modelLine());
    } else if (active.chatgpt && active.key === 'missing') lines.push(chatGptLine(active));
    else if (active.error && !debugSetup) {
      // Any other provider: what stands in the way (no key, no model, the provider gone), with Settings at hand. A
      // session on another provider than the app's changes it in the model menu: Settings shows the app's.
      const own = ownProvider();
      const noKey = active.key === 'missing';
      const refused = active.refused ? active.label : active.refusedModels?.[active.model] ? active.model : '';
      lines.push({
        id: 'provider',
        icon: noKey ? 'plug' : 'settings',
        title: refused ? `Your organisation does not allow ${refused}` : noKey ? `${active.label} needs a key` : gone ? `No provider named ${active.name}` : `No model set for ${active.label}`,
        detail: noKey ? active.keySource : undefined,
        action: own ? 'Choose model' : 'Open settings',
        actionTip: active.error,
      });
    }
    if (!lines.length) return lines;
    // Something is in the way: a ChatGPT plan needs neither Ollama nor a key, and a key is the other way in
    const offers: SetupLine[] = [];
    if (active.type !== 'chatgpt' && offersChatGpt(config())) offers.push(chatGptLine(null));
    if (active.type === 'ollama' || gone) offers.push({ id: 'key', icon: 'plug', title: 'Use an API key', detail: 'OpenAI, Anthropic and others', action: 'Add a key', offer: true });
    // Someone who has no Ollama and never chose a model of its came for one of the others
    const never = !debugSetup && active.type === 'ollama' && noOllama() && (!active.model || active.model === DEFAULT_MODEL);
    return never ? [...offers, ...lines] : [...lines, ...offers];
  }

  /** "Continue with ChatGPT": the offer of a plan (null), or a plan in use whose account is signed out or has not allowed it */
  function chatGptLine(plan: ProviderView | null): SetupLine {
    const line = { id: 'chatgpt' as const, icon: 'message' as const, offer: true };
    if (chatGptSignIn.busy()) return { ...line, title: 'Waiting for your browser…', action: 'Cancel' };
    const ask = plan?.chatgpt?.state === 'not-allowed';
    return { ...line, title: ask ? 'Silo may not use your ChatGPT plan yet' : plan ? 'ChatGPT is signed out' : 'ChatGPT plan', ...(plan ? {} : { detail: 'the one you have, no key' }), action: ask ? 'Allow plan use' : 'Sign in', actionTip: 'Continues with ChatGPT in your browser' };
  }
  chatGptSignIn.onChange(() => syncConnection());

  /** After a check, a config() change, the welcome screen showing or hiding, or the debug hook: the strip, the banner, the next check. */
  function syncConnection(): void {
    if (!config()) return;
    if (ollamaStartedAt) {
      const answered = !usesOllama(config()) || ollamaHealth?.reachable === true;
      if (answered || Date.now() - ollamaStartedAt > START_WAIT_MS) {
        ollamaStartFailed = !answered;
        ollamaStartedAt = 0;
        syncSpin();
      }
    }
    if (ollamaHealth?.reachable) ollamaStartFailed = false;
    // An organisation's file lets no run start: that comes first, and nothing here puts it right
    setupStrip.render(config().managed?.stop ? [] : setupLines());
    syncBanner();
    syncErrors();
    scheduleSetupCheck();
  }

  const messages = emptyState.parentElement!;
  /** The buttons of the errors that ended a run follow what Ollama does and which model is chosen */
  function syncErrors(): void {
    syncStart(messages, { starting: ollamaStartedAt > 0, answers: ollamaHealth?.reachable === true, missing: noOllama() });
    const active = sessionProvider(config());
    const checks = setupChecks();
    const works = !active.error && active.model !== '' && (active.type !== 'ollama' || (ollamaHealth !== null && checks.ollama && checks.model));
    settleRunError(messages, works ? { baseURL: active.baseURL, model: active.model, name: active.modelNames?.[active.model] ?? active.model } : null);
  }
  /** One message in one place: the welcome screen's strip and the error that ended a run say it with a fix at hand. (While a run goes on, the status line does: styles.css.) */
  function syncBanner(): void {
    const covered = (!emptyState.hidden && setupStrip.lines().length > 0) || endsWithRunError(messages);
    const stop = config().managed?.stop;
    connText.textContent = stop ?? connProblem ?? '';
    connBanner.hidden = !stop && (!connProblem || covered);
    byId('conn-retry').hidden = !!stop;
  }
  // (after a transcript is drawn whole: only the error it ends with follows what is chosen now)
  new MutationObserver(() => {
    syncBanner();
    if (config()) syncErrors();
  }).observe(messages, { childList: true });

  /** Where Settings has the provider's address */
  const addressRow = () => (sessionProvider(config()).name === 'ollama' ? 'ollama-baseURL' : 'provider');

  /** The error that ended a run gets its buttons; a new one (`live`) has the checks look again. */
  function runError(el: HTMLElement, help: ErrorHelp, live = false): void {
    addErrorHelp(el, help, {
      startOllama,
      canStartOllama: () => isLocalOllama(sessionProvider(config()).baseURL) && terminalSource() !== null,
      openSettings: (fix) => openSettings(fix === 'address' ? addressRow() : fix === 'network' ? 'network-proxy' : 'provider'),
      tryAgain: () => send('Try again'),
      chooseModel: () => modelBtn.click(),
    });
    if (live && help.fix) void checkConnection();
  }

  /** While the welcome screen shows an Ollama line, Ollama is asked again (every 5s, every second while it starts), so the line goes once fixed. */
  function scheduleSetupCheck(): void {
    window.clearTimeout(setupTimer);
    setupTimer = undefined;
    const watching = !debugSetup && usesOllama(config()) && !emptyState.hidden && setupStrip.lines().length > 0;
    if (!watching && !ollamaStartedAt) return;
    setupTimer = window.setTimeout(
      () => {
        setupTimer = undefined;
        if (ollamaStartedAt || document.visibilityState === 'visible') void checkConnection();
        else scheduleSetupCheck();
      },
      ollamaStartedAt ? 1000 : 5000,
    );
  }
  // The welcome screen shows or hides (addNode sets hidden on every new node, so only real changes count).
  let welcomeShown = !emptyState.hidden;
  new MutationObserver(() => {
    if (welcomeShown === !emptyState.hidden) return;
    welcomeShown = !emptyState.hidden;
    syncConnection();
  }).observe(emptyState, { attributes: true, attributeFilter: ['hidden'] });
  // Back from a terminal where Ollama was started or a model pulled: check right away.
  window.addEventListener('focus', () => {
    if (!config() || debugSetup || !usesOllama(config()) || emptyState.hidden) return;
    if (setupStrip.lines().length) void checkConnection();
  });

  async function setupAction(id: SetupId, button: HTMLButtonElement): Promise<void> {
    if (id === 'model' || (id === 'provider' && ownProvider())) {
      // "Choose model" (a pull shows its command instead): the model chip's menu
      modelBtn.click();
    } else if (id === 'chatgpt') {
      if (chatGptSignIn.busy()) return chatGptSignIn.cancel();
      await chatGptSignIn.start(confirmAction).catch((err) => showError(button, cleanError(err)));
    } else if (id === 'key') openSettings('provider-add');
    else if (id === 'provider') openSettings('provider');
    else if (!isLocalOllama(sessionProvider(config()).baseURL)) openSettings(addressRow());
    else await startOllama(button);
  }

  /** "Start Ollama": `ollama serve` in a new terminal tab (the Terminal pane comes forward), then Ollama is asked every second until it answers. "Get Ollama" where it is not installed: its page. */
  async function startOllama(button: HTMLButtonElement): Promise<void> {
    if (noOllama()) return void window.oc.browser.openExternal('https://ollama.com/download');
    const term = terminalSource();
    if (!term || ollamaStartedAt) return;
    const command = ollamaServeCommand(sessionProvider(config()).baseURL, ollamaProgram ?? undefined);
    showPaneTab('terminal');
    const id = await terminalPane().newTab();
    if (!id) {
      showError(button, `Couldn't open a terminal. Run ${command} yourself.`);
      return;
    }
    try {
      term.write(id, `${command}\r`);
    } catch (err) {
      showError(button, `Couldn't start Ollama: ${cleanError(err)}`);
      return;
    }
    ollamaStartedAt = Date.now();
    ollamaStartFailed = false;
    syncSpin();
    syncConnection();
  }

  /**
   * After the working directory changed (the picker, the folder row's menu): the top bar and the folder row follow.
   * In an empty session they show the change; a notice would replace the welcome screen.
   */
  function folderChanged(dir: string): void {
    applyConfigToUi();
    if (emptyState.hidden) notice(`Working directory set to ${dir}`, 'cwd');
  }

  /** The working-directory picker (the top bar's folder and the folder row's "Choose another folder…"). */
  async function chooseFolder(): Promise<boolean> {
    let dir: string | null;
    try {
      dir = await api.chooseDirectory();
    } catch (err) {
      showError(cwdBtn, `Couldn't change the folder: ${cleanError(err)}`);
      return false;
    }
    if (!dir) return false;
    setConfig(await api.getConfig());
    folderChanged(dir);
    return true;
  }

  /** The dialog for a folder on another machine */
  function goToMachine(): void {
    openMachineDialog({
      hosts: () => rpc('machines.hosts'),
      open: async (host, folder) => {
        const { dir } = await rpc('machines.open', host, folder);
        setConfig(await api.getConfig());
        folderChanged(tilde(dir));
      },
      cleanError,
      hideBrowser,
      afterClose: syncBrowser,
    });
  }

  // ---------- The session's other folders ----------

  /** Adds a folder with the folder dialog; the config that comes back shows it */
  async function addFolder(anchor: HTMLElement): Promise<void> {
    const r = await rpc('folders.add').catch((err: unknown) => ({ ok: false as const, error: cleanError(err) }));
    if (r && !r.ok) showError(anchor, r.error);
  }

  const ADD_FOLDER = 'Also work in another folder…';

  /** The top bar's folder: a menu of the folders the session works in */
  cwdBtn.onclick = () => {
    if (menuAnchoredTo(cwdBtn)) return closeMenu();
    const more = config().folders ?? [];
    cwdBtn.setAttribute('aria-expanded', 'true');
    openMenu(
      [
        ...(more.length ? [{ label: 'Also works in', items: more.map((dir) => ({ label: shortPath(dir), icon: 'folder' as const, hint: 'Remove', onSelect: () => void rpc('folders.remove', dir) })) }] : []),
        { items: [{ label: ADD_FOLDER, onSelect: () => void addFolder(cwdBtn) }, { label: 'Choose another folder…', onSelect: () => void chooseFolder() }, { label: 'On another machine…', onSelect: goToMachine }] },
      ],
      { anchor: cwdBtn, placement: 'bottom-start', minWidth: 240, className: 'folder-menu', onClose: () => cwdBtn.setAttribute('aria-expanded', 'false') },
    );
  };

  // ---------- The folder row: the welcome screen's working folder, and a menu of the Silo folder and the recent ones ----------

  /** The debug hook's folders, listed instead of config().recentDirs */
  let debugRecent: string[] | null = null;
  /** The Silo folder (~/Documents/Silo): first in the menu */
  let siloDir = '';
  void rpc('config.defaultWorkDir')
    .then((dir) => {
      if (typeof dir === 'string') siloDir = dir;
    })
    .catch(() => {
      /* the menu lists the recent folders only */
    });

  const folderRow = createFolderRow({
    root: byId('folder-row'),
    choices: () => folderChoices(siloDir, debugRecent ?? config().recentDirs, config().workingDirectory),
    onPick: (dir, button) => switchFolder(dir, button),
    onChoose: async () => {
      if ((await chooseFolder()) && !dialogOpen()) focusComposer();
    },
    onAdd: (button) => addFolder(button),
    onMachine: goToMachine,
    canWorktree: async () => (await rpc('worktrees.unavailable')) === null,
  });

  /** Worktree is pressed on the welcome screen of an empty session */
  const worktreeWanted = (): boolean => !emptyState.hidden && folderRow.worktreeWanted();

  /**
   * Before an empty session's first message, when Worktree is pressed: the session moves into a new git worktree named
   * after the message. Returns why it could not (the message is then not sent), or null.
   */
  async function startWorktree(session: string, text: string): Promise<string | null> {
    const project = config().workingDirectory;
    const res = await folderRow.makingWorktree(() => rpc('worktrees.start', session, text).catch((err: unknown) => ({ ok: false as const, error: cleanError(err) })));
    if (!res.ok) return res.error;
    const n = res.uncommitted;
    bus.emit('notice', session, `Working in a new git worktree, on ${res.branch}.${res.extras}${n ? ` ${n} changed file${n === 1 ? '' : 's'} not committed ${n === 1 ? 'stays' : 'stay'} in ${tilde(project)}.` : ''}`, 'notice');
    return null;
  }

  /** The folder row follows the working directory (its menu reads the recent folders when it opens). */
  function renderRecent(): void {
    if (!config()) return;
    folderRow.render(config().workingDirectory, config().folders);
  }

  /**
   * A folder from the row's menu: the working directory switches to it the way the picker does (setConfig, then the
   * same refresh; no notice in an empty session). The main process puts the folder it switched to first in recentDirs
   * and drops folders that no longer exist, so when it is not first the folder is gone: the previous one comes back.
   */
  async function switchFolder(dir: string, button: HTMLButtonElement): Promise<void> {
    const prev = config().workingDirectory;
    if (dir === prev) return;
    let next: AppConfig;
    try {
      next = await api.setConfig({ ...config(), workingDirectory: dir });
    } catch (err) {
      showError(button, `Couldn't switch to ${dirName(dir)}: ${cleanError(err)}`);
      return;
    }
    if (Array.isArray(next?.recentDirs) && next.recentDirs[0] !== dir) {
      showError(button, `Can't find ${shortPath(dir)}. It may have been moved or deleted.`);
      try {
        next = await api.setConfig({ ...next, workingDirectory: prev });
      } catch {
        /* the top bar shows where the agent works now */
      }
      setConfig(next);
      applyConfigToUi();
      return;
    }
    setConfig(next);
    folderChanged(dir);
    // The picker's change reaches the context meter through a context event; this one asks
    void refreshContext();
    // On to the first message, as after "Choose another folder…"
    if (!dialogOpen()) focusComposer();
  }

  /** After applyConfigToUi: a changed provider, address or model is checked again; the strip and the banner follow the config either way. */
  function configApplied(): void {
    const cfg = config();
    const active = sessionProvider(cfg);
    const connKey = `${active.name}|${active.baseURL}|${active.model}|${active.error ?? ''}`;
    if (connKey !== lastConnKey) {
      lastConnKey = connKey;
      void checkConnection();
    }
    // The folder line follows the working directory; the provider decides which lines can show at all.
    syncConnection();
  }

  return {
    configApplied,
    runError,
    /** A run ended well: what the banner says may be over */
    runWorked: () => void (connProblem && checkConnection()),
    renderRecent,
    worktreeWanted,
    startWorktree,
    chooseFolder,
    /** "Start Ollama" ran and Ollama has not answered yet */
    startingOllama: () => ollamaStartedAt > 0,
    /** The debug hook: the strip from these checks instead of the real ones (null: the real ones again) */
    mockSetup: (checks: Partial<SetupChecks> | null) => {
      debugSetup = checks && typeof checks === 'object' ? cleanChecks(checks) : null;
      syncConnection();
      // Back to the real checks: ask Ollama again now
      if (!debugSetup && config()) void checkConnection();
    },
    /** The debug hook: the folder menu lists these folders instead of config.recentDirs (null: the config's again) */
    mockRecent: (dirs: string[] | null) => {
      debugRecent = Array.isArray(dirs) ? dirs.slice() : null;
      renderRecent();
    },
  };
}
