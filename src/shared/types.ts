// Types shared by the main process, preload and renderer.

export type { ApprovalScope, AutoModeConfig, BlockKind, BrowserCardInfo, FileRules, ManagedRules, PermissionLists, PermissionMode, ProjectRules, RuleEntry, RuleList, RulesApi, SandboxConfig, SandboxMark, SandboxWord, StoredRules } from './permissions';
export type { ChatGptAccounts, EffortInfo, EffortLevel, ModelCapabilities, ModelPrice, NamedProviderConfig, OllamaConfig, PortkeyConfig, ProviderKind, ProvidersView, ProviderType, ProviderView, WebSearchConfig } from './providers';
export type { McpApi, McpCallNames, McpOAuthConfig, McpScope, McpServerConfig, McpServerInfo, McpServerOptions, McpStatus, McpToolInfo } from './mcp';
export type { AgentInfo, ArtifactInfo, ArtifactKind, ArtifactsApi, ChangeDiff, ChangeEntry, ChangePart, ChangesApi, CommandInfo, CommandResult, FileChange, FileHit, FileHunk, FilesApi, InstructionsApi, SkillInfo, SkillsApi, TerminalApi, TerminalTabInfo, TrackedLines, TrackedPart } from './workspace';
export type { CompactionInfo, ContextInfo, ErrorHelp, FilesBack, ImageAttachment, MessageOrigin, PlanApi, PlanInfo, QuestionAnswer, QueuedMessage, RewindResult, SessionGoal, SendResult, SessionAgent, SessionMeta, SessionModel, SessionNote, SessionOrigin, SessionsApi, SessionStatus, TaskItem, TranscriptItem, UserQuestion } from './session';
export type { Draft } from './drafts';
export type { AgentEvent, ApprovalItem, CheckVerdictWord, FailKindWord, LiveState, RetryInfo, RunEndReason } from './events';
export type { AppConfig, ModelPurpose, PromptChanges, SubagentLimits } from './config';
export type { RefusedAction, SiloEachEvent, SiloEachOptions, SiloEachResult, SiloFlowEvent, SiloFlowOptions, SiloFlowResult, SiloRunEvent, SiloRunOptions, SiloRunResult } from './run';
export type { SiloHarnessApi } from './window-api';
// The Browser pane's state shapes live in browser.ts (tabs, popups, the config section); kept here for the imports.
export type { Bounds, BrowserState, TabState, PopupState, BrowserConfig } from './browser';
