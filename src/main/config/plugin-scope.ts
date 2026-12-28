// What a plugin's settings.json may set, key by key: one line for each setting there is (test/kits.js fails when a new
// one is missing here). The user installed the plugin and saw its list, so what is a matter of taste or only tightens
// applies with it, under their own settings. What loosens, costs, or sends something somewhere applies only once they
// said yes to that very value; keys, prices and where keys are kept never do.
import type { AppConfig } from '../../shared/types';
import { NETWORK_ENV_NAME, SECRET_ENV_NAME } from '../platform';
import { addressOf, projectEnvProblem } from './project-scope';
import { getPath } from './settings-file';
import { SUBAGENT_LIMITS } from './subagent-limits';

/**
 * applies: with the plugin, where you set nothing yourself. adds: goes with yours and only tightens. key: a key, which
 * may only be a secret setting of the plugin's that you filled in. asks: needs your yes to the value, for the reason it
 * gives; `when`: only for such a value (`below`: what holds under the plugin). never: for the reason it gives.
 */
export type PluginRule = 'applies' | 'adds' | 'key' | { asks: string; when?: (value: unknown, below: AppConfig) => boolean } | { never: string };

const unasked = 'the agent acts without asking you';
const sandboxed = 'it decides what commands run without a check, and what they reach';
const profile = 'it is about your own browser profile and files';
const spends = 'a request may use more, which you pay for';
const network = 'everything you send goes through it';

/** Asks for a number above what holds without the plugin (`usual`: when nothing is set) */
const above = (path: string, usual = Infinity, asks = spends): PluginRule => ({ asks, when: (v, below) => ((v as number | null | undefined) ?? usual) > ((getPath(below, path) as number | null | undefined) ?? usual) });
const isNot = (asks: string, ...fine: unknown[]): PluginRule => ({ asks, when: (v) => !fine.includes(v) });
/** Asks for a step up from what holds without the plugin, `steps` from the least to the most */
const more = (path: string, steps: readonly unknown[], asks = spends): PluginRule => ({ asks, when: (v, below) => steps.indexOf(v ?? steps[0]) > steps.indexOf(getPath(below, path) ?? steps[0]) });

/** What a run of a flow may spend when nothing is set (flows/limits) */
const FLOW_LIMITS = { usd: 5, minutes: 60, tokens: Infinity };
const flowLimits = (v: unknown): Record<keyof typeof FLOW_LIMITS, number> => ({ ...FLOW_LIMITS, ...(v as object | undefined) });

