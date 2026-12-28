# Architecture: the App, the session runtime and the seams

Feature code lives in its own files; `index.ts`, `preload.ts` and the core of `renderer.ts` need no edits for a feature.

## Main process

`src/main` is the entry, `index.ts`, five more for what runs without a window, `run.ts` (`silo run`), `run-each.ts` (a flow for each file or line of a list), `acp.ts` (`silo acp`), `cases-run.ts` (`silo cases`) and `case-try.ts` (one try of a case), and twenty-five modules, one folder each, listed here in their order: a module may
value-import only the modules above it (see Module boundaries below). A module's `index.ts` is its front door, the
names the rest of the app imports from it; its `setup.ts`, where it has one, is the wiring only the entries and other
setup files import (`setupX(app)`).

```
index.ts       the entry: setAppDataDir (permissions), then the launch-order imports config/space-at-launch.ts, config/carry-over.ts,
               config/one-window.ts and config/reset-at-launch.ts, then buildApp() → registerCoreIpc(app) → setupSettings … setupDreaming → createWindow()
run.ts         one run without the window (`silo run`): the App without Electron, one message, what came of it
acp.ts         an editor's panel (`silo acp`): an App without Electron for each of its threads
run-each.ts    runs of a flow, one for each file or line of a list (`silo run --flow --each`): run.ts for each
cases-run.ts   the cases of a folder, run or listed (`silo cases`, below)
case-try.ts    one try of a case, a process of its own: reads its job on standard input, does it with run.ts, holds what came out against the case
headless.ts    that App, as they all make it: nothing of the app's own files is written
platform/      a leaf: where data lives (paths.ts; space.ts: the space the process is in, below, space-folders.ts, where each has worked, and space-running.ts, what runs in one), environment overrides (env.ts), isRecord, num and parseArgs (json.ts),
               atomic JSON files (json-file.ts), secret masking and scrubbing (secrets.ts), keys in the macOS
               Keychain (keychain.ts), a sign-in's
               way back from the browser (oauth-callback.ts), the field checks settings are
               validated with (checks.ts), frontmatter, the Trash, a file's bytes as text and back (text-file.ts), two texts line by line (line-diff.ts) and that as `diff -u` writes it (text-diff.ts), a text from elsewhere as it may be shown (plain.ts), git on a stranger's repository (safe-git.ts), MCP values (mcp-values.ts), the settings plugins ask for (plugin-options.ts), where a path really is or would be made (real-place.ts), which project a folder in a git worktree belongs to (worktree-path.ts), the websites the sandbox may reach (sites.ts); the way
               to the network, for every request the app makes: which proxy, for which host, and `offline` (network.ts), whose
               certificates count (network-tls.ts), the connections and `netFetch` (network-fetch.ts), what Git is told
               (network-git.ts), the words of what went wrong (network-words.ts); it imports nothing else in src/main
office/        Word, Excel and PowerPoint files, with nothing but Node: the zip (zip.ts) and XML (xml.ts) they are made
               of, reading (docx-read.ts, xlsx-read.ts, pptx-read.ts, csv.ts; parts.ts is what they share, cells.ts
               numbers, dates and addresses), a page to look at (preview.ts), the lines the Diff pane compares
               (docx-lines.ts: which pieces of a line are tracked changes goes beside the text), writing (markdown.ts,
               docx-write.ts, xlsx-write.ts, html.ts for a PDF; package.ts, the parts of the file) and changing:
               docx-edit.ts, with docx-marks.ts (what read_file shows among the words and is no text), docx-rows.ts (a
               row of a table as an edit names it), docx-check.ts (reads the text back before it is written),
               docx-fields.ts (forms and the data behind them), docx-codes.ts (fields that Word works out itself) and
               docx-copies.ts (where the same words stand twice); xlsx-edit.ts, with xlsx-tables.ts (tables that grow),
               formulas.ts (takes a formula apart), functions.ts (Excel's own) and recalc.ts (which results may be wrong
               now). The files come from strangers, so whatever opens one runs in a process of its own (child.ts, which
               run.ts starts with limits and without the app's environment)
machines/      other machines over SSH, for a session whose folder is on one (platform/machine-path.ts: the folder as one string,
               /ssh:<host>:<path>, which finds nothing locally by itself): the connection and commands (ssh.ts), files over SFTP
               (sftp.ts), `diskOf(path)`: the same few file operations here and there (disk.ts), opening a folder there (open.ts);
               git here and there (git.ts), and the programs a repository's config can name: the keys, which command starts each, what keeps it from starting (git-programs.ts)
permissions/   auto-rules.ts (what always asks in Auto mode, protected paths, the words of a block), with the shell guard
               (command-guard.ts over shell-quotes.ts (the one place that knows where a quote, a $(…) or a ${…} ends in zsh and in bash), shell-commands.ts (a text as commands and here-documents), shell-words.ts (the words of a command), shell-line.ts (a whole line with what runs inside it, read once, or why it must not run), doc-use.ts (what becomes of here-documents), shell-functions.ts (what a function of the line does with its words), shell-values.ts (the line's own variables, within one budget), disk.ts (what is looked up on the disk for one decision), paths.ts, links.ts, read-only.ts and aws.ts; only-text.ts (words that are only text to a command); space-guard.ts and silo-guard.ts for the ways into another space and a person's signature), what a command does outside its folder (outward.ts, outward-places.ts), what a repository makes of a command that only reads (repo-programs.ts), rules.ts (permission rules) and rule-offer.ts (what a card offers to allow of a command),
               sandbox.ts and sandbox-profile.ts (the shell sandbox), the modes in order (modes.ts)
tools/         the Tool contract (types.ts), the tool groups loaded when needed and load_tools (groups.ts, below), the
               agent's own tools: files (fs.ts; find-text.ts, where the text of an edit is; text-kept.ts, the bytes an edit keeps; file-change.ts, what a write or an edit changes, for its card and its row; reads.ts, which files a session was given and as what, for the record of a flow; notebook.ts for Jupyter's, pdf.ts and the process that parses, pdf-child.ts, for PDFs; office-files.ts for read_file and documents.ts for write_document and edit_document over office/), the shell (shell.ts), a command while it runs and once it goes on alone (running.ts), long output saved to a file (saved-output.ts),
               plan, tasks, ask_user, next_step, the Terminal tabs (terminal.ts) and the PTYs behind them
               (terminal-manager.ts), and the dream's proposal tool names (proposals.ts)
hooks/         user hooks: the `hooks` block and its checks (config.ts), matchers (match.ts), running a handler (run.ts), the
               engine (engine.ts), Claude Code's tool names (tools.ts), a plugin's hooks in the open format (portable.ts), writing one into a settings.json (edit.ts); setup.ts
               wires the engine into the app
workspace/     what the app reads in the project: instruction files (instructions.ts; instruction-files.ts lists and saves them for Settings), skills and slash commands (skills.ts; writing one: skill-edit.ts),
               the tools they ask for and the files they are for (skill-rules.ts), the skill tool (skill-tool.ts), custom
               agents' files (agents.ts; those of the app: builtin-agents.ts; writing one: agent-edit.ts) and the tools they allow (agent-tools.ts), a file of the user's own to import (bring-in.ts) or to save (own-file.ts), the names of the system prompt's parts (prompt-names.ts), installed plugins and what their folders hold (plugins.ts), the keys they are signed with (plugin-keys.ts), the user's own files over theirs (plugin-local.ts), the file index
               for @-mentions (files.ts, mentions.ts), what changed (changes.ts, change-parts.ts) and what a file held (snapshots.ts, a large one: copies.ts), the text of a document to compare (office-text.ts), committing it (commit.ts), a session's other folders (folders.ts), git worktrees (worktrees.ts); all of them run git through machines/git.ts
mcp/           MCP servers: configs and the project's .mcp.json (config.ts), McpManager (manager.ts), what Settings changes of them
               (edit.ts), the servers there should be (wanted.ts), a plugin's (plugin-servers.ts), your own in a space that shares them (mine.ts), what a project folder has
               of them (view.ts), what a call's result becomes (results.ts), OAuth sign-in (mcp-auth.ts), the names a call carries for the window (mcp-names.ts)
outputs/       what the agent hands the user: artifacts and the artifact:// server (artifacts.ts, artifact.ts), the images it
               shows (images/, image.ts), the pull request and document cards (chat-cards/: pull-requests.ts, failed-checks.ts, keep-fixing.ts,
               documents.ts), printing a page as a PDF (print.ts, the service `print`); setup.ts: setupImages,
               setupChatCards
browser/       the Browser pane's main-process side and the browser_* tools (below)
config/        config.json and the settings files: the stored config and its normalising (config.ts), what a settings file may
               set and reading one (settings-file.ts), the layer they make (settings.ts), what a project's may set (project-scope.ts) and would change (project-changes.ts), what a plugin's may set (plugin-scope.ts: one line for each setting there is) and the layer theirs make under the user's (plugin-settings.ts), provider types (provider-presets.ts), what a model costs (prices.ts), the files' hooks (hooks-source.ts), an organisation's
               file and what it does not allow (managed-file.ts, managed.ts, policy.ts, policy-lists.ts, gates.ts, managed-schema.ts, below), which accounts may sign as what (signers.ts), migrate.ts, Full
               reset and Reset settings (reset.ts), the launch-order space-at-launch.ts, carry-over.ts, one-window.ts and reset-at-launch.ts; setup.ts:
               setupSettings
sessions/      sessions.ts (Session, SessionStore: the only place messages change; toMeta, toTranscript, planWaits, the Msg
               alias), writers.ts (which files the sessions of another process wrote), checkpoints.ts (what files held before a run changed them, noted beside the session's file until it
               is saved, and going back: rewindSession, only the conversation, only the files), copies.ts (which copies of large files no session needs any more), unsaved.ts (sessions whose file could not be written: told once, written again
               later; a save never throws), compact.ts (compaction's text and token estimates), model-view.ts (what the model is sent of the session),
               skill-text.ts (loaded skills: whole through pruning, carried over a compaction)
providers/     providers.ts (below), complete.ts (one model call, streamed or not, and its fallbacks; anthropic.ts, effort.ts,
               gateway-cache.ts, ollama.ts and retry.ts under it), chatgpt.ts (a ChatGPT plan's sign-in and tokens),
               responses.ts (its requests: chat completions to OpenAI's Responses API and back, as the client's fetch),
               errors.ts (what a run's errors say), voice.ts (speech to text),
               progress.ts (what the window hears while a request streams: a tool call's input being written, a long silence),
               context-window.ts (contextLimit, essentialToolsOnly, allGroupsUpFront: facts about the provider and the config; compactPoint: where
               a session is shortened, by its window or its model's price step), local-window.ts (what a local server says the window is),
               ask.ts (one-shot questions), purpose.ts (which model each goes to), provider-keys.ts (where a key is saved), key-command.ts (a key from a command), cost.ts and calls.ts (what calls cost);
               setup.ts: setupProviders and setupCost (/cost)
web/           web_fetch and web_search without the Browser pane: the one checked way to the network (fetch.ts, address.ts),
               HTML to Markdown (html.ts), the search backends (search.ts), the two tools (tools.ts); the filter a
               sandboxed command reaches its listed websites through (site-filter.ts); the way out for telemetry (telemetry-post.ts)
agent/         agent.ts (Agent: one run loop bound to one session for its life: approvals, hooks, tool execution),
               context.ts (ContextKeeper: how full the context window is, old tool output pruned, the conversation compacted),
               approval-keys.ts (what an approval answer concerned, the cards only the user answers, the
               words of an interrupted call and a hook's block),
               runtime.ts (SessionRuntime: one Agent per session, concurrent runs, foreground, SessionStatus), live.ts (LiveState,
               kept up from a run's events), saved-answer.ts (what "Always allow" saves, and its Undo),
               tool-set.ts (every built-in tool), tools-off.ts (those the settings take away), tools-list.ts (all of them for Settings → Tools), prompt.ts (the system prompt: the
               app's text, the sections, skills, servers and instructions files; the context note), prompt-parts.ts (that text
               as named parts), prompt-changes.ts (what the user, an agent's file or an organisation changed of them, once per
               run), session-prompt.ts (SessionPrompt: both for one session's agent),
               permissions.ts (the permission rules as a pure decision, and the card's labels),
               checker.ts (Checker: who judges an action in Auto mode: a model, or hooks, decision-hooks.ts), classifier.ts (that model's
               instructions, what it reads, which model it is, its answer),
               decision-hooks.ts (the app's decisions a hook takes part in: the approval card's answer, Auto
               mode's check, whether a goal is met, the summary of a compaction,
               whether a sub-session may start),
               check-test.ts and check-eval-actions.ts (Test as safety check and the eval's actions),
               learned.ts (the user's answers on cards, which the check reads as earlier decisions),
               tool-args.ts (a call's name and arguments against the tool: slips put right, misfits refused before a hook, rule or card),
               skill-use.ts (the skills a run is using: the tools they ask for that the user agreed to, the notes that offer
               a skill with a file it is for),
               schedule.ts (which calls of one reply run together: read-only ones, the rest alone, results in call order),
               together.ts (one card for several calls of a reply, and its answer for those still to come),
               turn-guards.ts (what the model is told when a reply went wrong in a way it can mend, and how often), titles.ts (session titles),
               spending.ts (what a request may cost: which runs belong to one request, and when it reached the limit; its
               calls are summed in providers/cost.ts),
               goal.ts (/goal: what a turn's end means for the session's goal, its pauses and limits) and goal-check.ts (the model
               call that reads the transcript and says whether the goal holds), goal-command.ts (or the user's command, which runs as
               a bash call of the agent's own without a row in the chat, and says it with its exit code),
               judge.ts (the model call that says whether one sentence holds for a result, for a case),
               handover.ts (what a session is told by something other than its user: when it goes, and where it is held) and
               command-ends.ts (the end of a command it left running), live-output.ts (what a command prints while it runs, for its row),
               perf.ts (where a run's time goes: numbers per run, turn and tool call, the /timing note, the timing log);
               setup.ts: setupAutoBlocks (the blocks of this app session: Allow, Settings → Permissions → Advanced →
               Recently blocked, the auto.* RPCs; the learned answers' store (auto-learned.json) and Settings → Permissions →
               Advanced → What it learned), setupContext (the context breakdown) and setupTiming (/timing, the last run's
               breakdown as a local note), setupPrompt (/prompt, the system prompt in a file), setupGoal (/goal, the goal.* RPCs and its part of the context note)
remote/        the phone page: its server, API, event stream, guard, the limits on connections, store and the certificate for HTTPS; setup.ts: setupRemote.
               What a flow waits with is signed there through the flows service (`waiting`, `sign`), with the hash of what the page showed
parts/         what a person can change, for the Customize page (docs/customize.md): the list each module registers its own part in
               (registry.ts, `app.parts`), whose a setting is (whose.ts); setup.ts answers the window
mods/          the main process's side of mods: discovery, manifests, permissions, storage, the bridge's methods (mods.ts and
               the files beside it), tools.ts (the tools mods give the agent, which McpManager.setMods puts among a folder's servers); setup.ts: setupMods and the mod:// scheme
app/           app.ts (AppHost implements App: config, store, runtime, event bus, RPC registry, registries, services, quit),
               closing.ts (what closing the window and quitting do: hide on a Mac, ask while sessions work, then end the runs),
               services.ts (the service interfaces), updates.ts (the update check and setupUpdates), network.ts (setupNetwork: the window's proxy and the RPCs of its card), reach.ts (every connection in use, called once), text-size.ts (the zoom of the window),
               worktrees.ts (setupWorktrees: sessions in git worktrees, /worktree), commit.ts (setupCommit: commits and pull requests from the Diff pane), folders.ts (setupFolders: a session's other folders, /add-dir), machines.ts (setupMachines: a folder on another machine, /ssh), policy-check.ts (silo doctor --policy: each lock tried), voice.ts (setupVoice: voice input, and who in the window may have the microphone); setup.ts: registerCoreIpc
               (the existing typed channels (window.oc.*) + the generic 'rpc' channel)
history/       the history log, search, the trash, export, expire.ts (which sessions are old enough to go), report.ts (/report: numbers and fixed words from a session's log);
               setup.ts: setupHistory and setupReport (the report as a card)
subagents/     sub-sessions (service.ts: starting, limits, merge), who the sessions are to each other (directory.ts), messages between
               sessions and reports (messages.ts, below), started as a custom agent (agents.ts; agent-files.ts is Settings → Agents: saving and trying one), the permission mode one
               works in and who may loosen it (mode.ts); setup.ts: setupSubagents
dreaming/      dreams (below); setup.ts: setupDreaming
flows/         several agents working together after a file (docs/flows.md): the reader (parse.ts, pure; meant.ts, what a line without its colon was meant as), the journal of a run
               (journal.ts) and what is worked out from it (state.ts, and next.ts: what comes next; both pure), one run (runner.ts),
               all of them (runs.ts), one step's session (step.ts) with what it is told (brief.ts, material.ts) and the tool it hands
               over with (finish.ts), signatures (signature.ts), who may give one and how a run is shown to them (signers.ts) and what others changed meanwhile (meanwhile.ts; elsewhere.ts: the runs and sessions of other processes),
               limits.ts and clock.ts, how long it waits for a provider (patience.ts), what a run of a changed flow keeps of the one before (reuse.ts), the models looked at before the start (models.ts), the files and consent to them (files.ts,
               consent.ts), what a changed file decides otherwise (change.ts, pure), which version of a plugin a run goes by (release.ts),
               the way to start one for everybody (service.ts), what Settings writes (edit.ts), /flow (commands.ts), flow_write and flow_start (tools.ts), the one
               message to the agent that started it (tell.ts; origin.ts and remote/app.js read its first line for the chat), a run for `silo run --flow` (unattended.ts), who works on it (lock.ts) and how the
               app lists one that waits and takes it over (taken.ts), what is kept of one
               (record.ts, pure, from the journal alone; record-text.ts as Markdown; record-file.ts); setup.ts: setupFlows.
               What a step may do is decided lower down: agent/flow-wall.ts, from the session's `flow` field
schedules/     scheduled tasks; flow-runs.ts: those that start a flow, whose state is the run's (through
               app.service('flows')); setup.ts: setupSchedules, and setupPower (keep the Mac awake)
plugins/       installing them (docs/plugins.md): what a link means (source.ts), fetching (fetch.ts), marketplaces (market.ts),
               who signed one (signature.ts), what is shown before installing (review.ts; sets.ts: what it sets beside what
               holds; runs.ts: what its hooks and servers run; sent.ts: who is handed a secret), the plugins one needs (needs.ts), the files the user changed in an installed one and what an update makes of them (edits.ts; moved.ts: those an update changed too),
               install, update, rollback, settings, a yes to a value, and remove (service.ts; the silo command uses it too, one
               process after the other: lock.ts), what that prints (terminal.ts), and for the one who makes a plugin a folder to
               start from (make.ts), or one made of what a project has (from-project.ts, from-settings.ts), and what is wrong with it, by file and line (check.ts,
               check-names.ts, check-paths.ts with own-paths.ts: a path that leads to its file only where it was made, check-models.ts, json-lines.ts);
               setup.ts: setupPlugins. Reading an installed one is workspace/plugins.ts, below everything that uses its parts
editors/       the agent's side of the Agent Client Protocol (docs/editors.md, below): the wire (connection.ts), the methods
               and the kept sessions (server.ts), one session's events and questions (session.ts), messages and tool calls in
               the protocol's words (content.ts)
spaces/        one closed place per customer (docs/spaces.md, below): what one holds (contents.ts; file-keys.ts: the keys that are in
               its settings files themselves), removing one with its receipt (remove.ts), opening its window (open.ts); without Electron, since the silo command uses them; setup.ts:
               setupSpaces (the File and Dock menus, the window's spaces.* RPCs)
records/       what is kept beside the conversations (docs/records.md). The audit log: what it is told of an app (audit.ts, from the
               events and changes there are; a feature with more to say notes it through the 'audit' service), a changed setting
               as lines (audit-changes.ts), what a call was about without its contents (audit-line.ts), the files and their hash
               chain (audit-file.ts), one process's writing (audit-log.ts), whether it is on (audit-on.ts), and `silo audit`
               (audit-print.ts) and what the other silo commands change (command.ts); the logs of removed spaces that an
               organisation keeps (kept-logs.ts, which `silo space remove` calls through spaces/remove.ts); setup.ts: setupRecords.
               What decided a tool call is noted where it is decided: agent/decided.ts. The usage totals: the calls of the `cost`
               events counted into the day's file (usage.ts, usage-file.ts), Settings → Usage and its export (usage-export.ts), `silo usage` (usage-print.ts), and what
               each space came to in a month (space-cost.ts).
               lock.ts: one writer at a time, since the app and a script's run write to the same files. How long things are kept
               (`retention`) and when they go: retention.ts, which has each module remove its own (history/expire.ts, flows/kept.ts).
               What a telemetry server of the user's is told of the same events (telemetry.ts)
cases/         examples with what a good answer has (docs/cases.md, below): the reader (parse.ts, pure), the folders they are in and
               the consent to their scripts (files.ts), what a case needs of the project (here.ts), all of them tried (runner.ts, with
               job.ts, what a try is told), what is switched off in a try (outside.ts), an answer held against a case (grade.ts, pure),
               what is kept (results.ts), told in a terminal (terminal.ts) and on a page (report.ts), both pure, the way in for the
               command and the window (service.ts), a session saved as a case (draft.ts); setup.ts: setupCases
```

