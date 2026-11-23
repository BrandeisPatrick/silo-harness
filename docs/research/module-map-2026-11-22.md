# Module map and staged move plan, 2026-11-22 (next at 0.21.0)

A design by a planning agent, read-only; nothing was changed. Line numbers are for that commit.

## Silo Harness module map and staged move plan

I changed nothing in the repo. I read `next` at 0.21.0. The import graphs, cycles and front-door names below come from scanning every `import`/`export` in `src/` with read-only `node -e` one-liners. I recomputed the cycle results under the proposed map. Line numbers are for today's `next`.

Some sizes have moved since the brief:

| File | Today | Brief |
|---|---|---|
| `agent.ts` | 2,859 | 2,816 |
| `renderer.ts` | 2,504 | 2,464 |
| `mods-host.ts` | 1,736 | 1,734 |
| renderer `tools.ts` | 1,179 | 1,174 |
| `shared/types.ts` | 1,112 | 1,089 |

The `lean` branch so far has only two commits, dead code and dead IPC (55a5d51, d8082de). I took the names `json-file.ts`, `secrets.ts` and the one-shot helper from the audit. Adjust them to whatever lean actually lands.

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
| platform | Leaf: where data lives, env overrides, JSON files, secret masking, field checks. Imports nothing in src/main; never loads electron at load time | paths, env, json, checks, frontmatter, trash, mcp-values (→ joins lean's `secrets.ts`); lean's json-file | configDir, projectConfigDir, configDirOverride, defaultWorkDir, bundledDefaultsPath, tildeLabel, envVar, ENV_NAME, SECRET_ENV_NAME, expandEnvRefs, isRecord, readJson/writeJsonAtomic, scrubSecrets, maskedConfig, parseFrontmatter, trashItem, the check builders (38) |
| permissions | What a command or write may do: shell parsing, protected and secret paths, read-only recognition, permission rules, Auto-mode rule words, sandbox profile | guard (split, §3), agent/rules, agent/auto-rules, sandbox/index → sandbox.ts, sandbox/profile → sandbox-profile.ts | guardCommand, guardWrite, protectedWrite, isSecretPath, isReadOnlyCall, splitCommands, programsOf, setAppDataDir, parseRule, ruleVerdict, normalizeStoredRules, cardRules, AUTO_NOTE_PREFIX, actionLine, sandboxArgs, sandboxEnv, detectBlock, probeSandbox (58: wide, because it is the security policy) |
| hooks | User hooks: schema, matching, running, hook tools | hooks/{config,engine,match,run,tools}; hooks.ts → hooks/setup.ts | HookEngine, validateHooks, hooksSchema, HooksBlock, SettingsHookSet, HOOK_EVENTS, ModHookSet (17) |
| workspace | What the app reads in the project: instructions, skills, @-mention files, git changes | instructions, skills, files, mentions, changes, tools/skill → skill-tool.ts | loadInstructions, instructionsPrompt, appendInstruction, loadSkills, skillsPrompt, toInfo, skillTool, searchFiles, expandMentions, mentionedPaths, listChanges, diffOf, revertChange (24) |
| tools | The Tool contract, tool groups and the agent's own tools: files, shell, plan, tasks, ask_user, next_step, Terminal tabs and the PTYs behind them | tools/{types,groups,next-step,ask-user,plan,tasks,fs,shell,index}; terminal.ts → tools/terminal-manager.ts; tools/terminal; PROPOSAL_TOOLS and PROPOSAL_ID_RE (from dreaming/names) → tools/proposals.ts | Tool, ToolContext, ToolResult, toSpec, truncate, GroupId, LOAD_TOOLS, TOOL_GROUPS, nextStepOrNull, the core tool objects, TerminalManager, terminalTools |
| mcp | MCP servers | mcp (split, §3), mcp-auth, mcp-names | McpManager, PROJECT_FILE, FileTokenStore, loginPath, withMcpNames |
| outputs | What the agent hands the user: artifacts (the artifact:// server), shown images, PR and document chat cards | artifacts, images/*, chat-cards/*, tools/artifact, tools/image; images.ts + chat-cards.ts → setup.ts | ArtifactStore, ARTIFACT_SCHEME, serveArtifactRequest, formatBytes, kindLabel, imagesByCall |
| browser | The Browser pane's main-process side and the browser_* tools | browser/*; feature.ts → setup.ts; tools/browser → browser/tools.ts | BrowserController, SessionTabs, browserSession, zoomMenuItems, browserTools, READ_ONLY_BROWSER_TOOLS, siteDecision; in setup: setupBrowser, openChatLink |
| config | config.json and the settings files: normalise, layer, validate, migrate, reset | config, settings, provider-presets, migrate, reset; hooks/settings-source → hooks-source.ts; DEFAULT_DREAMING (from dreaming/names); setup: settings-service, carry-over, reset-at-launch | loadConfig, saveConfig, readStoredConfig, normalizeConfig, normalizeDreaming, bundledProviders, SettingsLayer, settingsLayer, settableFields, SECRET_FIELDS, settingsSchema, PRESETS, PROVIDER_TYPES, validateProviderEntry |
| sessions | Session store and transcript model: messages, turns, compaction text, what the model sees | sessions, compact, agent/context-view → model-view.ts | Session, Msg, Turn, SessionStore, toMeta, toTranscript, rewindSession, displayText, plus the compaction helpers (59, mostly used by agent) |
| providers | Which model service, its client, one model call (OpenAI-compatible, Ollama, native Anthropic), retries, effort, cost, context window | providers, provider-keys, ollama, context-window, cost, calls, agent/{anthropic,complete,retry,effort,gateway-cache,errors,progress}, lean's one-shot helper; setup: providers-service, cost-service | resolveProvider, makeClient, isOllama, activeModel, windowConfig, acceptFromWindow, contextLimit, complete, usageOf, Usage, Reply, errorMessage, chargeSession (52) |
| web | web_fetch and web_search | web/*; tools/web → web/tools.ts | webTools, request, deadline |
| agent | The run loop and the runtime that runs sessions side by side, prompt, approvals, Auto-mode check, timing, titles | agent.ts (split, §3), runtime, titles, agent/{prompt,permissions,classifier,check-test,check-eval-actions,learned,schedule,perf,turn-guards}; allTools and builtInToolNames → agent/tool-set.ts; setup: auto-blocks, timing-service, context-service | Agent, SendOptions, PLAN_APPROVED_TEXT, SessionRuntime, MAX_RUNNING, allTools, plus the perf words (duration, failKindLabel, …) |
| remote | Phone page server | remote/*; remote.ts → setup.ts | createRemote |
| mods | Main-process side of mods | mods/*; mods.ts → mods/mods.ts plus setup.ts | readManifest, isInside, MOD_ID_RE, createMods; in setup: setupMods, MOD_SCHEME, MOD_SCHEME_PRIVILEGES, serveModRequest |
| app | The App contract and host, service interfaces, core IPC, update checker | app, services, ipc, updates | App, Disposer, Command, AppHost, createApp, the *Service types; in setup: registerCoreIpc, setupUpdates |
| history | Logs, search, trash, export, /report | history/*; history.ts and report-service → setup.ts | — |
| subagents | | subagents/*; subagents.ts → setup.ts | — |
| dreaming | | dreaming/* (names.ts is split away); dreaming.ts → setup.ts | — |
| schedules | | schedules/*; schedules.ts + power.ts → setup.ts | — |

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

The artifact server serves only flat names. `artifacts.ts:22` lists `APP_FILES = artifact-viewer.js, markdown.js, highlight.js, dom.js, icons.js, styles.css`, and `:230` checks `parts.length === 2`. The build copies `src/renderer/*.css` flat, and `index.html` links the CSS in cascade order.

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
  hooks, workspace, tools, mcp, outputs, browser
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
- No cycles between files through value imports, in either main or renderer (checked with Tarjan's cycle search).
- One cycle through type-only imports: 28 main files around `app.ts` (the App interface names SessionStore, SessionRuntime, McpManager, …). It is harmless and stays, because type imports are exempt from the direction rule.
- One type cycle in shared: `types ↔ rpc, mods, history, subagents, providers`. §4 breaks it.

**Cycles the new folders would create, and how each is broken.** I verified that the module graphs have no cycles after these fixes.

| # | Cycle | Edges | Fix |
|---|---|---|---|
| 1 | config ↔ dreaming ↔ sessions | config.ts → dreaming/names (DEFAULT_DREAMING); sessions.ts → dreaming/names (PROPOSAL_*); dreaming/service → config, sessions | Split the 13-line `dreaming/names.ts`: DEFAULT_DREAMING → config/, PROPOSAL_* → tools/proposals.ts |
| 2 | config ↔ hooks | settings.ts:30 → hooks/config; hooks/settings-source:7 → settings | settings-source → config/hooks-source.ts |
| 3 | sessions ↔ tools ↔ web | sessions.ts:14-15 → tools/groups, tools/next-step; tools/index (allTools) → tools/web → agent/context-view (MODEL_RESULT_CHARS) → compact | allTools and builtInToolNames → agent/tool-set.ts (only agent.ts calls them); feature tools move into their features; context-view → sessions |
| 4 | browser ↔ its setup | browser/index.ts:5 re-exports setupBrowser from feature.ts, which imports settings | feature.ts → browser/setup.ts, removed from index |
| 5 | Not a cycle | providers.ts:15 → mcp-values would pull the whole MCP SDK into the `silo` command through the mcp barrel | mcp-values → platform |
| 6 | renderer transcript ↔ tool rows ↔ approvals | session-messages and turn-fold → tools, tool-activity; tools → artifacts, tasks, questions; approvals → tools | One `tool-calls/` module, with transcript above it |
| 7 | renderer mods ↔ settings | mods-host.ts:18 → settings/model (LOOK_TABS, MOD_TABS, isLookOnly, lookSetPatch, lookSets, modTabs, landingFor); settings/look-preview → mods/logic.lookAttributes | Move settings/model.ts §Mods and §Looks (lines 283–571) to mods/. The one `landingFor` call (mods-host.ts:616) becomes an injected `deps.isSettingsSection(s)`, with the error text `section: no Settings section "…"` kept exactly. This is the plan's only edit that is not a move |

---

### 3. Splits of the nine large files

| File | Becomes | Stays |
|---|---|---|
| `agent.ts` 2,859 | `agent/agent.ts` (~1,450) plus: **approval-keys.ts** (87–280: learnKey, browserActionKey, browserFacts, USER_ONLY_CARDS, plainReason, INTERRUPTED, TIMED_OUT, parseArgs); **tool-pool.ts** (484–713: toolPool … foldedGroupsText); **approvals.ts** (714–936 and 1169–1217, which own pendingApprovals, pendingQuestions, allowed*, mcpAllowed, signInPages, planSubmitted); **auto-mode.ts** (937–1168, the "Shell sandbox" and "Auto mode" headings, which own autoStates, autoBlocks, autoAllowed, autoNotes, sandboxOff, sandboxBaselines, sandboxBy; read elsewhere only at 893/907/932/2006/2795/2800); **hooks.ts** (1225–1348); **queue.ts** (2429–2541, owning queued and sendingNow); **tool-run.ts** (2603–2859: storedCalls, shareable, prepareTool, outcomeOf) | The constructor, run/startRun (1349–1753), context and cost (1754–1915), timing (1916–2038), and compaction (2039–2428). Compaction stays on Agent as `docs/cleanup-plan.md` decided: it shares private state and the tests pin the order of its store writes and events. Technique as before (the `complete.ts` precedent): moved code takes a narrow host interface; Agent keeps one-line public delegators (hasApproval, resolveApproval, respondPlan, …) for runtime.ts and the tests |
| `renderer.ts` 2,504 | `composer/composer-view.ts` (821–1089 send, queue, "#", registered commands, plus 1379–1653 the @ picker, history, keys, images, vision note, lightbox, esc, flash), ~540; `transcript/rewind.ts` (632–784); `transcript/cards.ts` (368–513, plan and artifact card wiring); `settings/panels.ts` (1911–2041, MCP and rules panel wiring) | State, handleEvent (1130–1378), feature wiring (2133–2401), init, drag-and-drop, the debug hook (2055–2132). Use the cleanup plan's `createX(deps)` pattern, called at the same spot so listeners register in the same order |
| `guard.ts` 1,944 | `permissions/shell-words.ts` (1–535); `paths.ts` (536–1031: secret and protected lists, protectedWrite, and the `appDataDir` state with its readers); `command-guard.ts` (1032–1240); `read-only.ts` (1241–1457 + 1743–1944); `aws.ts` (1458–1742) | — |
| `mods-host.ts` 1,736 | Leave it: one factory over shared closure state, and its surface is the mod protocol | Only the injected settings check (§2 #7). Budget frozen. First candidate if it grows: the bridge switch (408–722) |
| `mcp.ts` 1,544 | `mcp/config.ts` (111–429: server-config parsing, .mcp.json read and write, trust fingerprints, loginPath and its cached promise); `results.ts` (430–626: titles, approval detail, contentToResult, spill files, error words) | `mcp/manager.ts` (627–1544, McpManager, ~920) |
| renderer `terminal.ts` 1,313 | `side-pane/terminal-mock.ts` (1038–1313: mockTerminalSource for the debug hook) | The pane factory, ~1,040; one concern |
| `browser/controller.ts` 1,199 | Leave it (one class). Optional: KEY_MAP and resolveTarget (39–83) → browser/keys.ts | — |
| renderer `tools.ts` 1,179 | `tool-calls/labels.ts` (17–375: asArgs, toolLabel, mcpParts, statusVerb, inputProgressText, KNOWN_TOOLS); `paths.ts` (376–511: file cache, displayPath, linkPath); `tool-card.ts` (512–1179) | `test/tool-labels.js:40` and `test/tool-activity.js:54` read tools.ts as text for `case '<name>':` (lines 102–281 and 766–908) and `KNOWN_TOOLS`; point them at labels.ts + tool-card.ts |
| `shared/types.ts` 1,112 | §4 | Becomes a barrel |

---

### 4. src/shared/types.ts

Split it into feature files and turn `types.ts` into a barrel of `export type * from './x'`. All 115 importers stay unchanged. Inside `src/shared`, no file imports `./types`; each imports only files earlier in this order:

```
permissions (PermissionMode, ApprovalScope, BrowserCardInfo, rules types, Sandbox*, AutoModeConfig; types.ts 130, 422–525)
providers (adds Provider*, EffortLevel/Info, Ollama/PortkeyConfig, ModelPrice, ModelCapabilities, WebSearchConfig; 17–165, 402–421, 893–901)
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
I checked that `createScanner(true)` tokenises `import type { A } from './x'` correctly from Node and keeps a template literal as one token. Call `reScanTemplateToken` on a `}` that closes `${`.

Per file, collect `{spec, typeOnly, line, dynamic}` for each `import` or `export … from`, `import('x')` and `typeof import('x')`. An import is type-only if it is `import type`, `export type`, or every name inside the braces is `type X`. A file's lines are counted like `wc -l`.

**Data at the top of the test:** the module order lists from §2; `KIT`, `ENTRY` and `LAUNCH_SIDE_EFFECT = ['config/carry-over.ts', 'config/reset-at-launch.ts']`; `SHIMS = []`; `BUDGET_DEFAULT = 800`; `BUDGETS = {…}`.

**Checks:**
1. **Sides stay apart.** main never imports renderer and the reverse; preload imports only shared and electron; shared imports only shared and never `./types`.
2. **Shared is types only.** Every top-level statement in `src/shared` is `import type`, `export type`, `interface`, `type` or `declare`.
3. **Front doors.** An import that crosses into module Y must target `Y/index.ts`, or `Y/setup.ts` when the importer is the entry or a setup file. Renderer kit files may be imported directly. A file may not import its own module's `index.ts`. `index.ts` contains only named `export … from './…'` lines.
4. **Direction.** A value import from A to B needs B earlier than A in the order. Each `X/setup.ts` counts as its own node above every module.
5. **No cycles.** The file-level value-import graph of main and of renderer has none (true today); report the cycle path if one appears.
6. **Top level is closed.** `src/main` holds only `index.ts` plus SHIMS; `src/renderer` holds only KIT, ENTRY, `*.css` and `index.html`. SHIMS must be empty once the migration ends.
7. **Line budgets.** A file over its budget fails. A budgeted file 100 or more lines under its budget also fails, with "lower the budget to N" (a ratchet).
8. **The `silo` command stays electron-free.** Take the `load('…')` names in `bin/silo.js`, follow static value imports through `src`, and fail if `electron` is reached. This makes `test/silo-command.js` a static check that also covers barrels.
9. **No stale paths.** Every `dist/main/…js` or `dist/renderer/…js` literal, and every `dist('…')` argument, in `test/`, `scripts/` and `bin/` maps to an existing `src` file. This catches a stale `dist` hiding a missed path.
10. **`__dirname` targets exist after the build.** For each `path.join(__dirname, '<literal>'…)` in src/main (agent.ts:170 and :385, index.ts:97/114/242, web/fetch.ts:54, browser/popups.ts:208), the resolved path exists after the build.

**Starting budgets (stage 0, today's sizes rounded up):**
- 2,900: `agent.ts`
- 2,550: `renderer.ts`
- 1,950: `guard.ts`
- 1,750: `mods-host.ts`
- 1,550: `mcp.ts`
- 1,350: renderer `terminal.ts`
- 1,200: `browser/controller.ts`, renderer `tools.ts`
- 1,150: `shared/types.ts`
- 900: renderer `mcp.ts`, `subagents/service.ts`
- 850: `agent/perf.ts`, `side-pane.ts`, `sidebar.ts`, `settings/mods-section.ts`
- Everything else: the 800 default.

**Targets after the splits:**
- 1,750: `mods-host` (frozen)
- 1,500: `agent/agent.ts`, `renderer.ts`
- 1,200: `controller` (frozen)
- 1,050: `side-pane/terminal.ts`
- 950: `mcp/manager.ts`
- 700: `tool-calls/tool-card.ts`
- ≤ 600 each: the permissions files
- The default can later go to 700.

---

### 6. Stages

Every stage is one commit. Each runs `npm run typecheck && npm run build && npm test`. Also run `npm run test:live` where marked **L**, because the headless suites don't load the window. Move commits contain only renames and import-specifier edits, so other branches merge across them with rename detection. Splits come later, as separate commits.

| Stage | Move | Also follow in the same commit |
|---|---|---|
| S0 (now, independent of lean) | Add `test/modules.js` with checks 1, 2, 5, 7, 9 and 10 | `test/run.js:10` checks `dist/main/index.js` instead of `agent.js`; widen the regex in `test/silo-command.js:15` to `[\w./-]+` |
| — | Wait for lean to merge | — |
| S1 | platform (leaf, many importers, no possible cycle) | bin/silo `load('env.js')` → `platform/index.js`; tests: paths.js |
| S2 | permissions as a whole (guard.ts unsplit) | tests: guard.js ×7, agent/rules, agent/auto-rules, sandbox/index, sandbox/profile |
| S3 | Split guard.ts (§3) | Budgets |
| S4 | hooks (hooks.ts → setup.ts) | tests hooks/* |
| S5 | workspace | tests: skills.js ×5, instructions.js ×4, files, mentions, changes |
| S6 | outputs | tests: artifacts.js ×25, images, chat-cards/* |
| S7 | tools: terminal in; browser, web, skill, artifact and image tools out to their features; PROPOSAL_* → tools; allTools → agent/tool-set.ts | tests: tools/index.js ×10 (and scripts/session-report.js, side-by-side/run-silo.js, latency-bench.js), terminal.js ×3 including the text read in `test/rename.js:208`, tools/web, tools/browser, dreaming/names |
| S8 | browser: feature.ts → setup.ts, out of index | tests browser/feature.js; `test/live/browser-polish.js:207` (context-menu.js path unchanged) **L** |
| S9 / S10 | mcp move, then split mcp.ts | tests: mcp.js ×10, mcp-auth, mcp-names; scripts/mcp-token-bench.js |
| S11 | config (DEFAULT_DREAMING, hooks-source, setups) | bin/silo `load('settings.js'/'config.js'/'provider-presets.js')` → `config/index.js`; scripts/settings-schema.js; docs/architecture.md "bin/silo.js loads …" |
| S12 | sessions | ~48 path sites: tests, `test/support/fake-app.js`, `test/live/fixtures/mods-protocol-main.js`, scripts/latency-bench, mcp-token-bench |
| S13 | providers | bin/silo `load('providers.js')` ×4 and `require(DIST,'providers.js')` (line 685) → `providers/index.js`; silo-command's `includes('providers.js')`; scripts/latency-bench (agent/retry), cost.js users |
| S14 | agent (agent.ts → agent/agent.ts, runtime, titles, setups) | **Fix `__dirname`**: agent.ts:170 `'..','..'` → `'..','..','..'`, and :385 `'..','renderer'` → `'..','..','renderer'`; ~37 test sites; scripts/latency-bench, mcp-token-bench **L** |
| S15–S21 | agent.ts extractions, one per commit (§3 order: helpers, tool pool, approvals, auto-mode, hooks, queue, tool-run) | **L** after S17 and S21 |
| S22 | app (app, services, ipc, updates) | tests: app.js ×26, updates.js |
| S23–S28 | history, schedules (+power), subagents, dreaming, mods, remote: X.ts → X/setup.ts, one each | tests subagents.js, schedules.js, remote.js, mods.js; `test/live/remote-page.js:15`, `test/live/mods-protocol.js:11`, `test/live/fixtures/mods-protocol-main.js:17` **L** after mods |
| S29 | Turn on checks 3, 4, 6 and 8 fully; SHIMS empty | — |
| R1–R3 | widgets, composer, mcp | tests: diff.js, strip-fit.js, mcp-model/labels/args/calls.js |
| R4 / R5 | tool-calls move, then split tools.ts | tests: tool-labels.js, tool-activity.js (dist path and the src text read) |
| R6–R9 | transcript, bars, side-pane (+ terminal mock split), sessions | origin.js, reply-time.js, chat-cards-model.js, sidebar-model.js; **L** |
| R10 | mods: move §Mods and §Looks out of settings/model and inject the settings check | test/settings-page.js tests modTabs, lookSets, etc. from the copied `settings/model.js`: load the new mods file the same way. It must stay import-free. **L** (mods suites) |
| R11 | settings (settings-page, rules, auto-blocked into settings/) | test/settings-page.js, browser-safety.js copy `settings/model.js` as `.mjs`; it must keep no relative value imports |
| R12 | pages | `test/pages.js:17` rewrites the literal `'./settings/model.js'` in pages-model.js; it becomes `'../settings/model.js'` and the temp layout changes. Also `test/dreaming.js:85` reads `src/renderer/dreaming.ts` |
| R13–R16 | renderer.ts extractions, one per commit | **L** after each |
| SH1 | Split shared/types.ts with a barrel | — |
| D1 | docs/architecture.md: rewrite the module layout and add the rule | Mark docs/cleanup-plan.md as superseded; fix the script paths in docs/evals.md and token-bench.md; leave historical audits and the CHANGELOG |

**Temporary re-exports.** None are needed inside `src`: the compiler and a codemod (old → new) rewrite every importer in the same commit. The only place one helps is S12, S14 and S22 (sessions, agent and app, each required by 25–50 test sites). There you can split the stage in two: move it and leave a one-line `src/main/sessions.ts` re-export listed in SHIMS, then rewrite the test, script and fixture paths and delete the shim in the next commit.

**Never moves:** `dist/main/index.js` (package `main`) and `src/preload.ts` (loaded at `index.ts:97`). `package.json` `files` (`dist/**`), the `tsconfig` include globs and the build's copy glob need no change. The build already runs `rm -rf dist`.

---

### 7. What not to do, and the risks

1. **Don't move the artifact viewer's files, or any CSS.**
   - Why: `artifacts.ts:22` and `:230` serve only flat `_app/<name>` for artifact-viewer, markdown, highlight, dom, icons and styles.css. A folder move makes every HTML or markdown artifact fail to load, and no headless test notices.
   - Also: the CSS order in `index.html`, the build's `*.css` glob and the mod looks' cascade (docs/mods.md tokens; `test/modkit.js` reads `src/renderer/styles.css`) all depend on those files staying put.
   - Instead: they stay as the top-level kit, and check 6 pins them.
2. **Don't route the launch-order imports through a barrel.**
   - Why: `index.ts:4-6` runs `setAppDataDir` from guard, then bare `import './carry-over'` and `import './reset-at-launch'`. These run before anything reads config or data folders. Folding them into `config/setup.ts` or `index.ts` would load config.ts and settings.ts first. I didn't verify whether paths are cached at load, which is why this is a risk.
   - Instead: the entry keeps them as the first two side-effect imports, now `./config/carry-over.js` and `./config/reset-at-launch.js` (allowlisted).
   - Related: `mods.ts` must still register `MOD_SCHEME_PRIVILEGES` before app ready, and module-level state must move with its readers: agent.ts:81 `setBuiltInToolNames`, BUILT_IN_TOOLS at :208, guard's `appDataDir`, mcp's `loginPathPromise`.
3. **Don't change the mod contract while untangling mods and settings.**
   - Why: `harness.ui.openSettings(section)` is validated by `landingFor` (mods-host.ts:616) with a fixed error. `lookAttributes` (data-look, data-set-*) is what looks style against. `__oc_debug.*`, RPC names and seat names are all public.
   - Instead: mods-host is not split; `lookAttributes` stays in `mods/logic.ts`; the settings check is injected with the same text.

**Other hazards the plan covers:**
- **`__dirname` paths that fail silently.** agent.ts:170 makes appVersion `''`; agent.ts:385 points to the wrong default renderer folder. `popup-bar-preload.ts` must stay beside `popups.ts`. Check 10 catches these.
- **Barrels pulling electron or the MCP SDK into `bin/silo`.** Check 8 and the mcp-values move cover it.
- **Don't use tsconfig `paths` aliases.** tsc doesn't rewrite them in the emitted CommonJS, so they fail at run time.
- **Don't use `export *`.**
- **Don't rename exported symbols during moves.**
- **Don't move the compaction methods out of `Agent`.**
- **Branches in flight.** settings-redesign, code-panels, compact and others will conflict. Land moves as pure renames, and start only after lean merges.

---

### Could not verify

- That `typescript/unstable/ast/scanner` keeps its API across TypeScript upgrades. It is an "unstable" export; I verified only that it works today.
- That TypeScript 7 accepts `export type * from` in the shared barrel.
- Whether paths or config cache values at load (this is why the carry-over order matters).
- The audit's claim that renderer `tools.ts` and `tool-labels.ts` are "being rewritten". If true, do R5 with that rewrite.
- Whether the lean pass ends up with `json-file.ts`, `secrets.ts` and the one-shot helper as named.

### Critical files for implementation
- `src/main/index.ts
- `src/main/agent.ts
- `src/main/artifacts.ts
- `bin/silo.js
- `test/silo-command.js
