// The chips around the composer and under it: the permission mode and its menu, the model and its menu (with the
// other providers that could be used as they are), the folder chip's label, and applyConfigToUi, which makes the
// window follow the config whenever it changed (a Settings save, a chip, the main process).

import type { AppConfig, PermissionMode, ProviderView, SiloHarnessApi } from '../../shared/types';
import { bus } from '../bus.js';
import { setDiffBaseDir } from '../widgets/index.js';
import { basename, byId, escapeHtml } from '../dom.js';
import { shortPath, tilde, worktreeOf } from '../home.js';
import { modelNamed } from './model-name.js';
import { MODE_CHIP_CLASSES, MODE_CYCLE, MODES, modeOf, nextMode } from './modes.js';
import { closeMenu, menuAnchoredTo, openChatGptUsage, openMenu, type MenuItem, type MenuSection } from '../widgets/index.js';
import { activeProvider, allProviders, sessionProvider } from './provider-view.js';
import { onPush, rpc } from '../rpc.js';
import { setToolCwd } from '../tool-calls/index.js';

export interface HeaderDeps {
  modeBtn: HTMLButtonElement;
  modelBtn: HTMLButtonElement;
  cwdBtn: HTMLButtonElement;
  /** The menus stay inside this element */
  boundary: HTMLElement;
  api: Pick<SiloHarnessApi, 'getConfig' | 'listOllamaModels'>;
  /** The window's config, and where a config read or written here is kept */
  config(): AppConfig;
  /** The session on screen: the mode and the model chosen here are its own */
  sessionId(): string;
  setConfig(next: AppConfig): void;
  /** Leaving plan mode: the "keep planning" placeholder goes back to the default */
  leavePlanPlaceholder(): void;
  /** The mode became Bypass: a waiting approval card goes through */
  allowPendingApproval(): void;
  /** The parts of the window that follow the config (connection.ts, tool-groups.ts, the composer's vision note) */
  renderRecent(): void;
  connectionChanged(): void;
  summaryMode(): boolean;
  refoldAll(): void;
  refreshVisionNote(): Promise<void>;
  refreshChanges(): Promise<unknown>;
  refreshContext(): Promise<void>;
  openSettings(section?: string): void;
  focusComposer(): void;
  /** A quiet notice in the transcript; one of a `group` replaces the group's last (transcript.ts addSystemMessage) */
  notice(text: string, kind: 'notice', group?: string): void;
  showError(anchor: HTMLElement, message: string): void;
  cleanError(err: unknown): string;
}