`tools/groups.ts` holds the tool groups loaded when needed, load_tools, and the groups a message clearly needs (below).

## Spaces (src/main/platform/space.ts, src/main/spaces/)

A process is in one space or in none, from its first line to its last. `enterSpace(name)` sets `SILO_SPACE`, which its
children get too, and Git's name and address; the app calls it in config/space-at-launch.ts, the first import, for
`--space=<name>`, and `bin/silo.js` before any command. From there `configDir()`, `dataDir()` (Electron's `userData` is set
to it), `defaultWorkDir()`, `tempDir()` and the Keychain's service name answer for that space, so no feature filters by
customer: the folders are apart. `outerConfigDir()` and `outerDataDir()` are the ones outside every space, for the few that
need them (`useMine`, the guard, the list of spaces). A space that is not there is an error, never your own folders.

There is one window to a data folder: config/one-window.ts ends a second start, which hands its folder to the first
(`silo <folder>`: bin/silo-open.js → spaces/open.ts → `--folder=<path>` → app/open-folder.ts). It stands after
carry-over.ts, because the lock is a file in the data folder, and an older version's is moved only to where none is.

A window of a space is another process of the app (spaces/open.ts), with a single-instance lock on its data folder; without
any space there is no lock, as before. Each process leaves a note in `<space>/running/`, so that a space in use is not
removed. What a settings file puts into the environment is named in `SILO_SETTINGS_ENV` with a hash of each value
(`noteSettingsEnv`), and each start of Silo drops those that still have it before it reads a setting (`dropSettingsEnv`), so
none goes along into another space.

