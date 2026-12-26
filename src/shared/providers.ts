// The providers feature's contract with the window (src/main/providers/setup.ts): the models a provider offers,
// choosing one, its effort, a quick test, and the command-line tool's row in Settings → General. Types only.

import type { SettingOwner } from './settings-info';

export interface ProviderTestInfo {
  ok: boolean;
  name: string;
  label: string;
  model: string;
  /** How long the answer took */
  ms: number;
  /** ok: the first words of the reply */
  reply?: string;
  /** In plain words, never with the key */
  error?: string;
}

/** What a provider offers (Settings → Models): its own models and what its service lists, or why it could not list. */
export interface ProviderCatalog {
  name: string;
  /** Its own models first (the one set, then the entry's list), then what the service listed; its own alone when it could not list */
  models: string[];
  /** The provider's own models (the one set, then the entry's list) */
  own: string[];
  /** The service answered with its list */
  listed: boolean;
  /** The provider needs a key and has none (it was not asked) */
  noKey?: boolean;
  /** The service could not be reached, or did not answer in time */
  unreachable?: boolean;
  /** Why it could not list, in plain words, never with the key */
  error?: string;
  /** Models of the list the organisation that manages this copy does not allow, each with the sentence that says so */
  refused?: Record<string, string>;
}

/** The `silo` command and its link on the PATH. */
export interface CliStatus {
  /** The command inside the app (Contents/Resources/bin/silo), or the checkout's bin/silo */
  command: string;
  /** The command exists at that path */
  available: boolean;
  /** Where the link goes: ~/.local/bin/silo */
  link: string;
  /** The link exists and points at `command` */
  installed: boolean;
  /** Something else is at the link's path (another file, or a link elsewhere) */
  conflict?: string;
  /** ~/.local/bin is on the PATH of a login shell */
  onPath: boolean;
}

/** A type of provider the Add provider form offers (src/main/config/provider-presets.ts) */
export interface ProviderPresetInfo {
  type: string;
  label: string;
  /** The service refuses every request without a key */
  keyRequired: boolean;
  /** The variable its key is read from when the entry names none */
  keyEnv?: string;
  /** That variable is set already (in your shell or your settings.json), so the form may leave the key empty */
  keyInEnv: boolean;
  /** '' for OpenAI-compatible, which needs one */
  baseURL: string;
}

/** What Add provider sends */
export interface AddProviderInput {
  type: string;
  /** The entry's name (ignored for Ollama and for a gateway that fills the built-in block) */
  name?: string;
  apiKey?: string;
  /** OpenAI-compatible only */
  baseURL?: string;
}

export interface AddProviderResult {
  /** The provider added (or the built-in block it filled) */
  name: string;
  /** It is now the one in use */
  selected: boolean;
  /** Why it was not put in use, when it was not */
  note?: string;
}

/** The ChatGPT accounts whose plan can pay for model calls (src/main/providers/chatgpt.ts), without their tokens */
export interface ChatGptAccounts {
  /** `label`: the email, numbered when two accounts share one */
  accounts: { id: string; label: string; signedIn: boolean }[];
  active?: string;
  /** The active account: ready; signed in without allowing its plan; signed out; or its session ended by itself */
  state: 'ready' | 'not-allowed' | 'signed-out' | 'ended';
}