export function createHeader({ modeBtn, modelBtn, cwdBtn, boundary: transcriptWrap, api, config, sessionId, setConfig, leavePlanPlaceholder, allowPendingApproval, renderRecent, connectionChanged, summaryMode, refoldAll, refreshVisionNote, refreshChanges, refreshContext, openSettings, focusComposer, notice, showError, cleanError }: HeaderDeps) {
  const cwdLabel = byId('cwd-label');
  const cwdMore = byId('cwd-more');
  const worktreeLabel = byId('worktree-label');

  function currentMode(): PermissionMode {
    return modeOf(config());
  }

  /** Posts the "Permission mode: …" notice when the mode differs from `before`. */
  function announceMode(before: PermissionMode): void {
    const now = currentMode();
    if (now === before) return;
    if (now !== 'plan') leavePlanPlaceholder();
    notice(`Permission mode: ${MODES[now].label}. ${MODES[now].desc}.`, 'notice', 'mode');
  }

  /** The session on screen works in another mode from its next step on; other sessions keep theirs. */
  async function setMode(mode: PermissionMode): Promise<void> {
    const before = currentMode();
    const id = sessionId();
    if (!(await choose(modeBtn, "Couldn't change the mode", () => rpc('sessions.setMode', id, mode)))) return;
    // (another session may have come on screen meanwhile)
    if (sessionId() !== id) return;
    if (mode === 'bypass') allowPendingApproval();
    announceMode(before);
  }

  async function toggleMode(): Promise<void> {
    const next = nextMode(currentMode(), config().managed?.modes);
    if (next !== currentMode()) await setMode(next);
  }

  modeBtn.onclick = () => {
    if (menuAnchoredTo(modeBtn)) return closeMenu();
    const mode = currentMode();
    const item = (m: PermissionMode): MenuItem => {
      const info = MODES[m];
      const no = config().managed?.modes[m];
      return {
        label: info.label,
        description: no ?? info.desc,
        disabled: !!no,
        icon: info.icon,
        // Neutral icons, as Claude Code's menus; Bypass keeps its red words
        danger: m === 'bypass',
        checked: m === mode,
        onSelect: () => {
          focusComposer();
          if (m !== currentMode()) void setMode(m);
        },
      };
    };
    // It differs from what new sessions start in: the menu offers to make it theirs too, as the model's does
    const forNew: MenuItem[] = mode === config().permissionMode ? [] : [{ label: 'Use for new sessions', icon: 'plus', onSelect: () => (focusComposer(), void choose(modeBtn, "Couldn't use it for new sessions", () => rpc('sessions.useModeForNew', sessionId()))) }];
    openMenu([{ label: 'Permission mode', items: MODE_CYCLE.map(item) }, { items: [item('bypass')] }, ...(forNew.length ? [{ items: forNew }] : [])], {
      anchor: modeBtn,
      placement: 'top-start',
      boundary: transcriptWrap,
      minWidth: 300,
      className: 'mode-menu',
      footer: '<kbd>⇧</kbd><kbd>Tab</kbd><span>cycles every mode except Bypass</span>',
    });
  };

  /** Runs a choice of a menu, then the window follows. False when it failed, which is said at the menu's button. */
  async function choose(btn: HTMLElement, failed: string, change: () => Promise<void>): Promise<boolean> {
    try {
      await change();
      setConfig(await api.getConfig());
    } catch (err) {
      showError(btn, `${failed}: ${cleanError(err)}`);
      return false;
    }
    applyConfigToUi();
    return true;
  }

  async function chooseModel(failed: string, change: () => Promise<void>): Promise<void> {
    if (!(await choose(modelBtn, failed, change))) return;
    focusComposer();
    void refreshContext();
  }

  /** The session on screen has another model from its next message on; other sessions keep theirs. */
  const setModel = (provider: string, model: string) => chooseModel(`Couldn't choose ${model || provider}`, () => rpc('sessions.setModel', sessionId(), provider, model));

  /** "/model <name>": the session gets the model of that name. Why it does not, when it does not. */
  async function setModelNamed(word: string): Promise<string | void> {
    const own = sessionProvider(config());
    const asked = async (p: ProviderView) => ({
      name: p.name,
      label: p.label,
      names: p.modelNames,
      models: [...new Set([p.model, ...p.models, ...(await (p.type === 'ollama' ? api.listOllamaModels() : rpc('providers.models', p.name)).catch(() => []))])].filter(Boolean),
    });
    const mine = await asked(own);
    const found = modelNamed(word, [mine]) ?? modelNamed(word, await Promise.all(allProviders(config()).filter((p) => p.name !== own.name && !p.error).map(asked)));
    if (!found) return `No model ${word}. /model alone shows what there is.`;
    if (found.several) return `More than one has that name: ${found.several.slice(0, 4).join(', ')}${found.several.length > 4 ? ' …' : ''}.`;
    await setModel(found.provider, found.model);
  }

  /** The session's choice differs from what new sessions start with: the menu offers to make it theirs too. */
  function onItsOwn(): boolean {
    const own = sessionProvider(config());
    const apps = activeProvider(config());
    return own.name !== apps.name || own.model !== apps.model || own.effort?.chosen !== apps.effort?.chosen;
  }

  modelBtn.onclick = async () => {
    if (menuAnchoredTo(modelBtn)) return closeMenu();
    const settingsItem: MenuItem = { label: 'Settings…', icon: 'settings', hint: '⌘,', onSelect: () => openSettings('provider') };
    const addItem: MenuItem = { label: 'Add a provider…', icon: 'plug', onSelect: () => openSettings('provider-add') };
    const opts = { anchor: modelBtn, placement: 'top-start' as const, boundary: transcriptWrap, minWidth: 260 };
    const active = sessionProvider(config());
    const current = active.model;
    // The other providers that could be used as they are
    // … and those set up that an organisation does not allow, grey, with the reason
    const noProvider = (p: ProviderView) => p.refused ?? p.refusedModels?.[p.model];
    const others = allProviders(config()).filter((p) => p.name !== active.name && (!p.error || (noProvider(p) && p.model && p.key !== 'missing')));
    // Models of its list an organisation does not allow stay in it, grey, with the reason
    let refused = active.refusedModels ?? {};
    const switchSection = (): MenuSection[] => (others.length ? [{ label: 'Provider', items: others.map((p) => ({ label: p.label, hint: p.modelNames?.[p.model] ?? p.model, disabled: !!noProvider(p), description: noProvider(p), onSelect: () => void setModel(p.name, p.model) })) }] : []);
    const section = (models: string[], note?: string): MenuSection => ({
      label: active.label,
      items: models.map((m) => ({ label: active.modelNames?.[m] ?? m, checked: m === current, disabled: !!refused[m], description: refused[m], onSelect: () => void (m === current ? focusComposer() : setModel(active.name, m)) })),
      note,
    });
    const forNew: MenuItem[] = current && !active.error && onItsOwn() ? [{ label: 'Use for new sessions', icon: 'plus', onSelect: () => void chooseModel("Couldn't use it for new sessions", () => rpc('sessions.useForNew', sessionId())) }] : [];
    const plan: MenuItem[] = active.type === 'chatgpt' ? [{ label: 'Using ChatGPT plan', icon: 'external-link', hint: 'Manage usage', onSelect: openChatGptUsage }] : [];
    const sections = (models: string[], note?: string) => [section(models, note), ...switchSection(), { items: [...forNew, ...plan, ...(others.length ? [] : [addItem]), settingsItem] }];
    const own = [...new Set([...(current ? [current] : []), ...active.models])];
    const menu = openMenu(sections(own, active.type === 'ollama' ? 'Loading models…' : active.models.length ? undefined : 'Loading models…'), opts);
    try {
      const models = active.type === 'ollama' ? await api.listOllamaModels() : await rpc('providers.models', active.name);
      if (!menuAnchoredTo(modelBtn)) return;
      if (config().managed) refused = (await rpc('providers.catalog', active.name)).refused ?? refused;
      if (!menuAnchoredTo(modelBtn)) return;
      const list = [...new Set([...(current ? [current] : []), ...models])];
      const none = active.type === 'ollama' ? 'No local models. Try: ollama pull qwen3:8b' : 'The service listed no models.';
      menu.update(sections(list, models.length ? undefined : none));
    } catch {
      if (!menuAnchoredTo(modelBtn)) return;
      const note = active.type === 'ollama' ? 'Could not reach Ollama. Start it with: ollama serve' : active.error ?? (own.length ? undefined : 'This service lists no models. Set one in Settings.');
      menu.update(sections(own, note));
    }
  };

  // ---------- The window follows the config() ----------

  let lastToolActivity: boolean | undefined;

  function applyConfigToUi(): void {
    const active = sessionProvider(config());
    const model = active.model;
    // Under the chat bar: the model in the text colour, then a muted word when there is one worth saying
    const sub = active.name === 'ollama' && config().ollama.think === 'on' ? 'Thinking' : '';
    modelBtn.innerHTML = `<span class="foot-label">${escapeHtml(active.modelNames?.[model] ?? (model || 'Choose a model'))}</span>${sub ? `<span class="foot-sub">${sub}</span>` : ''}`;
    modelBtn.dataset.tip = active.type === 'chatgpt' ? `Using ChatGPT plan · ${model}` : `${active.label} · ${active.baseURL}`;
    modelBtn.dataset.provider = active.name;
    const mode = currentMode();
    const info = MODES[mode];
    modeBtn.innerHTML = `<span class="foot-label">${escapeHtml(info.label)}</span>`;
    modeBtn.dataset.tip = `${info.label}: ${info.desc}`;
    modeBtn.dataset.mode = mode;
    modeBtn.setAttribute('aria-label', `Permission mode: ${info.label}`);
    for (const c of MODE_CHIP_CLASSES) modeBtn.classList.toggle(c, c === info.chipClass);
    // A git worktree shows as its project and the worktree's name, not as the long folder in between
    const worktree = worktreeOf(config().workingDirectory);
    cwdLabel.textContent = shortPath(worktree?.project ?? config().workingDirectory);
    const more = config().folders ?? [];
    cwdMore.hidden = !more.length;
    cwdMore.textContent = more.length === 1 ? `+ ${basename(more[0])}` : `+ ${more.length} folders`;
    cwdBtn.dataset.tip = more.length ? `Works in ${[config().workingDirectory, ...more].map(tilde).join(', ')}` : config().workingDirectory;
    worktreeLabel.hidden = !worktree;
    worktreeLabel.querySelector('.worktree-name')!.textContent = worktree?.name ?? '';
    worktreeLabel.dataset.tip = worktree ? 'Works in a git worktree, on a branch of its own' : '';
    setToolCwd(config().workingDirectory);
    setDiffBaseDir(config().workingDirectory);
    renderRecent();
    document.documentElement.dataset.theme = config().theme === 'system' ? '' : config().theme;
    // Tool activity: Summary or Every call; the conversation on screen folds again when it changes
    if (lastToolActivity !== undefined && lastToolActivity !== summaryMode()) refoldAll();
    lastToolActivity = summaryMode();
    // A provider change asks Ollama again; the strip and the banner follow the config() either way
    connectionChanged();
    void refreshVisionNote();
    bus.emit('config', config());
  }

  /**
   * The main process changed the config() (another feature, a folder that followed a session, an approval that switched
   * the mode): the window follows the way a Settings save does.
   */
  onPush('config:changed', (next) => {
    if (!next || typeof next !== 'object') return;
    const prev = config();
    setConfig(next);
    applyConfigToUi();
    if (prev && (prev.workingDirectory !== next.workingDirectory || String(prev.folders ?? '') !== String(next.folders ?? ''))) void refreshChanges();
    void refreshContext();
  });

  /** What the session on screen works with, in the words of the chips */
  function choice(): { model: string; provider: string; effort?: string; mode: string } {
    const p = sessionProvider(config());
    return { model: p.modelNames?.[p.model] ?? p.model, provider: p.label, effort: p.effort?.chosen ?? undefined, mode: MODES[currentMode()].label };
  }

  return { currentMode, announceMode, setMode, toggleMode, setModelNamed, choice, applyConfigToUi };
}
