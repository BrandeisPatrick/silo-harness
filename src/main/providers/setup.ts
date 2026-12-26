// Feature: providers. What the window asks about providers beyond the config itself (which already carries them
// resolved, see windowConfig in providers.ts): the models one offers, whether Ollama is installed, choosing a model for one session
// (session-model.ts) or for new ones, with the permission mode chosen beside it, a quick test; and the
// command-line tool's row in Settings → Developer → This Mac, which links the bundled `silo` into ~/.local/bin.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SettingOwner } from '../../shared/settings-info';
import type { CliStatus } from '../../shared/providers';
import type { App, Disposer } from '../app';
import type { EffortLevel } from '../../shared/types';
import { mustAllow } from './allowed';
import { isEffortLevel } from './effort';
import { activeModel, effortOf, listModels, providerCatalog, providerNames, providerView, resolveProvider, testProvider, withModel } from './providers';
import { ollamaProgram } from './ollama';
import { modelProblems } from './purpose';
import { modelOf } from './session-model';
import { dropSecret, envVar, keepSecret, keyChanged, keychainName, loginPath, primeKeychain, readJson } from '../platform';
import type { AddProviderInput, AddProviderResult, ProviderPresetInfo } from '../../shared/providers';
import type { AppConfig, NamedProviderConfig, ProviderType } from '../../shared/types';
import { cleanKey, configWith, editUserSettings, getIn, keyPlace, setIn, TYPED_KEYS, type KeySpot } from './provider-keys';
import { PRESETS, PROVIDER_TYPES, providerNameProblem, validateProviderEntry } from '../config';
import { settingsLayer } from '../config';
import { reloadSettingsNow } from '../config/setup';
import { isRecord } from '../platform';
import { bundledProviders } from '../config';
import { projectSays, whose } from '../parts';
import { costNote } from './cost';
import { listChatGptModels } from './responses';
import { CHATGPT_API, chatGptAccounts, chatGptProblem, signInWithChatGpt, signOutOfChatGpt, takeChatGptWelcome, useChatGptAccount } from './chatgpt';

/** The command's name (it was open-harness before the rename) */
export const CLI_NAME = 'silo';

export interface ProvidersServiceOptions {
  /** The folder the link goes in (default: SILO_HARNESS_CLI_LINK_DIR, else OPEN_HARNESS_CLI_LINK_DIR, else ~/.local/bin) */
  linkDir?: string;
  /** The command the link points at (default: the app's bin/silo) */
  command?: string;
  /** The PATH of a login shell (default: platform's loginPath) */
  pathOf?: () => Promise<string>;
  /** Opens a page in the user's own browser (the ChatGPT sign-in) */
  openExternal?: (url: string) => Promise<unknown>;
}

/** The bundled command: Contents/Resources/bin/silo in the app, bin/silo in a checkout. */
export function cliCommandPath(appRoot: string): string {
  const res = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const packaged = res ? path.join(res, 'bin', CLI_NAME) : '';
  if (packaged && fs.existsSync(packaged)) return packaged;
  return path.join(appRoot, 'bin', CLI_NAME);
}

/**
 * The link the app made under the command's old name (open-harness, pointing at an app's bin/open-harness): taken
 * away once the new one is in, since it stops working when the old app is deleted. Anything else there is left alone.
 */
export function removeOldLink(dir: string): void {
  const old = path.join(dir, 'open-harness');
  try {
    if (fs.lstatSync(old).isSymbolicLink() && fs.readlinkSync(old).endsWith(path.join('bin', 'open-harness'))) fs.unlinkSync(old);
  } catch {
    /* nothing there */
  }
}

/** How the window names each level */
const EFFORT_WORDS: Record<EffortLevel, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };

