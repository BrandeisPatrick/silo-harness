// User hooks: the settings files' `hooks` block and its checks (config.ts), matchers and `if` rules (match.ts), running a
// command or HTTP handler (run.ts), the engine that fires and merges them (engine.ts) and Claude Code's tool names and
// inputs (tools.ts). settings-source.ts reads the settings files' hooks; setup.ts wires the engine into the app.
export { HOOK_EVENTS, hooksSchema, isHookEvent, OTHER_CLAUDE_EVENTS, validateHooks } from './config';
export { type FireContext, HookEngine, type HookOutcome, MOD_HOOK_TIMEOUT_MS, type ModHookReply, type ModHookSet } from './engine';
export { claudeToolInput, claudeToolName, nativeToolInput, toolMatchNames } from './tools';