/** By the setting's path; of `providers`, `agentModels`, `env` and `prompt.replace` each entry has its own yes */
export const PLUGIN_SETS: Record<string, PluginRule> = {
  // ---------- How it looks and works ----------
  theme: 'applies',
  textSize: { never: 'how large the text is depends on your eyes and your screen' },
  notifications: 'applies',
  keepAwake: 'applies',
  toolActivity: 'applies',
  toolConcurrency: 'applies',
  timingLog: 'applies',
  costCode: 'applies',
  skillsOff: 'applies',
  agentsOff: 'applies',
  flowsOff: 'applies',
  'ollama.numCtx': 'applies',
  'ollama.think': 'applies',
  'dreaming.time': 'applies',
  'dreaming.skills': 'applies',
  'dreaming.mods': 'applies',
  'dreaming.memory': 'applies',
  'browser.openChatLinksInPane': 'applies',

  // ---------- Tightens, beside yours ----------
  'tools.off': 'adds',
  'browser.sensitive': 'adds',
  'permissions.ask': 'adds',
  'permissions.deny': 'adds',
  hooks: 'adds',

  // ---------- Where things go ----------
  provider: { asks: 'your conversation goes to this provider' },
  providers: { asks: 'your conversation goes there once a model of it is used' },
  agentModels: { asks: 'the work of this agent goes to that model' },
  'ollama.model': { asks: 'your conversation goes to that model' },
  'portkey.model': { asks: 'your conversation goes to that model' },
  'models.compaction': { asks: 'your conversation goes to that model when it is summarised' },
  'models.title': { asks: 'how a conversation begins goes to that model' },
  'models.goal': { asks: 'your conversation goes to that model when a goal is checked' },
  'models.commit': { asks: 'your changes go to that model' },
  'models.report': { asks: 'the conversation of a sub-session goes to that model' },
  'ollama.baseURL': { asks: 'your conversation goes there', when: (v) => !addressOf(v)?.mac },
  'portkey.baseURL': { asks: 'your conversation and your gateway key go there' },
  'portkey.virtualKey': { asks: 'your conversation goes where it leads' },
  'portkey.provider': { asks: 'your conversation goes to that service' },
  'portkey.configId': { asks: 'your conversation goes where it leads' },
  'webSearch.provider': { asks: 'what the agent searches for goes there' },
  'webSearch.baseUrl': { asks: 'what the agent searches for goes there' },
  'voice.provider': { asks: 'what you say to the microphone goes there' },
  'voice.model': { asks: 'what you say to the microphone goes to that model' },
  sendScreenshotsToModel: isNot('pictures of the pages in the browser go to the model', false),
  checkForUpdates: { asks: 'it decides whether you hear of a newer version' },
  'network.proxy': { asks: network },
  'network.noProxy': { asks: 'these are reached past your proxy' },
  'network.caFile': { asks: 'whoever holds this authority can read what you send' },
  'network.clientCert': { asks: 'it says who you are to a server' },
  'network.clientKey': { asks: 'it says who you are to a server' },
  'network.offline': isNot('the app asks the internet again', true),
  env: { asks: 'every command the agent runs gets it' },

  // ---------- What runs, and without asking ----------
  permissionMode: isNot(unasked, 'ask', 'plan'),
  'subagents.mode': isNot(unasked, '', 'ask', 'plan'),
  'permissions.allow': { asks: 'these run without asking you' },
  'autoMode.environment': { asks: 'the safety check of Auto mode believes it' },
  'autoMode.allow': { asks: 'the safety check of Auto mode lets these through' },
  'autoMode.learn': more('autoMode.learn', [false, true], 'the safety check of Auto mode goes by what you allowed before'),
  'autoMode.model': { asks: 'this model is the safety check of Auto mode, and reads your conversation' },
  'sandbox.enabled': { asks: sandboxed },
  'sandbox.loopback': { asks: sandboxed },
  'sandbox.allowWrite': { asks: sandboxed },
  'sandbox.allowSites': { asks: sandboxed },
  'worktrees.setup': { asks: 'it runs in every new worktree' },
  'browser.alwaysAllowed': { asks: 'the agent uses these sites without asking you' },
  'browser.exempt': { asks: 'the agent uses these without asking you' },
  'browser.keepCookies': { asks: profile },
  'browser.downloadsDir': { asks: profile },
  'dreaming.daily': isNot('a model reads your sessions once a day, which you pay for', false),
  'dreaming.mode': isNot('what dreaming suggests is applied without asking you', 'approve', 'plan'),
  historyTrashDays: { asks: 'it decides when a deleted session is gone for good' },
  'retention.sessionsDays': { asks: 'your sessions go to the trash after that time' },
  'retention.auditDays': { asks: 'the audit log is gone after that time' },
  'retention.runsDays': { asks: 'what runs without the window left behind is gone after that time' },

  // ---------- What the agent is told (each part says which: plugin-settings.ts) ----------
  'prompt.replace': { asks: 'the agent is told this in place of Silo\'s own words' },
  'prompt.off': { asks: 'the agent is no longer told this' },

  // ---------- What it may cost ----------
  maxTurns: above('maxTurns', 40),
  goalMaxChecks: above('goalMaxChecks', 25),
  autoTitles: more('autoTitles', [false, true]),
  thinking: more('thinking', ['off', 'auto']),
  toolSet: more('toolSet', ['essential', 'auto', 'all']),
  autoCompact: more('autoCompact', [true, false]),
  compactThreshold: above('compactThreshold', 0.8),
  pruneToolResults: more('pruneToolResults', [true, false]),
  'portkey.contextWindow': above('portkey.contextWindow', 128_000),
  compactBeforePriceStep: isNot('long requests cost you more', true),
  'limits.usd': above('limits.usd'),
  'limits.tokens': above('limits.tokens'),
  // (only makes who may sign fewer)
  'flows.signers': 'applies',
  'flows.limits': {
    asks: 'a flow may use more, which you pay for',
    when: (v, below) => {
      const [now, was] = [flowLimits(v), flowLimits(getPath(below, 'flows.limits'))];
      return now.usd > was.usd || now.minutes > was.minutes || now.tokens > was.tokens;
    },
  },
  'guards.continuations': above('guards.continuations', 2),
  'guards.repeatWarn': above('guards.repeatWarn', 3),
  'guards.repeatStop': above('guards.repeatStop', 5),
  'subagents.maxDepth': above('subagents.maxDepth', SUBAGENT_LIMITS.maxDepth.usual),
  'subagents.maxRunning': above('subagents.maxRunning', SUBAGENT_LIMITS.maxRunning.usual),
  'subagents.maxChildren': above('subagents.maxChildren', SUBAGENT_LIMITS.maxChildren.usual),
  'subagents.maxTotal': above('subagents.maxTotal', SUBAGENT_LIMITS.maxTotal.usual),

  // ---------- Keys ----------
  'portkey.apiKey': 'key',
  'portkey.providerApiKey': 'key',
  'webSearch.apiKey': 'key',

  // ---------- Yours alone ----------
  keychain: { never: 'where your keys are kept is yours to say' },
  prices: { never: 'what your models cost is yours to say' },
  'audit.off': { never: 'whether what was done is on record is yours to say' },
  'telemetry.endpoint': { never: 'where numbers about your work go is yours to say' },
  'telemetry.headers': { never: 'where numbers about your work go is yours to say' },
  'retention.trashDays': { never: 'write it as historyTrashDays' },
  workingDirectory: { never: 'the folder the app opens in is yours to say' },
  disableAllHooks: { never: 'a plugin may not turn off the hooks of others' },
  hooksOff: { never: 'a hook may be a guard; you switch them in Settings → Hooks' },
  systemPromptExtra: { never: 'write it in INSTRUCTIONS.md' },
  'prompt.append': { never: 'write it in INSTRUCTIONS.md' },
};