export function setupProviders(app: App, opts: ProvidersServiceOptions = {}): () => void {
  const linkDir = () => opts.linkDir ?? (envVar('CLI_LINK_DIR') || path.join(os.homedir(), '.local', 'bin'));
  const command = () => opts.command ?? cliCommandPath(app.appRoot);
  const pathOf = opts.pathOf ?? loginPath;

  async function status(): Promise<CliStatus> {
    const cmd = command();
    const link = path.join(linkDir(), CLI_NAME);
    let installed = false;
    let conflict: string | undefined;
    try {
      const st = fs.lstatSync(link);
      if (st.isSymbolicLink()) {
        const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
        if (target === path.resolve(cmd)) installed = true;
        else conflict = `${link} already links to ${target}`;
      } else conflict = `${link} already exists and is not a link`;
    } catch {
      /* nothing there */
    }
    let onPath = false;
    try {
      const dirs = (await pathOf()).split(':').map((d) => path.resolve(d.replace(/^~(?=\/|$)/, os.homedir())));
      onPath = dirs.includes(path.resolve(linkDir()));
    } catch {
      onPath = false;
    }
    return { command: cmd, available: fs.existsSync(cmd), link, installed, ...(conflict ? { conflict } : {}), onPath };
  }

  const disposers = [
    settingsLayer.addCheck(modelProblems),
    app.rpc.handle('providers.models', async (name) => listModels(resolveProvider(app.config(), String(name || app.config().provider)))),
    app.rpc.handle('providers.setModel', (name, model) => setDefaultModel(String(name || app.config().provider), String(model ?? '').trim())),
    app.rpc.handle('providers.use', async (name) => {
      const n = String(name ?? '');
      if (!providerNames(app.config()).includes(n)) throw new Error(`There is no provider named "${n}".`);
      mustAllow(resolveProvider(app.config(), n).baseURL);
      if (app.config().provider !== n) await writeField(['provider'], n);
    }),
    app.rpc.handle('sessions.setModel', async (id, provider, model) => {
      const cfg = app.config();
      const n = String(provider ?? '');
      if (!providerNames(cfg).includes(n)) throw new Error(`There is no provider named "${n}".`);
      mustAllow(resolveProvider(cfg, n).baseURL, String(model ?? '').trim());
      const now = modelOf(app.configFor(String(id)));
      // Another provider starts on its own effort and, with no model named, on its own model
      const effort = now.provider === n ? now.effort : effortOf(cfg, n);
      app.runtime.setModel(String(id), { provider: n, model: String(model ?? '').trim() || resolveProvider(cfg, n).model, ...(effort ? { effort } : {}) });
      // The first model ever chosen: without one of the app's, every new session would ask for it again
      if (!activeModel(cfg)) await useForNew(String(id)).catch((err: Error) => console.warn('[providers] not the model of new sessions:', err.message));
    }),
    app.rpc.handle('sessions.setEffort', (id, level) => setSessionEffort(String(id), level)),
    app.rpc.handle('sessions.useForNew', (id) => useForNew(String(id))),
    app.rpc.handle('sessions.setMode', (id, mode) => app.runtime.setMode(String(id), mode)),
    app.rpc.handle('sessions.useModeForNew', async (id) => {
      const mode = app.configFor(String(id)).permissionMode;
      app.runtime.keepModes();
      await writeField(['permissionMode'], mode);
    }),
    app.rpc.handle('providers.setKey', async (name, key) => {
      const n = String(name ?? '');
      const k = cleanKey(key);
      const place = placeOf(n);
      if (!place.save) throw new Error(lockedKeyWords(n, place.from));
      await writeKey(place.save, k);
    }),
    app.rpc.handle('providers.removeKey', async (name) => {
      const n = String(name ?? '');
      const place = placeOf(n);
      if (!place.remove) throw new Error(place.from ? lockedKeyWords(n, place.from) : 'There is no key to remove.');
      const held = fieldAt(place.remove);
      await writeSpot(place.remove, undefined);
      dropSecret(held);
    }),
    app.rpc.handle('providers.moveKeys', () => moveKeys()),
    app.rpc.handle('providers.presets', () => presets()),
    app.rpc.handle('chatgpt.signIn', (another) => signInChatGpt(another === true)),
    app.rpc.handle('chatgpt.cancel', () => signingIn?.abort()),
    app.rpc.handle('chatgpt.signOut', async () => {
      const told = await signOutOfChatGpt();
      keyChanged('ChatGPT sign-in', 'removed');
      accountsChanged();
      return { told };
    }),
    app.rpc.handle('chatgpt.use', async (id) => {
      useChatGptAccount(String(id ?? ''));
      accountsChanged();
      const name = planEntry();
      if (name) await fitModel(name);
    }),
    app.rpc.handle('providers.add', (input) => addProvider(input)),
    app.rpc.handle('providers.remove', (name) => removeProvider(String(name ?? ''))),
    app.rpc.handle('providers.setEffort', (name, level) => setEffort(String(name || app.config().provider), level)),
    app.commands.register({
      name: 'effort',
      description: 'Reasoning effort for this session',
      argsHint: '<low|medium|high|xhigh|max|default>',
      source: 'app',
      run: (args, { sessionId }) => effortCommand(args, sessionId ?? app.runtime.foregroundId()),
    }),
    app.rpc.handle('providers.catalog', async (name) => providerCatalog(resolveProvider(app.config(), String(name || app.config().provider || 'ollama')))),
    // With a model, that model of that provider (Settings → Models tests each row): only ever on a click, never on its own
    app.rpc.handle('providers.test', async (name, model) => {
      const cfg = app.config();
      const n = name ? String(name) : cfg.provider || 'ollama';
      const m = typeof model === 'string' ? model.trim() : '';
      return testProvider(resolveProvider(m ? withModel(cfg, n, m) : cfg, n));
    }),
    app.rpc.handle('ollama.program', () => ollamaProgram(pathOf)),
    app.rpc.handle('cli.status', () => status()),
    app.rpc.handle('cli.install', async () => {
      const s = await status();
      if (!s.available) throw new Error(`The command is not in this copy of the app (${s.command}).`);
      if (s.installed) return s;
      if (s.conflict) throw new Error(`${s.conflict}. Remove it first, then try again.`);
      fs.mkdirSync(path.dirname(s.link), { recursive: true });
      fs.symlinkSync(s.command, s.link);
      removeOldLink(path.dirname(s.link));
      return status();
    }),
    app.rpc.handle('cli.uninstall', async () => {
      const s = await status();
      // Only our own link is removed, never a file or a link someone else put there.
      if (s.installed) fs.unlinkSync(s.link);
      return status();
    }),
  ];
  const cfg0 = app.config();
  primeKeychain([cfg0.portkey?.apiKey, cfg0.portkey?.providerApiKey, cfg0.webSearch?.apiKey, ...Object.values(cfg0.providers ?? {}).map((e) => e?.apiKey)]);

  // ---------- Writing where a setting lives ----------

  const userFile = () => settingsLayer.userFile();
  const owned = () => settingsLayer.info().owned;
  /** The file that sets `keys` (or a field above it), if one does */
  const ownerOf = (keys: string[]): SettingOwner | undefined => {
    const o = owned();
    for (let i = keys.length; i > 0; i--) {
      const hit = o[keys.slice(0, i).join('.')];
      if (hit) return hit;
    }
    return undefined;
  };

  /** Reads the settings files again (config/setup.ts), so a change to your settings.json applies at once. */
  async function reloadSettings(): Promise<void> {
    // Without the settings feature (a headless suite): recompute the layer here
    if (!reloadSettingsNow()) app.updateConfig((c) => settingsLayer.recompute(c));
  }

  async function writeSpot(spot: KeySpot, value: string | undefined): Promise<void> {
    if (spot.file === 'settings') {
      editUserSettings(userFile(), (d) => setIn(d, spot.path, value));
      await reloadSettings();
    } else app.updateConfig((c) => configWith(c, spot.path, value));
  }

  /** What a spot holds: a key, or "keychain:<name>" */
  const fieldAt = (spot: KeySpot): unknown => getIn(spot.file === 'settings' ? readJson(userFile()) : app.config(), spot.path);

  /** Saves a key: in the Keychain, under the name of its field, with the field pointing there; else in the field itself. */
  async function writeKey(spot: KeySpot, key: string): Promise<void> {
    await writeSpot(spot, app.config().keychain === false ? key : keepSecret(spot.path.join('.'), key));
  }

  /** Moves every key your own files hold to the Keychain, and says how many went. A field that names a variable stays. */
  async function moveKeys(): Promise<{ moved: number }> {
    const spots = providerNames(app.config()).map((n) => placeOf(n)).flatMap((p) => (p.remove && p.from !== 'keychain' ? [p.remove] : []));
    for (const path of TYPED_KEYS) if (ownerOf(path) !== 'project' && ownerOf(path) !== 'managed') spots.push({ file: ownerOf(path) === 'user' ? 'settings' : 'config', path });
    let moved = 0;
    for (const spot of spots) {
      const key = fieldAt(spot);
      if (typeof key !== 'string' || !key || key.includes('${') || keychainName(key)) continue;
      const ref = keepSecret(spot.path.join('.'), key);
      if (ref === key) throw new Error('macOS did not take the key. It stays where it is.');
      await writeSpot(spot, ref);
      moved++;
    }
    return { moved };
  }

  /**
   * Sets one field where it lives: in your settings.json when that file sets it (or a field above it), refused when a
   * project's settings.json does, else in the app's settings (config.json).
   */
  async function writeField(keys: string[], value: string): Promise<void> {
    const owner = ownerOf(keys);
    if (owner === 'project') throw new Error("This project's settings.json sets this. Change it there.");
    if (owner === 'managed') throw new Error('Your organisation sets this.');
    if (owner === 'user') await writeSpot({ file: 'settings', path: keys }, value);
    else await writeSpot({ file: 'config', path: keys }, value);
  }

  const placeOf = (n: string) => {
    if (!providerNames(app.config()).includes(n)) throw new Error(`There is no provider named "${n}".`);
    return keyPlace(app.config(), n, owned(), settingsLayer.envOwners());
  };

  /** Why a key cannot be saved or removed here, in plain words */
  function lockedKeyWords(n: string, from: string | null): string {
    const r = resolveProvider(app.config(), n);
    if (from === 'shell') return `This key comes from your shell (${r.keySource}). Change it there.`;
    if (from === 'project') return `This key comes from this project's settings.json (${r.keySource}). Change it there.`;
    if (from === 'command') return `This key comes from a command (keyCommand in your settings.json). Change it there.`;
    if (from === 'managed') return 'Your organisation sets this key.';
    return `${r.label} takes no key.`;
  }

  // ---------- A ChatGPT plan ----------

  let signingIn: AbortController | null = null;
  /** The window and the sessions read the accounts again (they are not part of the config) */
  const accountsChanged = () => app.updateConfig((c) => ({ ...c }));

  const planEntry = () => Object.entries(app.config().providers ?? {}).find(([, e]) => e?.type === 'chatgpt')?.[0];

  /** The account's plan may not have the model chosen for the last one: then the first model OpenAI lists for it. */
  async function fitModel(name: string): Promise<void> {
    const models = await listChatGptModels(AbortSignal.timeout(8000)).catch(() => []);
    if (models.length && !models.some((m) => m.id === resolveProvider(app.config(), name).model)) await setDefaultModel(name, models[0].id);
    // (the models' names and windows came with the list)
    else if (models.length) accountsChanged();
  }

  /** Every account's tokens go with the provider that used them. */
  async function signOutEverywhere(): Promise<void> {
    for (const a of chatGptAccounts().accounts.filter((x) => x.signedIn)) {
      useChatGptAccount(a.id);
      await signOutOfChatGpt();
    }
  }

  /** Signs in, adds the plan as a provider when there is none yet (on the first model OpenAI lists) and puts it in use. */
  async function signInChatGpt(another: boolean): Promise<{ welcome: boolean }> {
    if (!opts.openExternal) throw new Error('Sign in from the app.');
    mustAllow(CHATGPT_API);
    signingIn?.abort();
    const mine = (signingIn = new AbortController());
    try {
      await signInWithChatGpt({ open: opts.openExternal, another, signal: mine.signal });
      keyChanged('ChatGPT sign-in', 'saved');
    } finally {
      if (signingIn === mine) signingIn = null;
      accountsChanged();
    }
    let name = planEntry();
    if (!name) {
      const entries = app.config().providers ?? {};
      name = ['chatgpt', 'chatgpt-plan', 'chatgpt-plan-2'].find((n) => entries[n] === undefined)!;
      const added = name;
      app.updateConfig((c) => ({ ...c, providers: { ...c.providers, [added]: { type: 'chatgpt' } } }));
    }
    await fitModel(name);
    await select(name);
    return { welcome: !chatGptProblem() && takeChatGptWelcome() };
  }

  // ---------- Adding and removing providers ----------

  function presets(): ProviderPresetInfo[] {
    return PROVIDER_TYPES.map((type) => {
      const p = PRESETS[type];
      return { type, label: p.label, keyRequired: p.keyRequired, ...(p.keyEnv ? { keyEnv: p.keyEnv } : {}), keyInEnv: Boolean(p.keyEnv && process.env[p.keyEnv]), baseURL: p.baseURL };
    });
  }

  /** Puts `n` in use when the provider is not chosen by a project's file; says why not otherwise. */
  async function select(n: string): Promise<AddProviderResult> {
    if (ownerOf(['provider']) === 'project') return { name: n, selected: false, note: "This project's settings.json chooses the provider." };
    if (ownerOf(['provider']) === 'managed') return { name: n, selected: false, note: 'Your organisation chooses the provider.' };
    if (app.config().provider !== n) await writeField(['provider'], n);
    return { name: n, selected: true };
  }

  async function addProvider(input: AddProviderInput): Promise<AddProviderResult> {
    const type = String(input?.type ?? '') as ProviderType;
    const preset = PRESETS[type];
    if (!preset) throw new Error('Choose a type.');
    const key = String(input?.apiKey ?? '').trim() ? cleanKey(input.apiKey) : '';
    if (type === 'chatgpt') throw new Error('Press Continue with ChatGPT.');
    // Ollama: the built-in one, nothing to add
    if (type === 'ollama') return select('ollama');
    // A gateway, while the built-in block has no key: the key goes in the block, which is put in use
    if (type === 'portkey') {
      const block = keyPlace(app.config(), 'portkey', owned(), settingsLayer.envOwners());
      if (!block.from && block.save) {
        if (!key) throw new Error('Paste the key.');
        await writeKey(block.save, key);
        return select('portkey');
      }
    }
    const name = String(input?.name ?? '').trim();
    if (!name) throw new Error('Name it.');
    const bad = providerNameProblem(name);
    if (bad) throw new Error(bad[0].toUpperCase() + bad.slice(1) + '.');
    if (app.config().providers?.[name] !== undefined) throw new Error(`There is already a provider named "${name}".`);
    const entry: Record<string, unknown> = { type };
    if (type === 'openai-compatible') {
      const url = String(input?.baseURL ?? '').trim();
      if (!url) throw new Error('Enter the base URL.');
      entry.baseURL = url;
    }
    mustAllow(String(entry.baseURL ?? preset.baseURL));
    if (key) entry.apiKey = key;
    else if (preset.keyRequired && !(preset.keyEnv && process.env[preset.keyEnv])) throw new Error('Paste the key.');
    const { entry: valid, problems } = validateProviderEntry(name, entry, { scope: 'user' });
    if (!valid || problems.length) throw new Error(`${(problems[0]?.message ?? 'That entry is not valid').replace(/^./, (c) => c.toUpperCase())}.`);
    if (key && app.config().keychain !== false) entry.apiKey = keepSecret(`providers.${name}.apiKey`, key);
    editUserSettings(userFile(), (d) => {
      if (!isRecord(d.providers)) d.providers = {};
      const providers = d.providers as Record<string, unknown>;
      if (providers[name] !== undefined) throw new Error(`There is already a provider named "${name}" in your settings.json.`);
      providers[name] = entry;
    });
    await reloadSettings();
    if (!app.config().providers?.[name]) throw new Error('Your settings.json was saved, but the provider did not load. Check the file under Developer.');
    return select(name);
  }

  async function removeProvider(n: string): Promise<void> {
    const cfg = app.config();
    if (n === 'ollama' || n === 'portkey') throw new Error('A built-in provider cannot be removed.');
    if (!cfg.providers?.[n]) throw new Error(`There is no provider named "${n}".`);
    const owner = owned()[`providers.${n}`];
    if (owner === 'project') throw new Error("This provider comes from this project's settings.json. Remove it there.");
    if (owner === 'managed') throw new Error('Your organisation provides this one, so it stays.');
    // It would come back at the next launch
    if (owner !== 'user' && n in bundledProviders()) throw new Error(`"${n}" comes with this copy of the app and cannot be removed.`);
    if (cfg.providers[n].type === 'chatgpt') await signOutEverywhere();
    // The one in use goes: the first other provider that is ready takes its place (else Ollama)
    if ((cfg.provider || 'ollama') === n) {
      const next = providerNames(cfg).find((x) => x !== n && !resolveProvider(cfg, x).error) ?? 'ollama';
      if (ownerOf(['provider']) !== 'project' && ownerOf(['provider']) !== 'managed') await writeField(['provider'], next);
    }
    if (owner === 'user') {
      editUserSettings(userFile(), (d) => {
        if (isRecord(d.providers)) delete (d.providers as Record<string, unknown>)[n];
      });
      await reloadSettings();
    } else
      app.updateConfig((c: AppConfig) => {
        const providers = { ...(c.providers ?? {}) } as Record<string, NamedProviderConfig>;
        delete providers[n];
        return { ...c, providers };
      });
    dropSecret(cfg.providers[n].apiKey);
  }

  /** Stores the model new sessions with provider `n` start on. */
  async function setDefaultModel(n: string, model: string): Promise<void> {
    if (!model) throw new Error('Choose a model.');
    mustAllow('', model);
    if (!providerNames(app.config()).includes(n)) throw new Error(`There is no provider named "${n}".`);
    await writeField(n === 'ollama' ? ['ollama', 'model'] : n === 'portkey' ? ['portkey', 'model'] : ['providers', n, 'model'], model);
  }

  /** New sessions start with what this one runs on. */
  async function useForNew(id: string): Promise<void> {
    const own = modelOf(app.configFor(id));
    const other = app.config().provider !== own.provider;
    // Asked first, so a project that fixes the provider does not leave half of the change behind
    if (other && ownerOf(['provider']) === 'project') throw new Error("This project's settings.json chooses the provider. Change it there.");
    if (other && ownerOf(['provider']) === 'managed') throw new Error('Your organisation chooses the provider.');
    await setDefaultModel(own.provider, own.model);
    if (app.config().providers?.[own.provider]) setEffort(own.provider, own.effort ?? null);
    if (other) await writeField(['provider'], own.provider);
  }

  /** Sets the effort of one session, which from then on has its own model. */
  function setSessionEffort(id: string, level: EffortLevel | null): void {
    if (level !== null && !isEffortLevel(level)) throw new Error('Choose low, medium, high, xhigh or max.');
    const { effort: _old, ...own } = modelOf(app.configFor(id));
    if (!app.config().providers?.[own.provider]) throw new Error(`Effort is set per provider entry; "${own.provider}" has none.`);
    app.runtime.setModel(id, level ? { ...own, effort: level } : own);
  }

  /** Stores the effort of a provider entry (null: none, the model's default). */
  function setEffort(n: string, level: EffortLevel | null): void {
    if (level !== null && !isEffortLevel(level)) throw new Error('Choose low, medium, high, xhigh or max.');
    app.updateConfig((c) => {
      const entry = c.providers?.[n];
      if (!entry) throw new Error(`Effort is set per provider entry; "${n}" has none.`);
      const { effort: _old, ...rest } = entry;
      return { ...c, providers: { ...c.providers, [n]: level ? { ...rest, effort: level } : rest } };
    });
  }

  /** /effort [level]: shows or sets the effort of the session on screen. */
  function effortCommand(args: string, id: string): { notice?: string; error?: string } {
    const view = providerView(resolveProvider(app.configFor(id)));
    const info = view.effort;
    if (!info) return { error: `${view.model || view.label} takes no effort setting.` };
    const word = args.trim().toLowerCase().replace(/[\s_-]+/g, '');
    const label = (l: EffortLevel | null) => (l ? EFFORT_WORDS[l] : 'Default');
    if (!word) return { notice: `Effort: ${label(info.chosen ?? info.default)}. Levels: ${info.levels.join(', ')}, default.` };
    const level = word === 'default' || word === 'auto' ? null : word === 'extrahigh' ? 'xhigh' : word;
    if (level !== null && !isEffortLevel(level)) return { error: `Unknown level "${args.trim()}". Use ${info.levels.join(', ')} or default.` };
    try {
      setSessionEffort(id, level);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
    const now = providerView(resolveProvider(app.configFor(id))).effort;
    return { notice: `Effort: ${label(now?.chosen ?? now?.default ?? null)}.` };
  }

  disposers.push(modelPart(app));
  const dispose = () => {
    for (const d of disposers) d();
  };
  app.onQuit(dispose);
  return dispose;
}

/** The model new sessions start with, for the Customize page */
function modelPart(app: App): Disposer {
  return app.parts.register({
    id: 'model',
    name: 'Model',
    what: 'What does the work, and the service it runs on.',
    group: 'The agent',
    order: 1,
    opens: { settings: 'model' },
    held: { keys: ['policy.use.provider', 'policy.use.model', 'policy.features.keyCommand'] },
    now(cwd) {
      const r = resolveProvider(app.configIn(cwd));
      const field = r.name === 'ollama' || r.name === 'portkey' ? `${r.name}.model` : `providers.${r.name}`;
      const service = r.type === 'openai-compatible' ? r.name : r.label;
      return { text: r.model ? `${r.model} on ${service}` : `None chosen yet on ${service}`, from: whose(app, cwd, 'provider', field) };
    },
    project: () => ({ text: projectSays('Sets the model or its service', 'provider', 'providers', 'ollama', 'portkey'), opens: { form: 'model' } }),
  });
}

// /cost: what the session on screen has cost so far (cost.ts), as a note in the window. It answers locally and is
// never sent to the model.
export function setupCost(app: App): void {
  app.commands.register({
    name: 'cost',
    description: "The session's tokens and estimated cost",
    source: 'app',
    run: (_args, { sessionId }) => {
      const s = sessionId ? app.runtime.get(sessionId) : undefined;
      return { notice: costNote(s?.cost, app.config().prices) };
    },
  });
}
