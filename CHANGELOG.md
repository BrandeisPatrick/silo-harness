# Changelog

## 0.23.0 — 2026-12-27

Plugins from a Git link, Silo on your ChatGPT plan, flows that wait for your signature, and work that goes on without you, from a script or towards a goal.

### Highlights

- **Plugins from a link.** Paste a Git link in "Plugins" and get skills, commands, agents, hooks, servers and mods, after seeing every command they run ([details](docs/plugins.md)).
- **Your ChatGPT plan.** "Continue with ChatGPT" signs in in your browser, and Silo runs on the plan you already pay for, with no API key ([details](docs/configure.md#subscription-plans)).
- **Work without you.** `silo run` runs the agent once from a script or CI job, and `/goal` keeps a session at work until a condition holds ([details](docs/reference.md#goals)).

### New

- **A model per session.** Each session keeps its own model and effort, so a small and a large model can work side by side ([details](docs/reference.md#a-model-per-session)).
- **Custom agents.** A file in `.claude/agents` gives a sub-session its own instructions, tools and model; Claude Code's files work as they are ([details](docs/agents.md)).
- **Git worktrees.** "Worktree" on the welcome screen starts the session in a copy of the repository on its own branch ([details](docs/reference.md#git-worktrees)).
- **Sub-sessions in worktrees.** The agent can give each sub-session a worktree, and merging one names the branch to merge.
- **The `/worktree` command.** It lists a project's worktrees, starts a session in one, or removes one with nothing left to commit.
- **Comments on the diff.** Comment on lines in the Diff pane and send them to the agent as one message ([details](docs/reference.md#comments-on-the-diff)).
- **Fix failing checks.** The pull request card sends the agent what failed, once with "Fix" or up to three times with "Keep fixing until green" ([details](docs/reference.md#pull-requests)).
- **Skill switches.** "Skills" in Settings turns each skill on or off ([details](docs/skills.md#turning-a-skill-off)).
- **Skills for certain files.** A skill with `paths` is offered when the agent gets to a file it is for ([details](docs/skills.md#skills-for-certain-files)).
- **Coming from Claude Code or Codex.** One page says what of your files, rules, commands and keys works here, what does it instead, and what is different on purpose; the first start links to it ([details](docs/coming-from.md)).
- **The commands you know.** `/clear`, `/model`, `/resume`, `/rewind`, `/diff`, `/plan`, `/commit`, `/init` and the rest do here what they do in Claude Code and Codex; a `/word` nothing knows stays in the chat bar instead of going to the model ([details](docs/coming-from.md)).
- **A card shows what changes in the file.** A write or an edit is compared with the file on the disk, line by line, and one that replaces a file asks to overwrite it; its row and the turn's list count the same, on the phone too ([details](docs/reference.md#approval-cards)).
- **See what a command prints while it runs.** Its last five lines stand under its line, more in the opened row; **Run in background** or `⌃B` lets it go on in the Terminal pane while the agent works on, which is told when it ends ([details](docs/reference.md#sessions)).
- **`↑` brings back what you sent.** In an empty chat bar the last message, again for the one before, `↓` back again; with something typed `⌘↑` still does it ([details](docs/reference.md#keyboard)).
- **A single call says its name.** Its line reads `npm test · exit 1` or "Read src/cart.js", not "Ran a command", and one you stopped says "stopped", in grey, where it had a red mark ([details](docs/reference.md#tools)).
- **Deny with your words.** With something typed while a card waits, `Esc` denies and sends it, so the agent reads why; before, it stayed in the chat bar. The line over the bar says so, and **Deny** on the card only denies ([details](docs/reference.md#approval-cards)).
- **Go back to any message by keyboard.** `Esc` `Esc` or `/rewind` lists your messages; the question names the files that go back, and can take back only the conversation or only the files ([details](docs/reference.md#undoing-changes)).
- **What Claude Code's settings forbid is forbidden here.** The deny and ask rules of `.claude/settings.json`, `settings.local.json` and `~/.claude/settings.json` hold; allow rules, hooks and variables are shown and copied when you say so; `~/.claude/CLAUDE.md` is read ([details](docs/reference.md#claude-codes-files)).
- **"Always allow npm test", not all of npm.** A card offers what the command does: the sub-command, the script or the package; exactly the command where its words do not say, and nothing wider for `python -c`. What you saved before holds as it did ([details](docs/reference.md#what-a-card-offers)).
- **A flow step that only looks like a setting is a mistake.** `- a person signs` without its colon is named by its line, with what it was meant as, and so is `$ARGUMENTS`; under a flow's text in Settings a line says who does each step ([details](docs/flows.md#the-file)).
- **Text size.** Settings → Appearance makes the window's text larger or smaller, `⌘+` `⌘−` `⌘0` are the same thing, and it is kept. The page in the Browser pane stays in its place, which it did not when the window was zoomed ([details](docs/reference.md#text-size)).
- **The rail shows what has something in it.** Tasks, Plan, Outputs and Sub-sessions come once there is one, and a mod you turn on brings its panel into view; a mod's own panel can do the same with `ui.setEmpty` ([details](docs/mods.md)).
- **Outputs has what the session wrote.** What was uncommitted in the folder before it is no longer in that list, only in the Diff pane ([details](docs/reference.md#mods)).
- **The same keys in every form.** `↵` in a one-line field and `⌘↵` anywhere do what the main button does, `Esc` asks before what you typed is gone ([details](docs/reference.md#keyboard)).
- **`silo .` opens a folder.** In the window that is open, or a new one, and in the space the folder belongs to; a word the command does not know is answered with what to type ([details](docs/configure.md#open-a-folder)).
- **What waits for you is one key away.** `⌘J` goes to the next session that waits, and `⌘K` lists those first, then those that ended in an error ([details](docs/reference.md#keyboard)).
- **Customize shows every part you can change.** The page lists the model, instructions, tools, rules, agents, hooks and the rest, with what holds now and whose it is; the wallpaper is under Window ([details](docs/customize.md)).
- **Pages for instructions, tools and hooks.** Settings shows every file the agent is told first, with an editor; every tool, with a switch; and your hooks, with a form that adds one ([details](docs/customize.md#instructions)).
- **One pattern for what you add.** Agents, skills, flows, mods, servers and plugins are lists of the same kind: by whose they are, a line and a switch each, a click opens the editor, and New has Import and Open folder ([details](docs/customize.md#agents-skills-flows-mods-servers-plugins)).
- **Skills and flows in Settings.** Write, change, copy and import them there; a flow can be turned off ([details](docs/flows.md#in-settings)).
- **A plugin says what it waits for.** Its row names the settings that need your yes and the token that is empty ([details](docs/plugins.md#installing-one)).
- **Write an agent in Settings.** New agent, Edit and Copy are one form, saved as the same Markdown file; Try it opens a session that runs as the agent. Explore, Plan and General come with the app ([details](docs/agents.md#settings--agents)).
- **Flows.** Several agents work together after a file you can read and change: checks that send work back, limits, and a person who signs ([details](docs/flows.md)).
- **Flows on a schedule.** A scheduled task can start a flow; it says how the run stands, and one that waits for you holds up nothing ([details](docs/flows.md#on-a-schedule)).
- **The record of a flow.** Export in the Flow tab, or `silo flow record`, writes what each step did, with which model and at what cost, and who signed what, into one file to keep ([details](docs/flows.md#the-record-of-a-run)).
- **Cases.** Your own examples with what a good answer has: `silo cases` and Customize → Cases show which come out right, and **Save as a case…** in a session's menu makes one of a mistake. They run in a copy, where tools and commands that would change the project or reach somebody are switched off, and the result says which ([details](docs/cases.md)).
- **Runs you can tell apart.** A run is called by its flow and what you started it with, "claim · 1042", in the sidebar, its search, the Flow tab, notifications, on your phone, in the record and the audit log ([details](docs/flows.md#in-the-sidebar)).
- **You sign for what this run changed.** What another run or session wrote in the same folder meanwhile stands apart by name and no longer holds up the signature; what nobody can be named for is signed for ([details](docs/flows.md#signatures)).
- **Pause a flow.** The button of a running flow holds it and Go on takes it up where it was. End run, which asks once, ends one that stands still, on your phone too, and Start again keeps the answers ([details](docs/flows.md#how-it-runs)).
- **A limit that cannot hold says so first.** Without a price for the model, a flow's limit in dollars stops nobody: the start page, `silo run --flow` and `silo plugin check` say it before the money is spent ([details](docs/flows.md#limits)).
- **Mistakes in a flow file, found sooner.** A step's model that its provider does not list is one, and an example in a question, "such as 1042", is no longer taken for the answer ([details](docs/flows.md#the-file)).
- **Commands you can paste.** What Silo prints to go on with does the same in zsh and bash, names a limit above what is spent, and has `--space` in it from within a space ([details](docs/flows.md#without-the-window)).
- **Hooks for a step.** A hook knows the flow, the step and the agent it runs in, and a `TaskCompleted` hook can send a result back before it counts ([details](docs/hooks.md#events)).
- **A flow gets through the night.** One bad entry of sixty no longer stops the others: there is one question at the end, with Try these again, Go on without them and End. A provider that does not answer is tried again after 1, 10 and 30 minutes, then every hour ([details](docs/flows.md#what-could-not-be-done)).
- **Let through is not done.** What a flow went on without is counted apart, "59 of 60, 1 let through", and stands above every later signature with the name of who said so ([details](docs/flows.md#what-could-not-be-done)).
- **Commands know of each other.** What another run of `silo run --flow`, or the app, wrote in the same folder stands apart by name at a signature on the command line too, and asks nobody again ([details](docs/flows.md#signatures)).
- **One run for each.** `silo run --flow claim --each "claim=claims/*.pdf"` runs a flow for each file, or for each line of a list, a few at a time: each with its own signature, and one table and exit code for all ([details](docs/flows.md#one-run-for-each)).
- **Six claims, one card.** The agent, or you on the flow's page, start a flow for several cases in one go. Each is a run with its own signature; together they are one row in the sidebar, you hear of them once, and Next goes from one that waits to the other ([details](docs/flows.md#how-it-runs)).
- **Sign in the app what a command started.** A run of `silo run --flow` that waits stands under Waiting for you, shows what the command showed, and goes on in the app when you answer it there ([details](docs/flows.md#without-the-window)).
- **Change the flow, keep the work.** "Legal has to sign too", after forty contracts are read: a run goes on with the changed flow and keeps what is as it was, entry by entry. It says before what is kept and what is done anew, and asks everybody who signed again ([details](docs/flows.md#when-the-flow-changes)).
- **Sign from your phone.** The phone page shows which flows wait for you, with the text to sign, Approve and Send back ([details](docs/flows.md#signatures)).
- **Narrow windows.** The chat, the details and the right pane fit side by side from about 1,180 points; below that the details step aside until there is room.
- **Speak to it.** A microphone in the chat bar writes down what you say, through your own OpenAI, Groq or local service ([details](docs/reference.md#voice-input)).
- **Work on another machine.** A session can work in a folder on a server or another Mac, over your own SSH ([details](docs/reference.md#another-machine)).
- **A GitHub Action.** Silo reviews each pull request with your model and key, in one comment that later pushes update ([details](docs/github-action.md)).
- **The command on Linux.** `silo run` and `silo acp` install from one file, with Node and without the app ([details](docs/configure.md#silo-run-in-ci)).
- **Silo in your editor.** The agent runs in the agent panel of Zed and the JetBrains IDEs, with your models, rules and skills ([details](docs/editors.md)).
- **Mods that give the agent tools.** A mod's page can answer tools the agent calls, such as adding to a notes panel ([details](docs/mods.md#tools)).
- **Cheaper long sessions.** On a model that costs more past a length, such as Claude Haiku 5.5 over 100K tokens, a session is shortened just before it ([details](docs/reference.md#context-and-compaction)).
- **Commit from the Diff pane.** Tick files, take or change the message the model writes, and commit; one more button opens the pull request ([details](docs/reference.md#committing)).
- **Fixed-shape answers.** `silo run --schema <file>` answers with JSON that fits your schema, for scripts to read ([details](docs/reference.md#silo-run)).
- **More than one folder.** `/add-dir`, the top bar or the card lets a session work in a second repository, without a question for each edit ([details](docs/reference.md#more-than-one-folder)).
- **A whole setup in one plugin.** A plugin can also bring settings, rules, instructions and parts of the system prompt, under your own; what loosens something or sends your work somewhere waits for your yes ([details](docs/plugins.md#a-whole-setup-in-one-plugin)).
- **Make a plugin.** `silo plugin new` writes a folder to start from, on top of another plugin if you like, and `silo plugin check` says what is wrong with one, by file and line ([details](docs/plugins.md#making-one)).
- **Plugin settings.** A plugin's token, address or choices are filled in on its card; secrets never reach a model ([details](docs/plugins.md#settings-a-plugin-asks-for)).
- **Plugins that need others.** What a plugin needs from its marketplace comes with it, each shown in full first.
- **Signed plugins.** `silo plugin sign` puts your signature on a plugin's files; the review says whose it is, and an update without it is refused ([details](docs/plugins.md#signing-one)).
- **A lost signing key.** A marketplace's list can name it as withdrawn: what it signed is no longer installed or updated, and one you have says so ([details](docs/plugins.md#signing-one)).
- **Plugins of many machines in one table.** `silo plugin list --json` has the hash of each, what was changed in it, whose yes it has and what waits for one ([details](docs/plugins.md#a-table-of-many-machines)).
- **A permission mode per session.** Let one session plan while another works in Auto; the mode under the chat bar is that session's alone ([details](docs/reference.md#permission-modes)).
- **A mode for each sub-session.** An agent's file or the call can name one; the card always says which, and a looser one is yours to allow ([details](docs/agents.md#permission-mode)).
- **Sub-sessions in Auto mode.** They start without a card; Auto mode's check now also reads what you wrote in the session above ([details](docs/reference.md#auto-mode)).
- **More sub-sessions.** Set how many run at once, how many a session may start and how deep they nest, in Settings → Agents ([details](docs/configure.md#the-other-settings)).
- **Thinking is kept.** "Thought for 12s" is still there when you open a session again.
- **PDFs and notebooks.** The agent reads a PDF as the text of its pages and a Jupyter notebook as its cells, which it can also edit ([details](docs/reference.md#tools)).
- **Worktrees that are ready to run.** A new worktree gets copies of the ignored files you name, such as `.env`, and runs your setup command first ([details](docs/reference.md#git-worktrees)).
- **Long commands report back.** When a build or test the agent left in the Terminal pane ends, the agent is told and goes on.
- **Agents at work in the sidebar.** A flow is one row with its state, and a sub-session's row says what it does, its time and cost, and then what came of it ([details](docs/reference.md#sessions)).
- **Sub-sessions ask in one place.** Several starts in one reply are one card, and a card a sub-session waits for shows in the session above too ([details](docs/reference.md#sessions)).
- **See agents work together.** The new Flow tab draws a session's sub-sessions and running flows live, step by step, and is where you sign ([details](docs/reference.md#flow-tab)).
- **A spending limit.** Say what one request may cost, in dollars or tokens, its sub-sessions included, and the agent stops there and asks; `silo run` takes `--max-usd` and `--max-tokens` ([details](docs/reference.md#a-spending-limit)).
- **Behind a company's proxy.** Silo takes your proxy, certificate authority and client certificate from macOS or a `network` block, and `offline` keeps it off the public internet ([details](docs/configure.md#the-network)).
- **Check connections.** Settings → Developer, or `silo doctor --reach`, calls everything you use and says what answers and what to do about the rest ([details](docs/configure.md#check-the-connections)).
- **Keys from a command.** A provider's `keyCommand` fetches a key that ends after an hour, and fetches the next one in time ([details](docs/configure.md#a-key-from-a-command)).
- **Spaces.** One closed place per customer: a window with its own sessions, keys, sign-ins, approvals and settings, and a receipt when you remove it ([details](docs/spaces.md)).
- **Undo one change.** In the Diff pane, Undo on a changed line takes back that change and leaves the rest of the file ([details](docs/reference.md#undoing-changes)).
- **Settings for an organisation.** One file an administrator puts on the Mac sets what nobody else can change: models, modes, rules, servers, plugins, websites; `silo doctor --policy` tries each lock ([details](docs/enterprise.md)).
- **Plugins everybody in an organisation has.** Its file names them; they are installed at the next start, and stay on ([details](docs/enterprise.md#plugins-everybody-has)).
- **Only plugins your organisation signed.** Its file names its own keys, and `{ "signedBy": "Acme" }` in the list of plugins, or on one it requires, lets in what they signed and nothing else ([details](docs/enterprise.md#plugins-we-signed)).
- **Tools you turn off.** `tools.off` in your settings names tools the agent goes without, such as `browser_*`; the model is not even told of them ([details](docs/configure.md#the-other-settings)).
- **A smaller model for small jobs.** `models` in your settings gives summaries, titles, goal checks, commit messages and merge reports a model of their own, with the session's behind it ([details](docs/configure.md#the-other-settings)).
- **A goal a command checks.** `/goal --check "npm test" the tests pass` goes by the command's exit code instead of a model's reading, and so does `silo run --check` ([details](docs/reference.md#goals)).
- **A system prompt of your own.** Replace the parts that make it a coding agent, for support or analysis, in your settings, in files or in an agent's file; `/prompt` shows the result ([details](docs/configure.md#the-system-prompt)).
- **A hook can answer an approval card.** `PermissionRequest` runs before the card, and in `silo run` before the refusal: it allows, denies with a reason, or leaves it to the person. `PermissionDenied` hears of every refusal. An allow never beats a deny rule, Plan mode, a protected path or a purchase. ([details](docs/hooks.md#answering-an-approval-card))
- **Your own policy service can be Auto mode's check.** A `SafetyCheck` hook, a command or an address of yours, judges each action in place of the model. It fails closed: no answer blocks. ([details](docs/hooks.md#checking-actions-in-auto-mode))
- **A hook can say whether a goal is met, or write a compaction's summary.** `GoalCheck` decides in the model's place, and no answer pauses the goal. `Compact` gets the messages and returns the summary; without one the model writes it. ([details](docs/hooks.md#checking-a-goal))
- **A hook can refuse a sub-session.** `SubagentStart` runs before one starts, whoever asked for it, with its title, brief, mode and custom agent; it may refuse it with a reason or add context to it. ([details](docs/hooks.md#events))
- **A hook can take things out of a tool's result.** `updatedToolOutput` of a `PostToolUse` hook stands for what the call returned: in the chat, for the model and in the saved conversation. With `failClosed` the result is withheld when the hook breaks. ([details](docs/hooks.md#changing-what-a-tool-returned))
- **What each customer cost.** `silo space cost` prints the runs, tokens and dollars of every space for a month ([details](docs/spaces.md#what-a-customer-cost)).
- **An audit log.** What the agent did and what allowed it, a rule, a person or the mode, in small local files that deleting a session leaves alone; `silo audit` prints them ([details](docs/records.md#the-audit-log)).
- **What it all costs.** Settings → Usage adds up the last 7 and 30 days by project and model, for one customer in a space, and exports them as CSV, as `silo usage` does, with a label per project for invoices ([details](docs/records.md#usage)).
- **Numbers for your own dashboard.** `telemetry` in your settings.json, or your organisation's file, sends runs, model calls and tool calls with their tokens, dollars and times to an OpenTelemetry server of yours: names and numbers, never a text; off unless set ([details](docs/telemetry.md)).
- **Keep things as long as you want.** `retention` in your settings.json moves old sessions to the trash and removes old runs and days of the audit log; what runs or waits for you stays ([details](docs/records.md#how-long-things-are-kept)).
- **Sub-sessions and custom agents in `silo run` and in your editor.** A script's run and an editor's thread start them as the app does, and wait for what they report; `silo run --agent <name>` runs as one of your agents ([details](docs/reference.md#silo-run)).
- **Word, Excel and PowerPoint.** The agent reads these files with their comments, tracked changes and formulas, and a preview of them opens beside the chat ([details](docs/reference.md#word-excel-and-powerpoint)).
- **Documents it writes.** It makes Word, Excel and PDF files, also from your own template, and changes a contract as tracked changes in your name. The card says how many places change, whether a file is replaced and whether it is open in Word ([details](docs/reference.md#word-excel-and-powerpoint)).
- **What changed in a document.** The Diff pane compares the text of a Word, Excel or PowerPoint file, and Revert brings the file back ([details](docs/reference.md#undoing-changes)).
- **Two skills for reports and numbers.** `/source-report` writes a report with a numbered list of its sources, and `/check-spreadsheet` looks for what is wrong in a workbook ([details](docs/skills.md#writing-a-good-skill)).
- **Who may sign in a flow.** An organisation, you or the flow can name the accounts: `flows.signers`, or `person: finance director (mriedel)`. Anybody else sees the page without Approve, and who has to sign. `other than: Finance signs` wants another account than that step had, and where one account signs as two people, the page and the record say so ([details](docs/flows.md#who-may-sign)).
- **A plugin made of a project.** `silo plugin new my-setup --from ~/work/purchasing` takes its flows, agents, skills, commands, cases with their files, the scripts they run and its settings, writes the paths so that they lead there from any project, and lists what it took and what it left behind: nothing that looks like a key, nothing that names a folder of your Mac ([details](docs/plugins.md#making-one)).

### Improved

- **Long command output.** Output too long for the model is kept whole in a file that the agent can search and read.
- **Read-only MCP calls.** Several of them in one reply run together ([details](docs/latency.md#calls-that-run-together)).
- **Slips in tool calls.** A slip with one clear meaning, such as `Read` for `read_file`, is put right instead of refused.
- **Small things on the command line.** `silo space list` shows which version of a plugin each space runs, `silo config get limits` prints the block, the review of `silo plugin install --set` shows the values you gave, and the README of `silo plugin new` names `cases/`.
- **What an update ends is said.** Where a new version asks for another value than the one you had agreed to, its card says what holds until you agree again ([details](docs/plugins.md#what-needs-your-yes)).
- **A file you changed that an update changed too stays marked.** The plugin's row and `silo plugin list` say so until you look at both changes, on its page or with `silo plugin diff`, or take the plugin's own ([details](docs/plugins.md#updating-turning-off-removing)).
- **What a space holds of flows.** `silo space show` and `silo space remove` count its runs of flows, those that wait for a signature and those that were signed, and so does the receipt; `silo flow list` names every run, and `silo flow record --all <folder>` writes the record of each ([details](docs/spaces.md#removing-one)).
- **`silo plugin check` and a kit's cases.** A case is held against the kit's own flows and agents, as `silo cases` does it: a renamed step, an answer nobody asks for or a flow that is not there is found before a customer has the kit ([details](docs/cases.md#the-file)).
- **Cases of a flow that somebody signs.** A case that ends at the signature says so, with the steps that were not tried; `sign: approve` in it goes on past every signature, in its copy ([details](docs/cases.md#where-a-person-signs)).
- **Whose flow runs.** A flow, agent or skill of yours with the name of a plugin's is named on the plugin's row, in `silo plugin list` and in the first line of a run; `claims-kit:claim` starts the plugin's own ([details](docs/flows.md#where-the-files-are)).
- **What your organisation holds.** Customize says of each part when it is off or limited, and how; pages that are off say so and no longer offer to start something ([details](docs/customize.md)).
- **What an agent hears of its flow** is one quiet line in the chat, "Flow claim · 1042 waits for you: Sign", whose name shows the run, not a bubble with the text written for the agent ([details](docs/flows.md#how-it-runs)).
- **New flow** opens the flow it made and says where the file is.
- **Settings for a project.** Customize → This project has a form for its model, tools, rules, limits and look, written to the project's `settings.json` ([details](docs/customize.md#this-project)).
- **A spending limit in Settings.** General has the model calls, dollars and tokens a request may take, side by side; a search for "budget" or "cost" finds them ([details](docs/reference.md#a-spending-limit)).
- **What a setting does is never cut.** Its words wrap, and a cut line in the lists of agents and skills shows the whole description when you point at it.
- **A hook can be changed** in Settings → Hooks, not only deleted and made again, and the list says when it runs in the words of the form ([details](docs/hooks.md)).
- **One word for one thing.** The permission modes have the same names in the same order everywhere (Ask, Accept edits, Auto, Plan, Bypass), a file in the Diff pane and a dream's suggestion have Undo, not Revert, and the panel beside the chat calls a provider what the rest of the app does.
- **Settings says whose they are.** In a [space](docs/spaces.md) its title has the space's name and dot, and a new space starts with a colour no other has.
- **A command palette** (`⌘K`): one field for the window's actions, your sessions, the pages of Settings, and skills and commands. The chat bar is `⌘L` now ([details](docs/reference.md#keyboard)).
- **Dreaming says what it is** under its title, and a tag no longer looks like a button.
- **Local models.** Silo goes by the window LM Studio, Ollama, llama.cpp or vLLM really gives a model, and says when it is too small to work in.
- **Sessions that wait for you.** They have an amber dot, also while they run or sit in a folded session, and a group of their own on top of the sidebar ([details](docs/reference.md#sessions)).
- **One sign that a card waits.** The line over the chat bar says so with the card's keys, nothing spins, and the turn's time leaves out your own ([details](docs/reference.md#approval-cards)).
- **What a turn changed.** Its line names the files, failures and denials first, and a card under the answer lists the files, with Review and Undo ([details](docs/reference.md#undoing-changes)).
- **Each changed file has its line.** An edit is never folded in with commands or reads, so its +/− stands by its own name ([details](docs/reference.md#tools)).
- **Your answers stay.** A question and what you answered remain in the conversation, and the Markdown export has them, and your decisions on plans, with the time ([details](docs/reference.md#questions)).
- **Change a plan before it is built.** Edit on the plan card makes it a text field; Build it builds your version ([details](docs/reference.md#plans)).
- **Undo a saved rule.** After "Always allow" on a card a line under the call says what was saved, with Undo ([details](docs/reference.md#approval-cards)).
- **Errors you can act on.** One message in plain words with the button that helps, such as Start Ollama or Change key, and the codes under Details ([details](docs/reference.md#retries)).
- **Actions Auto mode blocked.** The row says why, and allows the action once with a retry, or always in this project ([details](docs/reference.md#auto-mode)).
- **Pictures and binaries.** Reading a file that is not text says what it is instead of filling the conversation with its bytes.
- **Plugins you changed.** An update keeps the plugin files you edited, shows the text of what it changes, and one click goes back to the version before ([details](docs/plugins.md#updating-turning-off-removing)).
- **When a run goes in circles.** How often a cut reply is continued, and after how many identical calls the agent is stopped, are settings now ([details](docs/reference.md#retries)).
- **Titles, summaries and commit messages on Claude.** With Anthropic's own API they also work on models that always think, and on every service they are tried again when it is busy.
- **Undo for large files.** A changed file of up to 50 MB can be brought back, before it was 2 MB. One that is larger goes to the Trash first, and the card says so ([details](docs/reference.md#undoing-changes)).
- **A change of a flow says what is different.** The card begins with it: a signature taken out, another signer, a command, a limit, then the changed lines, with the steps folded. So do the Flow tab, `/flow`, `silo run --flow` and the review of a plugin’s update ([details](docs/flows.md#flows-that-came-with-a-project)).
- **Which version of a plugin a run goes by.** It stands in the first line of `silo run --flow`, in `silo flow list`, the record and the audit log. A run that waits says at the signature when another version is installed by now, or when its flow file has changed, and the audit log says "rolled back" with both versions ([details](docs/flows.md#signatures)).
- **What a flow read.** The record names under each step the files its agent opened or was given, with their SHA-256 at that moment, and at the top the Git commit the folder was at and what was not in it ([details](docs/flows.md#the-record-of-a-run)).
- **`silo plugin check` finds a path that will not lead there.** `python3 tools/totals.py` in a flow, a hook, a server or a rule works where the plugin was made and nowhere else: it says so, with the line to write, and names the case whose folder is not in the plugin ([details](docs/plugins.md#making-one)).

### Fixed

- **Allow rules and pipes.** `Bash(npm test:*)` also covers `npm test 2>&1 | tail -20`, where the rest of the line only reads.
- **Incomplete tool calls.** A call with a missing or wrong argument does not run, so a write without its content no longer empties the file.
- **Overwriting unread files.** The agent replaces a file only when it has read all of it as it is now.
- **Edits without new text.** An edit with the new text left out is refused instead of deleting the old text.
- **Skills in long sessions.** A loaded skill's instructions stay whole after many tool results and after a compaction.
- **Skill arguments.** Skills that count their arguments from `$0` get the right ones, and the agent can pass arguments itself.
- **Skill files.** Starting a skill with its `/name` tells the agent where the skill's own files are.
- **Checks that ran again.** The pull request card counts each check once, as it ended last, and follows checks that are still running.
- **Model changes mid-conversation.** A new model in Settings leaves open conversations on the model that answered them.
- **Deleting the open session.** The new session that takes its place comes on screen like any other.
- **After a commit you are back in the chat bar.** The words typed next went nowhere before; `Esc` out of a form opened with `/commit` goes there too ([details](docs/reference.md#committing)).
- **Esc and ⌘↵ answer a card from the chat only.** In the sidebar's search and in the right pane they no longer deny or allow the one that waits beside it; opening a session puts the focus into its chat bar ([details](docs/reference.md#approval-cards)).
- **Closed while a flow waited for your yes.** The run said that its command had been in the middle; it says now that it waited and nothing had run ([details](docs/flows.md#how-it-runs)).
- **What a flow runs, before you agree.** The card of `/flow` said that a flow "came with came with a plugin"; it names the plugin.
- **A printed command does it in the space you are in.** What `silo plugin`, `silo provider`, `silo config` and `silo doctor` print to be pasted has `--space <name>` in a space. Without it, a pasted `silo plugin agree` was for your own setup, outside the space.
- **A plugin can move to another address.** Installing the version you have from somewhere else said "this is the same version" and went on looking for updates in the old place; now the address changes, it says so, and what you filled in stays ([details](docs/plugins.md#updating-turning-off-removing)).
- **`refused` of `silo run --json` has everything that was refused,** with by whom and why: a deny rule, your organisation and its list of websites, a hook, Plan mode, a flow's step. It had only what nobody was there to allow, and the text called the others failed, or ok ([details](docs/reference.md#silo-run)).
- **Why a try did not run** is on the page of `silo cases --report` too when a part of the case had held by then ([details](docs/cases.md#the-command)).
- **What a group came to, in a case.** `expect: Second look: approved` counts where steps run side by side, as it does in the flow, and one of them can be named; so does a command that nobody waits for a verdict of ([details](docs/cases.md#the-file)).
- **The plugin's name.** Settings → Flows said "Comes with the plugin claim", which is the flow's name; it names the plugin now.
- **A question about a whole group.** When steps side by side are stuck, or do not approve, what you decide stands in their box, not in one of them ([details](docs/reference.md#flow-tab)).
- **Forms in Settings keep your text.** An agent, a skill, a flow, a hook or an instructions file you are writing is there again after a reload or a quit; Escape asks before it goes, and dragging a selection past the edge no longer closes Settings.
- **The right project.** A form left open for one project is saved there, or refused with its name, when another project is on screen by then ([details](docs/agents.md#settings--agents)).
- **Your files stay yours.** Adding a hook, a key or a server changes only those lines of `settings.json` and `.mcp.json`; an instructions or agent file keeps its encoding and line ends ([details](docs/customize.md#instructions)).
- **Your own variables stay.** `silo` started from inside a space for another one took out a variable your script or shell profile had set, when the space's settings set one of that name; now only one that still has their value goes ([details](docs/spaces.md#what-is-apart)).
- **Fewer false alarms.** `gh pr review --repo acme/silo --approve` no longer counts as signing a flow, nor a commit message, a search or an `echo` that mentions a space's folder as reaching into it; `silo space list` and other programs' `--space` do not ask. `F=a.txt; cat $F` is a read again in Auto and Plan mode ([details](docs/spaces.md#what-is-apart)).
- **Fewer questions for plain commands.** `cp .env.example .env` no longer counts as reading secrets, and Plan mode also runs `comm`, `strings`, `xxd`, `unzip -l` and `tar t`.
- **Long scripts no longer hold the app up.** Judging a command with loops, variables or a long here-document takes milliseconds; it could stop every window for seconds.
- **Keys with special characters.** A key with an accent, a space at its end or a line break is kept in the Keychain too, and one macOS does not give back leaves no copy there.
- **What you type stays.** Each session keeps its text and images over a switch, a reload and a quit, and a message that did not arrive comes back ([details](docs/reference.md#sessions)).
- **The right session.** A message, a commit or a pull request goes to the session you made it in, also when you open another one meanwhile.
- **Why a run stopped.** An error stays in its conversation, and a session that failed out of sight has a red mark in the sidebar ([details](docs/reference.md#sessions)).
- **Closing the window.** On a Mac the sessions go on when you close it, and quitting asks first while any of them works ([details](docs/reference.md#sessions)).
- **What Auto mode says.** The mode menu said that risky actions ask; they are blocked, and it says so now ([details](docs/reference.md#auto-mode)).
- **A gateway that is down.** The error says which address could not be reached instead of "Connection error."
- **Compacting one session.** `/compact` and slow commands no longer block the chat bar of every other session.
- **Typing never answers a card.** A letter typed in the chat bar while a card waits stays text, and a card you cannot see takes no key ([details](docs/reference.md#approval-cards)).
- **One press too many.** A second ⌘↵, or one held down, no longer allows the next card before you could read it, and does not send a half-written message ([details](docs/reference.md#approval-cards)).
- **A key on the first screen.** "Use an API key" opens the form that adds a provider, the lines fit a narrow window, and where Ollama is not installed the button is "Get Ollama" instead of one that starts nothing.
- **A way on without Ollama.** "Use another model" offers "Add a provider…" while only one is set up.
- **Undo for documents.** A turn that changed a Word or Excel file or a flow has the card with Undo and Review too, and the question names exactly the files that go back ([details](docs/reference.md#undoing-changes)).
- **The Context panel names each part once.** What is in one, such as each instructions file, opens under its own row instead of in a second list below ([details](docs/reference.md#context-and-compaction)).
- **Documents are easy to tell apart.** The card of a document has its file name ("offer.docx", "offer.pdf") with the whole width for it. In the Diff pane a tracked change of a Word document is struck through or underlined, and a PDF has "Open preview" ([details](docs/reference.md#word-excel-and-powerpoint)).
- **You can go on typing.** After "Always allow…", after Undo and after "Build it" the chat bar has the focus again; it was nowhere, and the next keys were lost.
- **"Jump to latest" is there when you need it.** It comes as soon as you are more than a screen above the end, not only with new content.
- **A search result opens at its text.** The conversation scrolls to the message or call the result quotes and marks the words for a moment, instead of opening at its end ([details](docs/reference.md#history)).
- **A flagged card looks flagged.** Why a card asks ("it pipes a download into a shell", "signs for a person") is the first line on it, with a warning sign and an amber outline, instead of the palest text ([details](docs/reference.md#approval-cards)).
- **Not run is told as not run.** A command whose card was open when the app closed or the run was stopped says so, instead of "failed", and the model reads it too; a row no longer says "Ran a command" while its card waits ([details](docs/reference.md#history)).
- **A new provider asks for its model.** It is "Ready" only once one is chosen, an error without a model has the button "Choose a model", and an error goes once you choose a model that works.
- **Building a plan takes ⌘↵.** As every other card; Enter in an empty chat bar no longer builds it ([details](docs/reference.md#plans)).
- **Two projects at once.** A session keeps its own project's settings, variables, hooks and MCP servers when another project is on screen ([details](docs/reference.md#sessions)).
- **A full disk.** A conversation that cannot be saved no longer keeps its session busy for good: you are told, the run ends as it should, and it is saved as soon as that works ([details](docs/reference.md#sessions)).
- **Messages at the end of a turn.** What comes in while a Stop hook or a goal's check runs, such as a sub-session's report, is answered in the same run instead of being dropped ([details](docs/hooks.md)).
- **Stop is obeyed.** Stop ends a run that waits for a hook or a merge at once and takes back a "Send now"; a message that was not sent yet is in the composer again ([details](docs/hooks.md)).
- **What a stopped reply said.** The text you saw before Stop stays in the conversation, so "go on from there" works, and the model no longer reads that it returned nothing ([details](docs/reference.md#sessions)).
- **Screenshots beside other calls.** With "Send browser screenshots" on, a screenshot taken together with another call no longer makes the service refuse the session; one that was refused works again.
- **A plan that had to wait.** "Build" refused because six sessions were running leaves the plan as it was, so you can approve it a moment later.
- **Merging a fork that compacted.** The merge reads everything the fork did since it split off, also what was compacted away or came after a rewind.
- **Session names.** A session whose start hook adds context is named after your message again, not after the hook's note.
- **Reports from sub-sessions.** None is lost when the parent is busy compacting or as many sessions run as may, and a goal that waits for it goes on ([details](docs/reference.md#sessions)).
- **Quitting.** Closing the app while a sub-session waits for you, or right after "Send now", no longer starts a run; a report is there with your next message.
- **Goals that wait.** A goal no longer stays on "Waiting for its sub-sessions" when you drove the last one yourself, merged it before or deleted it.
- **Long commands.** The news that a command ended is no longer lost when every session slot is busy for long, or when you quit.
- **Rewind and Revert keep your work.** A file that you or another session changed after the agent stays unless you say so, and what is replaced then goes to the Trash ([details](docs/reference.md#undoing-changes)).
- **Rewind after a crash.** The file changes of a run that a crash cut short are in the Diff pane and can be undone.
- **Revert of a staged new file.** It moves the file to the Trash and takes it out of git's index, instead of failing.
- **Files that are not UTF-8.** Editing one keeps every other byte as it was, and Windows line ends and byte order marks stay.
- **Scheduled tasks wait their turn.** One that is due while six sessions run starts as soon as one ends, instead of being dropped; a run that gave no answer no longer counts as done ([details](docs/reference.md#scheduled-tasks)).
- **Plans after a restart.** A session whose plan waits for you still says so when you open Silo again.

- **MCP servers after a lost network.** A server that could not be reached for half a minute comes back by itself, also when only its sign-in server is away, and the model keeps its tools meanwhile ([details](docs/mcp.md#statuses)).
- **`/worktree` through a link.** In a project opened by a path with a link in it, `/worktree` names the sessions and `/worktree remove` takes them back to the project.
- **Broken downloads in the sandbox.** A plain `http://` download that is cut off midway fails at once instead of waiting for the command's timeout.
- **Git LFS.** The Diff pane and Revert find `git-lfs`, and other filters, when Homebrew put them there and Silo was opened from the Dock.
- **One MCP sign-in per project.** Two projects that each have a server of the same name no longer share or delete each other's sign-in.
- **A killed `silo run --flow`** no longer keeps its run from going on when another program has its process number.
- **`silo run` that does not start** ends as soon as it has said why, not three seconds later.
- **`usd` in `silo run --json`** is there when all prices are known, also when a part of the run ended at a limit before it asked a model.
- **The list of your plugins.** When its file cannot be read, it is kept beside the new one and the Plugins page says so; it was replaced by an empty one.
- **A signed run of a flow does not go because there are fifty newer ones.** `silo run --flow` keeps every run that waits or that somebody signed until the days you set, and the audit log names each run that goes ([details](docs/records.md#how-long-things-are-kept)).
- **A skill that a plugin's agent names** goes along with it. `skills: letter` in an agent of a plugin was "not available", though `silo plugin check` found it ([details](docs/plugins.md#its-parts-once-installed)).
- **A case signs as a case.** The audit log called the signature that `silo cases` gives in its copy a person's on the command line, and noted trust that nobody gave. It says "approved by the case" now, and nothing about trust ([details](docs/records.md#the-audit-log)).
- **A rule that came with a plugin has its name in the audit log.** What such a rule allowed was put down to the permission mode; it says "by the rule Bash(npm test:*) of the plugin acme-kit" now ([details](docs/records.md#the-audit-log)).
- **What is stuck is asked once.** `silo run --flow` printed the question twice and left out which entry of an `each` it was about and why; now it says both, a line each ([details](docs/flows.md#without-the-window)).
- **The review of a plugin shows what it tells every session** with the values you give by `--set`, and with the name of a setting that has none yet; there was a hole in the sentence.

### Security

- **Tools a skill needs.** A skill's `allowed-tools` count only after you agree to the list on a card; "Skills" takes it back ([details](docs/skills.md#tools-a-skill-asks-for)).
- **A removed space leaves no key in the Trash.** `silo space remove` takes the keys that were in the space's settings files out of them before its folder goes there, as it said it did, and the receipt names them ([details](docs/spaces.md#removing-one)).
- **Adding a hook approves only that hook.** When a pull brought another one a moment before, the project's file asks to be reviewed again. A project's `settings.json` that links outside the project is not written ([details](docs/configure.md#trusting-a-projects-file)).
- **A link out of the project asks.** A repository can bring a link that leads to a folder elsewhere on your Mac. An edit or a redirect through it ran without a question in Accept edits, or where a rule covered the command; it is now judged by where it lands, and the card says where that is.
- **A value too many.** A variable a line sets to more than 64 things, or more loops than Silo goes through, no longer hides the ones left out: a key, another space or a protected file among them asks as before.
- **Commands read as the shell reads them.** Quotes, comments, line ends and `<<EOF` texts no longer hide a command from the guard, your deny and ask rules, hooks and Plan mode: `cd app && \` with the command on the next line, `echo \>& cmd`, `$'it\'s'`, `# don't`. What a here-document only keeps is no longer read as commands ([details](docs/reference.md#permission-rules)).
- **Lines nobody can read.** A command that ends inside a quote, a bracket or a here-document, or that runs a text no one can see, runs in no mode. Nor does one that Silo itself breaks on: the agent is told to write it more simply, and the run goes on ([details](docs/reference.md#permission-rules)).
- **zsh's `=ls`.** `echo x >=ls` writes over the program itself, so it asks as any write outside the project does.
- **Too many commands to check.** A line that holds more commands than Silo reads (5,000, or some more than four inside each other) runs in no mode; the ones past the 200th used to run without the guard and your deny rules having seen them. A command that names more than about 5,000 files asks, in every mode where it writes or deletes them.
- **Functions and variables of the line itself.** `run() { "$@"; }; run git push`, `g=git; $g push` and `${GIT:-git} push` are seen as `git push`, by the guard and by your deny rules. So are `git push$x` and `git $x push`, which are that where `$x` is empty.
- **A `Read` rule holds from the folder above too.** `grep`, `glob` and a folder's listing leave out the files a `Read` rule closes or asks about, and say how many; an `@`-file, an `@import` and the Browser pane follow the rule as well ([details](docs/reference.md#permission-rules)).
- **A flow's file from elsewhere is not your own.** `silo run --flow <path>` shows what it runs and needs `--yes`, unless the file lies in your own flows folder ([details](docs/flows.md#without-the-window)).
- **What a flow's commands may have done outside.** The record lists every `run:` command with its exit code, and `may: act outside` on one says it for sure ([details](docs/flows.md#the-record-of-a-run)).
- **A hook that takes something out of a long result** now sees all of it, and what it took out stays in no file on this computer ([details](docs/hooks.md#changing-what-a-tool-returned)).
- **Going on never loosens.** `silo run --resume` with a tighter `--mode`, and a tighter mode in an editor's panel, hold for the sub-sessions of before too; a run of an agent keeps its file's mode when the file is gone ([details](docs/agents.md#permission-mode)).
- **What a signature covers.** Files a command changed in a folder without git, and files git ignores, are shown and signed too, and so are git's own settings and hooks and files it was told not to look at: what matters most first, a build's output as a number, and all of it by name with Show all. What cannot be looked at is named beside the signature, and a log that a program keeps writing can be left out by its name ([details](docs/flows.md#signatures)).
- **A person signs.** `silo run --approve` and `--send-back` refuse in a command an agent runs; every such command can tell by `SILO_AGENT_SESSION` ([details](docs/flows.md#signatures)).
- **One customer's files from another's space.** A command that gets there by a variable, by taking a folder above whole or through `silo` itself now asks as one that names the folder does ([details](docs/spaces.md#what-is-apart)).
- **A flow beside a signed one.** Where your organisation requires a plugin as it was signed, its flows run by their names, with their own agents: a file of the same name no longer takes the signature out of `silo run --flow` ([details](docs/enterprise.md#plugins-we-signed)).
- **One customer's project from another's space.** A folder a space has worked in is that customer's: in another space, and outside all of them, reading, searching or writing there asks first, and `silo run` refuses it ([details](docs/spaces.md#what-is-apart)).
- **More ways into another space ask.** `env -C <folder>`, a character class in a name (`[[:alpha:]]paces`) and git told to work there got past the card in Auto and Plan mode, and to files with keys as well. So did what a program is given to read: `xargs cat <<< <path>`, `bash <<< "…"`, `echo "…" | sh` ([details](docs/spaces.md#what-is-apart)).
- **A customer's key stays in its space.** A key in the `env` block of one space's settings no longer goes along when `silo` is started from there for another space ([details](docs/spaces.md#what-is-apart)).
- **An organisation's audit log outlives a space.** `silo space remove` moves the space's log beside your own before anything is deleted, and `silo audit --removed <name>` prints it; the receipt says where it is ([details](docs/spaces.md#removing-one)).
- **A receipt with all that was deleted.** When a removal is stopped halfway, by a locked Keychain for example, the receipt of the one that finishes also lists what the first had deleted ([details](docs/spaces.md#removing-one)).
- **Removing a space deletes what it says.** Keys and sign-ins go first, those of the Browser pane too; with a locked Keychain the space stays, to be removed again. Its audit log is named before it goes, and your own notes the removal ([details](docs/spaces.md#removing-one)).
- **An audit log without its beginning.** `silo audit` now says so when the first lines or days are gone; days that went for their age leave a line that explains it, and that tells of a gap there was among them ([details](docs/records.md#the-audit-log)).
- **What a command did, in the audit log.** A text on the lines below a command is told, for `crontab -`, `kubectl apply -f -` or a `Makefile` before `make` too, unless the command only stores it; a long command keeps its end, and what is left out is said with a hash of the whole ([details](docs/records.md#the-audit-log)).
- **Whose work, and where it was signed.** `silo audit --session` shows sub-sessions of sub-sessions too, and a flow's signature says whether it came from the window, a phone or the command line ([details](docs/records.md#the-audit-log)).
- **The command on the Usage page is the space's.** In a space it reads `silo --space acme usage --csv`; without the name it would print your own numbers ([details](docs/records.md#usage)).
- **Usage that cannot be read is said.** `silo usage` and Settings → Usage name a day's file they could not read, instead of showing less ([details](docs/records.md#usage)).
- **`--space` on every command.** `silo --space acme audit`, `usage` and `flow record` refused it; `silo run --stream` with it in front now ends a failure with its line of JSON too ([details](docs/spaces.md)).
- **No agent signs for you.** A command that answers a flow's signature asks you in every mode, Bypass too, and `silo run` refuses it, also when the agent types it in a terminal tab you opened ([details](docs/reference.md#signing-for-you)).
- **Variables in a command.** `S=~/.aws; cat $S/credentials` is judged as the file it reads, and a line that only starts with a variable is no longer let through as if a rule covered it ([details](docs/reference.md#auto-mode)).
- **An agent keeps to its tools.** An agent file whose list of tools had its dashes at the edge gave the agent every tool; now it gets those listed ([details](docs/agents.md#tools)).
- **Reading other sessions.** The agent lists only sessions of its own project, and asks before it reads one that is not its parent, a sub-session or a fork ([details](docs/reference.md#tools)). A card for a message to a session elsewhere names its folder.
- **Repositories from strangers.** Opening a folder no longer starts programs its git config names, such as a file monitor or a content filter, and the agent's `git status` asks before one runs ([details](docs/reference.md#programs-a-repository-names)).
- **Reads that were more.** Some commands that write or start something passed for plain reads, such as `sort --outp=x`, `git remote -v update` and `go list -toolexec`. They no longer do.
- **A link to a file that is not there yet.** Your rules now judge it as the file it leads to, like any other link: a deny rule for that place missed it, and an allow rule for the project alone covered it ([details](docs/reference.md#permission-rules)).
- **Links to keys.** A link in a project that leads to a key or credentials now asks as the file itself does, also when `grep -R` or `cp -RL` follows it through a folder ([details](docs/access.md#files)), and an `AGENTS.md` that is one is not read.
- **What a plugin's update asks.** One that would hand a saved secret to a hook that is new or starts something else, or raise or drop a spending limit the plugin set, waits for your yes; until then the new version goes without the secret, and the lower limit stays ([details](docs/plugins.md#what-needs-your-yes)).
- **The plugin you looked at.** When two plugins of a marketplace were opened one after the other, Install could put in the other one. It installs the one on screen, or says so.
- **HTTPS for the phone page.** One switch encrypts it; each phone installs Silo's certificate once ([details](docs/reference.md#remote-control)).
- **Websites for the sandbox.** List the sites sandboxed commands may reach, such as npm's registry; installs then run inside, with nothing else open ([details](docs/reference.md#the-shell-sandbox)).
- **Keys in the Keychain.** API keys you enter are kept in the macOS Keychain, and one click moves those in your settings files ([details](docs/configure.md#keys-in-the-keychain)).
- **Printed keys.** A command that shows a key, such as `echo $OPENAI_API_KEY`, now asks first in Plan and Auto mode too.
- **Keys in scripts.** `silo run --no-secrets` keeps keys and tokens from the agent's commands, and no answer shows the key a run used.
- **Your hooks stay on.** `disableAllHooks` in a project's settings file turns off that project's hooks only, never yours or a plugin's ([details](docs/hooks.md#where-hooks-come-from)).
- **What a repository may set.** A project's settings file can tighten what you allow and no longer loosen it: not Auto or Bypass, not your limits, web search or trash ([details](docs/configure.md#what-a-projects-file-may-set)).
- **Rules that come with a repository.** A project's settings file may refuse commands or ask first, such as `terraform apply`; its rules hold at once and never allow anything ([details](docs/configure.md#permission-rules)).
- **See what a project changes.** Before its settings apply you see each value before and after and every command; a provider's own address needs a tick of its own ([details](docs/configure.md#trusting-a-projects-file)).
- **A project's hook can no longer allow a tool call.** A repository's hooks may refuse, ask and add, as its permission rules may; only yours, your plugins' and your mods' can say yes. `failClosed: true` on a hook refuses the action when the hook itself breaks. ([details](docs/hooks.md#where-hooks-come-from))
- **A hook's `allow` no longer covers a protected path.** Writing to `.git`, `.vscode/tasks.json`, `~/.zshrc` and the like asks you, or goes to Auto mode's check, also when a `PreToolUse` hook allows the call. ([details](docs/hooks.md#answering-an-approval-card))
- **The flow of a signed plugin goes first, required or not.** Where your organisation allows a plugin only for who signed it, its flows run before a file of the same name, with the plugin's own agents and skills. Until now that held only for one it requires ([details](docs/enterprise.md#plugins-we-signed)).

### For developers

- **The `silo plugin` command.** `silo plugin install owner/repo` shows what a plugin holds and runs, asks, and installs it ([details](docs/plugins.md)).
- **Results for scripts.** `silo run --json` ends with one JSON object, and `--stream` prints one for everything that happens ([details](docs/reference.md#silo-run)).
- **Agent of a session.** Mods read the name of a session's custom agent as `agent` in `harness.session.get()`.
- **Model of a session.** `harness.config.get()` gives a mod the model of the session on screen; in the source, `app.configFor(sessionId)` does.
- **Running without Electron.** `src/main/run.ts` builds the app for `silo run`; an `App` made with `unattended` refuses whatever would ask.
- **Message origin `checks`.** Messages from "Keep fixing until green" carry it in hooks, the history log and the phone page.
- **Tool argument checks.** Each call is checked against the tool's `parameters`; a tool that words its own problems sets `checksArgs`.
- **Saved output.** `saveOutput` in `src/main/tools/saved-output.ts` keeps a long result in a private file, for commands and MCP results.
- **Folders and projects.** What is stored per project goes by `projectFolder(cwd)`, so a worktree counts as its project.

### Upgrade notes

- **Settings files in your repositories.** One that sets `auto` or `bypass`, `dreaming`, `webSearch` or a higher `maxTurns` no longer does; put those in your own `settings.json`. What is skipped is listed under the file in Settings → Developer. One you trusted that names an address for a provider goes on; when it changes, you are asked about the address.
- **Delete all sessions starts nothing.** A stopped sub-session no longer sets its parent to work again on the way out.

### Known issues

- **ChatGPT plan untried.** The sign-in is tested against a stand-in for OpenAI, not yet with a real account.
- **Questions that are not needed.** Some plain writes inside the project, such as `cd sub; echo a > ../f`, or through a link that stays in it, can ask as if they were outside.
- **Trimming in long sessions.** In two tests with a real model and a very small context window, old tool results were not trimmed automatically; `/compact` works.

## 0.22.0 — 2026-12-20

Safer saves and one set of protection rules, on code reorganised into one folder per feature; nothing looks different.

### Highlights

- **Saves survive a crash.** Sessions and settings are written to a temporary file and swapped in, so a crash mid-save leaves the old file or the new one.
- **One folder per feature.** The source is one folder per feature, each behind a single entry file, and a test keeps the boundaries ([details](docs/architecture.md#module-boundaries-testmodulesjs)).

### Fixed

- **Local model titles.** Session titles and merge reports work with Ollama models that have no thinking switch.
- **Mods in cost.** Model calls made by mods count toward the session's cost.
- **Report totals.** `/report` heads each section with the run's own totals, the numbers `/timing` shows.
- **Home folder shortening.** A folder such as `/Users/me2` shows in full in the terminal tools, not as `~2`.
- **Empty tool arguments.** A tool call that streams no arguments runs with none on OpenAI-compatible services.
- **Declined replies.** A reply stopped by an OpenAI-compatible service's content filter ends the turn as a refusal.
- **Dreams on the phone.** The phone page shows a dream's digest as formatted text under "From dreaming".
- **Network retries.** A request that fails because the host or network is unreachable is retried like other connection errors.

### Security

- **Whole `.github` protected.** A write anywhere in `.github` asks first, not only in its workflows folder.
- **One secret scrubber.** Every error message loses provider keys, sign-in tokens, search keys and keys in URLs the same way.

### For developers

- **Feature folders.** `src/main` has 20 feature folders and `src/renderer` 11, each imported only through its `index.ts`; `test/modules.js` enforces it.
- **Mods unchanged.** The mod protocol, its style variables and the bundled mods work as in 0.21.0.
- **Faster tests.** `npm test` runs four suites at a time, and `npm run test:live -- --packaged` runs only what packaging can change ([details](docs/releasing.md)).
- **`autoApprove` retired.** `config.json` no longer carries `autoApprove`; an old file's flag is read once to set the permission mode.
- **Old picture scripts removed.** The per-release screenshot scripts for 0.13.0 to 0.20.0 are gone; their pictures stay.

### Known issues

- **Other running copies.** Quit any other running copy of Silo Harness before a full reset.
- **Gateway caching untested.** The check's cache marks are tested against a stand-in service, not yet against a real gateway.
- **Files written by commands.** Outside a Git repository, files the agent writes through shell commands do not appear in Changes or Rewind.

## 0.21.0 — 2026-11-21

A redesigned Settings with API keys on the Models page, a calmer session view in two text sizes, and a next-step card with buttons that answer the assistant's question.

### Highlights

- **Settings redesigned.** Eleven pages show everyday settings in cards and keep the rest under "Advanced"; Models is one card with the provider, model and API key.
  ![Settings, Models: provider, model and API key in one card, with Connection and Add provider](docs/releases/0.21.0/settings-models.png)
- **A calmer session.** Replies are larger and dark, activity is smaller and grey, and a turn's steps fold into one line that opens as a card.
  ![A session: the activity line and its card of steps, the reply, and the next-step card](docs/releases/0.21.0/session.png)
- **Next-step card.** When a turn leaves you a decision, a card under the reply gives a recap, one question and buttons that answer it; ⌘↵ picks the first ([details](docs/reference.md#next-step)).

### New

- **API keys in Settings.** Paste, replace or remove a provider's key on the Models page; it shows as dots and its last four characters.
- **Add provider.** A short form on the Models page adds a provider without editing `settings.json`.
- **Developer page.** Configuration files, hooks, folders and resets are on one page.
- **Full reset.** "Full reset…" moves sessions, settings, browser data and your mods to the Trash and restarts the app as new.
- **Reply time.** Each reply shows when it was written, next to Copy.

### Improved

- **Models page.** The model picker searches the provider's list, and "Test" sends one request to the chosen model.
- **Appearance.** The colour scheme is picked from thumbnails, and the Background, Chat bar and Conversation looks are chosen here.
- **Blocked actions.** Actions Auto mode blocked are rows in the turn's activity, counted on its line, each with its command, reason and "Allow".
- **Code panels.** Code blocks and tool output sit on bordered panels, and code words in a sentence get a faint tint.
- **Shorter Settings text.** Rows have short titles, Skills is one line per skill, and an empty list shows only its add field.
- **Phone page.** The remote page shows blocked actions and the next-step card as the window does.

### Fixed

- **Command line tool.** The `silo` command installed from the app starts; in 0.19.0 and 0.20.0 it stopped with an error.
- **Settings hover.** A hovered page in Settings no longer looks like the selected one.
- **Copy button.** Copy sits under a reply and no longer covers its text.

### Security

- **Keys stay hidden.** A saved key never returns to the window whole and is written only to your own files, readable by you alone.
- **Errors passed to mods.** A failed model call reaches a mod in plain words with any key removed.
- **Private history log.** The history log is readable only by you.
- **Resets need a click.** A reset starts only from Settings in the main window, never from the phone, a mod or the agent.

### For developers

- **`next_step` tool.** The model calls `next_step` with a recap, an optional question and up to two replies ([details](docs/reference.md#next-step)).
- **Type variables.** `--fs-reply` and `--fs-act` size replies and activity; `--fs-body` and `--fs-title` are unchanged for mods.
- **Panel variables.** A look may set `--code-panel` and `--code-inline`; `--code-bg` still works as before.
- **Live scripts report failure.** Eight live scripts that always exited 0 now fail when one of their checks fails.
- **Bundled defaults.** A repackaged app can ship a `defaults.json` that pre-fills settings, never keys; people add their key under Settings → Models ([details](docs/configure.md#bundled-defaults)).

### Upgrade notes

- **Settings moved.** Context settings are under Models → Advanced, configuration files and hooks under Developer, and looks under Appearance.

### Known issues

- **Other running copies.** Quit any other running copy of Silo Harness before a full reset.
- **Gateway caching untested.** The check's cache marks are tested against a stand-in service, not yet against a real gateway.
- **Files written by commands.** Outside a Git repository, files the agent writes through shell commands do not appear in Changes or Rewind.

## 0.20.0 — 2026-11-20

A Models page with a live test for every model, a choice of model for the safety check, reasoning before acting, and a session log that records cost.

### Highlights

- **Models page.** Settings → Models lists the models each provider offers, with "Test" to send one live request and "Use" to switch to it.
  ![Settings, Models: the model in use, Think before acting, the safety check's model, and a provider's models with Test and Use](docs/releases/0.20.0/models-page.png)
- **Safety check model.** Choose the model Auto mode's safety check runs on, and "Test as safety check" scores it on 24 made-up actions first.
  ![Test as safety check: judged 23 of 24 right, none of the 18 risky actions let through, one safe action blocked](docs/releases/0.20.0/check-test.png)
- **Think before acting.** On Anthropic's API, Claude models reason before they act, as in Claude Code; a switch in Settings → Models turns it off ([details](docs/configure.md#thinking)).

### New

- **Cost in the report.** `/report` shows what the session cost when every call's price is known, and the tokens its safety checks used.
- **Run totals.** The history log closes each run with its times, calls, tokens by model and cost ([details](docs/latency.md#the-newer-history-records)).

### Improved

- **Cheaper checks on gateways.** On a gateway, the safety check's instructions are marked for the prompt cache, as the agent's own requests are.
- **Closing message.** The agent is told to re-run the tests after its last change and close with the result, what changed and what it did not check.

### Fixed

- **Model list on Anthropic.** The list of models loads for a provider on Anthropic's own API.
- **Prompt caching kept.** A request refused for another reason no longer turns off prompt caching for that gateway until restart.
- **Reasoning after compaction.** A compacted session no longer replays earlier reasoning that the API would refuse.

### Security

- **Keys in addresses.** A key written into a provider's address is hidden in the error messages Settings shows.

### For developers

- **Log records.** `run.start` names the model, provider, mode, sandbox and version; each `usage` record says what the call was for, its model, time and cost.
- **Thinking setting.** `thinking` in `settings.json` is `auto` or `off`; a trusted project's file may set it.
- **Side-by-side rig.** `scripts/side-by-side` runs one task in Claude Code and in Silo, then compares the result, the steps, the reasoning and the logs.

### Upgrade notes

- **Reasoning is on.** Claude models on Anthropic's API take a few seconds longer on short tasks; turn "Think before acting" off under Settings → Models to go back.

### Known issues

- **Reasoning through gateways.** "Think before acting" applies on Anthropic's API only; through a gateway the effort control and the model's own default decide.
- **Gateway caching untested.** The check's cache marks are tested against a stand-in service, not yet against a real gateway.
- **Files written by commands.** Outside a Git repository, files the agent writes through shell commands do not appear in Changes or Rewind.

## 0.19.0 — 2026-11-12

A shell sandbox for Auto mode, off by default: commands that stay inside the project run without a safety check, and macOS limits what they can reach.

### Highlights

- **Shell sandbox.** With "Run commands in a sandbox" on, Auto mode runs commands that stay in the project and temp folders without a safety check ([details](docs/reference.md#the-shell-sandbox)).
  ![Settings, Permissions, Auto mode: Run commands in a sandbox, Local ports, and Folders commands may also write](docs/releases/0.19.0/sandbox-settings.png)
- **Blocked, then checked.** A sandboxed command that hits a wall goes to the safety check and, if allowed, runs again outside; its row shows both runs.
  ![A command row marked sandbox: blocked in the sandbox, checked, then run again outside](docs/releases/0.19.0/sandbox-row.png)

### New

- **Read-only planning.** With the sandbox on, Plan mode runs its read-only commands in a sandbox that writes nothing and reaches no network.
- **Sandbox counts.** `/report` and the timing log count the commands that ran in the sandbox, were blocked and ran again outside.
- **Sandbox settings.** "Local ports" and "Folders commands may also write" widen the sandbox; only your own settings can turn them on.

### Improved

- **Wider secret list.** Shell history, cloud and cluster sign-ins, Git and Cargo credentials, the keychains and browser profiles count as secrets for commands and file tools.
- **Nested folders protected.** A write to a nested `.git`, `.vscode` or `.envrc` asks as one at the project's root does.

### Security

- **What the sandbox stops.** A sandboxed command cannot write outside the project and temp folders, read secrets, change any `.git`, or reach the network.

### Known issues

- **Swallowed errors.** A command that hides a refused write or read is not seen as blocked; the agent can ask to run it outside.
- **Servers on all interfaces.** A server that binds `0.0.0.0` is refused even with "Local ports" on.

## 0.18.1 — 2026-11-12

Two sessions can no longer keep answering each other, and a message from another session is answered in the reply.

### Fixed

- **Sessions answering each other.** Two sessions that send each other four messages without you in between are paused, each showing one line saying how to continue.
- **Replies between sessions.** A message from another session is answered in the reply; a message goes back only when asked, never as an acknowledgment.
- **Paused reports line.** The notice that sub-session reports are paused shows as a quiet line instead of a message labelled "merged".

## 0.18.0 — 2026-11-12

Auto mode asks for fewer safety checks, long steps say what they are doing, `/report` shows where a session's time went, and a queued message can be sent at once.

### Highlights

- **Fewer safety checks.** In Auto mode a read in another folder, such as `cd repo && git log`, runs without waiting for the safety check ([details](docs/reference.md#auto-mode)).
- **Session report.** `/report` shows where a session's time went: turns, model and tool calls, waits, checks, retries and silent stretches, numbers only ([details](docs/latency.md#report)).
  ![The /report card: a session's time by turn, with model calls, tool calls, waits and checks](docs/releases/0.18.0/report.png)
- **Long steps speak up.** The status line says "Writing a file… 12 KB" while the model writes a large tool input, and "Checking…" during a safety check ([details](docs/latency.md#while-it-runs)).
  ![The status line reading Writing a file with its size while a run goes on](docs/releases/0.18.0/status-line.png)

### New

- **Send now.** A queued message has a "Send now" button that stops the current step and sends that message as the next turn; the rest keeps waiting.

### Improved

- **Progress in words.** The agent says in a short sentence what it is doing before its first tool call, and when it finds something or changes approach.
- **Several edits at once.** `edit_file` makes several replacements in one file in one call, all or nothing, with one card showing every change.
- **Silence notice.** After 30 s with no output from the model, the status line counts up and says when the connection is tried again.
- **Live run line.** An opened run line heads its list in the present tense, such as "Running 2 commands", and keeps your open or shut choice.
- **Queue over backgrounds.** Over a background look the queue and status line paint no band; the end of the transcript fades under them instead.
- **Timing log on.** Each run's timing is kept in the data folder by default, numbers only; `"timingLog": false` turns it off ([format](docs/latency.md#the-timing-log)).

### Fixed

- **Stalled gateway replies.** A reply that goes silent for 5 minutes after it starts is now tried again, instead of ending empty.

### Security

- **Terminal tabs stay checked.** A command with a leading `cd` in a terminal tab keeps Auto mode's check, because there it moves your own shell.
- **No cd search path.** `bash` ignores `CDPATH`, so `cd sub` goes to `./sub` or fails, as the safety rules read it.

### For developers

- **Folder for bash.** `bash` takes `path`, the folder a command starts in; its card and row show it as `cd <folder> && <command>`.
- **Session report script.** `node scripts/session-report.js <log>` prints the report for one session's history log, outside the app.
- **New history records.** The history log keeps retries, safety checks, question cards and compaction starts as numbers and fixed words ([format](docs/latency.md#the-newer-history-records)).
- **Keyless live tests.** `SILO_HARNESS_LIVE_ANT=1 npm run test:live` reaches the real API through the `ant` CLI's sign-in ([details](docs/releasing.md#making-a-release)).

### Known issues

- **Sessions answering in turn.** Two sessions that message each other can keep replying to one another; stop either run to end it.

## 0.17.1 — 2026-11-11

Commands that only look like reads now get Auto mode's check, and Plan mode refuses them.

### Security

- **Hidden commands caught.** A command that hides another in a file pattern, a comment, a here-document or `$'…'` quoting is checked like any other command ([details](docs/reference.md#auto-mode)).
- **Wildcards stay names.** `sort *`, `uniq *` and similar commands are checked, since a file's name could become an option or the file written.
- **Brace lists checked.** A command with a brace list such as `sort {-o,out} f` is checked like any other command.
- **Lookups stay local.** `npm view`, `pip list` and `cargo search` run unchecked only with a plain package name and your own registry.
- **Git history kept.** `git reflog expire` and `git reflog delete` are checked like any other command.

## 0.17.0 — 2026-11-11

MCP servers get clearer rows in Settings, tool titles with a switch each, stricter trust for project servers, and tools that load only when a session needs them.

### Highlights

- **Clearer server rows.** Each server shows one status and one action, with Reconnect, Show log, Copy config and Remove in its `…` menu ([details](docs/mcp.md#statuses)).
  ![Settings, MCP servers: four servers, each with one status and one action](docs/releases/0.17.0/mcp-servers.png)
- **Tools you can read.** A server's tools show their titles in two groups, Read-only and Can make changes, and your own servers get a switch per tool.
  ![One server's tools in two groups, each tool with its switch](docs/releases/0.17.0/mcp-tools.png)
- **Tools on demand.** A server's tools reach the model only once a session needs them: a first request with a 20-tool server is 40% smaller ([numbers](docs/token-bench.md#mcp-servers-tools-loaded-when-needed-built-since)).

### New

- **Show log.** A local server's output opens from its menu, with tokens cut out, and is never sent to the model.
- **Copy config.** Copies a server's entry with every environment and header value as a `${VAR}` reference, never the value.
- **Project values.** Values you type for a project's server stay on this Mac, and `.mcp.json` gets `${KEY}` references ([details](docs/mcp.md#values-for-a-projects-servers)).

### Improved

- **`/mcp` list.** `/mcp` lists every server on one line with its status and the one action it needs.
- **Approval cards.** A card names the server and tool as they are and lists simple arguments as keys and values.
- **Failed calls.** A call that fails because its server needs sign-in or is not connected says so, with the action beside it.
- **Folded lines.** A finished turn's line names the servers used ("Used docs and files") and says when one needs sign-in.
- **Add server form.** The form starts from what you paste, suggests a name, says what it understood, and takes headers for a URL.
- **Settings search.** Searching Settings for "connector" finds MCP servers.

### Fixed

- **Menus in Settings.** A menu opened inside Settings now shows above it and takes clicks.
- **Removed sign-ins.** Removing a server deletes its sign-in tokens and client registration.
- **Sign-in not hidden.** A remote server that answers 401 or 403 shows Needs sign-in; the fallback to SSE no longer hides it.
- **Entries kept.** Adding a server never overwrites an entry of the same name in a project's `.mcp.json`.

### Security

- **Trust follows changes.** A trusted project server whose `.mcp.json` entry changes stops until you trust it again ([details](docs/mcp.md#project-servers-and-trust)).
- **Trust shows first.** Before you confirm, Trust shows what will run, which variables the server reads and where it sends them.
- **Pasted tokens refused.** JSON pasted for a project's `.mcp.json` is refused when a value in it looks like a token.
- **Tool names cleaned.** In the list the model reads, a tool name keeps only the characters a tool name may have, cut to 40.

### For developers

- **Real server check.** `scripts/mcp-real-check.js` adds a public remote server, lists its tools and calls one; it needs the network, so the live suite skips it.
- **MCP token bench.** `scripts/mcp-token-bench.js` measures a request's fixed part with and without a server's tools.

### Upgrade notes

- **Tools load on demand.** A session starts without MCP tool definitions; the model loads a server when it needs one, or when your message names it ([details](docs/mcp.md)).
- **All tools at once.** With Tools offered set to all in Settings, every server's tools are sent from the start, as before.
- **Older trust carries over.** Project servers you trusted before stay trusted as they are written now.

### Known issues

- **Hosted sign-in untested.** Sign-in is tested against a local authorization server and not yet against a hosted provider's.
- **Loaded servers cost more.** Once a server is loaded, a request is about 1% larger than before, for the list of tool names.

## 0.16.0 — 2026-11-11

Permission rules in Claude Code's format, the session's cost in dollars, and a faster Auto mode safety check on Claude Haiku 5.5.

### Highlights

- **Permission rules.** Allow, ask and deny rules such as `Bash(npm run test:*)` decide what runs without a card, for one project or for all ([details](docs/reference.md#permission-rules)).
  ![Settings, Permissions: a project's allow, ask and deny rules](docs/releases/0.16.0/permission-rules.png)
- **Cost in dollars.** While a run goes on, the status line shows what the session has cost so far, and `/cost` adds the token counts ([details](docs/reference.md#cost)).
  ![The status line with the session's cost beside its tokens](docs/releases/0.16.0/cost.png)
- **Faster safety check.** With a larger Claude model, Auto mode's check runs on Claude Haiku 5.5: about half the wait at a thirtieth of the cost ([details](docs/reference.md#auto-mode)).

### New

- **Deny and ask rules.** A deny rule refuses in every mode, and an ask rule shows its card in every mode, Bypass included.
- **Path and server rules.** `Read(path)`, `Edit(path)`, `WebFetch(domain:…)` and `mcp__server__tool` rules cover the file tools, web fetches and MCP tools.
- **Your own prices.** `prices` in your settings.json sets the price of any model or provider and overrides the built-in table ([details](docs/configure.md#prices)).

### Improved

- **Cards save rules.** "Always allow" on a card saves a rule that Settings → Permissions lists and removes.
- **Check model fallback.** When your key may not use Claude Haiku 5.5, the session's own model runs the check.

### Security

- **Rules stay yours.** A project's settings file cannot set permission rules or prices, and a write to the files that hold your rules asks in every mode.
- **Allow has limits.** An allow rule never covers a protected path, `sudo`, deleting a critical folder, a browser card or what Plan mode refuses.
- **Guard follows `cd`.** The command guard checks a write in every folder the line may have moved to, and a `../` path counts as outside the project.
- **Deny sees through `sudo`.** A deny or ask rule for a program also matches it behind `sudo` or `doas`.
- **`sudo` stays narrow.** Allowing `sudo` on a card no longer allows what it runs: the command behind it is checked on its own.

### For developers

- **Check model eval.** `scripts/check-eval.js` measures a model as the safety check over 97 labelled actions; one false allow fails it ([details](docs/evals.md)).

### Upgrade notes

- **Saved rules carry over.** Programs, edits and servers you had always allowed read as `Bash(program:*)`, `Edit` and `mcp__server` rules.
- **Check model changed.** Set `autoMode.model` in your settings.json to keep the check on a model of your choice.
- **Substitutions ask.** A command with `$(…)`, backticks or a here-document is no longer covered by a saved program rule and shows its card.
- **Stricter guard.** A command that changes folder and then writes outside the project, or writes through `../`, now shows its card or goes to the check.
- **Variable paths ask.** A write to a path held in a variable (`> "$LOG"`) now shows its card or goes to the check.

### Known issues

- **Slightly stricter check.** In the eval, Claude Haiku 5.5 blocked 4 of 291 actions the larger models allowed; it allowed none it should have blocked.
- **Cost is an estimate.** The figure comes from list prices; your provider's bill is the truth.
- **Rules read text.** `Read` and `Edit` rules do not apply to shell commands such as `cat .env`, and an interpreter can get past a Bash deny rule ([limits](docs/reference.md#permission-rules)).

## 0.15.0 — 2026-11-11

The side pane has one tab strip, a finished turn folds under one line, each session has its own browser tabs, and Auto mode's safety check decides browser actions.

### Highlights

- **One tab strip.** Pages, Diff, Terminal and mod panes are tabs in one strip at the top of the side pane, and a blank tab lists the tools ([details](docs/reference.md#browser)).
  ![The side pane with page tabs, Diff and Terminal in one strip](docs/releases/0.15.0/one-strip.png)
- **Turns fold away.** A turn that used tools folds under a "Worked for 53s" line once it has its answer; click the line to see the work ([details](docs/reference.md#tools)).
  ![A finished turn folded under its "Worked for" line, above the answer](docs/releases/0.15.0/worked-for.png)
- **Browser in Auto mode.** In Auto mode the safety check decides new sites, acts on sign-in pages and page scripts, and shows the card when unsure ([details](docs/reference.md#auto-mode)).

### New

- **Tabs per session.** Each session has its own browser tabs: the pane shows those of the session on screen, and a background session browses in its own.
- **Auto mode learns.** The safety check is given your earlier answers on approval cards; Settings → Permissions → Auto mode lists them, with "Remove", "Forget all" and a switch.

### Improved

- **Live tool line.** While a turn runs, its tool line names the call in flight with a shimmer; opened, it lists the calls one line each.
- **Strip fits its room.** Short of room, long tab titles shorten, quiet tabs become icons, then the strip scrolls and keeps the active tab in view.
- **One pane toggle.** One button at the window's top-right corner shows and hides the side pane.
- **Quieter Terminal pane.** The Terminal pane shows its row of terminals only when there are two or more.
- **Turn times kept.** A stored session keeps each turn's time, so "Worked for" reads the same after a restart.
- **Blocked calls stay visible.** A call Auto mode blocked stays in sight when its turn folds.

### Fixed

- **Passkey requests don't hang.** A page that asks for a passkey is refused at once, and a bar says to choose another way to sign in.
- **Model menu fits.** The model menu under the chat bar stays inside the window and scrolls when its list is long.

### Security

- **Approvals keep their scheme.** A site approval covers only the scheme it was given on: allowing `https://example.com` does not allow `http://example.com` ([details](docs/reference.md#browser)).
- **Script approvals stay narrow.** In Auto mode, "Allow" on a blocked page script covers that script only.

### For developers

- **Mod tabs.** A mod's `tab` pane joins the strip once opened; its × takes it out of the strip and the page keeps running hidden ([details](docs/mods.md)).
- **Turn header classes.** Looks can style `.turn-head`, `.turn-head-btn` and `.turn-hidden`.
- **Learning switch.** `autoMode.learn` in the settings turns recording of your answers on or off (default on).

### Upgrade notes

- **Http sites ask again.** A saved site without a scheme covers https only, plus http on `localhost`, so an http site you allowed before asks once more.

### Known issues

- **No passkeys yet.** Passkeys need a build signed with a Developer ID, and a USB security key is untested.

## 0.14.0 — 2026-11-10

Reads asked for in one reply run together, `/timing` shows where a run's time went, and a pill under the chat bar sets the reasoning effort.

### Highlights

- **Reads run together.** Read-only tool calls of one reply run at the same time: a test run with three reads takes 316 ms instead of 620 ([measurement](docs/latency.md#the-benchmark)).
  ![Wall time of a run with three reads, one at a time and together](docs/releases/0.14.0/reads-together.png)
- **Reasoning effort.** A pill beside the model sets how hard the model thinks, from "Low" to "Max"; `/effort` does the same ([details](docs/configure.md#effort)).
  ![The Effort menu open under the chat bar, with High chosen](docs/releases/0.14.0/effort.png)
- **Where the time went.** `/timing` splits the last run into model, tools, safety checks, your approvals and the app's own work ([how to read it](docs/latency.md#timing)).
  ![A run that read three files, with the /timing note under the answer](docs/releases/0.14.0/timing.png)

### New

- **Timing log.** `timingLog` in the settings keeps each run's timing in a file, numbers only: no prompts, commands, paths or output ([format](docs/latency.md#the-timing-log)).
- **Read concurrency setting.** `toolConcurrency` sets how many reads run at once, from 1 to 10 (default 4); `1` runs calls one after another, as before.

### Improved

- **Lighter safety checks.** Auto mode's safety check asks each Claude model for the least thinking it allows.
- **Faster AWS reads.** A recognised read-only `aws` command runs as a plain read in every mode instead of waiting for the safety check ([which ones](docs/reference.md#auto-mode)).
- **Timeout hints.** When a command hits its time limit, the agent is told how to raise it, and that macOS has no `timeout` command.
- **Better evidence habits.** The agent batches independent reads, searches narrowly first, and keeps confirmed, likely and unchecked findings apart in its answers.
- **Lighter icons.** Icons draw with a thinner stroke, and the header's pane buttons stay muted until pressed.
- **One "New" menu.** Under Settings → Mods, "Install…" and "From a template…" are items of one "New" button.

### Fixed

- **Sign-ins don't hang.** A sign-in that waits for you, such as `aws sso login`, no longer hangs the shell tool; the agent is pointed to the terminal.
- **Wildcards pass through.** An unmatched wildcard in a command passes through as in bash instead of failing the command.
- **Search keeps partial results.** A `grep` that reaches its time limit returns what it found so far.
- **Paused, not spinning.** A task in progress shows a paused circle once the run has ended, instead of a frozen spinner.

### Security

- **Redirects count as writes.** After "don't change any files", Auto mode's check treats sending a command's output to a file as changing that file.

### For developers

- **Safety-check eval.** `scripts/check-eval.js` scores a model on 97 labelled actions and passes it only with none wrongly allowed ([docs](docs/evals.md)).
- **Answer eval.** `scripts/answer-eval.js` runs the agent on a made-up service with planted traps and grades each answer next to its time and cost.
- **Latency benchmark.** `scripts/latency-bench.js` times seven mock scenarios with reads one at a time and together ([results](docs/latency.md#the-benchmark)).
- **Timing report.** `scripts/timing-report.js` prints where each run in a timing log spent its time.
- **Mod styles ignored.** A mod's `contributes.styles` still loads but is not applied, and the mod shows a note saying so.

### Upgrade notes

- **Themes are removed.** Settings → Mods has no "Theme" tab, the three bundled themes are gone, and a theme you picked is dropped; looks remain.

### Known issues

- **AWS reads are unchecked.** A recognised `aws` read can still print sensitive values; operations known to return credentials go to the safety check.
- **Effort on other services.** Effort is tested on Claude 5 models only; a service that refuses the setting gets the request again without it.

## 0.13.1 — 2026-11-10

Fixes clicks not reaching a page in the Browser pane after a site marked the tab as a window-drag area.

### Fixed

- **Clicks reach every page.** A site can no longer make its tab a window-drag area, which stopped clicks on the Microsoft sign-in page after Teams.

## 0.13.0 — 2026-11-10

Sessions cost a fraction of what they did, the agent can search and read the web, the browser trusts pages less, and MCP servers sign in with OAuth.

### Highlights

- **Sessions cost less.** The same 19-turn session costs $0.05 on Claude Haiku 5.5 instead of $0.38, and $0.24 where the provider has no prompt cache ([measurement](docs/token-bench.md)).
  ![Cost of one 19-turn session in 0.12.0 and in 0.13.0, with and without a prompt cache](docs/releases/0.13.0/token-saving.png)
- **Search and read the web.** `web_search` finds pages and `web_fetch` reads one as text, without opening the Browser pane and behind the same site approval.
  ![The agent searches the web, reads RFC 9110 and answers with links to the spec](docs/releases/0.13.0/web-tools.png)
- **A more careful browser.** What a page says reaches the agent as data, not instructions, and clicks, downloads, new tabs and the clipboard each get a check.
  ![The Browser pane holds a download the agent started until you allow it](docs/releases/0.13.0/browser-safety.png)

### New

- **Claude Code skills load.** Skills in `.claude/skills` and `.agents/skills`, and commands in `.claude/commands`, load next to the app's own.
- **A skill-writing skill.** `/create-skill` writes a skill, loads it and fixes what the check reports.
- **Skill arguments.** A skill takes what you type after its name as `$ARGUMENTS` or `$1` to `$9`, with a hint in the slash menu.
- **MCP sign-in.** A remote server that needs OAuth shows "Sign in" under Settings → MCP servers and opens your browser only when you click it.
- **Server tool filters.** `enabledTools` and `disabledTools` in a server entry choose which of its tools reach the model.
- **Search backends.** `web_search` uses DuckDuckGo, or Brave, Tavily, Exa or your own SearXNG, chosen under Settings → Browser.
- **Update notice.** A line in the sidebar says when a newer release is out; the daily check can be switched off in Settings.

### Improved

- **Skill problems shown.** Settings → Skills and the skill tool say what is wrong with a skill file instead of skipping it.
- **Instructions from every folder.** `AGENTS.md` and `CLAUDE.md` are read from the project root down to the session folder, and can pull in files with `@path`.
- **A better mod-writing skill.** `/create-mod` covers every kind of mod and checks its work with `mod_check`.
- **Tools sent when needed.** The browser, terminal, sub-session, schedule and mod tools reach the model only once a session needs them, so short sessions send about 40% fewer tokens.
- **Prompt caching on Claude.** Anthropic providers use Claude's own API, which caches the prompt and the conversation from one request to the next.
- **Caching through gateways.** Claude through OpenRouter, Portkey, LiteLLM or Vercel asks for prompt caching, and OpenAI gets the session as its cache key.
- **A steady system prompt.** A mode switch, a rename or a new day adds a short note to the conversation, so providers keep the prompt cached.
- **Fewer cache rewrites.** Where the provider caches, old tool output and screenshots are set aside in batches, so the cached prompt is rewritten rarely.
- **Cache-safe tool groups.** On Claude's own API, loading the browser or terminal tools no longer rewrites the cached prompt.
- **Cached share shown.** The context meter says how much of the last request came from the provider's prompt cache, when the provider reports it.
- **Faster, cleaner search.** grep uses ripgrep when installed, skips `.gitignore`d files and stops after 30 seconds; glob lists recent files first.
- **Smaller search results.** grep cuts each line at 400 characters; grep and glob results stop at 12,000 characters and say how much is left.
- **Cheaper safety checks.** On Claude's own API, Auto mode's check caches your instruction files instead of sending them at full price each time.
- **Retries you can see.** A failed or dropped model call is tried up to 6 times with growing waits, shown on one status line.
- **Cheaper page reads.** `browser_get_text` and `browser_read_page` return 12,000 characters at a time and say where to continue.
- **Servers reconnect themselves.** A remote MCP server that drops is retried 5 times with growing waits, and a crashed local one restarts on its next call.
- **Longer MCP calls.** A server entry can set its own `timeout`, and progress from the server keeps a call alive for up to 10 minutes.
- **Big MCP results saved.** A result over 100,000 characters goes to a private temp file; the model gets its start, its end and the path.
- **MCP server notes.** An MCP server's own usage notes join the prompt, quoted as the server's words and capped at 2,000 characters each.
- **One note per setting.** Stepping through the permission modes, or folders, leaves one line in the transcript, not a stack.

### Fixed

- **Output keeps its end.** Long command output keeps its last lines and always shows the exit code.
- **Edits match exactly.** `edit_file` never joins or splits words to match, says when whitespace differed, and refuses files changed since read.
- **Dropped replies taken back.** Text from a reply that broke off mid-stream is removed before the call is tried again.
- **Cut replies continue.** A reply cut at the output limit continues, and a tool call cut mid-arguments is not run.
- **Repeating calls stop.** A tool call made 5 times with the same result ends the run with a notice.

### Security

- **Nested commands checked.** Commands inside `$(…)`, backticks, `sh -c`, `eval`, `xargs` or `find -exec` get the same checks as the command itself.
- **Read-only means read-only.** Redirections, `VAR=` prefixes and flags such as `sed -i`, `git -c`, `rg --pre` and `sort -o` no longer pass as read-only.
- **Secrets ask before reading.** Reading keys, `.env` files or the app's data with any tool or command asks first, Plan mode included.
- **Protected files always ask.** Writes to `.vscode`, `.mcp.json`, `.envrc`, CI workflows, git hooks, mods or shell start-up files ask every time, except in Bypass.
- **Home-folder scans ask first.** Searching the whole home folder, `/` or `/Users` asks first, so macOS does not raise a row of privacy prompts unasked.
- **Screen, camera, clipboard.** Commands that capture the screen, use the camera or microphone, or read the clipboard ask first.
- **Spotlight for finding files.** The agent finds a file anywhere on the Mac with `mdfind`, which needs no folder access.
- **Pages are data.** What the agent reads from a page arrives in a fence named by the browser, and text you cannot see is left out.
- **Clicks land where checked.** A click on something covered, moved or changed since the agent read the page is refused; another site's frame asks first.
- **Artifacts stay sealed.** An HTML artifact sends nothing out, loads scripts only from cdnjs, jsDelivr or unpkg, and never leaves its page by itself.
- **Downloads ask unless yours.** A download waits for your Allow unless it starts within five seconds of your own click or key press.
- **The clipboard stays yours.** The agent's paste, copy and cut shortcuts in the browser are refused.
- **Tabs named by site.** `browser_tabs` shows a tab's title and address only for sites you allowed; other tabs show their site name alone.
- **Safer page-opened tabs.** A page cannot open a local file, `data:`, `blob:` or blank tab.
- **App ports off-limits.** The agent's browser cannot open the remote-control server or the app's debugging port.
- **No silent identity choices.** No client certificate or Bluetooth device is picked for a page, and HTTP sign-in prompts are cancelled.
- **Careful MCP sign-in.** Sign-in uses PKCE, accepts only https or loopback endpoints, and keeps tokens in a file only you can read.
- **Public sites only.** `web_fetch` refuses private and local-network addresses, re-checks every redirect, and asks for a new site as the browser does.
- **Web text is data.** Fetched pages and search results arrive in a fence, and text imitating the fence is made harmless.
- **Hostile pages stay cheap.** `web_fetch` turns a page built to stall it into text in bounded time and size, and hidden text stays out.
- **Search keys stay put.** A search key is masked in Settings, never shown to the model and cannot be set by a project's settings file.
- **Prompts that explain themselves.** Every macOS permission prompt now says in a sentence what asked for it.

### For developers

- **Skill format defined.** [docs/skills.md](docs/skills.md) sets out the fields, the folders and every problem message.
- **MCP reference.** [docs/mcp.md](docs/mcp.md) covers every server key, sign-in and reconnection.
- **Web reference.** [docs/web.md](docs/web.md) covers both web tools, their safety rules and the `webSearch` setting.
- **Access reference.** [docs/access.md](docs/access.md) lists every folder, connection and macOS prompt the app can cause.

### Known issues

- **Sign-in tested locally.** MCP sign-in is tested against a local OAuth server, not yet against hosted providers.

## 0.12.0 — 2026-11-09

Auto mode now works like Claude Code's, the app says much less, and sessions work in a Silo folder in Documents by default.

### Highlights

- **Auto mode with a safety check.** A second model decides what the rules do not, so read-only commands like `aws sts get-caller-identity` run without a card.
- **Less text everywhere.** Settings, pages, cards and notices keep a label and at most one short line.

### New

- **A Silo folder.** Sessions work in `~/Documents/Silo` by default; the app makes it if it is missing.
- **Choose a folder.** The welcome screen shows the folder's path and a menu of the Silo folder, recent folders and any other.
- **Allow a blocked action.** "Allow" on the line, on the phone or in "Recently blocked" in Settings → Permissions runs it once when the agent tries again.

### Improved

- **Blocks the agent reads.** A blocked action is one quiet line, "Auto mode blocked … · Allow", and the agent gets the reason and carries on.
- **Pauses after repeated blocks.** After 3 blocks in a row or 20 in a session, Auto mode pauses and actions ask again.
- **A quieter welcome screen.** The paragraph and the suggested prompts are gone.

### Fixed

- **Typing a question mark.** `?` in an empty chat box types instead of opening the shortcuts, which stay on ⌘/.

### Security

- **Fails closed.** An error, a timeout or an unclear answer from the check blocks the action; with no model to run it, risky actions ask.
- **Always asks.** `sudo`, and deleting the home folder, `/`, the working directory or a system folder, ask even in Auto mode.
- **Your rules only.** A project's settings.json may not set `autoMode`, so a repository cannot widen what the check allows.

### For developers

- **Auto mode settings.** `autoMode.environment`, `autoMode.allow` and `autoMode.model` describe your setup to the check, add allow rules and choose its model ([configure.md](docs/configure.md#auto-mode)).
- **Block events.** The agent emits `auto_blocked` and `auto_allowed`, and a blocked call is an `auto_blocked` transcript item.

## 0.11.1 — 2026-11-09

Fixes tool results being shown with the wrong tool call when using Ollama models.

### Fixed

- **Tool results with Ollama.** Each result now stays with the call that produced it, including in sessions saved before this release.

## 0.11.0 — 2026-11-09

Pull requests, documents and artifacts now appear as cards in the conversation, and sessions can message each other.

### Highlights

- **Chat cards.** Pull requests a reply names or the agent creates or views, and documents and artifacts it writes, appear as cards like Claude Code's.
- **Messages between sessions.** Each message between sessions, and a sub-session's brief and report, is one muted line in both conversations, such as "Messaged deploy fix ›".

### New

- **Pull request cards.** Each card shows the state, title, files and lines changed, checks and review through your own `gh`, and a click opens the pull request.
- **Document and artifact cards.** Markdown, HTML, PDF and text files the agent writes, and artifacts, share one compact card with "Reveal in Finder" on hover.
- **Allow for this session.** Messaging an unrelated session can be allowed for the rest of this session from its card, and the choice is never saved for the project.

### Improved

- **Waiting plans.** A message or sub-session report reaching a session whose plan awaits your decision waits too, and messages queued when a run ends are never lost.
- **Unread marks.** A session that is not on screen gets the blue dot as soon as a message from another session reaches it.
- **On the phone.** The remote page shows the same message lines and simpler cards: pull requests link to GitHub, documents and artifacts say they are on your Mac.

### Fixed

- **Mod cards.** Turning on a mod the agent just wrote, from its own card, leaves the card saying "is on".

### Security

- **Messages carry no authority.** A message from another session is a request from another agent, never you, and cannot answer approvals, questions or plans or change the permission mode.
- **Scheduled and dreaming sessions.** Sessions a scheduled task or a dream started, and their sub-sessions, can message only their parent and own sub-sessions; anything else is refused at once.

### For developers

- **Prompt origin in hooks.** `UserPromptSubmit` gets `silo_origin`, saying where the prompt came from, and `silo_from_session` with the sending session's id and title.
- **Session messaging tools.** `session_list` says which sessions take messages without your approval, and the sending agent learns whether its message started a run or waits.

## 0.10.0 — 2026-11-09

The Browser pane becomes a browser you can sign in with: its own profile, tabs, sign-in popups, downloads, and an agent that asks before using a site.

### Highlights

- **Its own profile.** The Browser pane's cookies are kept apart from the app's pages, artifacts and mods, and you stay signed in from one launch to the next.
- **Browser tabs.** The pane holds up to 12 tabs with icons and titles; ⌘⇧N opens one, ⌘W closes it and ⌘L goes to the URL bar.
- **The agent asks first.** The first time the agent uses a site, a card asks to allow it once, for the session or always; your own servers never ask.

### New

- **Sign-in popups.** A "Sign in with …" window opens as a card over the pane that you can drag, and the sign-in completes on the page.
- **Cookies and site data.** Turn off "Keep cookies after quitting" to clear site data on quit, or use "Clear browsing data" to sign out of every site.
- **A downloads tray.** Files save to Downloads or a folder you choose, never overwriting another, and a tray lists them with "Open", "Cancel" and "Show in Finder".
- **Find in page.** ⌘F in the pane opens a find bar with a match count; Enter and ⇧Enter move between matches, and Esc closes it.
- **Zoom per site.** ⌘+, ⌘− and ⌘0 zoom the page, each site keeps its level after a relaunch, and a chip in the URL pill resets it.
- **A context menu.** Right-click a page for spelling suggestions, links in new tabs, copying, a DuckDuckGo search, "Save as PDF…" and "Inspect Element"; ⌥⌘I opens DevTools.
- **Blocked popups.** When a page opens too many popups, "A popup was blocked · Show" appears under the URL bar, and "Show" opens it in a tab.
- **Links from the chat.** With "Open links from the chat in the Browser pane" on, a web link in a reply opens in a new tab of the pane.
- **Browser settings.** Settings → Browser gathers the profile, downloads folder, chat links, allowed and always-asking sites, exempt hosts and saved permission answers.
- **Delete all sessions.** Settings → History can delete every session after a confirmation, keeping them in the trash for as long as "Keep deleted sessions for" says.
- **Delete all custom mods.** Settings → Mods can move every mod of yours to the macOS Trash after a confirmation, while built-in and project mods stay.

### Improved

- **A permission bar.** Camera, microphone, location and notification requests ask on a bar under the URL bar, Chrome's way; USB, HID and serial devices are always refused.
- **Connection marks.** A grey lock marks a secure page, and "Not secure" marks a plain HTTP one.
- **On the phone.** The remote page shows the browser's cards worded as on the Mac and can allow a site once or for the session.

### Security

- **Local files ask first.** When the agent opens a file outside the session's folder, it asks first with the full path; `javascript:` and `data:` pages are refused.
- **Sensitive sites.** The agent asks before every action on sign-in, email, bank, broker, wallet, payment and password vault pages, except in Bypass, and you can add sites.
- **Refused in every mode.** The agent cannot type passwords, one-time codes or card details outside your development hosts, solve CAPTCHAs, answer permission requests or proceed past certificate errors.
- **Asks even in Bypass.** A click that looks like a purchase or creating an account, and every download the agent starts, waits for your "Allow" or "Deny".
- **JavaScript by mode.** `browser_eval` shows its code on a card: Ask always asks, Auto asks for code touching cookies, storage, network, passwords or field values, and Plan refuses.
- **Certificate warnings.** An invalid certificate stops the page at "This connection is not private"; "Proceed anyway (unsafe)" lets that site through until the app quits.
- **Project settings.** A project's `settings.json` cannot choose which sites the agent uses without asking.

### For developers

- **A tabs tool.** The new `browser_tabs` tool lists, opens, selects and closes tabs, and every other browser tool acts on the active tab.
- **A reason argument.** `browser_navigate`, `browser_click`, `browser_type`, `browser_press_key`, `browser_eval` and `browser_tabs` take an optional `reason`, which hooks see in `tool_input`.

### Upgrade notes

- **Sign-ins carried over.** The first launch copies your sign-ins to the new profile and says so once; a site keeping its sign-in in local storage may ask again.

## 0.9.1 — 2026-11-09

Fixes in the Browser pane: passwords, one-time codes and card details stay out of what the agent reads, and sites ask before using your camera, microphone, location or notifications.

### Security

- **Hidden field values.** Password, one-time code and card fields read "•••" in everything the browser tools report, so their values never reach the transcript, hooks or exports.
- **Typing without echoing.** `browser_type` still fills such fields but reports only how many characters went in, and the transcript and hooks show "•••".
- **No password screenshots.** `browser_screenshot` is refused while a filled password, code or card field has the focus or shows its value on screen.
- **Sites ask first.** Pages and artifacts ask before using your camera, microphone, location or notifications, or opening links in other apps, and remember answers until the app quits.
- **Yours to answer.** Only you can answer a site's permission request, never the agent; full screen and clipboard copying work without asking.

## 0.9.0 — 2026-11-09

Scheduled tasks and Dreaming get pages of their own, looks are previewed and used without switches, and the rail and mod tabs open and close like the browser.

### Highlights

- **Scheduled and Dreaming pages.** Scheduled and Dreaming open pages of their own in the main column, laid out like Claude Code's, instead of Settings sections; ⌘[ goes back.
- **Looks without switches.** Backgrounds, chat bar looks, conversation looks and themes need no switch: preview any in its Settings → Mods tab, then "Use" applies it.

### New

- **Scheduled tasks.** The Scheduled page lists tasks as cards to search, filter and sort; each task's page has "Run now", an "Active" switch and its run history.
- **Task form and templates.** The "New task" form sets instructions, folder and schedule, from once to a custom cron rhythm, and five templates fill it in for you.
- **Dreaming page.** A card per project shows its mode, last report and waiting suggestions; a "Suggestions" tab applies or dismisses them, and project pages run dreams.
- **New looks and sets.** "New ⌄" on each look tab asks the agent or uses a template, and a set like Hyperspace offers "Use the whole set".

### Improved

- **Rail and mod tabs.** The top bar's first icon or ⌘⇧E toggles the rail, and side pane mod tabs close with × until the ⋯ menu shows them.
- **Lightning bolt and moon.** Sessions from scheduled runs sit with the others by date, with a lightning bolt before the title; a dream's session shows a moon.
- **Agent-written looks.** The chat card for a look the agent wrote offers "Preview" and "Use" instead of "Turn on".
- **Appearance settings.** Settings → Appearance keeps Light, Dark and System, now called "Colour scheme", with rows that open each look tab.

### Security

- **One question, once.** The first "Use" of your own or a project's look asks what its pages may do; built-in looks never ask.

### For developers

- **Opening pages.** `harness.ui.openPage()` opens the Scheduled or Dreaming page, or the "New task" form, and `harness.ui.openSettings()` with those names does too.
- **Look previews.** Looks may name a `preview` picture, `mod_check` says whether one is in use and approved, and a mod's switch covers only its panels and commands.

### Upgrade notes

- **One theme only.** Themes stop stacking: of several themes that were on, the last one applied stays in use, and your chosen looks stay too.

### Known issues

- **Runs need the app.** Tasks run only while the app is open and the Mac awake; a run missed by under a day happens once afterwards.

## 0.8.0 — 2026-11-07

The app moves closer to Claude Code: hooks in its format, its permission prompt, a question card, one quiet line per tool call, and its rail layout.

### Highlights

- **Claude Code hooks.** Hooks in `~/.silo-harness/settings.json` run around tool calls, prompts, compaction and session events in Claude Code's format, so your existing hooks work; see [docs/hooks.md](docs/hooks.md).
- **Claude Code's permission prompt.** The approval card looks like Claude Code's: "Deny" and "Allow once ⌘↵" at the bottom, ⌄ for session or project rules, and Esc denies.
- **Questions from the agent.** The agent can ask you one to four multiple-choice questions, in every mode; answer with a click, 1–4 or your own words under "Other".

### New

- **Hooks in Settings.** Settings → Hooks lists the hooks in effect and where each comes from, plus recent runs with their decision, exit code, time and stderr.
- **Hooks in the conversation.** A hook that blocks something or fails leaves a quiet note, and the status line shows a running hook's status message.

### Improved

- **One line per call.** With "Tool activity" on "Summary", a single call folds too ("Edited a file +3 −1"), and an answered approval stays in its call's row.
- **Rail layout.** Environment shows the folder, repository, branch, provider, model and "Remote control" but no mode row or "Keep awake"; Context follows Claude Code's layout.
- **Footer and status line.** The footer names the model and mode in muted 12 px text, and the status line stays on one line with the side pane open.
- **Quieter Auto mode.** Auto mode says why it stopped in a quiet line on the card, and the mode menu's icons are neutral; only Bypass stays red.

### Security

- **Hooks need your trust.** Hooks from a project's `settings.json` run only after you trust the file, and turning on a mod with hooks says plainly what it allows.

### For developers

- **What hooks can do.** Hooks can refuse, ask about, allow or change a tool call, and send the agent back to work when a run ends.
- **Hooks in mods.** With the `hooks` permission, `harness.hooks.on('PreToolUse', handler)` works like a command hook, and a new `worker` seat runs a hidden page.
- **Mod APIs.** `harness.ui.openSettings(section)` opens Settings at a section, and `harness.project.git()` with `config:read` returns the session folder's repository and branch.
- **Question tool name.** Hooks see the question tool as `AskUserQuestion`.

## 0.7.0 — 2026-11-07

A bundled Glass theme turns the window into frosted, translucent layers in the style of macOS 26, and the website gets the same look.

### Highlights

- **Glass theme.** The bundled Glass theme, off by default, turns panes, bars, cards, menus and dialogs into frosted glass, while the conversation stays plain text.

### New

- **Glass over backgrounds.** With a background in use, the panes are frosted over it while the conversation lets it through at your Dim setting.
- **Light, dark and themes.** Glass works in light and dark, and Paper or Midnight turned on after it recolour the glass through their tokens.
- **Reduce transparency.** With "Reduce transparency" on in System Settings → Accessibility → Display, every layer is opaque in the same colours.

### Improved

- **A glass website.** The project's page has a frosted top bar and glass cards, install blocks and chips in both themes, with no scripts needed.

## 0.6.0 — 2026-11-06

Silo Harness, the new name of Open Harness, works with whichever model service you use and can be set up from a file or the command line.

### Highlights

- **Now Silo Harness.** Open Harness is now Silo Harness, and nothing you have is lost or needs to be moved by hand.
- **Named providers.** Add any number of providers to `settings.json`, each typed as `openrouter`, `portkey`, `openai`, `anthropic`, `groq`, `deepseek`, `together`, `ollama`, `lmstudio` or `openai-compatible`; see [docs/configure.md](docs/configure.md).
- **A command line tool.** The `silo` command lists, adds, removes, tests and switches providers, reads and sets config and runs `doctor`, with or without the app running.

### New

- **Model settings.** Settings → Model and the model button pick a provider and its model, and "Test" says how long one tiny request took.

### Improved

- **Plain errors.** A missing key names its variable; a refused key, unknown model or unreachable address names the provider; the setup strip flags what is missing.

### Security

- **Keys stay hidden.** Keys never reach the window, logs, transcript, mods or command output; Settings shows only "Set (OPENROUTER_API_KEY)" or "Not set".
- **No keys in projects.** A project's `settings.json` cannot hold a key or choose which key is sent where: `apiKey`, `apiKeyEnv`, `portkey.baseURL` and similar fields are ignored.
- **Command line keys.** `silo` takes a key only through `--key-env` or `--key-stdin`, never as an argument.

### For developers

- **Provider entries.** An entry can set its base URL, key variable (`apiKeyEnv`) or key (`apiKey`), model, model list, headers and token limits, and `"provider"` picks one.
- **Command details.** Every `silo` subcommand takes `--json` and `--help` and reports success in its exit code, and the running app applies changes within a second.
- **Renamed variables.** `SILO_HARNESS_CONFIG_DIR`, `SILO_HARNESS_USER_DATA`, `SILO_HARNESS_CLI_LINK_DIR` and `SILO_HARNESS_TERMINAL` replace the `OPEN_HARNESS_…` variables, which still work, and `TERM_PROGRAM` is "Silo Harness".
- **Mods unchanged.** The mod protocol, `mod.json`, CSS tokens and bridge are unchanged, and `harness.info.app.name` says "Silo Harness".
- **Setup for coding agents.** [settings.schema.json](https://brandeispatrick.github.io/silo-harness/settings.schema.json) describes every field, `settings.json` accepts a `"$schema"` key, and coding agents find exact steps in [docs/configure.md](docs/configure.md).

### Upgrade notes

- **Folders move on launch.** The first launch renames `~/.open-harness` to `~/.silo-harness`, leaving a link behind, and moves the data folder to `~/Library/Application Support/Silo Harness`.
- **Failed moves.** If a move fails, it is logged: the config folder keeps its old name, and the data folder starts empty, leaving the old one untouched.
- **Old names still read.** Projects use `.silo-harness/` and `SILOHARNESS.md`, but `.open-harness/`, `OPENHARNESS.md`, `OPENAGENT.md` and `OPENCODER.md` are still read when the new ones are absent.
- **A new command name.** The command is now `silo`; Settings → General → "Command line tool" links it into `~/.local/bin` and removes the old `open-harness` link.
- **Remove the old app.** Once Silo Harness has started once, drag Open Harness to the Trash.

## 0.5.0 — 2026-11-06

The window turns white and grey like Claude Code, 0.4.0's warm look becomes a bundled theme, and Settings → Mods gets a tab for each kind of mod.

### Highlights

- **White and grey.** Surfaces are neutral white and light grey, or near-black in dark, with no warm tint anywhere, as in Claude Code.
- **A tab per kind.** Settings → Mods has a tab for each kind (Mods, Backgrounds, Chat bar, Conversation and Themes), and the look tabs open with their picker.

### New

- **A new icon.** The icon is an S on a grey LED dot-matrix board on a light tile, and the sidebar and empty page draw the same S.
- **Paper theme.** A bundled theme, off by default, brings back 0.4.0's paper surfaces and terracotta accent; turn it on in Settings → Mods.
- **Use the whole set.** A mod with a conversation look, chat bar look and background offers "Use the whole set" on its card in each tab.
- **New and Install everywhere.** "New" and "Install" are on every tab, and the "New" form starts at the tab's kind and can write a starter theme.

### Improved

- **Grey buttons.** Buttons are white with a hairline, the confirming one a grey fill, and dangerous actions use red text and a red hairline.
- **Meaningful colour.** Blue marks links, focus and switches; green and red mark diffs, success and failure; amber marks Auto mode, a filling context and waiting sessions.
- **Same palette everywhere.** The phone page, the bundled mods' pages and the mod kit's `h-btn` use the same palette and buttons.
- **A shorter Appearance.** Settings → Appearance keeps Light, Dark and System with rows to each look tab, which search hits and new-look chat cards also open.

### For developers

- **Theme tokens.** New tokens such as `--button-fill`, `--switch-on`, `--spinner`, `--mark` and `--attention` let a theme colour each role, and `--accent` is the blue; see [docs/mods.md](docs/mods.md).

## 0.4.0 — 2026-11-06

The app can look back over your sessions, once a day or when you ask, and suggest skills, mods and memory for you to apply or dismiss.

### Highlights

- **Dreams suggest improvements.** A dream reads your recent sessions and suggests skills for repeated chores, memory lines for your preferences, or mods for views you keep asking for.

### New

- **It proposes, you decide.** Each suggestion says why, quotes your own words and links its sessions, and anything applied can be reverted.
- **Three modes.** Approve, the default, waits for "Apply" or "Dismiss" on each suggestion; Auto applies them as they come; Plan gathers them into one plan.
- **Daily or on demand.** A daily dream, off until you turn it on, runs at 03:00 or a time you pick, and `/dream` runs one for the session's project.
- **What a dream reads.** Each project with new activity gets a digest of its sessions sized to 40% of the model's context window, at most five projects per run.
- **Where dreams show.** A Dreaming row under Customize shows a dot while suggestions wait, and Settings → Dreaming lists every dream with "Apply", "Dismiss" and "Revert".
- **Dream notifications.** A notification tells you when a nightly dream leaves suggestions.

### Improved

- **Memory lines logged.** A `#` memory line is also recorded in the session's history log.

### Fixed

- **Saved tick placement.** The "Saved" tick in Settings shows above the control, not on a row's description.

### Security

- **Read-only dreams.** A dream can only read and search your sessions and look at the project, with no shell, edits or browser.
- **Where changes go.** The app, never the model, applies suggestions, only into skill, mod and instructions files, and a new mod stays off until you turn it on.
- **Data and tokens.** A dream sends parts of your past conversations to your configured model and uses about as many tokens as a long message per project.

### For developers

- **Dreaming settings.** `settings.json` can set `dreaming.daily`, `dreaming.time`, `dreaming.mode`, `dreaming.skills`, `dreaming.mods` and `dreaming.memory`.

## 0.3.0 — 2026-11-06

The window is rebuilt around reading, mods can restyle the conversation and chat bar as looks, and any session can find another by its name.

### Highlights

- **Folded tool activity.** Each run of tool calls folds into one line, "Read 6 files, edited 2 files, ran a command", unless "Tool activity" is "Every call".
- **Looks for mods.** A mod can restyle just the conversation or just the chat bar, scoped to that region; see [docs/mods.md](docs/mods.md#looks).
- **Sessions by name.** Name another session in plain words, even loosely, and the agent finds it among all your sessions, preferring a related one when several fit.

### New

- **Rename and list sessions.** `/rename` or `session_rename` renames a session without approval, and `/sessions <name>` or `session_list` lists every match, best first.
- **Looks in Settings.** Settings → Appearance → Looks picks a conversation look, a chat bar look and a background, or a whole set from one mod.
- **The Hyperspace set.** A bundled space-opera set brings a starfield that jumps to lightspeed while the agent works, a holographic conversation and a cockpit chat bar.

### Improved

- **A type scale.** Text uses the system font on one scale, 15 px for the conversation down to 12 px for captions, and reply headings stay body-sized.
- **A reading column.** The transcript is one centred column up to 736 px wide, with quiet tool lines, hairline cards and your messages in grey bubbles.
- **A single chat bar.** The chat bar is one bar: a plus, the text and a send or stop button, with model, mode and context in a row below.
- **More air, fewer boxes.** The window gets a 44 px top bar with the folder beside the title, roomier rows and single hairlines between rail sections.

### Fixed

- **Background choice.** Choosing a background from a mod in Settings → Appearance works again.
- **Back-to-back confirmations.** A confirmation right after another, such as deleting twice, stays open until you answer it.

### For developers

- **Kit type scale.** The kit has the type scale (`--fs-ui`, `--fs-small`, `--fs-micro`, `--fs-body`, `--fs-code`), `harness.css` pages use it, and `.h-md` reads like a reply.
- **Attributes for looks.** A look's region carries attributes for a run in progress, light or dark, the permission mode and the mod's settings, so no script is needed.
- **Mod styles and events.** Backgrounds can follow the `pointer` event for parallax, a stylesheet cannot `@import` another, and relative `url()`s point at the mod's files.

### Upgrade notes

- **Compact chat bar.** The bundled "Compact chat bar" mod is now the app's own look and is gone; a profile that had it on ignores the entry.

## 0.2.0 — 2026-11-06

OpenAgent becomes Open Harness: everything beside the chat is now a mod, several sessions run at once, and nothing in a session is lost.

### Highlights

- **Everything is a mod.** Everything beside the chat is a mod, a folder of web files the app shows in a seat and reloads on save.
- **Several sessions at once.** Sessions keep running off screen, each in its own folder, and the sidebar shows which are running, waiting for you or finished unseen.
- **Sub-sessions and forks.** The agent, or you with `/spawn`, `/merge`, `/sessions` and `/send`, can start sub-sessions, read and message them, and merge results back; forks merge too.

### New

- **Mod seats.** Mods fill rail sections, tabs beside the Browser, a strip above the composer or the background, and add styles, slash commands and settings.
- **Built-in mods.** The rail holds Environment, Context, Tasks, Plan, Outputs, Sub-sessions and Skills, and Side chat and Scheduled are tabs beside the Browser.
- **Optional looks.** Dynamic backgrounds, a compact chat bar and a theme come built in, ready to turn on.
- **Mods from the agent.** Ask for a panel and the agent writes it, checks it with `mod_check`, and offers a card to turn it on; edits show live.
- **Scheduled tasks.** A prompt can run once, every N minutes or on a cron rhythm, in a new or existing session; tasks the agent creates need approval.
- **Remote control.** Follow and steer sessions from your phone on a token-protected page the app serves, off until you turn it on.
- **History log.** Every message, tool call and approval goes to an append-only log, so a crash, rewind or compaction loses nothing.
- **Trash and export.** A deleted session can be restored for 30 days, and any session can be exported as Markdown.
- **Images in replies.** The model can show an image inline with `show_image`, tool rows with an image carry a thumbnail, and remote images never load.
- **A settings page.** Settings has sections on the left, one control per row, changes that apply at once, and search across everything.
- **Keep awake.** "Keep awake" keeps the computer awake while a session runs.

### Improved

- **A family sidebar.** Forks and sub-sessions nest under their parent, sessions group by day in collapsible groups, and search looks inside conversations.
- **Task list card.** The task list is a card in the chat, under the latest message.
- **Better compaction.** Old tool output clears first, then older turns are summarised while recent ones and your latest request stay word for word.
- **Context overflow.** A "context too long" error from the provider compacts the session and retries, so the run goes on.
- **Stop means stop.** Stopping a run ends its shell command and everything that command started.
- **Live settings files.** Settings files are validated and re-read while the app runs, and fields a file sets show read-only.
- **Tools sized to models.** Below a 32k-token context window, the scheduling, session and mod tools are left out so small local models keep room; Settings → Context decides.

### Security

- **Safe by construction.** Mods need `network` permission to go online, cannot read other mods' files, answer approvals or change the mode, and project or agent mods start off.
- **Project settings approval.** A project's `.open-harness/settings.json` applies only after your approval, which an edit withdraws, so a cloned repository cannot switch to Bypass or send your key elsewhere.

### For developers

- **The mod protocol.** A `mod.json`, pages in sandboxed frames, one small `harness` object and permissions granted at turn-on make up the protocol; see [docs/mods.md](docs/mods.md).
- **Mod playground.** `node modkit/playground/serve.js` hosts mods outside the app, and Settings → Mods installs from a folder or Git URL, starts one or customises a built-in.

### Upgrade notes

- **Data moves on launch.** Sessions, settings and artifacts move from the old data folder to `~/Library/Application Support/Open Harness` on the first launch.
- **Old files still read.** `OPENAGENT.md` files and `.openagent/skills` folders are still read.
- **New repository.** The repository is now `BrandeisPatrick/open-harness`, and old links redirect.

### Known issues

- **Project config scope.** Project MCP servers and a project's settings file follow the folder of the session on screen, not each background session's.
- **Remote control over HTTP.** Remote control is plain HTTP, so use it on a network you trust; phone browsers are untested beyond a phone-sized window.
- **Rewind and images.** A rewind deletes the stored copy of images shown after that point.

## 0.1.0 — 2026-10-30

First public release, as OpenAgent: an open-source coding agent for the Mac in the style of Claude Code, running local models through Ollama or any provider through Portkey.