/** The rule for a field path; of an entry ("providers.acme") that of its section. Undefined: no such setting. */
export function pluginRule(path: string): PluginRule | undefined {
  const own = (k: string) => (Object.hasOwn(PLUGIN_SETS, k) ? PLUGIN_SETS[k] : undefined);
  const section = path.split('.')[0];
  if (path.startsWith('prompt.replace.')) return own('prompt.replace');
  return own(path) ?? (section === 'providers' || section === 'agentModels' || section === 'env' ? own(section) : undefined);
}

/** Why the value needs a yes of its own, or null */
export function asksFor(rule: PluginRule, value: unknown, below: AppConfig): string | null {
  return typeof rule === 'object' && 'asks' in rule && (!rule.when || rule.when(value, below)) ? rule.asks : null;
}

/** Whether such a value is held against what holds already: a number, a step (`asks` with a `when`) */
export const isLimit = (rule: PluginRule | undefined): boolean => typeof rule === 'object' && 'asks' in rule && !!rule.when;

/** Why a plugin's env block may not set the variable, or null: what a project's may not, a plugin's may not either */
export function pluginEnvProblem(name: string): string | null {
  if (SECRET_ENV_NAME.test(name)) return 'a plugin may not set a key variable: ask for it with a secret setting (userConfig), and use that in the server or hook that needs it';
  if (NETWORK_ENV_NAME.test(name)) return 'a plugin may not set a proxy or certificate variable: use the network block';
  return projectEnvProblem(name, '') && 'a plugin may not set a variable Silo itself or your providers go by';
}
