// One settings.json: what it may set (the checks, which also write docs/settings.schema.json), and reading a file: its
// valid values, what is wrong with the others, and whether a project's was approved. The layer that puts the files over
// config.json is settings.ts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig, FileRules, ManagedRules, ModelPrice } from '../../shared/types';
import type { ProjectChange, SettingOwner, SettingsFileInfo } from '../../shared/settings-info';
import { ENV_NAME, expandEnvRefs } from '../platform';
import { isRecord, parseSite } from '../platform';
import { between, bool, describe, headerMap, httpUrl, intBetween, kind, nonNegative, oneOf, oneOfNumbers, positive, positiveInt, str, stringList, stringMap, timeOfDay, type Check } from '../platform';
import { BUILT_IN_PROVIDERS, providerEntrySchema, validateProviderEntry } from './provider-presets';
import { configDir, onMachine, parseJson, projectConfigDir, projectFolder } from '../platform';
import { fileCheck, noProxyCheck, proxyCheck } from '../platform';
import { signersCheck } from './signers';
import { SUBAGENT_LIMITS } from './subagent-limits';
import { handlerLabel, hooksSchema, validateHooks } from '../hooks';
import { fileRules, parseRule } from '../permissions';
import { namesFile, PROMPT_PARTS, readTools } from '../workspace';
import { addressOf, keyReadProblem, managedEnvProblem, newAddress, projectEnvProblem, projectValue, projectValueProblem, yoursAlone } from './project-scope';

/** managed: an organisation's files, over the other two (managed.ts) */
export type Scope = SettingOwner;

/** The user's settings.json (read on every call, so SILO_HARNESS_CONFIG_DIR may be set late). */
export function userSettingsPath(): string {
  return path.join(configDir(), 'settings.json');
}

/** A project's settings.json, whether or not it exists. */
export function projectSettingsPath(cwd: string): string {
  return path.join(projectConfigDir(cwd), 'settings.json');
}

/** The key settingsTrusted is indexed by: the project's folder (a git worktree counts as its project). */
export function trustKey(cwd: string): string {
  return projectFolder(path.resolve(cwd));
}

