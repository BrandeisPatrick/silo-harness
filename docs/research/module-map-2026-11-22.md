# Module map and staged move plan, 2026-11-22 (next at 0.21.0, refreshed against lean)

A design by a planning agent, read-only; nothing was changed. Drawn on `next` at 0.21.0 (c9bca37); refreshed on 2026-11-22 against `lean` at cd3480b (S0, whose src is eb0c425's). Line numbers, sizes and names are for cd3480b; where the map disagreed with the code, the code won.

## Silo Harness module map and staged move plan

I changed nothing in the repo. I read `next` at 0.21.0. The import graphs, cycles and front-door names below come from scanning every `import`/`export` in `src/` with read-only `node -e` one-liners. I recomputed the cycle results under the proposed map. The refresh recomputed them on `lean` with S0's scanner (the one `test/modules.js` uses), and line numbers are for `lean` at cd3480b.

Some sizes have moved since the brief:

| File | lean (cd3480b) | 0.21.0 | Brief |
|---|---|---|---|
| `agent.ts` | 2,826 | 2,859 | 2,816 |
| `renderer.ts` | 2,464 | 2,504 | 2,464 |
| `mods-host.ts` | 1,727 | 1,736 | 1,734 |
| renderer `tools.ts` | 1,170 | 1,179 | 1,174 |
| `shared/types.ts` | 1,106 | 1,112 | 1,089 |

`lean` has 30 commits since 0.21.0 (55a5d51 to eb0c425, then S0): dead code, IPC and exports removed, and each small helper given one home. It adds three files: `src/main/json-file.ts` (readJson, writeJsonAtomic, sweepTemps), `src/main/secrets.ts` (remember, scrub; it replaced providers.ts's scrubSecrets and mcp-auth.ts's redactSecrets) and `src/main/agent/ask.ts` (askText, the one-shot helper). `json.ts` now also holds parseArgs (out of agent.ts) and num, `paths.ts`'s tildeLabel is now tilde, and formatBytes moved from artifacts.ts to tools/types.ts (§2 #8). The map below uses these names.

---

### 1. Module map

**Shape of every module.**
- `index.ts` is the front door: explicit `export { … } from './x.js'` lines only, no `export *`, no logic.
- An optional `setup.ts` holds the `setupX(app)` wiring and anything that imports `electron`. Only `src/main/index.ts` and other `setup.ts` files may import it.
- Inner files import siblings directly and never their own `index.ts`. This avoids partly loaded CommonJS barrels.
- Keep basenames when moving, so git follows renames.

#### src/main: 20 modules, plus `index.ts` (the entry, stays)

| Module | Owns | Files that move in (→ new name only where it changes) | Front door (main names; count used from outside today) |
|---|---|---|---|
| platform | Leaf: where data lives, env overrides, JSON files, secret masking and scrubbing, field checks. Imports nothing in src/main outside its own files (secrets.ts imports nothing at all); never loads electron at load time | paths, env, json, json-file, secrets, checks, frontmatter, trash, mcp-values | configDir, projectConfigDir, configDirOverride, defaultWorkDir, bundledDefaultsPath, tilde, envVar, ENV_NAME, SECRET_ENV_NAME, expandEnvRefs, isRecord, num, parseArgs, readJson/writeJsonAtomic/sweepTemps, remember, scrub, maskedConfig, parseFrontmatter, trashItem, the check builders (45) |
| permissions | What a command or write may do: shell parsing, protected and secret paths, read-only recognition, permission rules, Auto-mode rule words, sandbox profile | guard (split, §3), agent/rules, agent/auto-rules, sandbox/index → sandbox.ts, sandbox/profile → sandbox-profile.ts | guardCommand, guardWrite, protectedWrite, isSecretPath, isReadOnlyCall, splitCommands, programsOf, setAppDataDir, parseRule, ruleVerdict, normalizeStoredRules, cardRules, AUTO_NOTE_PREFIX, actionLine, sandboxArgs, sandboxEnv, detectBlock, probeSandbox (60: wide, because it is the security policy) |
| hooks | User hooks: schema, matching, running, hook tools | hooks/{config,engine,match,run,tools}; hooks.ts → hooks/setup.ts | HookEngine, validateHooks, hooksSchema, HooksBlock, SettingsHookSet, HOOK_EVENTS, ModHookSet (18) |
| workspace | What the app reads in the project: instructions, skills, @-mention files, git changes | instructions, skills, files, mentions, changes, tools/skill → skill-tool.ts | loadInstructions, instructionsPrompt, appendInstruction, loadSkills, skillsPrompt, toInfo, skillTool, searchFiles, expandMentions, mentionedPaths, listChanges, diffOf, revertChange (24) |
| tools | The Tool contract, tool groups and the agent's own tools: files, shell, plan, tasks, ask_user, next_step, Terminal tabs and the PTYs behind them | tools/{types,groups,next-step,ask-user,plan,tasks,fs,shell,index}; terminal.ts → tools/terminal-manager.ts; tools/terminal; PROPOSAL_TOOLS and PROPOSAL_ID_RE (from dreaming/names) → tools/proposals.ts | Tool, ToolContext, ToolResult, toSpec, truncate, formatBytes, GroupId, LOAD_TOOLS, TOOL_GROUPS, nextStepOrNull, the core tool objects, TerminalManager, terminalTools |
| mcp | MCP servers | mcp (split, §3), mcp-auth, mcp-names | McpManager, PROJECT_FILE, FileTokenStore, loginPath, withMcpNames |
| outputs | What the agent hands the user: artifacts (the artifact:// server), shown images, PR and document chat cards | artifacts, images/*, chat-cards/*, tools/artifact, tools/image; images.ts + chat-cards.ts → setup.ts | ArtifactStore, ARTIFACT_SCHEME, serveArtifactRequest, kindLabel, imagesByCall |
| browser | The Browser pane's main-process side and the browser_* tools | browser/*; feature.ts → setup.ts; tools/browser → browser/tools.ts | BrowserController, SessionTabs, browserSession, zoomMenuItems, browserTools, READ_ONLY_BROWSER_TOOLS, siteDecision; in setup: setupBrowser, openChatLink |
| config | config.json and the settings files: normalise, layer, validate, migrate, reset | config, settings, provider-presets, migrate, reset; hooks/settings-source → hooks-source.ts; DEFAULT_DREAMING (from dreaming/names); setup: settings-service, carry-over, reset-at-launch | loadConfig, saveConfig, readStoredConfig, normalizeConfig, normalizeDreaming, bundledProviders, SettingsLayer, settingsLayer, settableFields, SECRET_FIELDS, settingsSchema, PRESETS, PROVIDER_TYPES, validateProviderEntry |
| sessions | Session store and transcript model: messages, turns, compaction text, what the model sees | sessions, compact, agent/context-view → model-view.ts | Session, Msg, Turn, SessionStore, toMeta, toTranscript, rewindSession, displayText, plus the compaction helpers (61, mostly used by agent) |
| providers | Which model service, its client, one model call (OpenAI-compatible, Ollama, native Anthropic), retries, effort, cost, context window | providers, provider-keys, ollama, context-window, cost, calls, agent/{anthropic,complete,retry,effort,gateway-cache,errors,progress,ask}; setup: providers-service, cost-service | resolveProvider, makeClient, isOllama, activeModel, windowConfig, acceptFromWindow, contextLimit, complete, askText, usageOf, Usage, Reply, errorMessage, chargeSession (56) |
| web | web_fetch and web_search | web/*; tools/web → web/tools.ts | webTools, request, deadline |
| agent | The run loop and the runtime that runs sessions side by side, prompt, approvals, Auto-mode check, timing, titles | agent.ts (split, §3), runtime, titles, agent/{prompt,permissions,classifier,check-test,check-eval-actions,learned,schedule,perf,turn-guards}; allTools and builtInToolNames → agent/tool-set.ts; setup: auto-blocks, timing-service, context-service | Agent, SendOptions, PLAN_APPROVED_TEXT, SessionRuntime, MAX_RUNNING, allTools, plus the perf words (duration, failKindLabel, …) |
| remote | Phone page server | remote/*; remote.ts → setup.ts | createRemote |
| mods | Main-process side of mods | mods/*; mods.ts → mods/mods.ts plus setup.ts | readManifest, isInside, MOD_ID_RE, createMods; in setup: setupMods, MOD_SCHEME, MOD_SCHEME_PRIVILEGES, serveModRequest |
| app | The App contract and host, service interfaces, core IPC, update checker | app, services, ipc, updates | App, Disposer, Command, AppHost, createApp, the *Service types; in setup: registerCoreIpc, setupUpdates |
| history | Logs, search, trash, export, /report | history/*; history.ts and report-service → setup.ts | — |
| subagents | | subagents/*; subagents.ts → setup.ts | — |
| dreaming | | dreaming/* (names.ts is split away); dreaming.ts → setup.ts | — |
| schedules | | schedules/*; schedules.ts + power.ts → setup.ts | — |

The counts were recomputed on lean: the distinct names src files outside the module import from its files.

That is 20, above your 10–15. Twelve of the 20 already exist as folders or setup files. The new ones are platform, permissions, config, workspace, sessions, providers, outputs and app. If you want fewer, these merges keep the graph acyclic but mix concerns: hooks into permissions, web into browser.

**Where the cross-cutting pieces live:**

| Piece | Home |
|---|---|
| Config and settings | `config/` |
| Paths, env, json files, secrets, checks | `platform/` |
| The App contract and core IPC | `app/` |
| RPC types | `src/shared/rpc.ts` (unchanged) |
| The window-side RPC wrapper | renderer `rpc.ts` |
| Shared types | `src/shared` (§4) |

#### src/renderer: 11 modules, plus a fixed top level

**Stays at the top level, and why:**
- `renderer.ts` and `artifact-viewer.ts`, the two entries.
- The "kit": `dom`, `icons`, `highlight`, `markdown`, `rpc`, `bus`, `home`. Each file is its own front door.
- All `*.css`, `index.html` and `xterm-globals.d.ts`.

The artifact server serves only flat names. `artifacts.ts:23` lists `APP_FILES = artifact-viewer.js, markdown.js, highlight.js, dom.js, icons.js, styles.css`, and `:225` checks `parts.length === 2`. The build copies `src/renderer/*.css` flat, and `index.html` links the CSS in cascade order.

| Module | Owns | Files | Front door (main names) |
|---|---|---|---|
| widgets | Reusable controls | popover, confirm, diff, file-card, folder-row, strip-fit, shortcuts | openMenu, closeMenu, MenuItem, renderDiff, lineDiff, DiffRow, createFileCard, createFolderRow, fitStrip |
| composer | The chat bar's parts | composer, attachments, queue, mentions, slash-menu (+ composer-view, §3) | createAttachmentTray, createQueueList, createMentionPicker, appendWithMentions, attachmentLabel |
| mcp | MCP panel and MCP naming | mcp, mcp-model, mcp-labels, mcp-args, mcp-calls | createMcpPanel, mcpNames, mcpProblem, problemText, argsListHtml |
| tool-calls | Tool rows, their words, approval and question cards, and the task and artifact cards tools produce | tools (split), tool-labels, tool-activity, tool-groups, approvals, questions, tasks, artifacts | createToolCard, ToolCard, toolLabel, statusVerb, displayPath, linkPath, approvalTitle, activityWords, createApprovals, createTaskList |
| transcript | The message list | transcript, transcript-items, turn-fold(+model), session-messages, origin, reply-time, next-step, plan, chat-cards(+model), images, context | createTranscript, registerTranscriptItem, createTurnFold, createContextMeter, elapsedText |
| bars | Top bar chips, status line, connection banner, setup strip, update line | header, modes, effort, provider-view, status-line, connection, setup, update-line | createHeader, modeOf, MODES, activeProvider, createStatusLine, createConnection |
| side-pane | Pane strip, browser pane and bars, Diff, Terminal | side-pane, browser-pane, browser-bars, browser-find, new-tab-page, terminal, changes | createSidePane, createTerminalPane |
| sessions | Sidebar and session list | sidebar, sidebar-model, sessions-view | createSidebar, createSessionsView |
| mods | Mod host and the mod and look model | mods-host, mods/logic, plus §Mods and §Looks from settings/model (see §2) | createModsHost, ModPreviews, lookAttributes, LOOK_TABS, modTabs, lookSets |
| settings | Settings dialog | settings-page, rules, auto-blocked, settings/* | createSettingsPage, createRulesPanel, formatWhenAt, localToIso, matchesQuery |
| pages | Scheduled and Dreaming pages, proposal cards | pages, pages-model, scheduled-page, dreaming-page, dreaming | createScheduledPage, createDreamingPage |

---

### 2. Dependency direction

**Rules:**
- Value imports may only point to a module earlier in the order.
- Type-only imports may go in any direction (they are erased), but still only through `index.ts`.

```
main (each module may value-import only modules above it)
  platform
  permissions
  tools
  hooks, workspace, mcp, outputs, browser
  config
  sessions
  providers, web
  agent
  remote, mods
  app                (the App type is imported type-only by every feature)
  history, subagents, dreaming, schedules
  entry: src/main/index.ts (imports X/index.ts and X/setup.ts)

renderer
  kit → widgets → composer → mcp → tool-calls → transcript → bars → side-pane → sessions → mods → settings → pages → renderer.ts
```

**Cycles found today:**
- No cycles between files through value imports, in either main or renderer (checked with Tarjan's cycle search; since S0, `test/modules.js` check 5 checks it on every run).
- One cycle through type-only imports: 41 main files around `app.ts` (the App interface names SessionStore, SessionRuntime, McpManager, …). It is harmless and stays, because type imports are exempt from the direction rule. (The map said 28; S0's scanner finds 39 at 0.21.0, and on lean agent/ask.ts and agent/effort.ts join it.)
- One type cycle in shared: `types ↔ rpc, mods, history, subagents, providers`. §4 breaks it.

**Cycles the new folders would create, and how each is broken.** I verified that the module graphs have no cycles after these fixes. Rechecked on lean: with fixes 1–5 and 8 applied, every value import between main modules points up the order above; in the renderer (with #6's tool-calls module) the only import against its order is the one #7 removes.

| # | Cycle | Edges | Fix |
|---|---|---|---|
| 1 | config ↔ dreaming ↔ sessions | config.ts:8 → dreaming/names (DEFAULT_DREAMING); sessions.ts:13 → dreaming/names (PROPOSAL_*); dreaming/service:15,22 → config, sessions | Split the 12-line `dreaming/names.ts`: DEFAULT_DREAMING → config/, PROPOSAL_* → tools/proposals.ts |
| 2 | config ↔ hooks | settings.ts:30 → hooks/config; hooks/settings-source:7 → settings | settings-source → config/hooks-source.ts |
| 3 | sessions ↔ tools ↔ web | sessions.ts:15-16 → tools/groups, tools/next-step; tools/index (allTools) → tools/web:7 → agent/context-view (MODEL_RESULT_CHARS) → compact (context-view.ts:18) | allTools and builtInToolNames → agent/tool-set.ts (only agent.ts calls them); feature tools move into their features; context-view → sessions |
| 4 | browser ↔ its setup | browser/index.ts:5 re-exports setupBrowser from feature.ts, which imports settings | feature.ts → browser/setup.ts, removed from index |
| 5 | Not a cycle | providers.ts:15 → mcp-values would pull the whole MCP SDK into the `silo` command through the mcp barrel | mcp-values → platform |
| 6 | renderer transcript ↔ tool rows ↔ approvals | session-messages and turn-fold → tools, tool-activity; tools → artifacts, tasks, questions; approvals → tools | One `tool-calls/` module, with transcript above it |
| 7 | renderer mods ↔ settings | mods-host.ts:18 → settings/model (LOOK_TABS, MOD_TABS, isLookOnly, lookSetPatch, lookSets, modTabs, landingFor); settings/look-preview:12 → mods/logic.lookAttributes | Move settings/model.ts §Mods and §Looks (lines 282–570) to mods/. The one `landingFor` call (mods-host.ts:615) becomes an injected `deps.isSettingsSection(s)`, with the error text `section: no Settings section "…"` kept exactly. This is the plan's only edit that is not a move |
| 8 | Not a cycle (new on lean) | lean's 620e3ef gave formatBytes one home, tools/types.ts:158; artifacts.ts:14, images/store.ts:8 and tools/artifact.ts:4 (outputs) and mcp.ts:19 import it, sideways on the order's old third line | tools gets a line of its own above hooks, workspace, mcp, outputs and browser (done in the order above). After fix 3, tools value-imports only permissions (guard, sandbox/index) and platform (paths). No code changes |

---

### 3. Splits of the nine large files

Ranges are lean's, re-derived from the declarations and section comments: each runs from its first unit's doc comment or section heading to its last unit's closing line.

| File | Becomes | Stays |
|---|---|---|
| `agent.ts` 2,826 | `agent/agent.ts` (~1,450) plus: **approval-keys.ts** (the module-level block 89–275: learnKey, browserActionKey, browserFacts, USER_ONLY_CARDS, plainReason, INTERRUPTED, TIMED_OUT; parseArgs left for json.ts in lean); **tool-pool.ts** (473–706: toolPool … foldedGroupsText); **approvals.ts** (708–930 and 1160–1210, which own pendingApprovals, pendingQuestions, allowed*, mcpAllowed, signInPages, planSubmitted); **auto-mode.ts** (932–1158, the "Shell sandbox" and "Auto mode" headings, which own autoStates, autoBlocks, autoAllowed, autoNotes, sandboxOff, sandboxBaselines, sandboxBy; read elsewhere only at 888/902/927/2000/2762/2767); **hooks.ts** (1220–1342); **queue.ts** (2395–2506, owning queued and sendingNow); **tool-run.ts** (2566–2826: storedCalls, shareable, prepareTool, outcomeOf) | The constructor, run/startRun (1344–1747), context and cost (1749–1908), timing (1910–2027), and compaction (2029–2393). Compaction stays on Agent as `docs/cleanup-plan.md` decided: it shares private state and the tests pin the order of its store writes and events. Technique as before (the `complete.ts` precedent): moved code takes a narrow host interface; Agent keeps one-line public delegators (hasApproval, resolveApproval, respondPlan, …) for runtime.ts and the tests |
| `renderer.ts` 2,464 | `composer/composer-view.ts` (800–1066 send, queue, "#", registered commands, plus 1358–1627 the @ picker, history, keys, images, vision note, lightbox, esc, flash), ~540; `transcript/rewind.ts` (619–766); `transcript/cards.ts` (356–499, plan and artifact card wiring); `settings/panels.ts` (1887–2000, MCP and rules panel wiring) | State, handleEvent (1109–1356), feature wiring (2093–2360), init, drag-and-drop, the debug hook (2015–2091). Use the cleanup plan's `createX(deps)` pattern, called at the same spot so listeners register in the same order |
| `guard.ts` 1,940 | `permissions/shell-words.ts` (1–535); `paths.ts` (537–1025: secret and protected lists, protectedWrite, and the `appDataDir` state with its readers, plus sandboxGuardPaths 1213–1235, which also reads `appDataDir`); `command-guard.ts` (1027–1211); `read-only.ts` (1237–1452 + 1728–1940); `aws.ts` (1454–1726) | — |
| `mods-host.ts` 1,727 | Leave it: one factory over shared closure state, and its surface is the mod protocol | Only the injected settings check (§2 #7). Budget frozen. First candidate if it grows: the bridge section (407–720) |
| `mcp.ts` 1,547 | `mcp/config.ts` (112–436: server-config parsing, .mcp.json read and write, trust fingerprints, loginPath and its cached promise); `results.ts` (438–628: titles, approval detail, contentToResult, spill files, error words) | `mcp/manager.ts` (630–1547 and the file's head 1–110 less what config and results read, McpManager; 1,022 at S10) |
| renderer `terminal.ts` 1,313 | `side-pane/terminal-mock.ts` (1038–1313: mockTerminalSource for the debug hook) | The pane factory, ~1,040; one concern |
| `browser/controller.ts` 1,199 | Leave it (one class). Optional: KEY_MAP and resolveTarget (39–78) → browser/keys.ts | — |
| renderer `tools.ts` 1,170 | `tool-calls/labels.ts` (17–371: asArgs, toolLabel, mcpParts, statusVerb, inputProgressText, KNOWN_TOOLS; plus resetFileCache 381–384 and tabArg 704–708); `paths.ts` (373–502 less resetFileCache: file cache, displayPath, linkPath); `tool-card.ts` (504–1170 less tabArg). Done at R5: labels.ts 375, paths.ts 129, tool-card.ts 676 | `test/tool-labels.js:40` and `test/tool-activity.js:54` read tools.ts as text for `case '<name>':` (lines 101–280 and 757–899) and `KNOWN_TOOLS`; point them at labels.ts + tool-card.ts |
| `shared/types.ts` 1,106 | §4 | Becomes a barrel |

**The groupings checked against lean:**
- agent.ts: auto-mode's fields are read outside 932–1158 at the same places as at 0.21.0 (requestApproval, runInfo, prepareTool). Approvals' fields are also read by autoCheck (allowedSites, 1060) and reset by startRun (planSubmitted 1356 and 1707, allowedSites and signInPages 1481–1482); and 708–930 also holds hasQueued (it reads `queued`, the queue's field) and stop(). queue.ts's fields are read elsewhere only by hasQueued (715) and startRun (1516, 1627). The block 89–275 is wider than approval keys: it also holds Agent's own types, appVersion and BUILT_IN_TOOLS; TIMED_OUT is read only by tool-run's outcomeOf (2823), plainReason by hooks (1295, 1338), compaction (2245) and tool-run (2678, 2788), and INTERRUPTED by approvals, auto-mode and tool-run.
- renderer.ts: matches (same sections as at 0.21.0).
- guard.ts: matches, except that sandboxGuardPaths reads `appDataDir` (1224) from inside command-guard's range, as it already did at 0.21.0; it goes to paths.ts with the state.
- mcp.ts: mostly matches. keyOf (112) sits in config's range but only McpManager reads it; MAX_DETAIL and SPILL_* (35–42) sit in the head but only results reads them; PROJECT_FILE (27) and NAME_RE (28) sit in the head but config reads them too, and expandHome (117) is read by config's loginPath as well as by McpManager, so those three stay with config (the manager imports them). manager.ts is ~1,030 lines with the head, not ~920. Done at S10: config.ts 337, results.ts 205, manager.ts 1,022.
- renderer terminal.ts, controller.ts: unchanged since 0.21.0. controller's KEY_MAP and resolveTarget end at 78 (80–87 is tabEvents).
- renderer tools.ts: mostly matches. KNOWN_TOOLS (357) is not exported and tool-card's 978 reads it, so labels.ts exports it. resetFileCache (381) assigns `lastPage`, a module `let` in labels' range that pageMeta also assigns, and an imported binding cannot be assigned, so it goes to labels.ts; tabArg (705) sits in tool-card's range but toolLabel reads it, so it goes to labels.ts too (in tool-card.ts the two files would import each other).

---

### 4. src/shared/types.ts

Split it into feature files and turn `types.ts` into a barrel of `export type * from './x'`. All 115 importers outside `src/shared` stay unchanged (120 files import it; the five inside `src/shared` change). Inside `src/shared`, no file imports `./types`; each imports only files earlier in this order:

```
permissions (PermissionMode, ApprovalScope, BrowserCardInfo, rules types, Sandbox*, AutoModeConfig; types.ts 130, 420–523)
providers (adds Provider*, EffortLevel/Info, Ollama/PortkeyConfig, ModelPrice, ModelCapabilities, WebSearchConfig; 17–165, 400–419, 891–899)
mcp (166–276)   images  next-step  browser  auto-mode  chat-cards  updates  context
workspace (FileHit, Files/Instructions/Changes/Skills Api, CommandInfo/Result, Terminal*, Artifact*)
session (TaskItem, RewindResult, PlanInfo/Api, ContextInfo, CompactionInfo, origins, questions, SessionStatus, LiveState,
         ImageAttachment, SendResult, QueuedMessage, SessionMeta, TranscriptItem, SessionsApi)
history (now takes SessionMeta from session)
events (AgentEvent, RetryInfo, RunEndReason, FailKindWord, CheckVerdictWord; uses history's RunInfo/CallRecord)
hooks schedules remote subagents dreaming settings-info → mods → config (AppConfig) → rpc → window-api (SiloHarnessApi) → types (barrel)
```

I checked that `TranscriptItem`, `SessionMeta` and `AgentEvent` only reference types that sit earlier in this order. This removes today's types↔rpc/mods/history/subagents/providers cycle.

---

### 5. The boundary rule as a test: `test/modules.js`

`test/run.js` already picks up every suite in `test/`.

**Parser.** TypeScript 7 has no classic JS API: `require('typescript')` returns only `{version}`. Use the scanner it does ship:
```js
const { createScanner } = await import(pathToFileURL(require.resolve('typescript/unstable/ast/scanner', { paths: [projectDir] })).href);
```
I checked that `createScanner(true)` tokenises `import type { A } from './x'` correctly from Node and keeps a template literal as one token. Call `reScanTemplateToken` on a `}` that closes `${`. That path does not export `SyntaxKind` (`typescript/unstable/ast` does); S0 reads the few kinds it needs off the scanner itself, and calls `reScanSlashToken` where a `/` starts a regular expression.

Per file, collect `{spec, typeOnly, line, dynamic}` for each `import` or `export … from`, `import('x')` and `typeof import('x')`. An import is type-only if it is `import type`, `export type`, or every name inside the braces is `type X`. A file's lines are counted like `wc -l`.

**Data at the top of the test:** the module order lists from §2; `KIT`, `ENTRY` and `LAUNCH_SIDE_EFFECT = ['config/carry-over.ts', 'config/reset-at-launch.ts']`; `SHIMS = []`; `BUDGET_DEFAULT = 800`; `BUDGETS = {…}`. S0 also lists `SHARED_TYPES_IMPORTERS` (check 1). S29 gave `MAIN_ORDER` §2's order (tools on its own line) and added `RENDERER_MOVED`, the renderer modules moved so far, which each R-stage extends.

**Checks** (S0 turned on 1, 2, 5, 7, 9 and 10; S29 turned on 3, 4, 6 and 8, for all of src/main and, in src/renderer, for the modules in `RENDERER_MOVED`):
1. **Sides stay apart.** main never imports renderer and the reverse; preload imports only shared and electron; shared imports only shared and never `./types`. The `./types` part cannot hold until SH1 (the shared type cycle above): S0 lists the five shared files that import it today in `SHARED_TYPES_IMPORTERS` and fails on any other importer, and on a listed file that no longer imports it. SH1 empties the list.
2. **Shared is types only.** Every top-level statement in `src/shared` is `import type`, `export type`, `interface`, `type` or `declare`.
3. **Front doors.** An import that crosses into module Y must target `Y/index.ts`, or `Y/setup.ts` when the importer is the entry or a setup file. Renderer kit files may be imported directly. A file may not import its own module's `index.ts`. `index.ts` contains only named `export … from './…'` lines.
4. **Direction.** A value import from A to B needs B earlier than A in the order. Each `X/setup.ts` counts as its own node above every module (setup files are not ordered among themselves; check 5 keeps them acyclic).
5. **No cycles.** The file-level value-import graph of main and of renderer has none (true today); report the cycle path if one appears.
6. **Top level is closed.** `src/main` holds only `index.ts` plus SHIMS; `src/renderer` holds only KIT, ENTRY, `*.css` and `index.html` (and `xterm-globals.d.ts`, which §1 keeps at the top level: S0 lists it in KIT). SHIMS must be empty once the migration ends. Every folder is a module of the order; the renderer's top-level files are checked once every renderer module has moved.
7. **Line budgets.** A file over its budget fails. A budgeted file 100 or more lines under its budget also fails, with "lower the budget to N" (a ratchet). S0 budgets the `.ts` files under `src` (the CSS never moves, and `styles.css` is 2,099 lines).
8. **The `silo` command stays electron-free.** Take the `load('…')` names in `bin/silo.js`, follow static value imports through `src`, and fail if `electron` is reached. This makes `test/silo-command.js` a static check that also covers barrels.
9. **No stale paths.** Every `dist/main/…js` or `dist/renderer/…js` literal, every `dist('…')` argument, and every `'dist', 'main', …, '….js'` run of `path.join` arguments, in `test/`, `scripts/` and `bin/`, maps to an existing `src` file. This catches a stale `dist` hiding a missed path. (On lean at S0 it found none.)
10. **`__dirname` targets exist after the build.** For each `path.join(__dirname, '<literal>'…)` in src/main (agent.ts:173 and :380, index.ts:97/114/242, web/fetch.ts:54, browser/popups.ts:208), the resolved path exists after the build.

**Starting budgets (S0, lean's sizes rounded up to the next 50):**
- 2,850: `agent.ts` (2,826)
- 2,500: `renderer.ts` (2,464)
- 1,950: `guard.ts` (1,940)
- 1,750: `mods-host.ts` (1,727)
- 1,550: `mcp.ts` (1,547)
- 1,350: renderer `terminal.ts` (1,313)
- 1,200: `browser/controller.ts` (1,199), renderer `tools.ts` (1,170)
- 1,150: `shared/types.ts` (1,106)
- 900: renderer `mcp.ts` (857), `subagents/service.ts` (872)
- 850: `agent/perf.ts` (840), `side-pane.ts` (833), `sidebar.ts` (824), `settings/mods-section.ts` (822)
- Everything else: the 800 default.

**Targets after the splits:**
- 1,750: `mods-host` (frozen)
- 1,500: `agent/agent.ts`, `renderer.ts` (renderer.ts is about 1,520 after its four extractions, before their `createX(deps)` calls: tight)
- 1,200: `controller` (frozen)
- 1,050: `side-pane/terminal.ts`
- 1,050: `mcp/manager.ts` (the map said 950 from a ~920 estimate that left out the file's head)
- 700: `tool-calls/tool-card.ts`
- ≤ 600 each: the permissions files
- The default can later go to 700.

---

### 6. Stages

Every stage is one commit. Each runs `npm run typecheck && npm run build && npm test`. Also run `npm run test:live` where marked **L**, because the headless suites don't load the window. Move commits contain only renames and import-specifier edits, so other branches merge across them with rename detection. Splits come later, as separate commits.

| Stage | Move | Also follow in the same commit | Status (2026-11-22) |
|---|---|---|---|
| S0 (done on lean: cd3480b) | Add `test/modules.js` with checks 1, 2, 5, 7, 9 and 10 | `test/run.js:12` checks `dist/main/index.js` instead of `agent.js`; widen the regex in `test/silo-command.js:15` to `[\w./-]+` | Done, cd3480b (map refresh e9a410b, check 11 8ffc495) |
| — | Wait for lean to merge | — | Not waited for: every stage ran on lean |
| S1 | platform (leaf, many importers, no possible cycle) | bin/silo `load('env.js')` (545) → `platform/index.js`; tests: paths.js ×2, secrets.js ×3, frontmatter.js | Done, 38c6301 (after the silo scrub fix 6ecaa5a, which made S13's 685 note moot) |
| S2 | permissions as a whole (guard.ts unsplit) | tests: guard.js ×7, agent/rules, agent/auto-rules, sandbox/index, sandbox/profile | Done, ddab688 |
| S3 | Split guard.ts (§3) | Budgets | Done, 9dd1364 |
| S4 | hooks (hooks.ts → setup.ts) | tests hooks/* | Done, 4736610; settings-source stayed in hooks/ until S11 |
| S5 | workspace | tests: skills.js ×5, instructions.js ×4, files, mentions, changes | Done, e34e48b |
| S6 | outputs | tests: artifacts.js ×25, images, chat-cards/* | Done, a0a7e82; images/ and chat-cards/ keep their folders inside outputs/ |
| S7 | tools: terminal in; browser, web, skill, artifact and image tools out to their features; PROPOSAL_* → tools; allTools → agent/tool-set.ts | tests: tools/index.js ×10 (and scripts/session-report.js:24, side-by-side/run-silo.js:354; latency-bench.js:18 loads tools/web.js), terminal.js ×3 including the text read in `test/rename.js:208`, tools/web, tools/browser, dreaming/names | Done, 86ee65f; toSpec went to tools/types.ts |
| S8 | browser: feature.ts → setup.ts, out of index | tests browser/feature.js; `test/live/browser-polish.js:166` (context-menu.js path unchanged) **L** | Done, d07076e |
| S9 / S10 | mcp move, then split mcp.ts | tests: mcp.js ×10, mcp-auth, mcp-names; scripts/mcp-token-bench.js | Done, 88c5f34 and 612dc9e; PROJECT_FILE and expandHome in config.ts (§3) |
| S11 | config (DEFAULT_DREAMING, hooks-source, setups) | bin/silo `load('settings.js'/'config.js'/'provider-presets.js')` → `config/index.js`; scripts/settings-schema.js; docs/architecture.md:95-96 "bin/silo.js … loads …" | Done, e30ce53 |
| S12 | sessions | ~47 path sites: tests, `test/support/fake-app.js`, `test/live/fixtures/mods-protocol-main.js`, scripts/latency-bench, mcp-token-bench | Done, a9003ac, no shim (56 path sites); token-bench's task paths kept: its tasks run in an archive of be2ee39 |
| S13 | providers | bin/silo `load('providers.js')` ×3 (309, 433, 456) and `require(path.join(DIST, 'providers.js'))` (685) → `providers/index.js`; silo-command's `includes('providers.js')`; scripts/latency-bench (agent/retry), cost.js users. Line 685 calls `.scrubSecrets`, which lean removed from providers.ts (6c6b5b5, secrets.ts's `scrub` replaced it): its try/catch hides the TypeError, so the command's error text goes out unscrubbed. The fix is a behaviour change, so not part of a move; once made, that line loads secrets.js (platform, S1) | Done, ed59fff; web got its front door right after (7f3078c), a step this table lacked |
| S14 | agent (agent.ts → agent/agent.ts, runtime, titles, setups) | **Fix `__dirname`**: agent.ts:173 `'..','..'` → `'..','..','..'`, and :380 `'..','renderer'` → `'..','..','renderer'`; 37 path sites (tests, and scripts/latency-bench, mcp-token-bench) **L** | Done, 88a85bb, no shim; Agent and allTools stay out of agent/index.ts (only agent/ files import them) |
| S15–S21 | agent.ts extractions, one per commit (§3 order: helpers, tool pool, approvals, auto-mode, hooks, queue, tool-run) | **L** after S17 and S21 | S15 done (6816c18, approval-keys.ts, a move). S16–S21 done after "moves complete" (03022c5) as extractions, not moves, one commit each: S16 tool-pool.ts 29c81a3, S17 approvals.ts 105f363, S18 auto-mode.ts 469b20d (sandboxPlan left in Agent: its body declares a local `host`), S19 hooks.ts 66a6107, S20 queue.ts cd816e2 (hasQueued went here, not to approvals), S21 tool-run.ts 2918fe7; fa4b6ff drops `async` from the nine delegators of async methods so they return the extracted function's own promise. Each moved method is `export function name(host: XHost, …)` with Agent keeping a one-line delegator; agent.ts 2,780 → 1,829 lines |
| S22 | app (app, services, ipc, updates) | tests: app.js ×26, updates.js | Done, a0e5220; ipc.ts became app/setup.ts, setupUpdates stays in updates.ts |
| S23–S28 | history, schedules (+power), subagents, dreaming, mods, remote: X.ts → X/setup.ts, one each | tests subagents.js, schedules.js, remote.js, mods.js; `test/live/remote-page.js:15`, `test/live/mods-protocol.js:11`, `test/live/fixtures/mods-protocol-main.js:17` **L** after mods | Done: c093e61, 256c841, 85be847, 5ec6a6a, deaca1c, c2217da; electronHost stays in mods/mods.ts |
| S29 | Turn on checks 3, 4, 6 and 8 fully; SHIMS empty | — | Done, f2ca880; RENDERER_MOVED lists the renderer modules moved so far |
| R1–R3 | widgets, composer, mcp | tests: diff.js, strip-fit.js, mcp-model/labels/args/calls.js | Done: cf0957e, e30606b, 609cfdc |
| R4 / R5 | tool-calls move, then split tools.ts | tests: tool-labels.js, tool-activity.js (dist path and the src text read) | Done: 6a5f939, 8b05ff1 (§3) |
| R6–R9 | transcript, bars, side-pane (+ terminal mock split), sessions | origin.js, reply-time.js, chat-cards-model.js, sidebar-model.js; **L** | Done: 1511b26, 6428e2a, ff23b23, c56f3d3; terminal.ts moved whole, no mock split |
| R10 | mods: move §Mods and §Looks out of settings/model and inject the settings check | test/settings-page.js tests modTabs, lookSets, etc. from the copied `settings/model.js`: load the new mods file the same way. It must stay import-free. **L** (mods suites) | The move, 147f71a: deriveModId stays in settings/model.ts (it reads normalizeText), which imports isModTab from mods/model.ts, so four tests copy both files. The landingFor injection came after the moves, in its own commit (d2a7e20, "R10 (not a move)"): `deps.isSettingsSection`, built by renderer.ts; mods joined RENDERER_MOVED there, and settings' imports of mods/model and mods/logic go through mods/index.ts |
| R11 | settings (settings-page, rules, auto-blocked into settings/) | test/settings-page.js:15, browser-safety.js:239, pages.js:16 and test/live/settings-page.js:51 copy `settings/model.js` (as `.mjs`); it must keep no relative value imports | Done, c852a1a; settings/model.js has imported mods/model.js since R10 |
| R12 | pages | `test/pages.js:17` rewrites the literal `'./settings/model.js'` in pages-model.js; it becomes `'../settings/model.js'` and the temp layout changes. Also `test/dreaming.js:75` reads `src/renderer/dreaming.ts` | Done, 9088788; pages-model imports '../settings/index.js' (check 3), which test/pages.js points at the model's copy |
| R13–R16 | renderer.ts extractions, one per commit | **L** after each | Done after the moves as extractions, not moves, one commit each: R13 transcript/rewind.ts b0684b8, R14 transcript/cards.ts 839f7b7 (the composer placeholder lines stay in renderer.ts), R15 settings/panels.ts 6a5b85d, R16 composer/composer-view.ts fc24d8a (called at the second range's place, so createInstructionFiles' localStorage read runs after the code between the two ranges, none of which touches it). Shared `state` object in renderer.ts; `config` stays its own `let`, reached through a get/set accessor on `state`. renderer.ts 2,464 → 1,672 lines |
| SH1 | Split shared/types.ts with a barrel | — | Done, 130f2f5; explicit `export type { … }` lines; LiveState in events.ts (it reads AgentEvent) |
| D1 | docs/architecture.md: rewrite the module layout and add the rule | Mark docs/cleanup-plan.md as superseded; fix the script paths in docs/evals.md and token-bench.md; leave historical audits and the CHANGELOG | Done: the docs, then one comment-only commit, the last of the moves |

With D1's comment-only commit every move is done (2026-11-22). After the moves, each in its own commit: R10's landingFor injection (not a move), then S16–S21 and R13–R16 (extractions, not moves).

**Files read as text** (check 9 does not see these; rechecked on lean). Source: `test/tool-labels.js:40` and `test/tool-activity.js:54` (renderer tools.ts, R5), `test/dreaming.js:75` (renderer dreaming.ts, R12), `test/modkit.js:522` (markdown.ts, kit) and `:796` (styles.css). Built files: `test/rename.js:208` (terminal.js, S7), and the renderer suites that load one dist file as a module from its text (strip-fit, sidebar-model, home, origin, reply-time, turn-fold-model, tool-labels, tool-activity, mcp-model, mcp-args, mcp-calls, mcp-labels): each such file must stay free of relative value imports (`test/pages.js:17` rewrites pages-model's one import, and `test/edit-file.js:64` strips diff.js's). `scripts/token-bench.js` names `src/main/guard.ts`, `browser/policy.ts`, `agent.ts` and `compact.ts` in its tasks (668–680) and requires guard.ts and policy.ts by path (714–715): S2, S12 and S14 update them.

**Temporary re-exports.** None are needed inside `src`: the compiler and a codemod (old → new) rewrite every importer in the same commit. The only place one helps is S12, S14 and S22 (sessions, agent and app, each required by 25–50 test sites). There you can split the stage in two: move it and leave a one-line `src/main/sessions.ts` re-export listed in SHIMS, then rewrite the test, script and fixture paths and delete the shim in the next commit.

**Never moves:** `dist/main/index.js` (package `main`) and `src/preload.ts` (loaded at `index.ts:97`). `package.json` `files` (`dist/**`), the `tsconfig` include globs and the build's copy glob need no change. The build already runs `rm -rf dist`.

---

### 7. What not to do, and the risks

1. **Don't move the artifact viewer's files, or any CSS.**
   - Why: `artifacts.ts:23` and `:225` serve only flat `_app/<name>` for artifact-viewer, markdown, highlight, dom, icons and styles.css. A folder move makes every HTML or markdown artifact fail to load, and no headless test notices.
   - Also: the CSS order in `index.html`, the build's `*.css` glob and the mod looks' cascade (docs/mods.md tokens; `test/modkit.js:796` reads `src/renderer/styles.css`) all depend on those files staying put.
   - Instead: they stay as the top-level kit, and check 6 pins them.
2. **Don't route the launch-order imports through a barrel.**
   - Why: `index.ts:4-6` runs `setAppDataDir` from guard, then bare `import './carry-over'` and `import './reset-at-launch'`. These run before anything reads config or data folders. Folding them into `config/setup.ts` or `index.ts` would load config.ts and settings.ts first. I didn't verify whether paths are cached at load, which is why this is a risk. Checked on lean: paths.ts computes every folder per call, and no module but these two reads the config or data folder at load (config.ts caches only the bundled defaults, on first use). The order is kept anyway: it costs nothing, and a module-level read added later would break it silently.
   - Instead: the entry keeps them as the first two side-effect imports, now `./config/carry-over.js` and `./config/reset-at-launch.js` (allowlisted).
   - Related: `mods.ts` must still register `MOD_SCHEME_PRIVILEGES` before app ready, and module-level state must move with its readers: agent.ts:84 `setBuiltInToolNames`, BUILT_IN_TOOLS at :211, guard's `appDataDir` (923; read at 953 and 1224), mcp's `loginPathPromise` (413).
3. **Don't change the mod contract while untangling mods and settings.**
   - Why: `harness.ui.openSettings(section)` is validated by `landingFor` (mods-host.ts:615) with a fixed error. `lookAttributes` (data-look, data-set-*) is what looks style against. `__oc_debug.*`, RPC names and seat names are all public.
   - Instead: mods-host is not split; `lookAttributes` stays in `mods/logic.ts`; the settings check is injected with the same text.

**Other hazards the plan covers:**
- **`__dirname` paths that fail silently.** agent.ts:173 makes appVersion `''`; agent.ts:380 points to the wrong default renderer folder. `popup-bar-preload.ts` must stay beside `popups.ts`. Check 10 catches these.
- **Barrels pulling electron or the MCP SDK into `bin/silo`.** Check 8 and the mcp-values move cover it.
- **Don't use tsconfig `paths` aliases.** tsc doesn't rewrite them in the emitted CommonJS, so they fail at run time.
- **Don't use `export *`.**
- **Don't rename exported symbols during moves.**
- **Don't move the compaction methods out of `Agent`.**
- **Branches in flight.** settings-redesign, code-panels, compact and others will conflict. Land moves as pure renames, and start only after lean merges.

---

### Could not verify

- That `typescript/unstable/ast/scanner` keeps its API across TypeScript upgrades. It is an "unstable" export; I verified only that it works today. Settled for today: S0's `test/modules.js` runs on it with TypeScript 7.0.2; whether it survives an upgrade is still open.
- That TypeScript 7 accepts `export type * from` in the shared barrel. Settled: tsc 7.0.2 accepts it under both tsconfigs' module settings (nodenext, and ES2022 with bundler resolution), and the types come through.
- Whether paths or config cache values at load (this is why the carry-over order matters). Settled: they do not (§7 #2).
- The audit's claim that renderer `tools.ts` and `tool-labels.ts` are "being rewritten". If true, do R5 with that rewrite.
- Whether the lean pass ends up with `json-file.ts`, `secrets.ts` and the one-shot helper as named. Settled: `json-file.ts` and `secrets.ts` as named, and the one-shot helper is `agent/ask.ts` (askText).

### Critical files for implementation
- `src/main/index.ts
- `src/main/agent.ts
- `src/main/artifacts.ts
- `bin/silo.js
- `test/silo-command.js