export interface ProvidersRpc {
  /**
   * "Continue with ChatGPT": signs in in the user's browser and puts the plan in use (`another`: with an account not
   * known here yet). `welcome`: the first time, when the window says that requests now use the plan
   */
  'chatgpt.signIn': (another?: boolean) => { welcome: boolean };
  /** Gives up the sign-in under way */
  'chatgpt.cancel': () => void;
  /** Signs the active account out; `told` is false when OpenAI could not be reached to end the session */
  'chatgpt.signOut': () => { told: boolean };
  /** Another signed-in account's plan pays from now on */
  'chatgpt.use': (id: string) => void;
  /** The models a provider offers (its own list, then what the service lists); rejects with a plain reason */
  'providers.models': (name: string) => string[];
  /** Sets the model of a provider (any of them) and returns nothing; the window follows config:changed */
  'providers.setModel': (name: string, model: string) => void;
  /** Puts a provider in use (in the file that chooses the provider: the app's settings, or your settings.json when it does) */
  'providers.use': (name: string) => void;
  /** Saves a key for a provider where it already resolves it from, in your own files only (provider-keys.ts) */
  'providers.setKey': (name: string, key: string) => void;
  /** Removes the key the app keeps for a provider (never one from your shell or a project) */
  'providers.removeKey': (name: string) => void;
  /** Moves every key your own files hold to the macOS Keychain (platform/keychain.ts) */
  'providers.moveKeys': () => { moved: number };
  /** The types Add provider offers */
  'providers.presets': () => ProviderPresetInfo[];
  /** Adds a provider to your settings.json (with its key) and puts it in use */
  'providers.add': (input: AddProviderInput) => AddProviderResult;
  /** Removes a provider you added (from your settings.json or the app's settings); a project's stay */
  'providers.remove': (name: string) => void;
  /** Sets the reasoning effort of a named provider (null: none, the model's default); the window follows config:changed */
  'providers.setEffort': (name: string, level: EffortLevel | null) => void;
  /** Gives a session its own model; it applies from the session's next message. The window follows config:changed */
  'sessions.setModel': (id: string, provider: string, model: string) => void;
  /** Sets a session's reasoning effort (null: the model's default), from its next model request on */
  'sessions.setEffort': (id: string, level: EffortLevel | null) => void;
  /** New sessions start with this session's provider, model and effort ("Use for new sessions") */
  'sessions.useForNew': (id: string) => void;
  /** What a provider offers, with why it could not list; never rejects */
  'providers.catalog': (name: string) => ProviderCatalog;
  /** One tiny chat completion through a provider (default: the one in use), to its model or to `model` */
  'providers.test': (name?: string, model?: string) => ProviderTestInfo;
  /** What starts Ollama on this computer: 'ollama' from the PATH, else the path of the one inside its app; null: not installed */
  'ollama.program': () => string | null;
  'cli.status': () => CliStatus;
  /** Links ~/.local/bin/silo to the command (no administrator password needed) */
  'cli.install': () => CliStatus;
  'cli.uninstall': () => CliStatus;
}

/**
 * The name of a provider: one of the two built-in ones ('ollama', 'portkey': the `ollama` and `portkey` blocks of the
 * config) or a key of AppConfig.providers.
 */
export type ProviderKind = string;

/** What kind of service a named provider is: each type is a preset with its base URL, key variable and headers. */
export type ProviderType = 'openrouter' | 'portkey' | 'openai' | 'anthropic' | 'groq' | 'deepseek' | 'together' | 'ollama' | 'lmstudio' | 'chatgpt' | 'openai-compatible';

/**
 * A named provider (AppConfig.providers[name], or "providers" in settings.json). Only `type` is required; the rest
 * falls back to the type's preset. See docs/configure.md.
 */
export interface NamedProviderConfig {
  type: ProviderType;
  /** How the window names it (default: the type's name) */
  label?: string;
  /** Overrides the preset's base URL; required for openai-compatible */
  baseURL?: string;
  /** The key itself (allowed in the user's own files only) */
  apiKey?: string;
  /** The environment variable that holds the key (default: the preset's, e.g. OPENROUTER_API_KEY) */
  apiKeyEnv?: string;
  /** A shell command that prints the key, or JSON with the key and when it ends (the user's own files only) */
  keyCommand?: string;
  /** The model to run */
  model?: string;
  /** Models to offer in the picker */
  models?: string[];
  /** Extra request headers (`${VAR}` expanded) */
  headers?: Record<string, string>;
  /** The model's context window in tokens (default 128000; Ollama: numCtx) */
  contextWindow?: number;
  /** Most tokens one reply may have (sent as max_tokens); unset: the service's default */
  maxOutput?: number;
  /** portkey: x-portkey-virtual-key */
  virtualKey?: string;
  /** portkey: x-portkey-config */
  config?: string;
  /** portkey: x-portkey-provider */
  provider?: string;
  /** ollama: num_ctx */
  numCtx?: number;
  /** ollama: thinking mode */
  think?: 'auto' | 'on' | 'off';
  /** Reasoning effort for the session's model calls; unset: the model's default (providers/effort.ts) */
  effort?: EffortLevel;
}

/** A reasoning-effort level, as the Messages API names them (providers/effort.ts) */
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** The effort pill of a provider: the levels the model takes, the one chosen (clamped to them) and the model's default. */
export interface EffortInfo {
  levels: EffortLevel[];
  /** null: none chosen, nothing is sent */
  chosen: EffortLevel | null;
  /** The model's documented default; null where it is not known (OpenAI-compatible services) */
  default: EffortLevel | null;
}

/**
 * A provider as the window sees it: resolved over its preset, with the key reduced to whether it is set. Computed by
 * the main process (providers.ts) and sent with the window's copy of the config (AppConfig.providerView).
 */