export function contentHash(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

// ---------- The schema ----------

/** The provider in use: a built-in one or a key of `providers` (whether it exists is checked when it is resolved). */
const providerRef: Check = describe(
  Object.assign((v: unknown) => (typeof v === 'string' && v.trim() ? null : `expected the name of a provider ("ollama", "portkey" or a key of "providers"), got ${typeof v === 'string' ? 'an empty string' : kind(v)}`), { schema: { type: 'string', minLength: 1 } }),
  'The provider in use: "ollama", "portkey", or the name of an entry in "providers".',
);

/** A label that ends up in spreadsheets and invoices, and may come with a repository: short, and nothing any of them acts on */
const COST_CODE = '^[A-Za-z0-9](?:[A-Za-z0-9 ._/:#-]{0,62}[A-Za-z0-9])?$';
const costCode: Check = Object.assign((v: unknown): string | null => {
  if (typeof v !== 'string') return `expected a label such as "ACME-12", got ${kind(v)}`;
  return new RegExp(COST_CODE).test(v) ? null : 'expected up to 64 letters, digits, spaces and . _ / : # -, such as "ACME-12"';
}, { schema: { type: 'string', maxLength: 64, pattern: COST_CODE } });

/** Of AppConfig.textSize, from the smallest */
export const TEXT_SIZES: NonNullable<AppConfig['textSize']>[] = [90, 100, 110, 125, 150];

/** Scalar AppConfig fields a settings file may set. */
const SCALARS: Record<string, Check> = {
  provider: providerRef,
  permissionMode: describe(oneOf('ask', 'acceptEdits', 'auto', 'plan', 'bypass'), 'The permission mode a session starts in. A project file may set ask, acceptEdits or plan.'),
  maxTurns: describe(positiveInt, 'How many model calls one request may make before it stops and asks you to continue. A project file may lower it.'),
  sendScreenshotsToModel: describe(bool, 'Attach browser screenshots to the conversation as images (needs a vision model).'),
  systemPromptExtra: describe(str, 'Added to every request: house rules, coding style, project context. A project file\'s comes after yours.'),
  theme: describe(oneOf('system', 'light', 'dark'), 'The window theme.'),
  textSize: describe(oneOfNumbers(...TEXT_SIZES), 'How large the window\'s text is, in percent: the zoom of the window, which ⌘+, ⌘− and ⌘0 change too. Default 100. Your own settings.json only.'),
  autoTitles: describe(bool, 'Name a session from its first exchange.'),
  keychain: describe(bool, 'Keep keys typed in Settings or given to the silo command in the macOS Keychain (default true); false keeps them in the settings files. Not allowed in a project file.'),
  autoCompact: describe(bool, 'Summarise the conversation on its own when it nears the context window.'),
  compactThreshold: describe(between(0.5, 0.95), 'How full the context window gets before the conversation is summarised.'),
  compactBeforePriceStep: describe(bool, 'Summarise earlier on a model that costs more past a length (Claude Haiku 5.5: 100K tokens), so that no request gets there. A project file may not turn it off.'),
  pruneToolResults: describe(bool, 'Shorten old tool results for the model: past 48K tokens, and before summarising.'),
  notifications: describe(bool, 'Notify when a run finishes or needs approval while the app is in the background.'),
  keepAwake: describe(oneOf('off', 'running', 'always'), 'Keep the Mac awake: never, while a session runs, or whenever the app is open.'),
  toolSet: describe(oneOf('auto', 'all', 'essential'), 'Which tools the model is offered: auto adds the browser, terminal and other groups when a task needs them; all sends every tool with every request; essential is auto without schedules, sub-sessions, flows and mods.'),
  toolActivity: describe(oneOf('summary', 'all'), 'Fold each run of tool calls into one line, or show every call.'),
  thinking: describe(oneOf('auto', 'off'), "Think before acting, on Anthropic's own API: auto asks every Claude model that can reason adaptively to do so before it acts, as Claude Code does; off turns thinking off where the model allows, which is faster and costs less. Other providers ignore it: their effort setting is what applies there."),
  historyTrashDays: describe(nonNegative, 'Days a deleted session stays in the trash. Your own settings.json only.'),
  checkForUpdates: describe(bool, 'Look for a newer release on GitHub once a day and show a quiet line when there is one. Your own settings.json only.'),
  toolConcurrency: describe(intBetween(1, 10), 'How many read-only tool calls of one reply run at the same time; 1 runs every call one after another. Default 4.'),
  goalMaxChecks: describe(intBetween(1, 1000), 'How many times the check of a goal (/goal) may send the agent back to work before the goal is paused until your next message. Default 25. A project file may lower it.'),
  skillsOff: describe(stringList, 'Skills turned off, by name, e.g. ["release"]: the agent is not offered them and /name does not run them. A project file adds to yours.'),
  agentsOff: describe(stringList, 'Custom agents turned off, by name, e.g. ["release"]: the agent is not told of them and they do not start. A project file adds to yours.'),
  flowsOff: describe(stringList, 'Flows turned off, by name, e.g. ["release"]: they are not offered and do not start. A project file adds to yours.'),
  hooksOff: describe(stringList, 'Hooks turned off, by name, as Settings → Hooks writes them, e.g. ["PreToolUse(Bash) ./check.sh"]: the event, the matcher if there is one, and the command or URL. Your own settings.json only.'),
  agentModels: describe(stringMap, 'The model each custom agent runs on, by its name: "<provider>:<model>", or "inherit" for the model of the session that starts it. It wins over the model in the agent\'s file. Your own settings.json only.'),
  costCode: describe(costCode, 'A label the model calls are counted under in the usage totals (silo usage --csv), such as a customer or a cost centre: "ACME-12". A project file may set it.'),
  timingLog: describe(bool, "Write each run's timing (numbers only, no content) to timing/timing.jsonl in the app's data folder. On unless set to false."),
};

/** sandbox.allowSites: websites by name (platform/sites.ts) */
const siteList: Check = Object.assign((v: unknown): string | null => {
  const listed = stringList(v);
  if (listed) return listed;
  const i = (v as string[]).findIndex((s) => !parseSite(s));
  return i < 0 ? null : `item ${i + 1}: expected a website's name (registry.npmjs.org, *.pypi.org), got "${(v as string[])[i]}"`;
}, { schema: stringList.schema });

/** sandbox.allowWrite: folders, absolute or under ~, never / or the home folder itself or a folder above it */
const folderList: Check = Object.assign((v: unknown): string | null => {
  const listed = stringList(v);
  if (listed) return listed;
  const home = os.homedir();
  for (const [i, raw] of (v as string[]).entries()) {
    const p = raw.trim().replace(/^~(?=$|\/)/, home);
    if (!path.isAbsolute(p)) return `item ${i + 1}: expected an absolute folder (/… or ~/…), got "${raw}"`;
    const abs = path.resolve(p);
    if (abs === '/' || abs === home || home.startsWith(abs.endsWith('/') ? abs : `${abs}/`)) return `item ${i + 1}: "${raw}" would make your whole home folder writable`;
  }
  return null;
}, { schema: stringList.schema });

/** One of `models`: whether the provider is there is seen beside the rest of the config (SettingsLayer.info) */
const modelRef = (what: string): Check =>
  describe(
    Object.assign((v: unknown): string | null => (typeof v === 'string' && /^[^:]*[^:\s][^:]*:.*\S/.test(v) ? null : `expected "<provider>:<model>", e.g. "anthropic:claude-haiku-5-5", got ${typeof v === 'string' ? `"${v}"` : kind(v)}`), { schema: { type: 'string', pattern: '^[^:]+:.+' } }),
    `The model that ${what}: "<provider>:<model>". Without it, or when it cannot be used, the session's model. Your own settings.json only.`,
  );

/** The parts of the system prompt anyone may change of their own (workspace/prompt-names.ts) */
const CHANGEABLE = Object.keys(PROMPT_PARTS).filter((id) => !PROMPT_PARTS[id].fixed).join(', ');

/** prompt.append: words, not the name of a file: what a repository adds is what its settings.json says */
const addedText: Check = Object.assign((v: unknown): string | null => str(v) ?? (namesFile(v as string) ? 'expected the text itself; a file of yours goes in ~/.silo-harness/prompts/append.md' : null), { schema: str.schema });

/** One of the limits on sub-sessions (subagent-limits.ts) */
const limit = (key: keyof typeof SUBAGENT_LIMITS, what: string): Check => describe(intBetween(1, SUBAGENT_LIMITS[key].most), `${what} Default ${SUBAGENT_LIMITS[key].usual}. Your own settings.json only.`);

/** The most * in one pattern of tools.off: a repository's file may hold them */
const TOOL_WILDCARDS = 3;

/** What is wrong with one entry of tools.off, or null. A tool of a mod or server that is not there now is no mistake. */
function toolNameProblem(v: unknown): string | null {
  if (typeof v !== 'string') return `expected a tool's name, got ${kind(v)}`;
  const name = v.trim();
  if (!/^[\w.*-]{1,120}$/.test(name)) return 'expected a tool\'s name or a pattern with *, e.g. "browser_*" (for some commands or files only, use permissions.deny)';
  if (name.split(/\*+/).length - 1 > TOOL_WILDCARDS) return `more than ${TOOL_WILDCARDS} wildcards`;
  if (name === 'load_tools' || name === 'submit_plan') return `${name} is always there`;
  return readTools('disallowedTools', [name], [])?.length ? null : `no such tool: ${name}`;
}

/** tools.off */
const toolList: Check = Object.assign((v: unknown): string | null => {
  if (!Array.isArray(v)) return stringList(v);
  const i = v.findIndex((t) => toolNameProblem(t));
  return i < 0 ? null : `item ${i + 1}: ${toolNameProblem(v[i])}`;
}, { schema: stringList.schema });

/** flows.limits: dollars, minutes and tokens, each above 0 */
const flowLimits: Check = Object.assign((v: unknown): string | null => {
  if (!isRecord(v)) return `expected { "usd": 5, "minutes": 60 }, got ${kind(v)}`;
  for (const [k, n] of Object.entries(v)) {
    if (!['usd', 'minutes', 'tokens'].includes(k)) return `"${k}" is not a limit (known: usd, minutes, tokens)`;
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return `${k}: expected a number above 0, got ${typeof n === 'number' ? n : kind(n)}`;
  }
  return null;
}, { schema: { type: 'object', additionalProperties: false, properties: Object.fromEntries(['usd', 'minutes', 'tokens'].map((k) => [k, { type: 'number', exclusiveMinimum: 0 }])) } });

/** telemetry.endpoint: a password belongs in a header, which is never shown */
const collector: Check = Object.assign((v: unknown): string | null => {
  if (v === '') return null;
  const u = httpUrl(v) ? null : new URL(String(v).trim());
  return !u ? httpUrl(v) : u.username || u.password ? 'expected an address without a name and password; put them in telemetry.headers' : null;
}, { schema: { type: 'string' } });

/** retention: whole days, up to a hundred years */
const days = intBetween(1, 36_500);

/** Sections a settings file may set field by field. */
const SECTIONS: Record<'ollama' | 'portkey' | 'dreaming' | 'browser' | 'autoMode' | 'models' | 'prompt' | 'sandbox' | 'webSearch' | 'voice' | 'subagents' | 'guards' | 'limits' | 'audit' | 'retention' | 'telemetry' | 'worktrees' | 'tools' | 'flows' | 'network', Record<string, Check>> = {
  ollama: {
    baseURL: describe(str, "The Ollama server's OpenAI-compatible endpoint, e.g. http://localhost:11434/v1."),
    model: describe(str, 'The Ollama model tag, e.g. qwen3:8b.'),
    numCtx: describe(positiveInt, 'Tokens of context Ollama is asked for (num_ctx).'),
    think: describe(oneOf('auto', 'on', 'off'), 'Thinking mode for models that can reason.'),
  },
  portkey: {
    baseURL: describe(str, "The gateway endpoint (Portkey, or any OpenAI-compatible gateway). Not allowed in a project file."),
    apiKey: describe(str, 'The gateway key (x-portkey-api-key); falls back to PORTKEY_API_KEY. Not allowed in a project file.'),
    model: describe(str, 'The model id, e.g. @openai/gpt-4o-mini.'),
    virtualKey: describe(str, 'x-portkey-virtual-key'),
    provider: describe(str, 'x-portkey-provider'),
    providerApiKey: describe(str, "The upstream provider's key, sent as Authorization: Bearer. Not allowed in a project file."),
    configId: describe(str, 'x-portkey-config. In a project file only the id of a config of yours.'),
    contextWindow: describe(positiveInt, "The model's context window in tokens."),
  },
  dreaming: {
    daily: describe(bool, 'Dream once a day. The dreaming block: your own settings.json only.'),
    time: describe(timeOfDay, 'When, as "HH:MM" (24-hour).'),
    mode: describe(oneOf('auto', 'approve', 'plan'), 'How suggestions are applied.'),
    skills: describe(bool, 'Look for skills.'),
    mods: describe(bool, 'Look for mods.'),
    memory: describe(bool, 'Look for memory lines.'),
  },
  browser: {
    keepCookies: describe(bool, "Keep the Browser pane's cookies and site data when the app quits. Your own settings.json only."),
    downloadsDir: describe(str, 'Where downloads are saved; empty for the Downloads folder. Your own settings.json only.'),
    openChatLinksInPane: describe(bool, 'Open links from the chat in the Browser pane instead of the default browser.'),
    alwaysAllowed: describe(stringList, 'Sites the agent may use without asking (https://example.com, *.example.com, localhost:3000). An entry without a scheme covers https only (and http on localhost).'),
    sensitive: describe(stringList, 'Sites that always ask before the agent acts, beside the built-in list. A project file adds to yours.'),
    exempt: describe(stringList, 'Hosts the agent may use freely, like localhost; a folder makes the files in it exempt.'),
  },
  autoMode: {
    environment: describe(str, "What Auto mode's safety check should know about this Mac, e.g. \"aisolutions-dev is a dev AWS account\". Your own settings.json only."),
    allow: describe(stringList, 'Plain-language rules the safety check allows, e.g. "Deploys to staging". Your own settings.json only.'),
    model: describe(str, 'The safety check\'s model: "<provider>:<model>" or a model id of the session\'s provider. Empty: Claude Haiku 5.5 when the session runs a larger Claude model on Anthropic\'s API, else the session\'s own model. Your own settings.json only.'),
    learn: describe(bool, 'Record your answers on approval cards and give them to the safety check as earlier decisions (default true). Your own settings.json only.'),
  },
  models: {
    compaction: modelRef('summarises a conversation that nears the context window, or on /compact'),
    title: modelRef('names a session'),
    goal: modelRef('checks whether a goal (/goal) is met'),
    commit: modelRef('suggests a commit message in the Diff pane'),
    report: modelRef('writes the report when a sub-session or fork is merged'),
  },
  prompt: {
    replace: describe(stringMap, `Parts of the system prompt in your own words, by their names (${CHANGEABLE}): the text, or a file on one line that starts with ~/, / or ./ (beside settings.json). A file ~/.silo-harness/prompts/<part>.md does the same. Your own settings.json only.`),
    off: describe(stringList, 'Parts of the system prompt that are left out, by the same names. What it says of permissions and of text from outside always stays. Your own settings.json only.'),
    append: describe(addedText, "Text for the end of the system prompt. A project file's comes after yours."),
  },
  sandbox: {
    enabled: describe(bool, "Run Auto mode's commands in a macOS sandbox that writes only in the project and temp folders, with no network and no secrets, instead of the safety check; Plan mode's reads run read-only (default false). Your own settings.json only."),
    loopback: describe(bool, "Let sandboxed commands use this Mac's own ports (localhost), but databases, Docker, Ollama and Silo's own (default false). Your own settings.json only."),
    allowWrite: describe(folderList, 'Folders sandboxed commands may also write: absolute or ~/…, not / or your home folder itself. Your own settings.json only.'),
    allowSites: describe(siteList, 'Websites sandboxed commands may reach: names such as registry.npmjs.org or *.pypi.org, with a port when it is not 80 or 443 (default none: no network). Your own settings.json only.'),
  },
  webSearch: {
    provider: describe(oneOf('duckduckgo', 'brave', 'tavily', 'exa', 'searxng'), 'The web_search backend. duckduckgo needs no key. The webSearch block: your own settings.json only.'),
    apiKey: describe(str, 'The key for brave, tavily or exa.'),
    baseUrl: describe(str, 'Your SearXNG instance, e.g. http://localhost:8888 (it may be on your own network).'),
  },
  voice: {
    provider: describe(str, 'The provider that writes down what you say in the chat bar, by name, e.g. openai or groq. Empty: voice input is off. Your own settings.json only.'),
    model: describe(str, "Its speech-to-text model; empty: the service's usual one, e.g. gpt-transcribe for OpenAI. Your own settings.json only."),
  },
  subagents: {
    maxDepth: limit('maxDepth', 'How deep sub-sessions nest: 1, and a sub-session starts none of its own.'),
    maxRunning: limit('maxRunning', 'How many sub-sessions of one session run at the same time.'),
    maxChildren: limit('maxChildren', 'How many sub-sessions one session may start in all.'),
    maxTotal: limit('maxTotal', 'How many sessions run at the same time in the whole app, your own included.'),
    mode: describe(oneOf('', 'plan', 'ask', 'acceptEdits', 'auto', 'bypass'), 'The permission mode sub-sessions start in. Empty: that of the session that starts one. Your own settings.json only.'),
  },
  guards: {
    continuations: describe(intBetween(0, 20), 'How many times a reply that was cut at the output limit is continued, per message. Default 2. Your own settings.json only.'),
    repeatWarn: describe(intBetween(2, 50), 'After this many identical tool calls in a row with the same result, the agent is told to try something else. Default 3. Your own settings.json only.'),
    repeatStop: describe(intBetween(3, 50), 'After this many the run ends. Default 5. Your own settings.json only.'),
  },
  limits: {
    usd: describe(positive, "What one request may cost, in dollars, its sub-sessions included, before it stops and asks you to go on. It counts the models whose price is known (see prices). Off unless set. Not allowed in a project file."),
    tokens: describe(positiveInt, 'How many tokens one request may use, read and written, those from the prompt cache and its sub-sessions included, before it stops and asks you to go on. Off unless set. Not allowed in a project file.'),
  },
  audit: {
    off: describe(bool, 'Keep no audit log (default false: runs, tool calls with what decided them, and changed settings are noted in the app\'s data folder, without prompts or file contents). Your own settings.json only.'),
  },
  retention: {
    sessionsDays: describe(days, 'After how many days without a change a session goes to the trash, its sub-sessions with it. Kept unless set. The session on screen, one that runs, one a scheduled task goes on in and one a waiting flow needs stay. Your own settings.json only.'),
    auditDays: describe(days, 'How many days of the audit log are kept. All of them unless set. Your own settings.json only.'),
    runsDays: describe(days, 'How many days the runs of silo run, the conversations of silo acp, the results of cases and the runs of flows that are over are kept. Unless set, the newest 50, 200, 300 and all of the app\'s. Your own settings.json only.'),
    trashDays: describe(nonNegative, 'Days a deleted session stays in the trash; 0 deletes it for good at once. The same as historyTrashDays, over which it goes. Your own settings.json only.'),
  },
  telemetry: {
    endpoint: describe(collector, 'Where Silo sends numbers about runs, model calls and tool calls, as OpenTelemetry (OTLP over HTTP with JSON), e.g. "https://otel.example.com": names, times, tokens and dollars, never a text. Empty: nowhere (the default). Your own settings.json only.'),
    headers: describe(headerMap, 'Headers for that address, e.g. { "authorization": "Bearer ${OTEL_TOKEN}" }; ${VAR} is expanded in the values. Your own settings.json only.'),
  },
  worktrees: {
    setup: describe(str, 'A command that runs in each new git worktree before the session starts there, e.g. "npm ci".'),
  },
  tools: {
    off: describe(toolList, 'Tools the agent goes without: names, as in a custom agent\'s file, or patterns with *, e.g. ["browser_*", "WebSearch", "mcp__github"]. The model is not told of them. A project file adds to yours.'),
  },
  flows: {
    limits: describe(flowLimits, 'Where a run of a flow stops and asks, for what its file leaves out: usd (default 5), minutes of work (default 60) and tokens (default none). Your own settings.json only.'),
    signers: describe(signersCheck, 'Which accounts of this computer may sign as what in a flow: what its file says after "person:", and the names, e.g. { "finance director": ["mriedel"] }. "*" is for everything the list does not name. An organisation\'s list counts instead of yours. Your own settings.json only.'),
  },
  network: {
    proxy: describe(proxyCheck, 'The HTTP proxy for everything the app asks of the network, e.g. "http://proxy.example.com:8080" (with name:password@ when it wants them), or "none" for no proxy at all. Without it: HTTPS_PROXY and HTTP_PROXY, else the one macOS uses. Your own settings.json only.'),
    noProxy: describe(noProxyCheck, 'Hosts reached without the proxy: ["example.com", "10.0.0.0/8"], or one string as in NO_PROXY. This Mac itself is always among them. Your own settings.json only.'),
    caFile: describe(fileCheck, "A PEM file with your company's certificate authority, trusted beside the public ones and those of macOS. Without it: NODE_EXTRA_CA_CERTS. Your own settings.json only."),
    clientCert: describe(fileCheck, 'A client certificate (PEM file) for servers that ask for one. Your own settings.json only.'),
    clientKey: describe(fileCheck, 'Its private key (PEM file, without a password); not needed when the key is in the same file. Your own settings.json only.'),
    offline: describe(bool, "The app asks nothing of the public internet by itself: no update check, no web search or fetch, no CDN in artifacts (default false). Your model, MCP servers and commands still go where you point them. Your own settings.json only."),
  },
};
const isSection = (key: string): key is keyof typeof SECTIONS => Object.hasOwn(SECTIONS, key);

/** `prices`: dollars per million tokens by model id (cost.ts); cacheRead and cacheWrite default to the input price. */
const PRICE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;

function pricesSchema(): Record<string, unknown> {
  const n = (description: string) => ({ type: 'number', minimum: 0, description });
  const rates = () => ({ input: n('Input tokens.'), output: n('Output tokens.'), cacheRead: n('Tokens read from the prompt cache (default: the input price).'), cacheWrite: n('Tokens written to the prompt cache (default: the input price).') });
  return {
    type: 'object',
    description: 'Prices for the cost estimate, in dollars per million tokens, by model id. They override the built-in prices of Claude models on Anthropic\'s API and price any other model. Your own settings.json only.',
    additionalProperties: {
      type: 'object',
      additionalProperties: false,
      required: ['input', 'output'],
      properties: {
        ...rates(),
        long: { type: 'object', additionalProperties: false, required: ['over', 'input', 'output'], description: 'What a request costs once its prompt is over a length, for a model priced that way.', properties: { over: { type: 'number', minimum: 1, description: 'The prompt length, in tokens.' }, ...rates() } },
      },
    },
  };
}

/** What is wrong with one set of prices (null: nothing); `more`: the fields it may have besides */
function priceProblem(raw: unknown, key: string, more: readonly string[]): { key: string; message: string } | null {
  if (!isRecord(raw)) return { key, message: `expected { ${more.includes('over') ? '"over": …, ' : ''}"input": …, "output": … }, got ${kind(raw)}` };
  const known = [...PRICE_FIELDS, ...more];
  const extra = Object.keys(raw).find((f) => !known.includes(f));
  const bad = PRICE_FIELDS.find((f) => raw[f] !== undefined && !(typeof raw[f] === 'number' && Number.isFinite(raw[f]) && raw[f] >= 0));
  if (extra) return { key: `${key}.${extra}`, message: `not a price field (known: ${known.join(', ')})` };
  if (bad) return { key: `${key}.${bad}`, message: `expected dollars per million tokens (a number, 0 or more), got ${kind(raw[bad])}` };
  if (raw.input === undefined || raw.output === undefined) return { key, message: 'needs "input" and "output"' };
  if (more.includes('over') && !(typeof raw.over === 'number' && Number.isFinite(raw.over) && raw.over >= 1)) return { key: `${key}.over`, message: `expected a prompt length in tokens, got ${kind(raw.over)}` };
  return raw.long === undefined ? null : priceProblem(raw.long, `${key}.long`, ['over']);
}

/** The valid entries of a `prices` value, and what is wrong with the rest. */
export function validatePrices(value: unknown): { prices: Record<string, ModelPrice>; problems: { key: string; message: string }[] } {
  const prices: Record<string, ModelPrice> = {};
  const problems: { key: string; message: string }[] = [];
  if (!isRecord(value)) return { prices, problems: [{ key: 'prices', message: `expected an object of model ids, e.g. { "my-model": { "input": 1, "output": 5 } }, got ${kind(value)}` }] };
  for (const [model, raw] of Object.entries(value)) {
    const key = `prices.${model}`;
    const problem = model.trim() ? priceProblem(raw, key, ['long']) : { key, message: 'expected a model id' };
    if (problem) problems.push(problem);
    else prices[model] = structuredClone(raw) as unknown as ModelPrice;
  }
  return { prices, problems };
}

/** Fields of the built-in blocks that hold a secret: never shown, never accepted from a project's file. */
export const SECRET_FIELDS = ['portkey.apiKey', 'portkey.providerApiKey', 'webSearch.apiKey'];

/** Keys an editor puts in for itself; ignored without a complaint. */
const IGNORED = new Set(['$schema']);

/**
 * Checks one settable field path ("maxTurns", "ollama.model", "dreaming.time") the way a settings file is checked.
 * Returns null when the value is good, the reason otherwise; `unknown` when the path is not settable this way
 * (workingDirectory, env, providers have their own rules).
 */
export function checkSetting(p: string, value: unknown): string | null | 'unknown' {
  if (p === 'hooks') {
    const first = validateHooks(value).problems[0];
    return first ? `${first.key}: ${first.message}` : null;
  }
  if (p === 'disableAllHooks') return bool(value);
  if (p === 'prices') {
    const first = validatePrices(value).problems[0];
    return first ? `${first.key}: ${first.message}` : null;
  }
  if (p === 'permissions') {
    if (!isRecord(value)) return `expected { "allow": [], "ask": [], "deny": [] }, got ${kind(value)}`;
    for (const [list, v] of Object.entries(value)) {
      if (list !== 'allow' && list !== 'ask' && list !== 'deny') return `permissions.${list}: not a permissions list (known: allow, ask, deny)`;
      if (!Array.isArray(v)) return `permissions.${list}: expected a list of rules, got ${kind(v)}`;
      for (const rule of v) {
        const r = parseRule(rule, list);
        if ('error' in r) return `permissions.${list}: ${typeof rule === 'string' ? rule : kind(rule)}: ${r.error}`;
      }
    }
    return null;
  }
  const [a, b, ...rest] = p.split('.');
  if (rest.length) return 'unknown';
  if (b === undefined) return a in SCALARS ? SCALARS[a](value) : 'unknown';
  const sec = (SECTIONS as Record<string, Record<string, Check>>)[a];
  return sec && b in sec ? sec[b](value) : 'unknown';
}

/** Every field path checkSetting knows, in schema order. */
export function settableFields(): string[] {
  return [...Object.keys(SCALARS), ...Object.entries(SECTIONS).flatMap(([sec, fields]) => Object.keys(fields).map((f) => `${sec}.${f}`)), 'prices', 'hooks', 'disableAllHooks', 'permissions'];
}

/** The JSON Schema of settings.json, built from the checks above (docs/settings.schema.json is this, written out). */
export function settingsSchema(): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    $schema: { type: 'string', description: 'The schema this file follows (for editors).' },
    env: { type: 'object', description: 'Environment variables set for the app before the rest of the file is read; keys can live here.', propertyNames: { pattern: ENV_NAME.source }, additionalProperties: { type: 'string' } },
    workingDirectory: { type: 'string', description: 'Your own settings.json only: the folder the app opens in.' },
  };
  for (const [k, c] of Object.entries(SCALARS)) properties[k] = c.schema;
  for (const [sec, fields] of Object.entries(SECTIONS)) {
    properties[sec] = { type: 'object', additionalProperties: false, properties: Object.fromEntries(Object.entries(fields).map(([f, c]) => [f, c.schema])) };
  }
  properties.providers = {
    type: 'object',
    description: 'Named providers. "provider" selects one by its name. The names "ollama" and "portkey" are taken by the built-in blocks.',
    propertyNames: { pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$', not: { enum: [...BUILT_IN_PROVIDERS] } },
    additionalProperties: providerEntrySchema(),
  };
  properties.prices = pricesSchema();
  properties.hooks = hooksSchema();
  const ruleList = (desc: string) => ({ type: 'array', items: { type: 'string' }, description: desc });
  properties.permissions = {
    type: 'object',
    additionalProperties: false,
    description: 'Permission rules in Claude Code\'s format ("Bash(npm run test:*)", "Edit(//tmp/**)", "mcp__github"): in your own settings.json for every project; a project\'s file may add ask and deny rules, which hold at once, and never allow. See docs/reference.md#permission-rules.',
    properties: {
      allow: ruleList('Your own settings.json only: run without asking (never covers a protected path, sudo, a browser card or Plan mode).'),
      ask: ruleList('Always ask, in every mode.'),
      deny: ruleList('Always refuse, in every mode.'),
    },
  };
  properties.disableAllHooks = { type: 'boolean', description: 'Turn off every hook from the settings files and from plugins (mods\' hooks still run). In a project\'s file: that file\'s own hooks only.' };
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://brandeispatrick.github.io/silo-harness/settings.schema.json',
    title: 'Silo Harness settings.json',
    description: 'Settings for Silo Harness: ~/.silo-harness/settings.json (yours) and <project>/.silo-harness/settings.json (a project\'s, applied once you trust it). See https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/configure.md',
    type: 'object',
    additionalProperties: false,
    properties,
  };
}

