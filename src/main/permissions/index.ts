// What a command or a write may do: the shell guard (command-guard.ts, which reads a command with the one reader of shell
// text in shell-quotes.ts, shell-commands.ts, shell-words.ts and shell-line.ts, the line's own functions and
// variables with shell-functions.ts and shell-values.ts, its paths with paths.ts and the links below them with links.ts; the ways into
// another space with space-guard.ts and silo-guard.ts, plain reads with read-only.ts and aws.ts, and what a repository
// makes of one with repo-programs.ts), the permission rules (rules.ts; rule-offer.ts for what a card may offer; read-rules.ts for the many paths of a search, claude-rules.ts for those of Claude Code's own files), what always asks in Auto mode (auto-rules.ts), what
// acts outside the folder (outward.ts), the shell sandbox with its profile (sandbox.ts, sandbox-profile.ts) and the permission modes in order (modes.ts).
export { actionDetails, actionKey, actionLine, allowedNote, alwaysAskReason, AUTO_NOTE_PREFIX, blockedReason, blockedResult, PAUSE_IN_A_ROW, PAUSE_TOTAL, UNAVAILABLE_REASON } from './auto-rules';
export { guardCommand, guardWrite, ruleFileReason } from './command-guard';
export { isPermissionMode, looser, modeNamed, modeWords, narrower } from './modes';
export { actsOutward, NOT_KNOWN } from './outward';
export { commandIn, isHomeScanRoot, isSecretPath, judgedCommand, leadsOut, leadsToSecret, protectedWrite, PROTECTED_REASONS, reachesSpace, SCAN_REASON, setAppDataDir, shellStart, SIGN_REASON, SPACE_REASON, writesRuleFile } from './paths';
export { isReadOnlyCall, isReadOnlyCommand, readsUnknown } from './read-only';
export { signsForPerson } from './silo-guard';
export { type ReadRules, readRules } from './read-rules';
export { asking, cdStays, namesMore, type Offer, offerKey, offerOf, offerRule, offersFor, offerWords, wholeText } from './rule-offer';
export { type RepoProgram, repoPrograms } from './repo-programs';
export { askedByRule, bashAllow, BASH_TOOLS, cardRules, compileRules, deniedByRule, EDIT_TOOLS, fileRules, globSource, mcpRuleMatches, normalizeStoredRules, opaqueCommand, parseClaudeRule, parseRule, pathAllow, realPath, refusesWhole, rulesOfTool, type RuleVerdict, ruleVerdict, storedLists } from './rules';
export { fromClaude } from './claude-rules';
export { holdsSpaces } from './space-guard';
export { BLOCK_KIND_WORDS, brokenProfile, deniedPorts, detectBlock, outputLines, probeSandbox, profileFor, realish, SANDBOX_EXEC, sandboxableFolder, sandboxEnv, sandboxHostNow, sandboxSettings, sandboxWord, siteBlock, skipsSandbox } from './sandbox';
export { escapeRegex, type Profile, sandboxArgs } from './sandbox-profile';
export { oneLook } from './disk';
export { allSimpleCommands, hereTexts, NOT_READ, programsOf, readsWhole, splitCommands, UNREAD_RULE, unreadReason } from './shell-line';
export { commandArgv, words, writtenAlone } from './shell-words';