What reaches into another space asks (`SPACE_REASON`: `reachesSpace` in permissions/paths.ts for a file tool,
permissions/space-guard.ts for a command, silo-guard.ts for the `silo` command itself), and the shell sandbox closes it. The
folders a space works in are its too (platform/space-folders.ts): each run of an agent notes its folder in the data folder of
its place (`noteWorkedIn`), and `spacesOf` says whose a path is, from a list that is read at most once a second.

`test/space-places.js` holds the list of everything that turns a place of the user's into a path, with what a space does with
it: a new reader fails the test until it is on the list. It also watches a run in a space at the file system.

## Module boundaries (test/modules.js)

`npm test` runs `test/modules.js`, which reads every import in `src` with TypeScript's own scanner and holds the layout:

- main and renderer never import each other; `preload.ts` imports only shared and electron; `src/shared` declares types
  only, and its files import each other, never the `types.ts` barrel.
- An import into another module goes through its front door, `index.ts` (from an entry or a setup file, also its
  `setup.ts`); a front door holds only `export { … } from './…'` lines; a module's own files import each other directly.
- A value import points up the order (main: the list above; renderer: the kit, then widgets, composer, mcp, tool-calls,
  transcript, bars, flows, side-pane, sessions, mods, settings, pages, with `renderer.ts` on top). Type imports may point either
  way, still through the front door. No cycle runs through the value imports of main or of renderer.
- `src/main`'s top level holds only `index.ts`, `run.ts`, `run-each.ts`, `acp.ts`, `cases-run.ts`, `case-try.ts` and `headless.ts`; `src/renderer`'s only the kit, the two entries, the CSS and `index.html`.
- No file grows past its line budget (800 unless `BUDGETS` says more), and a budget comes down once its file is 100 lines under.
- The `silo` command never reaches electron through a static import; every dist path in `test/`, `scripts/` and `bin/`
  names a file in `src`; every `path.join(__dirname, …)` in src/main names a built file; every name `bin/`, `scripts/` and
  the test fixtures read from a built module is one its source exports.

The mods host does not import settings: whoever creates it passes in the section check `openSettings` needs
(`deps.isSettingsSection`, `landingFor` in `renderer.ts`), so value imports between the two run one way, settings to mods.

## The browser (src/main/browser/)