const rec = (o: object): Record<string, unknown> => o as unknown as Record<string, unknown>;
const expandHome = (p: string): string => p.replace(/^~(?=$|\/)/, os.homedir());
const isDir = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** A field path's section and field: at the first dot, since a provider's name may have one (providers.my.gateway) */
const parts = (p: string): [string, string | undefined] => {
  const i = p.indexOf('.');
  return i < 0 ? [p, undefined] : [p.slice(0, i), p.slice(i + 1)];
};

/** Reads a field path ("maxTurns", "portkey.model") of a config. */
export function getPath(cfg: AppConfig, p: string): unknown {
  const [a, b] = parts(p);
  const v = rec(cfg)[a];
  return b === undefined ? v : isRecord(v) ? v[b] : undefined;
}

/** A copy of `cfg` with one field path set; sections are copied, never shared. Undefined takes a section's field out, so a provider that went leaves no name behind. */
export function setPath(cfg: AppConfig, p: string, value: unknown): AppConfig {
  const [a, b] = parts(p);
  const out = { ...cfg };
  if (b === undefined) rec(out)[a] = value;
  else {
    const section: Record<string, unknown> = { ...(isRecord(rec(cfg)[a]) ? (rec(cfg)[a] as object) : {}), [b]: value };
    if (value === undefined) delete section[b];
    rec(out)[a] = section;
  }
  return out;
}

