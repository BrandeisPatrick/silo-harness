// config.json and the settings files: the stored config, its defaults and its normalising (config.ts), the settings
// files layered over it and their checks (settings.ts), the provider types and their entry checks (provider-presets.ts),
// the settings files' hooks (hooks-source.ts), what Claude Code's own settings files forbid (claude-settings.ts) and what of them is taken by hand (claude-copy.ts), what was agreed to for a project in a copy of it (as-in.ts) and Full reset and Reset settings (reset.ts). setup.ts answers Settings;
// carry-over.ts (with migrate.ts), one-window.ts and reset-at-launch.ts run first at launch, imported by the entry directly.
export { agreedInCopy, type CopyOf, inCopy, rulesAsIn } from './as-in';
export { claudeCopies } from './claude-copy';
export { claudeRows } from './claude-settings';
export { baseConfig, bundledProviders, DEFAULT_DREAMING, loadConfig, normalizeConfig, normalizeDreaming, readStoredConfig, saveConfig, withRecentDir } from './config';
export { hooksOfPlugin, SettingsHooks } from './hooks-source';
export { hookRefused, serverRefused } from './starts';
export { policy } from './gates';
export { FEATURES, gateRequired, type HookWhat, LOOK_MS, type McpWhat, type PolicyAction, type RequiredPlugin, type UseKind, WHO } from './policy';
export { managedValue, mostDays, readManagedSettings, toolsTaken, withManaged } from './managed';
export { listPriced, longPrice, ownPrice, priced, type Rates, ratesFor, tableEntry } from './prices';
export { managedText } from './managed-file';
export { covers, mcpText, sampleOf, UNLISTED, type UseThing } from './policy-lists';
export { pluginEnvProblem, pluginRule } from './plugin-scope';
export { agreeTo, belowPlugin, hasSettings, limitsOf, pluginLayer, type PluginValue, readPluginSettings, setBy, textOf } from './plugin-settings';
export { namedModel, PRESETS, PROVIDER_TYPES, providerNameProblem, providerNames, validateProviderEntry } from './provider-presets';
export { envChanges } from './env-changes';
export { finishReset, keepsLog, resetNotices, setupReset } from './reset';
export { ACCOUNT, accountsFor, type Signers } from './signers';
export { TEXT_SIZES } from './settings-file';
export { SUBAGENT_LIMITS, subagentLimits, subagentMode } from './subagent-limits';
export { worktreeSetupOf } from './worktree-setup';
export { checkSetting, contentHash, type EnvOwner, SECRET_FIELDS, settableFields, SettingsLayer, settingsLayer, trustKey, userSettingsPath } from './settings';