```
index.ts         what the rest of the app imports, none of it loading Electron: SessionTabs, browserTools, policy.ts's
                 siteDecision, READ_ONLY_BROWSER_TOOLS and the site card's words, the type BrowserController; the entry takes
                 setupBrowser, openChatLink, BrowserController, browserSession and zoomMenuItems from setup.ts
address.ts       resolveTarget: what a typed address or a tool's url means (a site, a local file, a search)
session-tabs.ts  SessionTabs: a BrowserController per session, made on first use; the pane shows the session in front's,
                 the others are parked (views off the window at the pane's size); deleting a session closes its tabs
controller.ts    BrowserController: one session's tabs (MAX_TABS 12; one active, the others hidden), the active view's bounds,
                 what that session's browser_* tools do on its active tab, the agent's action stamps (acting()), find, zoom, the context menu's
                 actions, DevTools, the blocked-popup strip, a popup's tab (tabIdOf), the certificate interstitial's state
tab.ts           BrowserTab: one WebContentsView in persist:browser, its TabState, the shortcuts pressed in the page
                 (shortcutOf: ⌘⇧N ⌘W ⌘L ⌘F ⌘+ ⌘− ⌘0 ⌥⌘I, taken in before-input-event so neither the page nor the menu sees them)
page-scripts.ts  the scripts run in the page: the outline with refs, text, find, wait, scroll, click targets, credential checks
safety.ts        credential fields (credentialKind) and their redaction; the prelude in the page's own isolated world
                 (SAFETY_WORLD), out of reach of the page and of browser_eval
policy.ts        pure: sites (siteOf), exempt hosts, sensitive sites, navigationRule, siteDecision, the eval guard, clickRule
                 (CAPTCHA, purchase, account), typeRule/keyRule (CREDENTIAL_REFUSAL), the card's words
session.ts       the persist:browser profile: user agent, spell checker, the cookie migration and its one-time note, Keep
                 cookies, Clear browsing data
popups.ts        window.open and target=_blank: a tab, a background tab, a floating card (createWindow keeps the opener),
                 or blocked (a fourth popup); the card's bar (popup-bar-preload.ts)
permissions.ts   the permission bar's policy and store (userData/browser/permissions.json), requests per tab, USB/HID/serial refused
certificates.ts  certificate errors: the tab's interstitial state, Proceed for this run (host + fingerprint), the pill's security
downloads.ts     will-download: sanitised unique names, the list (userData/browser/downloads.json), the agent's downloads paused for the bar
find.ts          find in page: findStep (new search or next/previous), PageFinder over findInPage / found-in-page, "3 of 12"
zoom.ts          zoom per site: Chrome's steps, the store (userData/browser/zoom.json, by host), applySavedZoom, the View menu's items
context-menu.ts  contextMenuTemplate(params, state), pure; the native menu (not popped up in the live tests: lastContextMenu)
setup.ts         setupBrowser(app): the browser.* RPC methods and pushes (shared/browser.ts), the safety wiring, quit;
                 openChatLink (the main window's window-open handler: the pane or the default browser)
```

`browser/tools.ts` is the guard every browser tool passes before it runs: `credentialCheck` (a password, code or card
field away from an exempt host is refused before anything is typed), `siteCheck` (the site card, the sensitive and sign-in
cards, browser_eval's card, refused schemes and plan mode, all from `policy.siteDecision` through `ctx.approve` with
`browser: { card, site }`), and for browser_click `clickCheck` (CAPTCHA refused, purchase and account cards). browser_type
also has the controller ask the page again after its own click (`allowSecret` only on an exempt host). Results and errors
have the page's credential values replaced with `•••`. The window's side: `browser-pane.ts` (the page tabs in the pane's strip, the popups'
state, the profile note, the zoom chip, the blocked-popup strip), `browser-bars.ts` (the permission and download bars, the
certificate interstitial, the lock in the URL pill, the downloads tray), `browser-find.ts` (the find bar), all created by
`side-pane.ts`; `settings/browser-section.ts` is Settings → Browser. None of them can answer a bar for the agent: the
answers are RPC methods only the window calls.

Feature setups, in this order, before the window opens: `setupRecords` (records/setup.ts), `setupSettings` (config/setup.ts), `setupHistory` (history/setup.ts, with `setupReport`),
`setupContext` (agent/setup.ts), `setupImages`, `setupMods`, `setupSchedules` (schedules/setup.ts, with `setupPower`), `setupSubagents`, `setupFlows` (flows/setup.ts), `setupCases` (cases/setup.ts), `setupRemote`,
`setupPower`, `setupDreaming`, `setupProviders` (providers/setup.ts, with `setupCost`), `setupBrowser` (browser/setup.ts), `setupChatCards`
(outputs/setup.ts, with `setupImages`); the others each in its own file.

## Providers (src/main/providers/, config/provider-presets.ts)