// ---------- Reading one file ----------

/** Changes when the file does ('' while there is none) */
export function stampOf(file: string): string {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  return st ? `${st.size}:${st.mtimeMs}:${st.ino}` : '';
}

/** One valid value of a file: what the field comes to, and what the file says (before ${VAR} is expanded, or yours added) */
export interface FileValue {
  path: string;
  value: unknown;
  given: unknown;
}

export interface Analysis {
  info: SettingsFileInfo;
  /** Valid field values, expanded, in file order */
  values: FileValue[];
  /** Valid variables, as the file has them */
  env: [string, string][];
  /** project scope: each command its hooks and new worktrees run, and when */
  runs: ProjectChange[];
  /** project scope: each address its hooks send to: when, and the variables that go along */
  posts: { key: string; url: string; vars: string[] }[];
  /** project scope: the ask and deny rules, which hold whether or not the file is trusted (they only tighten) */
  rules?: NonNullable<FileRules['project']>;
  /** managed scope: its rules, which join yours */
  managedRules?: ManagedRules;
  /** user and managed scope: the folder to open at launch */
  workingDirectory?: string;
}

/**
 * Reads and validates one file. `applyEnv` receives the valid `env` entries before strings are expanded, so the
 * expansion sees them (for an untrusted project file it does nothing: its strings expand against the env as it is).
 * `own`, for a project's file: the config without it, which the file may add to and tighten (project-scope.ts).
 * `addresses`: those you said yes to for the project's providers, by content (undefined: all; project-scope.ts
 * newAddress). `preview`:
 * only to say what the file comes to: its variables go to applyEnv though nothing applies; `text` is read in its place.
 * `managed`: what an organisation's file holds, read and believed already (managed-file.ts).
 */
