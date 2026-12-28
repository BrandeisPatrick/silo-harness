// Which model service and how one call to it goes: the providers and the window's copy of the config (providers.ts),
// where keys are saved (provider-keys.ts) or which command prints one (key-command.ts), Ollama's native API (ollama.ts), the context window (context-window.ts) and
// what a local server says it is (local-window.ts), one model call with its fallbacks (complete.ts; Anthropic's native API in anthropic.ts, effort.ts, gateway-cache.ts), a
// ChatGPT plan's sign-in (chatgpt.ts) and transport (responses.ts), retries (retry.ts), error words (errors.ts),
// streaming progress (progress.ts), one-shot questions (ask.ts) and the model each goes to (purpose.ts), speech to text (voice.ts) and what calls
// cost (cost.ts, calls.ts). setup.ts answers the providers.* RPCs and /cost.
export { agentModel } from './agent-model';
export { mustAllow, notAllowed } from './allowed';
export { isNativeAnthropic, nativeError, nativeUsage, type ThinkingMode, thinkingModeOf, withoutNative } from './anthropic';
export { askNative, askText, CACHE_MIN_CHARS, leastThinking, type LeastThinking, type NativeMessage, systemText } from './ask';
export { CALL_PURPOSES, formatUsd, logModelId } from './calls';
export { useChatGptFile } from './chatgpt';
export { complete, type CompletionHost, mergeUsage, noToolsNotice, type RawUsage, type Reply, uniqueCallIds, usageOf } from './complete';
export { allGroupsUpFront, type CompactPoint, compactPoint, contextLimit, essentialToolsOnly, windowPoint } from './context-window';
export { type CallInfo, callRecord, callSource, type CallSource, chargeSession, joinRequest, requestCost, runCost, type SessionCost, startRequest, startRunTally, summarize, takeRunTally } from './cost';
export { errorLine, errorMessage, providerError, providerErrorMessage } from './errors';
export { cacheShape, checkCacheFields, isFieldRefusal, refusedCacheFields } from './gateway-cache';
export { learnWindow, servesLocally } from './local-window';
export { notAsked, offered, sameModel, wrongModel } from './offered';
export { contextSize, ollamaChat, ollamaComplete, type ToolCall, type Usage } from './ollama';
export { acceptFromWindow, activeModel, effortOf, inTerminal, isOllama, listModels, listOllamaModels, listProviders, makeClient, modelCapabilities, ollamaModel, ollamaOf, providerCatalog, providerNames, providerView, resolveProvider, testProvider, windowConfig, withModel } from './providers';
export { editUserSettings, keepTypedKeys, setIn } from './provider-keys';
export { askFor, modelProblems, purposeConfig } from './purpose';
export { isConnectionError, MAX_ATTEMPTS, retryTiming } from './retry';
export { modelOf, sessionConfig } from './session-model';
export { transcribe, VOICE_SECONDS, voiceService, voiceServices } from './voice';
