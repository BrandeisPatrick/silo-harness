// What a command or a write may do: the shell guard (command-guard.ts, which reads a command with shell-line.ts, its
// paths with paths.ts and plain reads with read-only.ts and aws.ts), the permission rules (rules.ts), what always asks
// in Auto mode (auto-rules.ts) and the shell sandbox with its profile (sandbox.ts, sandbox-profile.ts).
export { actionDetails, actionKey, actionLine, allowedNote, alwaysAskReason, AUTO_NOTE_PREFIX, blockedReason, blockedResult, PAUSE_IN_A_ROW, PAUSE_TOTAL, UNAVAILABLE_REASON } from './auto-rules';
export { commandWritesRuleFile, guardCommand, guardWrite } from './command-guard';
export { commandIn, isHomeScanRoot, isSecretPath, judgedCommand, protectedWrite, PROTECTED_REASONS, SCAN_REASON, setAppDataDir, shellStart, writesRuleFile } from './paths';
export { isReadOnlyCall, isReadOnlyCommand } from './read-only';
export { bashAllow, BASH_TOOLS, cardRules, compileRules, deniedByRule, EDIT_TOOLS, globSource, mcpRuleMatches, normalizeStoredRules, parseRule, pathAllow, realPath, ruleVerdict, storedLists } from './rules';
export { BLOCK_KIND_WORDS, brokenProfile, deniedPorts, detectBlock, outputLines, probeSandbox, profileFor, realish, SANDBOX_EXEC, sandboxableFolder, sandboxEnv, sandboxHostNow, sandboxSettings, sandboxWord, skipsSandbox } from './sandbox';
export { escapeRegex, type Profile, sandboxArgs } from './sandbox-profile';
export { allSimpleCommands, programsOf, readsWhole, splitCommands, unreadReason } from './shell-line';
export { commandArgv, words, writtenAlone } from './shell-words';