Every model service resolves to one shape, `ResolvedProvider` (name, type, label, base URL, key, bearer, headers,
model, models, context window, max output, Ollama's num_ctx/think, error), and the rest of the app asks for that:
`resolveProvider(cfg, name?)`, `makeClient(cfg)` (throws the plain error), `isOllama(cfg)` / `ollamaOf(cfg)` (the
native Ollama path, for the `ollama` block or an entry of type ollama), `activeModel(cfg)`, `listModels`,
`testProvider`. `cfg.provider` names `ollama`, `portkey` (the two config.json blocks) or a key of `cfg.providers`.
provider-presets.ts holds the types (base URL, key variable, headers) and `validateProviderEntry`, which the
settings layer, the JSON Schema and the command share; checks.ts holds the field checks, each carrying its schema
(`settingsSchema()` in settings-file.ts writes docs/settings.schema.json, `npm run schema`, which also writes the one for an
organisation's file from managed-schema.ts).

Keys stay in the main process: `windowConfig(cfg, owned)` is the window's copy (keys and header values masked, the
providers resolved in `providerView`), used by `config:get`/`config:set`/`config:changed`; `acceptFromWindow` puts the
real keys back on the way in and ignores `providers` (changed by the files, the command, `providers.setModel` and `sessions.useForNew`).

A key from a command (`keyCommand`, providers/key-command.ts) is not in a `ResolvedProvider` at all: `KEY_FROM_COMMAND`
stands there, and `fetchFor(r)`, the fetch every client and voice use, puts the real one in as the request leaves and
asks the command once more after a 401.

## The network (src/main/platform/network*.ts)

Every request the app makes goes through `netFetch` or `openSocket`; a bare `fetch`, `http.request` or
`net.connect` in src/main goes around the proxy, the company's certificates and the client certificate. `waysTo(url)`
decides: loopback straight, then `network.proxy`, then the environment, then macOS (`useSystemProxy`, given by the
window, app/network.ts). The settings layer calls `useNetwork` whenever the files were read and writes the same values
into the environment (`networkEnv`), which is how children and Git get them. Three stay outside on purpose: the
Browser pane (its session has the system's proxy, or `network.proxy` by `session.setProxy`), the app's own files
(`net.fetch` of a file URL), and what listens here (remote/, the sandbox's filter, which asks `envProxy`).
app/reach.ts calls everything in use, for `silo doctor --reach` and Settings → Developer → Check connections.

A session's own model is `Session.model` (provider, model, effort), and session-model.ts lays it over the config
(`sessionConfig`). The runtime gives each Agent `configFor(its session)` as its config, so runs, titles, compaction, the
context meter and the cost follow it without knowing; anything else that acts for a session calls `app.configFor(id)`.
It is set by the first reply (the runtime notes the model at `run_start` and keeps it at the first
`assistant_message`), by the RPCs `sessions.setModel` / `sessions.setEffort`, or at creation (forks, sub-sessions).
The window reads it as `providerView.session`, beside `providerView.active`, the app's.

A session's own permission mode is `Session.mode`, laid over the config in the same place, so `permissionMode` in the
config of a session is the one it works in; in `app.config()` it is what a session without one follows. It is set by
the RPC `sessions.setMode`, by an answer on a card or a plan (`runtime.setMode`), or at creation; `sessions.useModeForNew`
writes the app's, and `runtime.keepModes()` first gives the running sessions theirs. The window reads it as
`sessionMode`, beside `permissionMode`; like `folders` it is never taken back from there. Of two modes,
`narrower(a, b)` (permissions/modes.ts) is the one that lets less run.

A custom agent is a sub-session with `Session.agent`: its name, instructions, tool limits and turn limit, copied from its
file by `prepareAgent` (subagents/agents.ts) when it starts, and kept with the session, its forks and its history log.
`toolPool` leaves out the tools it may not have, so the groups and `load_tools` follow; `systemPromptParts` adds the
instructions and leaves out the skills, servers and instructions files it has no use for. `agentModel`
(providers/agent-model.ts) picks the model: the user's choice, the file's, the starting session's. A project's file
never names another provider. `silo run --agent` makes the run's own session such a one.

An organisation's settings (docs/enterprise.md) come from one fixed place that root alone may write: managed-file.ts reads
them again when they change and says whether they may be believed, managed.ts puts their fields over every other layer, and
policy.ts answers the one question, `policy.why(action, about)`: null, or the sentence to show. Ask it where a thing is added
and again where it is used, never keep the answer: the file may change while the app is open. `policy.refresh()` tells who
listens (`policy.onChange`): the settings are read again first, then what is running looks; the agent calls it before each step. The modules below config are given their question by gates.ts. A new way to reach a model goes through `mustAllow`
(providers/allowed.ts; `resolveProvider` also refuses a model without a price under their limit in dollars), to a website through `checkSite` (web/fetch.ts); a hook's yes counts where `mayAllow` (hooks/engine.ts)
says so. What is wrong in their files beside the whole config comes through `SettingsLayer.addCheck`, like yours. A new lock gets a try in app/policy-check.ts. No
test may write the real place: test/support/managed.js gives a folder of its own, by a function that throws where that file
is not, as in every copy that is given out.

`secrets.ts` `scrub` takes every key, OAuth token and search key the process has used out of a message, with the keys URLs and Bearer headers carry; the agent's errors, `plainError`, MCP errors and web search errors go through it.

`bin/silo.js` (the command, shipped as Contents/Resources/bin/silo and run by the app's Electron in
Node mode) loads dist/main/config/index.js, providers/index.js and platform/index.js, none of which load Electron
(config.ts requires it lazily in `configPath()`), and writes only the user's settings.json. `silo run` loads
dist/main/run.js, src/main's second entry: `runSilo(options, onEvent, signal)` makes the same `App` with its own
`sessionsDir` (`<data folder>/runs/<run>`), a `saveConfig` that writes nothing and `unattended`, which turns every
question into a refusal (approvals.ts `refuseUnattended`, with the rules unattended.ts finds would allow it) and leaves
out the tools that need the window (tool-set.ts `WINDOW_TOOLS`); then hooks and MCP, one message, and the result.
Sub-sessions are the app's (`setupSubagents` in headless.ts, for `silo acp` too): `SubagentsService.settled` waits until
none is at work and every report is taken in, `workerMode` gives them no looser mode than the run's, the card for
starting one is left out (`ApproveOptions.unattendedRuns`), and theirs are refusals like the run's. The tool of `--schema`
is handed to the run's own session alone (`runtime.handTool`). A stop is `runtime.shutDown`: a stopped sub-session's report
starts no run, and is held for `--resume`. test/silo-agents.js holds all of it.
bin/silo.js reads the flags and the piped input and prints. `silo space`, `silo audit` and `silo run --each` are in files beside it
(silo-space.js, silo-audit.js), loaded when they are asked for and handed what the commands share (`SHARED`). Nothing any of
them reaches may load Electron (test/modules.js).

`silo cases` loads dist/main/cases-run.js, whose app only looks (are the case's flow, agent and answers right?). Then
`runCases` (cases/runner.ts, also what the window's `cases.run` starts) makes one copy of the project (workspace/copy.ts:
the files as they are, the commits, no remote) with the worktree setup run in it, and for each try a copy of that and a
process of its own, dist/main/case-try.js, since the settings, the space and the guard's folders are the process's. It gets
its job as a line on standard input, and ends when that closes. It calls `runSilo` or `runFlow` with a `RunHost` (run.ts):
where the conversation is kept, which project the copy is of, and the app before it begins. `CopyOf` (config/as-in.ts) makes
what was agreed to for the project hold in the copy as long as it says the same, and a rule with the project's path hold
there too; records count for the project. What acts outside is switched off by the service `tool-swap`
(agent/tool-pool.ts), which every session of that app asks for its tools: cases/outside.ts puts a tool that says "not made",
or a stand-in, in the place of an MCP tool that is not read-only and of every tool it does not know, lets the file tools
write only where the real path is in the copy, and holds each command against `actsOutward` (permissions/outward.ts, with
outward-places.ts for where a line writes and works). It only takes away: rules and a flow's wall hold as before, and the
hooks that call nobody (`HookEngine.inTry`). The result is a file that is
written after each try, so a stop loses nothing. test/cases-*.js hold it; docs/cases.md's example is test/cases-doc.js.

`scripts/cli-package.js` (`npm run cli`) packs that command alone as release/silo-cli-<version>.tgz: bin, dist/main,
dist/shared, the skills and the packages they load, without node-pty, so one file runs on any system with Node.
`action.yml` with `action/index.js` is the GitHub Action (docs/github-action.md): plain Node, no packages, started by the
runner from the repository at the tag. It downloads that file for the version in package.json, asks GitHub for the pull
request's diff, runs `silo run --stream --no-secrets` with an environment that has none of its own inputs or tokens, and
writes the comment, the summary and the outputs. test/cli-package.js runs the unpacked file; test/action.js the action,
against a stand-in for GitHub.

`silo acp` loads dist/main/acp.js: `serveEditor` reads JSON-RPC from standard input, one message per line, and makes an
`App` for each session the editor opens, with its own `sessionsDir` (`<data folder>/editor/<session>`), its own
`SettingsLayer` (AppOptions.settings: a process with several folders cannot share one) and `editor` instead of
`unattended`: the window's tools are left out here too, and its approvals, questions and plans go to the editor as
requests (`EditorSession`), those of its sub-sessions with their title in front. A turn's answer is sent when the
session's run has ended, with every run a goal, a plan's build or a sub-session's report added to it; a cancel stops the
sub-sessions too (`SubagentsService.stopFamily`). test/acp.js drives the command as an editor does.

## App (src/main/app/app.ts)

```ts
export type Disposer = () => void;
export type Command = CommandInfo & { run(args: string, ctx: { sessionId: string }): CommandResult | Promise<CommandResult> };
export interface App {
  readonly userData: string;                       // Electron's userData folder
  readonly appRoot: string;                        // app.getAppPath()
  config(): AppConfig;                             // its provider and model: what new sessions start with
  configFor(sessionId: string): AppConfig;         // with the session's own model and permission mode in it
  windowConfig(): AppConfig;                       // the window's copy: no keys, the providers resolved
  updateConfig(change: Partial<AppConfig> | ((current: AppConfig) => AppConfig)): AppConfig; // normalise, save, onConfig, push 'config:changed'
  onConfig(cb: (next: AppConfig, prev: AppConfig) => void): Disposer;
  window(): BrowserWindow | null;
  push<K extends keyof RpcEvents>(channel: K, payload: RpcEvents[K]): void;   // dropped without a window
  readonly rpc: { handle<K extends keyof RpcMethods>(method: K, fn: (...args: Parameters<RpcMethods[K]>) => ReturnType<RpcMethods[K]> | Promise<ReturnType<RpcMethods[K]>>): Disposer };
  readonly store: SessionStore;
  readonly runtime: SessionRuntime;
  readonly events: { on(cb: (sessionId: string, ev: AgentEvent) => void): Disposer };  // every event of every session, in order
  readonly tools: { register(tool: Tool): Disposer; list(): Tool[] };
  readonly prompt: { add(id: string, section: (info: { cwd: string; mode: PermissionMode; sessionId: string }) => string, opts?: { optional?: boolean; restricted?: boolean; perSession?: boolean; group?: ToolGroup }): Disposer };
  readonly commands: { register(cmd: Command): Disposer; list(): CommandInfo[] };
  readonly parts: { register(part: Part): Disposer; changed(): void; onChanged(cb: () => void): Disposer; list(cwd: string): Promise<PartInfo[]> };
  provide(name: string, service: unknown): Disposer;
  service<T>(name: string): T | undefined;
  onQuit(fn: () => void | Promise<void>): void;   // last registered first, 3 s each, after every run was stopped
}
```

- Registering a name twice (tool, prompt id, command, RPC method, service) throws; a disposer removes only its own entry.
- `updateConfig` puts a new working directory first in `recentDirs`. Folder invariant: `config.workingDirectory`
  is the folder of the session on screen. Bringing a session on screen moves the app there (if the folder still
  exists; otherwise the session adopts the app's folder); changing the folder from the UI moves the session on
  screen. A run keeps the folder it started in, and its environment.
- `app.config()` is the config of the project on screen. What works in a session's folder reads `app.configFor(id)`, or
  `app.configIn(cwd)`: the same without what the project on screen sets, with what that folder's own trusted
  settings.json sets, and its variables (`envOf(cfg)` in platform/env.ts, for child processes and keys). An agent has
  the MCP servers of its folder (mcp/view.ts), never another project's.
- Registered tools: plan mode offers those that are `readOnly`, and `inPlan` ones, which ask there with `userOnly`
  (session_spawn). One that is not read-only shows an approval card
  before each run (Allow once, or for the session), unless it carries `asksItself: true`: then its `run` calls
  `ctx.approve` for whatever needs a yes. A built-in tool's name is refused; `register(tool, { replace: true })` puts the
  tool in the built-in one's place, in every mode, until its disposer runs. Prompt sections are appended after the
  project instructions; an empty string adds nothing.
- A part (`app.parts.register({ id, name, what, group, now(cwd), opens })`, src/main/parts/) is a row of the Customize page:
  a plain name, a sentence on what it is, what holds in a folder now in one line, where that comes from, and what a
  click opens. Each module registers its own in its setup.ts, and the page is drawn from the list, so a new kind of part
  needs no change there. `now` never holds a secret (every line passes `scrub` all the same). A module whose part shows
  something the config does not (files, servers) calls `app.parts.changed()` when that is another.
- A tool that is not needed for plain coding work is registered with `optional: true`, and the prompt section that
  explains it with `{ optional: true }`. Both are left out altogether when the user chose the essential tools
  (`AppConfig.toolSet: 'essential'`, `essentialToolsOnly` in context-window.ts), and the model is told what is off.
  The scheduling, session and mod tools are registered this way. (`auto` used to do the same under a 32k-token window;
  as tool groups, below, they cost nothing until loaded.)
- **Tool groups** (tools/groups.ts): `Tool.group` puts a tool in a group: `browser`, `terminal`, `sessions`,
  `schedules` and `mods` (the browser and terminal tools say so themselves; the features register theirs with it), and
  `{ group }` does the same for a prompt section. Every tool definition goes with every request, and these took about
  half of the fixed part of each one, so the agent splits what a session may use (`toolPool`: mode, trimming, a tool
  set of its own) from what a request offers (`toolsFor`). It is built so that a provider's prompt cache keeps working:
  - The tools only grow at the end: the pool's core tools with `load_tools` after the built-in ones, then each loaded
    group's tools in the order the session loaded them (`Session.toolGroups` keeps that order). Nothing is unloaded or
    reordered; a load changes the list once.
  - `load_tools`'s definition never changes in a session: one line per group the session can load (≤250 characters),
    loaded or not, and an enum of them.
  - The system prompt never changes as groups load: it names the groups in one line, and the browser's rules, the
    Terminal pane and a group's registered sections are not in it. They come in the load's result (`groupLoadText`:
    `GROUP_GUIDANCE` for the built-in groups, `promptFor({ onlyGroup })` for the registered ones), in the conversation.
  - A loaded group stays loaded: saved with the session, copied on fork, untouched by compaction and rewinds. When a
    compaction folds a load's result, the brief repeats it (`foldedGroupsText`, a section of `compactedPreamble`).
  A group is loaded by `load_tools`, by a call to one of its tools by name (before the reply's calls are stored, so
  `shownArgs` and hooks see the tool; the agent stores a `load_tools` call of its own first in that reply, with the
  load's result, then the call runs as usual), or before the first request by a message that clearly needs it
  (`groupsForMessage`: a web address it asks to open, or one named with the word browser; other sessions or this one's
  name; any message from another session loads `sessions`; again a `load_tools` call of the agent's own, right after
  the message and its context note). `load_tools` is the agent's own: it runs before the reply's other calls,
  without a tool row, an approval or hooks; `toTranscript`, the export and Auto mode's check leave its calls out.
  `toolSet: 'all'` (`allGroupsUpFront`) offers every group from the first request, with the browser's rules, the
  Terminal pane and every section in the system prompt, and no `load_tools`; a session with a tool set of its own has
  no groups. The context meter's "Tool definitions" is what the request offers. A native Anthropic path could send
  every group's tools from the first request marked `defer_loading` (the pool, in the same order) and have `load_tools`
  return `tool_reference` blocks, with the cache breakpoint on the last core tool; the groups are described in one
  place for that.
- **A session with a tool set of its own** (`Session.tools`, a list of names; a dream's session): its agent is offered
  exactly the built-in and registered tools it names, in every permission mode, and never an MCP tool; the system prompt
  names those tools instead of describing the shell and the browser, leaves out the mode text, the skills list, MCP and
  the instructions files, and gets only the prompt sections added with `{ restricted: true }` (which no other session
  gets). A tool registered with `scoped: true` is offered to no session whose tool set does not name it.
- `runtime.claimPlans(fn)` lets a feature decide a plan of its own (a dream's, `PlanInfo.kind: 'dream'`): the runtime
  marks the plan decided and, when `fn` returns true, neither switches the permission mode nor starts a build run.
- `AppHost` (the concrete class) adds `invokeRpc`, `showSession`, `promptFor`, `runQuit`, `setWindow`, `mcp`,
  `terminal`, `artifacts`. Features should use `App` only. `createApp(opts)` works without Electron (tests).

## A pull request's failing checks (src/main/outputs/chat-cards)

failed-checks.ts reads what the failed checks printed (`gh api …/actions/jobs/<id>/logs`, or a check's or status's own
report) into a file of `savedOutputDir('check-logs')`, and words the message. The message counts as the user's words, for
the model and for Auto mode's safety check, so nothing that came from GitHub is in it: the URL as parsed, two numbers, our
path. Fix sends it from the window like any typed message. keep-fixing.ts repeats it from the main process (message
origin `checks`, a frame line that origin.ts and remote/app.js take off), one session per pull request, in memory only;
its rules are checked on a hand-moved clock by test/pr-fixes.js. It pushes `cards:pullRequest` to the cards.

## SessionRuntime (src/main/agent/runtime.ts)

```ts
foregroundId(): string;                      setForeground(id): Session;   onForeground(cb: (id, prev) => void): Disposer;
get(id): Session | undefined;                agentFor(id): Agent;          // made on first use, bound for life
create(opts?: { cwd?; parentId?; origin?: SessionOrigin; title?; foreground? }): SessionMeta;
send(id, text, attachments?, opts?: { origin?: MessageOrigin; from?: string }): SendResult; // run, or queue when running
stop(id): void;  stopAll(): void;  shutDown(): void;  // the app quits: every run stops and no other starts
isRunning(id): boolean;  running(): string[];   // at most subagents.maxTotal (6)
status(id): SessionStatus;  live(id): LiveState;  meta(id): SessionMeta;  list(drafts?): SessionMeta[];  // metas carry status
respondApproval(id, ok, always?, scope?): boolean;   // finds the agent holding the card; mode switch / project rule for that session's folder
respondPlan(sessionId, planId, decision): void;       // marks the plan; build decisions switch the mode and start the build (unless a claimPlans handler takes it)
claimPlans(fn: (sessionId, plan, decision) => boolean): Disposer;
findApproval(id) / findQueued(id): Agent | undefined;  forget(id): void;  planDecided(id): void;
onEvent(cb: (sessionId, ev) => void): Disposer;  onStatus(cb: (sessionId, status) => void): Disposer;  onListChanged(cb): Disposer;
emit(id, ev): void;                          // an event no run produced (a merge note appended between runs)
```

Every agent emits through the runtime, which notes the event in the session's LiveState/status, hands it to
`onEvent` listeners (= `app.events`), then to the window as `('agent:event', ev, sessionId)`, deltas coalesced every
30 ms per session. A queued message goes in before the next model call; `Agent.afterTurn` is the one place that says whether
a run ends with its turn, and looks at the queue again after a Stop hook and the goal's check. `send` with a non-user origin to a running session queues it like a typed message; if the run is
stopped before delivery the message is dropped (`queue_dropped`), so the sender decides whether to resend (a message
from another session is held instead: see Messages between sessions). What the user typed is kept until it is in the
conversation: `app.drafts` (src/main/sessions/drafts.ts) holds each session's draft and its undelivered messages in
`sessions/drafts/`, the window takes both when it shows the session (`drafts.get`), and `list(true)` has the sessions
with nothing but a draft too. Every call of the window names its session as its first argument, read before the first
await; a call for a session that is gone is refused ("That session is gone."), and nothing falls back to the
foreground one. What the window says beside the conversation (an `error` event, why a run stopped) is kept with the
session as notes (sessions/notes.ts): `toTranscript` puts them at the end of their turn as `{ role: 'note' }`, no model
is sent them, and `session.lastRun` says how the last run ended (`status.failed`). "Send now" on a queued row (`chat:sendNow` →
`Agent.sendNow(id)`) takes the message out of the queue and cuts the run (`cut()`; a Stop until the next run starts puts it
back, and nothing follows); the run's end emits
`run_end { reason, continued: true }` with the agent still `running` and starts the next run with that message at once
(`queue_delivered` when its UserPromptSubmit hooks accept it, `queue_dropped` when they refuse it). The rest of the queue
stays and is delivered after that run's first model call. Listeners treat a `continued` end as no end at all: no
notification, unread mark, schedule or dream status, and keep-awake holds. A sub-session reports nothing at a
`continued` end; when the cut run was one another session started, the run that follows keeps that origin and reports
once, at its own end, with its reason and text (a turn the user drove stays unreported).
Status: `running`; `attention` 'approval' while an approval card waits, 'question' while an ask_user card waits,
'plan' after a run ended with an undecided plan;
`unread` (stored on the session) when a run ended off screen or a message from another session reached it there, cleared by `setForeground`. Shared resources: the
browser's tabs are per session (a background session's `browser_*` calls act on its own tabs, out of sight; a background
artifact is stored without navigating). Terminal tabs and MCP servers are shared.

## Agent, tools, store

- `new Agent(getConfig, browser, store, getSkills(cwd), emit, terminal?, artifacts?, mcp?, opts?: { session?, app?, foreground?, tools?, prompt? })`.
  `run(text, attachments?, { origin?, from? })`, `enqueue(text, attachments?, { origin?, from? })`, `cwd()`.
- Events added: `user_message { text, images, origin, turn?, from? }` after each user message enters the
  conversation (`queue_dropped { id }` instead, with the id `send` gave, when the run ended before the user's message did or a hook
  refused it: `app.drafts` has it then),
  `assistant_message { text, toolCalls }`, `approval_resolved { id, ok, scope }`, `run_end.text`.
- A Stop in the middle of a reply keeps its text (`Thoughts.cut`) and adds `STOPPED_NOTE` for the model; calls that had not
  arrived whole are dropped.
- `ToolContext` adds `sessionId`, `app?`, `foreground()`, and `approve(name, detail, target?, { custom?, alwaysAsk?, userOnly?, sessionKey?, sessionLabel? })`:
  a custom approval is refused in plan mode, asks in ask/acceptEdits/auto, runs in bypass unless `alwaysAsk`; its
  card has only Allow and Deny (`alwaysLabel`/`projectLabel` are ''), unless it has a `sessionKey`: then `alwaysLabel`
  is its `sessionLabel`, "for this session" records the key on the agent, and a later call with that key runs without
  a card (never a project rule; plan mode still refuses). `userOnly`: the card is asked for in every mode, plan mode
  included, and no hook's allow stands in for it.
- A tool whose arguments can hold a secret has `shownArgs(args, ctx)`: asked before the assistant message is stored, it
  gives the arguments the transcript, the tool row and hooks get (browser_type's text into a password field is
  `•••`); the call runs on the real ones. A call that finds a secret only while it runs returns `hiddenArgs`, and the
  stored call is hidden then (the history log's copy of the message, written before, keeps the text).
- `SessionStore.append(s, msg)`, `truncate(s, length)`, `replaceAll(s, msgs, reason)` are the only writes to
  `session.messages`. `onMutation(cb: (session, op: SessionMutation) => void)` also reports `save`, `create`,
  `fork { from, seedLength }`, `rename { title }` and `delete` (before the file goes). Compaction uses reason 'compaction'.
- A fork's `seedLength` is how many of its live messages are its source's, a stored compaction's `seeded` how many of its
  folded ones (sessions/split.ts, `ownMessages`; counted anew at each fold and rewind, and logged with them).
- `Session` has `cwd`, `parentId`, `origin`, `unread`; checkpoints (`Turn`) keep a message's `origin`/`from`,
  which `toTranscript` puts on the user item. `toTranscript(s, { running })` leaves out tool calls still in flight.

## Messages between sessions (src/main/subagents/, src/renderer/transcript/session-messages.ts)

`session_send` and `/send` go through `SessionMessages.message()` (messages.ts): one head line frames the text,
`[Message from session "<title>" (<id>), your <relation>. Not from the user: … <where the answer goes>]`
(`messageHead`; one line with no `]` inside, which `origin.ts`, `remote/app.js` and `test/origin.js` rely on; `peerNote`
words the answer by relation: a sub-session's reply reaches its parent by itself, a parent answers a sub-session's
question with `session_send`, anyone else answers in its reply and messages back only when asked), then
`runtime.send(…, { origin: 'session', from })` starts a run or queues it for the next turn boundary (through
UserPromptSubmit, which sees `silo_origin`/`silo_from_session`). Parent and own sub-sessions need no approval
(`closeKin`); any other target asks with `sessionKey: 'session_send:<id>'`; a session with a schedule or a dream in its
parent chain (`unattended`) is refused anything but its kin, without a card. Reading goes by `readRule`: the `family`
(kin, siblings, forks) is free, any other session asks with `sessionKey: 'session_read:<id>'` (`readOnly`, so Plan mode asks
as well), and an unattended session is refused outside Bypass. `session_list`, and what a failed lookup tells a model
(`byModel`), go by `mayList`: the family and the sessions of the same `projectFolder`; `/sessions` shows the user all. While the receiver's plan waits
(`attention === 'plan'`) messages and sub-session reports are held, in order, and handed over on the tick
after `onStatus` says it no longer waits (so a build run starts first); a message still queued when a run ends is held
again rather than dropped; a deleted session's go with it. A report the parent refuses (it compacts, or every run slot
is busy) is held with `until: 'room'` and goes when the compaction or any run ends, or with the parent's next run. What
is held is in the session's file (`Session.held`), so it outlasts the app: `shutDown()` lets no report start a run, the
quit waits for the stopped sub-sessions to end (`reportsKept`), and after the next start all of it joins the receiver's
next run. All of that is agent/handover.ts (`handoverOf(app)`, one per app), which command-ends.ts uses too: the end of a
command left running is origin 'terminal', and its rules (`setRules`) let it start no run after a Stop, while a plan
waits or past `MAX_WAKES`. While a goal waits for sub-sessions, whichever ends last sends it on: a turn the user drove
and one of a merged sub-session then report too, a deleted one leaves `goneText`, and past `NOTE_CAP` the goal is paused
and says so. The prompt section `session-messages` (not optional) is
there once the session has a turn with origin 'session' or is a sub-session. The runtime sets `unread` on an off-screen
session as soon as such a message reaches it. In the window an item or event with origin 'session' is a
`.msg.user.session-msg` line (`transcript.addUserRow` keeps Copy, Rewind and the matching to transcript items), and a
`session_send` call is a line of its own (`ownRow` in tool-groups.ts: a ToolCard that is not a `.tool`, so it never folds).

Two sessions cannot answer each other without end: `SessionMessages.exchanges` counts, per pair (`pairKey`), the messages
`message()` hands over from a model (`session_send`), either way, except a parent's to its own sub-session (its report
back is capped by `NOTE_CAP`). At `PEER_CAP` (4) the next one is held with `until: 'user'`: it starts no run and joins
none, and both sessions get `pauseNotice()` once per pause through `notice()` (after the run, when one is going, so it
is no extra turn). A message from the user in either session (origin user, queue or remote), or one the user sends
between them (`/send`: `byUser`), resets the pair in `resume()`, which turns those held messages
into `until: 'run'` ones for the receiver's next run. `notice()` lines are origin 'command' from 'sessions'; the window
and the phone show them as quiet notices (`appNotice` in origin.ts), not as bubbles.

## RPC (src/shared/rpc.ts) and preload

`oc.rpc(method, ...args)` → one `ipcMain.handle('rpc')` → `app.rpc.handle` registry (unknown names reject).
`app.push(channel, payload)` → one `'rpc:push'` channel → `oc.onPush(channel, cb)`. Features extend
`RpcMethods = CoreRpc & …` and `RpcEvents = CoreEvents & …` in rpc.ts. Core methods: `commands.list`,
`commands.run(name, args)`, `sessions.live(id)`, `sessions.transcript(id)`. Core pushes: `config:changed`,
`sessions:changed` (the list with statuses), `sessions:show` (a notification was clicked, or every session was deleted and this is the fresh one).

`sessions:switch` takes the transcript and the LiveState at the same instant (after flushing that session's
pending deltas); the next `sessions.live(id)` returns that snapshot, and every later event reaches the window
after the switch reply. The renderer buffers the session's events between the two replies and replays them.

## Renderer modules

`renderer.ts` is the composition root: the window's config, the error shown next to a control, the debug hook
(`window.__oc_debug`), the feature wiring, init, drag-and-drop and the welcome suggestions, plus the parts that reach
into everything (`handleEvent`, the keyboard shortcuts, the composer's placeholder). Everything else is a module made
with a `createX(deps)` factory, called at the point in `renderer.ts` where its code stood (so every listener is
registered in the same order), and reached through what the factory returns; the chat bar's wiring
(`composer/composer-view.ts`) stood in two places and is called at the second, where its listeners were registered.
Mutable state several modules read stays behind accessors (`running()`, `compacting()`, `statusState()`,
`currentSessionId()`, `sessions()`, `titleEditing()`); a variable that a module writes and `renderer.ts` also reads or
writes is a member of the one `state` object both hold (`rewinding` and `turnSync` for `transcript/rewind.ts`,
`activePlan` for `transcript/cards.ts`, the debug hook's `debugMcp` and `debugRules` for `settings/panels.ts`, `sending`
for `composer/composer-view.ts`), where `state.config` is an accessor to `renderer.ts`'s own `config`.

`src/renderer` keeps at its top level the two entries (`renderer.ts`, `artifact-viewer.ts`), the kit (`dom`, `icons`,
`highlight`, `markdown`, `rpc`, `bus`, `home`: each file its own front door), the CSS and `index.html`: the artifact
server serves the viewer and the kit it needs by flat name, and the build copies the CSS flat for `index.html` to link
in cascade order. The rest is twelve modules, one folder each with an `index.ts` front door, listed in their order:

```
widgets/          popover.ts (menus and tooltips), whose.ts (This project, Yours, Plugins, Built in), confirm.ts (the in-app confirmation), diff.ts, flow-change.ts (what is different in a changed flow), file-card.ts (the compact
                  card of a file: tile, title, "Document · MD", for documents and artifacts), tracked-text.ts (a Word
                  document's tracked changes in a diff), folder-row.ts, space-dialog.ts, card-keys.ts (when a key may answer a card),
                  shortcuts.ts (the shortcuts sheet), strip-fit.ts (how the strip shares its width: natural widths, shorter titles,
                  icon-only tools, icon-only pages; pure, test/strip-fit.js)
composer/         the chat bar's parts: composer.ts, attachments.ts, queue.ts, mentions.ts (the @ picker), slash-menu.ts (the "/" menu),
                  voice.ts (the microphone button: records, mixes down to WAV, writes the text at the caret), drop-files.ts
mcp/              the MCP panel (mcp.ts), the /mcp card (mcp-card.ts) and MCP naming (mcp-model, mcp-labels, mcp-args, mcp-calls)
tool-calls/       tool rows: tool-card.ts, their long parts (blocks.ts), what a command prints meanwhile (live-output.ts) and the terminal's (terminal-rows.ts), their words
                  (labels.ts, tool-labels.ts, tool-activity.ts) and paths (paths.ts);
                  tool-groups.ts (the runs that fold into one line: settleRun, updateGroup, refoldAll; the rows still running);
                  approvals.ts (the approval card and the question card, and which one waits; approval-list.ts: one about several
                  things), questions.ts, answers.ts (the
                  answers in the conversation), tasks.ts, artifacts.ts
transcript/       transcript.ts (following new content, user and system bubbles, the streaming reply and the thinking block,
                  the transcript's clicks), transcript-items.ts, turn-fold.ts (+ turn-fold-model.ts), turn-changes.ts
                  (the card of changed files), plan.ts, images.ts,
                  next-step.ts, context.ts (the context meter), origin.ts, reply-time.ts, found-text.ts
                  (where a search result opens),
                  session-messages.ts ("Received message from …" and "Messaged …" lines, the other session's name linked),
                  chat-cards.ts (the pull request and document cards under a reply: what a reply names, and what the calls
                  before it made; the rules and words in chat-cards-model.ts, checked headless by test/chat-cards.js; `gh pr
                  view` through the RPC `cards.pullRequest`, src/main/outputs/setup.ts and outputs/chat-cards/, contract
                  src/shared/chat-cards.ts; Fix and "Keep fixing until green" on it: below)
bars/             header.ts (the mode and model chips and their menus, applyConfigToUi, config:changed), modes.ts, effort.ts,
                  provider-view.ts, status-line.ts (run state, the status line, the spinners' one timer, compaction status,
                  /compact), connection.ts (the Ollama check and banner, the folder picker, the recent-projects row), setup.ts
                  (the setup strip and its actions, "Start Ollama", "Get Ollama"), run-error.ts (the buttons and details of the error that ended a run),
                  update-line.ts, coming-from.ts (the first start's line for who knows another agent),
                  space-mark.ts (the space's name and dot, File → New space…), sidebar-room.ts (the sidebar, and when it
                  steps aside for the side pane or the details)
flows/            the Flow tab: flow-panel.ts (what is on screen and why: a run, a flow before it runs, the list, or the
                  sub-sessions), flow-model.ts (pure, test/flow-panel.js: a FlowRun and a width become cards, boxes, lines and
                  their texts), flow-graph.ts (draws them; every card keeps its element, only what changed is written),
                  flow-start.ts (the list and a flow's page), flow-batch.ts (runs started at once), flow-go-on.ts (a run whose flow changed), flow-meters.ts, flow-sign.ts (the signature), flow-source.ts (the RPC `flows.*`,
                  or a stand-in in memory: `__oc_debug.flow.mock`); contract src/shared/flows.ts
side-pane/        side-pane.ts (the pane's one strip: page tabs, and Diff, Terminal, Flow and the mods' panes as tabs; the toggle,
                  the URL bar, the native browser view's bounds), pane-resizer.ts (the rail that sets its width), browser-pane.ts (the browser's page tabs, popups,
                  profile note, zoom chip and blocked-popup strip), browser-bars.ts (the permission and download bars, the
                  certificate interstitial, the URL pill's lock, the downloads tray), browser-find.ts (the find bar under the
                  URL bar), new-tab-page.ts (a blank tab's page: the tools the strip can open), terminal.ts (the Terminal pane:
                  an xterm per shell tab, and their own row of tabs, shown only while there are two or more), changes.ts
                  (Diff), diff-comments.ts (the comments on its lines; diff-comments-model.ts: where one sits after the file
                  changed, and the message they make), diff-undo.ts (Undo on one change; diff-undo-model.ts: its lines),
                  commit-form.ts (Commit: app/commit.ts does it)
sessions/         sidebar.ts (+ sidebar-model.ts; the rows' elements in sidebar-rows.ts), run-rows.ts and sidebar-runs.ts (a run
                  of a flow as one row, its steps under it), work-rows.ts and sidebar-work.ts (a sub-session's line of work,
                  written in place from its events; `sessions.work` gives what was before), child-cards.ts (the cards its
                  sub-sessions wait for, over the chat bar), sessions-view.ts (the session list and statuses, the session on
                  screen (showSession), new/delete/fork, title editing)
mods/             mods-host.ts (the seats, injected styles, the bridge, the cards), ask-frames.ts (hooks and tool calls handed to
                  a mod's views), logic.ts (its pure parts), model.ts (the mod
                  and look model Settings → Mods and Appearance show)
settings/         settings-page.ts (the page around the sections), the sections (…-section(s).ts, look-tab.ts, look-preview.ts,
                  browser-section.ts is Settings → Browser), model.ts and models-model.ts (pure), rules.ts (the rules panel), form.ts (a form in a section; agent-form.ts is an agent's),
                  parts-page.ts (the one page that Agents, Skills, Flows, Mods, MCP servers and Plugins are: the head with New ⌄,
                  the list by whose, the editor under a row), text-parts.ts (the editor of a skill or a flow), settings-mock.ts (stands in for the main process, for the tests),
                  auto-blocked.ts (Auto mode's blocked actions), project-notice.ts (a project's settings.json waits), plugin-sets.ts (what a plugin sets and
                  changes, on its card, and the line on a row whose field it sets)
pages/            pages.ts (the host, below), customize-page.ts (the list of parts), cases-page.ts (behind its row Cases; case-dialog.ts: "Save as a case…"), scheduled-page.ts (with task-parts.ts: a run's row and the rhythm's fields, and
                  task-flow.ts: a task that starts a flow), dreaming-page.ts, dreaming.ts (the dreams and their proposal
                  cards), pages-model.ts (pure; test/pages.js)
palette/          the command palette (⌘K): dialog.ts, entries.ts (what it finds, each kind from the list its own menu is drawn from),
                  model.ts (what fits what is typed; pure). The window's actions with their keys are widgets/actions.ts:
                  the keys, the shortcuts sheet and the palette read it, renderer.ts says what each does
```

## Renderer seams

- `bus.ts`: `bus.on(name, cb)` / `bus.emit`. Events: `'agent-event' (ev, sessionId, onScreen)` for every event
  before renderer.ts handles it, `'session-shown' (sessionId)` after a switch/new/fork rendered, `'config' (config)`
  whenever the window's copy changes, `'sessions' (metas)` after each list refresh.
- `rpc.ts`: typed `rpc(method, ...args)` and `onPush(channel, cb)`.
- `transcript-items.ts`: `registerTranscriptItem(role, render: (item) => HTMLElement | null)`, used by
  `renderTranscript` for roles it does not know; `appendTranscriptItem(item)` appends one live. Dreaming registers
  `proposal` (a `propose_*` call, `{ role: 'proposal', proposalId, … }` from `toTranscript`), drawn from the dreams the
  window keeps (dreaming.ts).
- `renderer.ts`: events of the session on screen go to `handleEvent` as before; others update the sidebar status
  (spinner, `.status-dot.attention`, `.status-dot.unread` inside `.trail`) through `sessions-view.ts`. `showSession(id)`
  (sessions-view.ts) renders transcript + LiveState. Hook a feature up under its marker in the "Feature wiring" block above `// ---------- Init ----------`
  (`// [feature:mods]`, `pages`, `settings`, `sidebar`, `tasks`, `images`, `history`, `schedules`, `subagents`, `remote`, `dreaming`).
- `pages.ts`: pages in the main column in place of the session (`.shell.page-open` hides `.content` and the top bar's
  title and buttons, and the native browser view). A route (`scheduled`, `task`, `dreaming`, `project`) is rendered by
  a page module (scheduled-page.ts, dreaming-page.ts) into `#page-view`, which returns its breadcrumb for the top bar
  (`#page-crumbs`). `'session-shown'` closes the page; `⌘[` goes back. The pure words, filters, templates and the New
  task form's rhythm are in pages-model.ts (checked headless by test/pages.js). Debug: `__oc_debug.pages`.

## Dreaming (src/main/dreaming/)

```
setup.ts    setupDreaming: the service, RPC, the dream's tools and prompt section, /dream, the daily timer
digest.ts   a session's turns from its history log (sessionTurns), the dream's first message (buildDigest), history_read's text
apply.ts    proposals as files: checkSkill / checkMemory / checkMod, applyProposal, revertProposal, the allowed places
tools.ts    history_read, history_search, propose_skill, propose_memory, propose_mod, withdraw_proposal (scoped)
service.ts  Dreaming: projects(), start(trigger, cwd?), one dream at a time, the modes, the plan, tick() for the daily dream
store.ts    dreaming.json (atomic): dreams with proposals, what applying replaced, cursors, the daily mark
```

A dream is a session with `origin: 'dream'`, `Session.dream = { id, waiting }` (the sidebar reads `SessionMeta.dream`) and
`Session.tools` set to the reading and proposal tools, so it stays a dream after a restart. Services: `app.service<Dreaming>('dreaming')`;
it reads logs through `HistoryService.read`. RPC: `dreaming.get|set|run|stop|list|projects|apply|dismiss|applyAll|revert`, push
`dreaming:changed`. Nothing for mods through the bridge yet. The defaults are `DEFAULT_DREAMING` in config/config.ts and the
proposal tools' names `PROPOSAL_TOOLS` in tools/proposals.ts; src/shared is types only, so the window keeps its own copy
in src/renderer/pages/dreaming.ts, and test/dreaming.js checks they agree.