export interface ProviderView {
  name: string;
  type: ProviderType;
  label: string;
  /** 'ollama' or 'portkey', the two blocks of config.json */
  builtIn: boolean;
  baseURL: string;
  model: string;
  /** The entry's list of models, for the picker (empty when it has none) */
  models: string[];
  contextWindow: number;
  maxOutput?: number;
  /** none: the service needs no key; set; missing */
  key: 'none' | 'set' | 'missing';
  /** Where the key comes from, for showing: a variable name ("OPENROUTER_API_KEY") or a field ("apiKey") */
  keySource: string;
  /** Names of the extra headers (never their values) */
  headers: string[];
  /** The settings file that defines it, when one does (its fields are read-only in Settings) */
  owner?: SettingOwner;
  /** The last four characters of a key that is set and long enough to keep them hidden (12 or more); never more */
  keyTail?: string;
  /** Where the key in effect comes from: the app's settings (config.json), your settings.json, the macOS Keychain, your shell, a project's settings.json, a command (keyCommand), an organisation's settings */
  keyFrom?: 'app' | 'settings' | 'keychain' | 'shell' | 'project' | 'command' | 'managed';
  /** A key typed in Settings → Models can be saved for it (in your own files) */
  keyEditable?: boolean;
  /** The key in effect is kept in your own files, so Settings → Models can remove it */
  keyRemovable?: boolean;
  /** Added by you (an entry of config.json or your settings.json), so Settings → Models can remove it */
  removable?: boolean;
  /** Why it cannot be used as it is (no key, no model, no base URL), in plain words */
  error?: string;
  /** Why the organisation that manages this copy does not allow this service */
  refused?: string;
  /** … or some of its own models, by id */
  refusedModels?: Record<string, string>;
  /** The effort pill; absent where the model or the service takes no effort setting */
  effort?: EffortInfo;
  /** True when its requests go to Anthropic's own Messages API, where the thinking setting applies */
  native?: boolean;
  /** Type chatgpt: its accounts (no key: it signs in) */
  chatgpt?: ChatGptAccounts;
  /** What the service calls its models, by id, where that is not the id */
  modelNames?: Record<string, string>;
}

export interface ProvidersView {
  /** The app's provider (config.provider), resolved: what new sessions start with */
  active: ProviderView;
  /** The built-in ones first, then the named ones in file order */
  all: ProviderView[];
  /** The provider of the session on screen with the session's own model and effort; absent while it follows `active` */
  session?: ProviderView;
  /** Keys can be kept in the macOS Keychain, so one in a file can be moved there */
  keychain?: boolean;
  /** The organisation that manages this copy does not allow OpenAI's service for ChatGPT plans: it is not offered */
  noChatGpt?: boolean;
}

export interface OllamaConfig {
  /** OpenAI-compatible endpoint, e.g. http://localhost:11434/v1 */
  baseURL: string;
  /** Model tag, e.g. qwen3:8b, llama3.1:8b, devstral */
  model: string;
  /** Context window in tokens passed as num_ctx (Ollama's server default is only 4096) */
  numCtx: number;
  /** Thinking mode for models that support it (qwen3, deepseek-r1, gpt-oss) */
  think: 'auto' | 'on' | 'off';
}

export interface PortkeyConfig {
  /** Gateway endpoint, e.g. https://api.portkey.ai/v1 (or a self-hosted gateway) */
  baseURL: string;
  /** Portkey API key (x-portkey-api-key). Falls back to PORTKEY_API_KEY env var. */
  apiKey: string;
  /** Model id, e.g. @openai/gpt-4o-mini (model catalog) or gpt-4o-mini with a provider/virtual key */
  model: string;
  /** Optional: Portkey virtual key (x-portkey-virtual-key) */
  virtualKey: string;
  /** Optional: provider slug (x-portkey-provider), e.g. openai, anthropic, groq */
  provider: string;
  /** Optional: the upstream provider's own API key, sent as Authorization: Bearer when provider is set */
  providerApiKey: string;
  /** Optional: Portkey config id (x-portkey-config) for routing/fallbacks/caching */
  configId: string;
  /** The model's context window in tokens (the gateway does not report it); drives the context meter and auto-compaction */
  contextWindow: number;
}

/** AppConfig.prices: dollars per million tokens; cacheRead and cacheWrite default to the input price. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** A one-hour cache write (default: cacheWrite); of the table's prices, no settings file has it */
  cacheWrite1h?: number;
  /** The prices of a request whose prompt is over `over` tokens, for a model that costs more past a length */
  long?: { over: number; input: number; output: number; cacheRead?: number; cacheWrite?: number; cacheWrite1h?: number };
}

/** AppConfig.webSearch: the provider, its key (a secret, masked in the window) and SearXNG's address. */
export interface WebSearchConfig {
  provider?: 'duckduckgo' | 'brave' | 'tavily' | 'exa' | 'searxng';
  apiKey?: string;
  baseUrl?: string;
}

export interface ModelCapabilities {
  provider: ProviderKind;
  model: string;
  /** Whether the model accepts images; null when unknown (Portkey, or an Ollama too old to report capabilities) */
  vision: boolean | null;
  tools: boolean | null;
}
