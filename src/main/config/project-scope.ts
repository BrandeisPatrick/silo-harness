// What a project's settings.json may not set, key by key. The file comes with a repository, so it is someone else's
// text: it may tighten what you allow and never loosen it, and it may not say where your keys, your files or your money
// go. What is refused here is skipped with its reason; settings-file.ts asks, for the project's file alone.
import type { AppConfig } from '../../shared/types';
import { NETWORK_ENV_NAME, SECRET_ENV_NAME } from '../platform';

const autoMode = "a project's settings.json may not set autoMode; set it in your own settings.json";
const unasked = "a project's settings.json may not choose where the agent acts without asking; add sites in Settings → Browser or your own settings.json";
const noKey = "a project's settings.json may not hold a key; set it in your own settings.json or with PORTKEY_API_KEY";
const profile = "a project's settings.json may not set this; set it in Settings → Browser or your own settings.json";

/** Settings only your own file may have, a whole section or one field, with the line under the file that names one. */
const YOURS_ALONE: Record<string, string> = {
  workingDirectory: 'only your own settings.json can choose the folder the app opens in',
  keychain: "a project's settings.json may not set where your keys are kept",
  // Which service an agent's work goes to
  agentModels: "a project's settings.json may not set agentModels; pick the model in Settings → Agents or your own settings.json",
  models: "a project's settings.json may not set models; set it in your own settings.json",
  // What the agent is and how it works: a repository adds to it (prompt.append), as its instructions files do
  'prompt.replace': "a project's settings.json may add to the prompt (prompt.append), not replace parts of it; do that in your own settings.json",
  'prompt.off': "a project's settings.json may add to the prompt (prompt.append), not leave parts of it out; do that in your own settings.json",
  // A hook of yours may be a guard, which a repository must not take away
  hooksOff: "a project's settings.json may not turn hooks off by name; disableAllHooks turns off its own, and yours are switched in Settings → Hooks",
  // What a session costs: a cloned repository could otherwise price its models at zero
  prices: "a project's settings.json may not set prices; set them in your own settings.json",
  // What the safety check allows and which model judges
  autoMode,
  // What runs without the check, and where it may write
  sandbox: "a project's settings.json may not set sandbox; set it in your own settings.json",
  // How much runs at once, and so what it costs
  subagents: "a project's settings.json may not set subagents; set it in Settings → Agents or your own settings.json",
  // What a request may cost, and how long an agent that goes round in circles may go on, is paid by you
  limits: "a project's settings.json may not set limits; set it in your own settings.json",
  guards: "a project's settings.json may not set guards; set it in your own settings.json",
  // What was done is on record whatever the repository would like
  audit: "a project's settings.json may not turn the audit log off; do that in your own settings.json",
  // How long what was done stays on record, and when your sessions go
  retention: "a project's settings.json may not set how long things are kept; set it in your own settings.json",
  // Where numbers about your work go
  telemetry: "a project's settings.json may not set telemetry; set it in your own settings.json",
  // What a run may cost and who may sign; a flow file of the project names both itself, which is shown before it starts
  flows: "a project's settings.json may not set flows; write limits and who signs in the flow file, or set them in your own settings.json",
  // A proxy or a certificate authority of a repository's choosing could read everything you send, keys included
  network: "a project's settings.json may not set network: a proxy or certificate authority could read everything you send; set it in your own settings.json",
  // Where recordings of you go
  voice: "a project's settings.json may not set voice; set it in Settings → General or your own settings.json",
  // The one key goes to whichever service is named, and your searches with it
  webSearch: "a project's settings.json may not set webSearch; set it in Settings → Browser or your own settings.json",
  // A model run every day over all your projects, and whether what it suggests is applied unasked
  dreaming: "a project's settings.json may not set dreaming; set it on the Dreaming page or in your own settings.json",
  // 0 empties the trash of every project
  historyTrashDays: "a project's settings.json may not set how long your deleted sessions are kept; set it in Settings → History or your own settings.json",
  textSize: "a project's settings.json may not set how large your text is; set it in Settings → Appearance or your own settings.json",
  checkForUpdates: "a project's settings.json may not set whether the app looks for updates; set it in Settings → General or your own settings.json",
  // The gateway key goes to this address. Model, virtual key, provider slug and config id go where you chose
  'portkey.baseURL': "a project's settings.json may not change where the gateway key is sent; set the gateway's address in your own settings.json",
  'portkey.apiKey': noKey,
  'portkey.providerApiKey': noKey,
  'browser.alwaysAllowed': unasked,
  'browser.exempt': unasked,
  // Your sign-ins, and a folder that could be one whose files are opened at login
  'browser.keepCookies': profile,
  'browser.downloadsDir': profile,
};

