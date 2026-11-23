// What a command or a write may do: the shell guard (guard.ts), the permission rules (rules.ts), what always asks in
// Auto mode (auto-rules.ts) and the shell sandbox with its profile (sandbox.ts, sandbox-profile.ts).
export { actionDetails, actionKey, actionLine, allowedNote, alwaysAskReason, AUTO_NOTE_PREFIX, blockedReason, blockedResult, PAUSE_IN_A_ROW, PAUSE_TOTAL, UNAVAILABLE_REASON } from './auto-rules';
export { commandArgv, commandIn, commandWritesRuleFile, guardCommand, guardWrite, isHomeScanRoot, isReadOnlyCall, isReadOnlyCommand, isSecretPath, judgedCommand, programsOf, protectedWrite, PROTECTED_REASONS, SCAN_REASON, setAppDataDir, shellStart, splitCommands, words, writesRuleFile } from './guard';
export { bashAllow, BASH_TOOLS, cardRules, compileRules, deniedByRule, EDIT_TOOLS, mcpRuleMatches, normalizeStoredRules, parseRule, pathAllow, ruleVerdict, storedLists } from './rules';
export { BLOCK_KIND_WORDS, brokenProfile, deniedPorts, detectBlock, outputLines, probeSandbox, profileFor, realish, SANDBOX_EXEC, sandboxableFolder, sandboxEnv, sandboxHostNow, sandboxSettings, sandboxWord, skipsSandbox } from './sandbox';
export { escapeRegex, type Profile, sandboxArgs } from './sandbox-profile';
