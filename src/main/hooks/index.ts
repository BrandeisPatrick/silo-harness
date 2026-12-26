// User hooks: the settings files' `hooks` block and its checks (config.ts), matchers and `if` rules (match.ts), running a
// command or HTTP handler (run.ts), the engine that fires and merges them (engine.ts) and Claude Code's tool names and
// inputs (tools.ts), and the hooks of another tool's file for a copy (copy.ts). portable.ts has the open plugin format's hooks. config/hooks-source.ts reads the settings files' hooks; setup.ts wires the engine into the app.
export { handlerLabel, HOOK_EVENTS, type HookHandler, type HooksBlock, hooksSchema, isHookEvent, OTHER_CLAUDE_EVENTS, TOOL_EVENTS, validateHooks } from './config';
export { type FoundHook, hookNames, hooksIn, withHooks } from './copy';
export { type FireContext, HookEngine, type HookOutcome, type HooksInEffect, type HooksInTry, MOD_HOOK_TIMEOUT_MS, type ModHookReply, type ModHookSet, type SettingsHookSet } from './engine';
export { matcherMatches } from './match';
export { validatePortableHooks } from './portable';
export { type HookPlugin, type HookStart, hookStart, sentVars } from './run';
export { claudeToolInput, claudeToolName, nativeToolInput, toolMatchNames } from './tools';