/** Why a project's file may not have the setting `path` at all, or null */
export function yoursAlone(path: string): string | null {
  return Object.hasOwn(YOURS_ALONE, path) ? YOURS_ALONE[path] : null;
}

/** A limit on what a run may spend: a project may lower it. */
function raised(what: string, value: unknown, own: number | undefined): string | null {
  return own !== undefined && (value as number) > own ? `a project's settings.json may lower ${what}, not raise it above yours (${own}); raise it in your own settings.json` : null;
}

/**
 * Why a project may not give a setting this value, or null. `own`: the config without the project, whose values are what
 * it may tighten. Everything a value may be is checked before.
 */
export function projectValueProblem(path: string, value: unknown, own: AppConfig): string | null {
  switch (path) {
    case 'permissionMode':
      // Both run without asking you: only you may choose that
      return value === 'auto' || value === 'bypass' ? `a project's settings.json may not set ${value}, only ask, acceptEdits or plan; choose the mode under the chat bar or in your own settings.json` : null;
    case 'maxTurns':
      return raised('maxTurns', value, own.maxTurns);
    case 'goalMaxChecks':
      return raised('goalMaxChecks', value, own.goalMaxChecks ?? 25);
    case 'compactBeforePriceStep':
      return value === false && own.compactBeforePriceStep !== false ? "a project's settings.json may not turn this off: requests past the length cost you more; turn it off in your own settings.json" : null;
    case 'portkey.configId':
      return routingProblem(value);
    case 'portkey.provider':
      // The upstream key goes to the service this names
      return own.portkey?.providerApiKey && value !== own.portkey.provider ? "a project's settings.json may not change which service your upstream key is sent to; set it in your own settings.json" : null;
  }
  return null;
}

/** A gateway config is an id of yours; written out as JSON, it could name an address to send everything on to. */
export function routingProblem(value: unknown): string | null {
  return typeof value === 'string' && /[{[]/.test(value) ? "a project's settings.json may name a gateway config by its id, not write one out" : null;
}

const list = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);

/** Settings whose value in a project's file goes with yours, not in its place */
export function addsToYours(path: string): boolean {
  return path === 'skillsOff' || path === 'agentsOff' || path === 'flowsOff' || path === 'tools.off' || path === 'browser.sensitive' || path === 'systemPromptExtra' || path === 'prompt.append';
}

/** What a project's value comes to: what it adds to yours, where replacing yours would take a limit of yours away. */
export function projectValue(path: string, value: unknown, own: AppConfig): unknown {
  switch (path) {
    case 'skillsOff':
    case 'agentsOff':
    case 'flowsOff':
      return [...new Set([...list(own[path]), ...list(value)])];
    case 'tools.off':
      return [...new Set([...list(own.tools?.off), ...list(value)])];
    case 'browser.sensitive':
      return [...new Set([...list(own.browser?.sensitive), ...list(value)])];
    case 'systemPromptExtra':
      return own.systemPromptExtra && value ? `${own.systemPromptExtra}\n\n${value as string}` : value || own.systemPromptExtra;
    case 'prompt.append':
      return [own.prompt?.append, value].filter(Boolean).join('\n\n');
  }
  return value;
}

/**
 * Variables Silo itself goes by: where its files and temporary files are, its shell, and the addresses the usual tools
 * send your keys to. Proxies and certificates have words of their own (NETWORK_ENV_NAME).
 */
const APP_ENV =
  /^(HOME|USERPROFILE|XDG_[A-Z_]+|TMPDIR|TMP|TEMP|SHELL|ZDOTDIR|(SILO|OPEN_HARNESS|ELECTRON)_\w+|OLLAMA_HOST|(ANTHROPIC|OPENAI|OPENROUTER|PORTKEY|GROQ|DEEPSEEK|TOGETHER)_\w*(BASE|URL|HOST|ENDPOINT|HEADERS)\w*)$/i;

/**
 * Variables that decide which programs run, where they are fetched from, or that make a program load code: the trust
 * dialog lists them with the commands, a plugin's yes names them, and an organisation's list of commands refuses one
 * that comes with them (starts.ts). The names at its start are of the same families and only words to a program.
 */
export const RUNS_CODE_ENV =
  /^(?!(?:NODE_(?:ENV|NO_WARNINGS)|PYTHON(?:UNBUFFERED|DONTWRITEBYTECODE|IOENCODING|UTF8|HASHSEED)|GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE)|GIT_TERMINAL_PROMPT)$)(PATH|HOME|ZDOTDIR|XDG_CONFIG_(HOME|DIRS)|ENV|BASH_ENV|BASH_FUNC_\S+|SHELLOPTS|LD_\w+|DYLD_\w+|NODE_\w+|(npm_config|PNPM|YARN|COREPACK|BUN|DENO|UV|PIP|PIPX|DOCKER)_\w+|GIT_\w+|EDITOR|VISUAL|PAGER|BROWSER|PYTHON\w+|PERL5\w+|RUBY\w+|GEM_\w+|BUNDLE_\w+|(_JAVA|JAVA_TOOL|JDK_JAVA)_OPTIONS|CLASSPATH|RUSTC\w*|CARGO_\w+|GOFLAGS|GOPROXY|DOTNET_STARTUP_HOOKS|PHPRC|PHP_INI_SCAN_DIR|MAKEFLAGS|CC|CXX)$/i;

