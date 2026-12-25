// Where the app's data lives, environment overrides, JSON files, a file's bytes as text and back, the login shell's PATH, secret masking and scrubbing, a sign-in's way back from
// the browser, the way to the network (network.ts, with its certificates, words and fetch beside it), git for what a link points at, and the field checks settings are validated with. A leaf: it imports nothing else in src/main, and loads electron only when trashItem runs.
export { between, bool, type Check, describe, envName, headerMap, httpUrl, intBetween, type JsonSchema, kind, nonEmpty, nonNegative, oneOf, positive, positiveInt, str, stringList, stringMap, timeOfDay } from './checks';
export { ENV_NAME, envOf, expandEnvRefs, SECRET_ENV_NAME, withEnv, withEnvKept } from './env';
export { editFrontmatter, type FmValue, parseFrontmatter } from './frontmatter';
export { isRecord, num, parseArgs } from './json';
export { readJson, sweepTemps, writeJsonAtomic } from './json-file';
export { dropSecret, dropSpaceKeys, forgetKeychain, keepSecret, keyChanged, keychainName, keychainOn, keychainProblem, onKeyChange, primeKeychain, secretValue } from './keychain';
export { homes, localPart, machinePath, type MachinePath, noteHome, onMachine, shownPath, validHost } from './machine-path';
export { loginPath } from './login-path';
export { headerVarName, maskedConfig, VAR_REF } from './mcp-values';
export { bundledDefaultsPath, CONFIG_DIR_NAME, configDir, configDirOverride, defaultWorkDir, envVar, OLD_CONFIG_DIR_NAME, OLD_PROJECT_DIR_NAME, outerConfigDir, PROJECT_DIR_NAME, projectConfigDir, spaceFolder, spaceName, spacesDir, tilde } from './paths';
export { SignInRefused, startCallbackListener } from './oauth-callback';
export { envProxy, exceptions, exempt, forNode, isLoopback, isOffline, NETWORK_ENV_NAME, networkEnv, networkSettings, noProxyCheck, fileCheck, offlineIsTheirs, offlineWhy, offlineWords, parseProxy, proxyAuth, proxyCheck, proxyInUse, proxyLogin, shownProxy, useNetwork, useSystemProxy, type Way, waysTo, windowProxy } from './network';
export { inWords, netFetch, networkMessage, openSocket, proxyHeaders, reachMessage, seeHost } from './network-fetch';
export { gitHint, gitNetwork, proxyEnv } from './network-git';
export { clientCert, extraCa } from './network-tls';
export { NetworkError, networkCause, proxyName } from './network-words';
export { checkOption, fillForModel, OPTION_REF, optionTexts, optionValue, type OptionValues, optionVar, readOptions, unsetOptions } from './plugin-options';
export { isGitUrl, safeGit } from './safe-git';
export { asRefusal, refusalIn } from './refusal';
export { hideKnown, remember, scrub } from './secrets';
export { createSpace, currentSpace, dataDir, enterSpace, findSpace, forASecond, inOtherSpace, listSpaces, otherSpaceFolders, outerDataDir, outsideSpaces, readOnlyHere, readSpace, SPACE_COLOURS, SPACE_SHARES, spaceAsked, spaceDataDir, SpaceError, spaceGitEnv, spaceNameProblem, tempDir, userFolders } from './space';
export { noteRunning, runningIn } from './space-running';
export { type AllowedSite, isThisMac, parseSite, siteFor, sitesOf } from './sites';
export { appClosed, stoppedBy } from './stopped';
export { allCrlf, asCrlf, BOM, decodeText, encodeText, isBinary, type TextEncoding } from './text-file';
export { trashCopy, trashItem, trashStandIn } from './trash';
export { projectFolder, worktreeOf, type WorktreePath, WORKTREES_DIR } from './worktree-path';