export function analyse(file: string, opts: { own?: AppConfig; trustedHash?: string; addresses?: (hash: string) => readonly string[] | undefined; preview?: { text?: string }; managed?: Record<string, unknown>; env?: NodeJS.ProcessEnv; applyEnv: (entries: [string, string][]) => void; willApply: (hash: string) => boolean }): Analysis {
  const { own, managed } = opts;
  const scope = own ? 'project' : 'user';
  const info: SettingsFileInfo = { scope, path: file, exists: false, applied: false, trusted: scope === 'user', keys: [], invalid: [] };
  const out: Analysis = { info, values: [], env: [], runs: [], posts: [] };
  let raw = '';
  try {
    raw = managed ? '' : (opts.preview?.text ?? fs.readFileSync(file, 'utf8'));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return out; // absent is the normal case
    info.exists = true;
    info.error = `could not be read (${code ?? (e instanceof Error ? e.message : String(e))})`;
    return out;
  }
  info.exists = true;
  if (!managed && opts.preview?.text === undefined && fs.lstatSync(file).isSymbolicLink()) info.link = true;
  const hash = contentHash(raw);
  if (scope === 'project') {
    info.hash = hash;
    info.trusted = opts.trustedHash === hash;
    if (opts.trustedHash && !info.trusted) info.changed = true;
  }
  let parsed: unknown;
  try {
    parsed = managed ?? parseJson(raw);
  } catch (e) {
    info.error = `is not valid JSON: ${e instanceof Error ? e.message : String(e)}`;
    return out;
  }
  if (!isRecord(parsed)) {
    info.error = `must hold a JSON object ({ … }), not ${kind(parsed)}`;
    return out;
  }
  const apply = opts.willApply(hash);
  const bad = (key: string, message: string) => info.invalid.push({ key, message });

  // env first: the rest of the file's strings may refer to it.
  if (parsed.env !== undefined) {
    if (!isRecord(parsed.env)) bad('env', `expected an object of NAME: "value" pairs, got ${kind(parsed.env)}`);
    else {
      const entries: [string, string][] = [];
      for (const [name, v] of Object.entries(parsed.env)) {
        const refused = own ? projectEnvProblem(name, v) : managed && managedEnvProblem(name);
        if (!ENV_NAME.test(name)) bad(`env.${name}`, 'not a valid variable name (letters, digits and _, not starting with a digit)');
        else if (refused) bad(`env.${name}`, refused);
        else if (typeof v !== 'string') bad(`env.${name}`, `expected a string, got ${kind(v)}`);
        else {
          entries.push([name, v]);
          info.keys.push(`env.${name}`);
        }
      }
      out.env = entries;
      if (apply || opts.preview) opts.applyEnv(entries);
    }
  }
  const expand = (v: unknown): unknown => (typeof v === 'string' ? expandEnvRefs(v, opts.env) : v);
  /** The addresses the file brings; whether a provider at one is used. The question before the file applies names them. */
  const yes = opts.addresses?.(hash);
  const kept = new Set<string>();
  const mayUse = (p: string, url: unknown): boolean => {
    const to = own && newAddress(url, own);
    if (!to) return true;
    const allowed = !yes || yes.includes(to.origin);
    info.addresses ??= [];
    if (!info.addresses.some((a) => a.origin === to.origin)) info.addresses.push({ ...to, allowed });
    if (allowed || !apply) return true;
    kept.add(p);
    bad(p, `your conversation would go to ${to.host}, which you have not allowed (Settings → Developer)`);
    return false;
  };
  /** One field: the value it comes to, or a line about why it is skipped */
  const set = (p: string, check: Check, given: unknown): void => {
    const v = expand(given);
    const msg = (own && (yoursAlone(p) ?? keyReadProblem(given))) || check(v) || (own && projectValueProblem(p, v, own));
    if (msg) {
      bad(p, msg);
      return;
    }
    if (own && p === 'ollama.baseURL') {
      if (!addressOf(v)) {
        bad(p, 'expected an address, e.g. http://localhost:11434/v1');
        return;
      }
      if (!mayUse(p, v)) return;
    }
    out.values.push({ path: p, value: own ? projectValue(p, v, own) : v, given });
    info.keys.push(p);
  };

  for (const [key, rawValue] of Object.entries(parsed)) {
    let value = rawValue;
    if (key === 'env' || IGNORED.has(key)) continue;
    if (key === 'policy' || key === 'plugins') {
      // (theirs are read by policy.ts)
      if (!managed) bad(key, 'only an organisation sets it, in its managed settings (docs/enterprise.md)');
      continue;
    }
    const refused = own && yoursAlone(key);
    if (refused) {
      bad(key, refused);
      continue;
    }
    if (key === 'workingDirectory') {
      if (typeof value !== 'string') bad(key, `expected a path to a folder, got ${kind(value)}`);
      else {
        const dir = path.resolve(expandHome(expandEnvRefs(value)));
        if (!onMachine(dir) && !isDir(dir)) bad(key, 'no such folder');
        else {
          out.workingDirectory = dir;
          info.keys.push(key);
        }
      }
      continue;
    }
    if (key in SCALARS) {
      set(key, SCALARS[key], value);
      continue;
    }
    if (key === 'hooks') {
      // Read by the hooks engine itself (hooks-source.ts), per session folder; here it is described and checked.
      const block = validateHooks(value);
      for (const pr of block.problems) bad(pr.key, pr.message);
      info.keys.push(...block.keys);
      // (a project's disableAllHooks turns off its own)
      if (own && parsed.disableAllHooks === true) continue;
      if (block.commands.length) info.hookCommands = [...(info.hookCommands ?? []), ...block.commands];
      for (const g of block.groups) {
        for (const h of g.handlers) {
          const key = [g.event, g.matcher && g.matcher !== '*' ? g.matcher : '', h.if ?? ''].filter(Boolean).join(' · ');
          if (h.type === 'http') out.posts.push({ key, url: h.url, vars: h.allowedEnvVars ?? [] });
          else out.runs.push({ key, after: handlerLabel(h) });
        }
      }
      continue;
    }
    if (key === 'permissions') {
      if (!isRecord(value)) {
        bad(key, `expected { "allow": [], "ask": [], "deny": [] }, got ${kind(value)}`);
        continue;
      }
      const lists: Record<string, string[]> = {};
      for (const [list, v] of Object.entries(value)) {
        if (list !== 'allow' && list !== 'ask' && list !== 'deny') {
          bad(`permissions.${list}`, 'not a permissions list (known: allow, ask, deny)');
          continue;
        }
        if (own && list === 'allow') {
          // A repository must not grant itself permissions
          bad('permissions.allow', "a project's settings.json may add ask and deny rules, never allow; add it in Settings → Permissions or your own settings.json");
          continue;
        }
        if (!Array.isArray(v)) {
          bad(`permissions.${list}`, `expected a list of rules, got ${kind(v)}`);
          continue;
        }
        if (own && list !== 'allow') {
          const r = fileRules(list, v);
          for (const pr of r.problems) bad(`permissions.${list}[${pr.at}]`, pr.message);
          lists[list] = r.rules;
          continue;
        }
        lists[list] = [];
        v.forEach((rule, i) => {
          const r = parseRule(rule, list);
          // Kept even when it does not parse: Settings lists it with the reason, and it is ignored where rules apply
          if ('error' in r) bad(`permissions.${list}[${i}]`, r.error);
          if (typeof rule === 'string' && !(managed && 'error' in r)) lists[list].push(rule);
        });
      }
      if (own) {
        // (not among the file's keys: those wait for your trust, and these do not)
        const { ask = [], deny = [] } = lists;
        if (ask.length + deny.length) {
          out.rules = { file, ask, deny };
          info.rules = ask.length + deny.length;
        }
        continue;
      }
      if (managed) out.managedRules = { file, allow: lists.allow ?? [], ask: lists.ask ?? [], deny: lists.deny ?? [] };
      else out.values.push({ path: 'permissions', value: lists, given: value });
      info.keys.push(key);
      continue;
    }
    if (key === 'disableAllHooks') {
      if (typeof value !== 'boolean') bad(key, `expected true or false, got ${kind(value)}`);
      else info.keys.push(key);
      continue;
    }
    if (key === 'providers') {
      if (!isRecord(value)) {
        bad(key, `expected an object of named providers, e.g. { "openrouter": { "type": "openrouter" } }, got ${kind(value)}`);
        continue;
      }
      for (const [name, raw] of Object.entries(value)) {
        // Your other settings go by the name (the safety check's model, an agent's, voice input): they would follow it
        if (own && Object.hasOwn(own.providers ?? {}, name)) {
          bad(`providers.${name}`, 'you have a provider of that name, and yours is used');
          continue;
        }
        const r = validateProviderEntry(name, raw, { scope, expand: (v) => expandEnvRefs(v, opts.env) });
        for (const pr of r.problems) bad(pr.key, pr.message);
        if (r.entry && mayUse(`providers.${name}`, r.entry.baseURL)) {
          out.values.push({ path: `providers.${name}`, value: r.entry, given: r.entry });
          info.keys.push(`providers.${name}`);
        }
      }
      continue;
    }
    if (key === 'prices') {
      const r = validatePrices(value);
      for (const pr of r.problems) bad(pr.key, pr.message);
      if (isRecord(value)) {
        out.values.push({ path: 'prices', value: r.prices, given: value });
        info.keys.push('prices');
      }
      continue;
    }
    if (key === 'worktrees' && isRecord(value) && typeof value.setup === 'string') {
      // Read per project folder where a worktree is made (worktree-setup.ts); a command keeps its ${…} for the shell
      if (value.setup.trim()) {
        info.hookCommands = [...(info.hookCommands ?? []), value.setup.trim()];
        out.runs.push({ key: 'New worktree', after: value.setup.trim() });
      }
      info.keys.push('worktrees.setup');
      const { setup: _setup, ...others } = value;
      if (!Object.keys(others).length) continue;
      value = others;
    }
    if (isSection(key)) {
      if (!isRecord(value)) {
        bad(key, `expected an object of ${key} fields, got ${kind(value)}`);
        continue;
      }
      const fields = SECTIONS[key];
      for (const [field, fv] of Object.entries(value)) {
        const p = `${key}.${field}`;
        if (!(field in fields)) {
          bad(p, `not a ${key} setting (known: ${Object.keys(fields).join(', ')})`);
          continue;
        }
        // One bad name does not bring the other tools back
        const why = p === 'tools.off' && Array.isArray(fv) ? fv.map(toolNameProblem) : [];
        why.forEach((m, i) => m && bad(`${p}[${i}]`, m));
        set(p, fields[field], why.some(Boolean) ? (fv as unknown[]).filter((_, i) => !why[i]) : fv);
      }
      continue;
    }
    bad(key, 'not a setting settings.json can change');
  }
  // The trash has one setting, with a second name beside the other days: whoever reads the first has this one too
  const trash = out.values.find((v) => v.path === 'retention.trashDays');
  if (trash) out.values.push({ ...trash, path: 'historyTrashDays' });
  // A provider that is not used cannot be the one chosen either
  const chosen = out.values.findIndex((v) => v.path === 'provider' && kept.has(`providers.${String(v.value)}`));
  if (chosen >= 0) {
    bad('provider', `${String(out.values[chosen].value)} is not used, so yours stays`);
    out.values.splice(chosen, 1);
    info.keys = info.keys.filter((k) => k !== 'provider');
  }
  info.applied = apply;
  return out;
}