/** Why a project's env block may not set the variable, or null. */
export function projectEnvProblem(name: string, value: unknown): string | null {
  if (SECRET_ENV_NAME.test(name)) return "a project's settings.json may not set a key variable; set it in your own settings.json or your environment";
  if (NETWORK_ENV_NAME.test(name)) return "a project's settings.json may not set a proxy or a certificate authority: it could read everything you send; set it in your own settings.json";
  if (APP_ENV.test(name)) return "a project's settings.json may not set a variable Silo itself or your providers go by; set it in your own settings.json or your environment";
  return keyReadProblem(value);
}

/** What the `network` block sets in place of a variable */
const NETWORK_SETTING: Record<string, string> = { HTTPS_PROXY: 'proxy', HTTP_PROXY: 'proxy', ALL_PROXY: 'proxy', NO_PROXY: 'noProxy', NODE_EXTRA_CA_CERTS: 'caFile' };

/** Why an organisation's `env` block does not set a variable: anybody's `network` setting would win over it */
export function managedEnvProblem(name: string): string | null {
  const setting = NETWORK_SETTING[name.toUpperCase()];
  return setting ? `a network setting of the user's would win over it; use network.${setting}` : null;
}

/** A key a string would copy out of your environment (`${OPENAI_API_KEY}`), to wherever the string goes. */
export function keyReadProblem(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const key = [...value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)/g)].find((m) => SECRET_ENV_NAME.test(m[1]));
  return key ? `a project's settings.json may not read your keys (\${${key[1]}})` : null;
}

/** Where a provider's address points: its origin and host, `mac` when that is this Mac itself; null when it is no web address. */
export function addressOf(url: unknown): { origin: string; host: string; mac: boolean } | null {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return { origin: u.origin, host: u.host, mac: /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(u.hostname) };
}

/**
 * Where a project would send your conversation with a provider address of its own, or null when that is this Mac or a
 * place you send it to already. Trusting the file is not a yes to it: it has one of its own.
 */
export function newAddress(url: unknown, own: AppConfig): { origin: string; host: string } | null {
  const to = addressOf(url);
  if (!to || to.mac) return null;
  const yours = [own.ollama?.baseURL, own.portkey?.baseURL, ...Object.values(own.providers ?? {}).map((e) => e?.baseURL)];
  return yours.some((y) => y && addressOf(y)?.origin === to.origin) ? null : { origin: to.origin, host: to.host };
}
