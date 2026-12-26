# Coming from Claude Code or Codex

What you know from there works here, or this page says what does.

## Slash commands

Type `/` in the chat bar for all of them. These are the ones your hands know:

| Command | What it does here |
| --- | --- |
| `/clear` | Starts a new session. The one before stays in the list on the left. |
| `/new` | The same. |
| `/model [name]` | The model of this session: with a name or a part of it (`/model sonnet`) it is set, alone the menu opens. |
| `/resume [words]` | The search of the sessions on the left, by title and by what was said. `↵` opens the first one. |
| `/rewind` | Goes back to a message you sent, with the files or without. `Esc` `Esc` does the same. |
| `/context` | What fills the context, and Compact now. |
| `/compact [focus]` | Summarises the conversation; the focus says what must be kept. |
| `/permissions` | Settings → Permissions: what runs, asks or is refused. |
| `/memory` | Settings → Instructions: every file the agent is told first. A message that begins with `#` adds a line to the project's. |
| `/init` | The agent reads the project and writes its `AGENTS.md`, or improves the file that is there. |
| `/diff` | The Diff pane: what changed in the files. `⌘⇧D` does the same. |
| `/commit [message]` | The commit form, with a message the model wrote or yours. |
| `/plan [task]` | Plan mode, and the task when you give one. `⇧Tab` goes through the modes. |
| `/config` | Settings. `⌘,` does the same. |
| `/agents` | Settings → Agents. |
| `/hooks` | Settings → Hooks. |
| `/mcp` | The MCP servers, each with its status and what it needs. |
| `/usage` | Settings → Usage: tokens and cost by day, project and model. |
| `/cost` | The tokens and the cost of this session. |
| `/status` | The model, the mode, the folder and the context of this session. |
| `/help` | Every command there is. |

A command, a skill or a mod of yours with one of these names wins. `.claude/commands` and `.claude/skills` of a project are read as they are ([skills](skills.md)).

A word nothing knows is not sent: `/reusme` stays in the chat bar, with the nearest name. `↵` again sends it as it is. In a script, `silo run "/reusme"` ends with exit 2.

## In the terminal

| There | Here |
| --- | --- |
| `claude`, `codex` in a folder | `silo .` opens the window with that folder; `silo <folder>` any other ([more](configure.md#open-a-folder)) |
| `claude -p "…"`, `codex exec "…"` | `silo run "…"`, one run without the window ([more](reference.md#silo-run)) |
| `claude -c`, `claude -r`, `codex resume` | The list on the left has every session; `silo run --resume last "…"` goes on with the last run in this folder |
| `--allowedTools`, `--disallowedTools` | `silo run --allow "Bash(npm test:*)"`, `--deny "…"`, one rule each |
| `--permission-mode` | `silo run --mode plan`: `ask`, `acceptEdits`, `auto`, `plan`, `bypass` |
| `--dangerously-skip-permissions`, `--yolo` | Bypass, in the menu under the chat bar, or `silo run --mode bypass` |
| `--output-format json`, `stream-json`, `codex exec --json` | `silo run --json`, `silo run --stream` |
| `--json-schema`, `--output-schema` | `silo run --schema <file>` |
| `claude mcp add`, `codex mcp add` | Settings → MCP servers, or the project's `.mcp.json` ([more](mcp.md)) |
| `claude doctor` | `silo doctor` |

## Keys

| Key | Here |
| --- | --- |
| `Esc` | Stops the run. While a card waits it denies; what you have typed goes along as the reason. `⌃C` does not stop. |
| `Esc` `Esc` | Goes back to a message, with the files or without |
| `⇧Tab` | The next permission mode, for this session |
| `⌘↵` | On a card: allow once. In a form: what its main button does. |
| `↓`, then `A` or `P` | On a card: allow for this session, or always in this project |
| `↑` in an empty chat bar | Your last message, again for the one before |
| `⌃B` | Lets the running command go on in the background |
| `⇧↵` | A new line |
| `@`, `#`, `/` | A file; a line for the project's instructions; a command or skill |
| `!` | Nothing special. `⌘⇧T` opens a terminal beside the chat. |
| `⌃R` | `⌘F` searches your sessions, also by what was said |
| `⌃O` | A click on a line of the chat opens it |
| `⌃T` | The tasks stand in the rail on the right, once there are any (`⌘⇧E`) |
| `⌘K` | Everything there is to do, by name |
| `⌘J` | The next session that waits for you |
| `⌘/` | All keys |

## What is read from there

Your files stay where they are. Silo reads these as they are, and writes none of them by itself:

| File | Here |
| --- | --- |
| `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, with `@path` imports | Read in every folder from the repository's root down to yours, and `~/.claude/CLAUDE.md` for every project |
| `.claude/skills`, `.agents/skills`, `.claude/commands` | Read, the project's and yours in `~` ([skills](skills.md)) |
| `.claude/agents` | Read, the project's and yours ([agents](agents.md)) |
| `.mcp.json` | The project's servers, each off until you turn it on ([servers](mcp.md)) |
| `permissions.deny` and `permissions.ask` in `.claude/settings.json`, `.claude/settings.local.json` and `~/.claude/settings.json` | Hold, in every mode |
| `permissions.allow`, `permissions.defaultMode`, `hooks` and `env` in the same files | Shown on their page of Settings as "Found in .claude", and copied when you press Copy ([why](reference.md#claude-codes-files)) |
| Plugins made for Claude Code | Settings → Plugins installs them from their repository ([plugins](plugins.md)) |
| `.worktreeinclude` | Read for each new worktree, in the same folder `.claude/worktrees` |

Not read:

| File | What does it here |
| --- | --- |
| `model`, `statusLine`, `outputStyle`, `sandbox`, `enabledPlugins` and the rest of Claude Code's settings | Settings, or your own [settings.json](configure.md); a line of status is a small [mod](mods.md) |
| Claude Code's managed settings | Silo has [its own](enterprise.md) |
| The servers in `~/.claude.json` | Settings → MCP servers → New → Import… |
| All of `~/.codex`: `config.toml`, `AGENTS.md`, prompts, rules, hooks | Your instructions for every project go into `~/.silo-harness/SILOHARNESS.md`, skills into `~/.agents/skills`, the rest into Settings |
| Conversations | They stay there. Sessions here start new. |

In a [space](spaces.md) nothing of yours in `~/.claude` and `~/.agents` is read, unless you share it.

## Permission rules

Rules are written as in Claude Code, `Tool(what)`. Deny goes before ask, ask before allow.

| Form | Here |
| --- | --- |
| `Bash(npm run test:*)`, `Bash(ls *)`, `Bash(git push)` | The same: a beginning, `*` for any text, exactly this command. A line of several commands is held to the rules piece by piece. |
| `Read(./secrets/**)`, `Read(~/.ssh/**)`, `Read(//etc/hosts)`, `Edit(docs/**)` | The same: from the session's folder, your home folder, the whole disk |
| `Read(/config/**)` | From the session's folder. In `~/.claude/settings.json` Claude Code may mean another folder by it, so write `~/` or `//` there. |
| `WebFetch(domain:example.com)`, `WebSearch` | Ask and deny only. Sites are allowed in Settings → Browser. |
| `mcp__github`, `mcp__github__get_issue` | The same. In ask and deny also `mcp__github__delete_*`. |
| `Agent(Explore)`, `Skill(deploy)` | Held as `session_spawn(Explore)` and `skill(deploy)`, the names those tools have here |
| `Glob(./vendor/**)`, `Grep(./vendor/**)` | Held as `Read(./vendor/**)` |
| `Read(!keep.txt)`, `Read(../other/**)`, a tool Silo does not have | Not a rule here. Settings → Permissions and `silo doctor` name each one, so none is dropped in silence. |

[Permission rules](reference.md#permission-rules) has all of it. Codex' `approval_policy` and `sandbox_mode` are one choice here, the mode: `read-only` is nearest to Plan, `workspace-write` to Accept edits, `danger-full-access` to Bypass. The [sandbox](reference.md#the-shell-sandbox) for commands is a switch of its own, off until you turn it on, and only on a Mac.

## Different on purpose

| | Why |
| --- | --- |
| A repository's files may forbid, never allow. Its allow rules, hooks, servers and variables wait for your yes, each shown in full. | Who can commit to a repository should not decide what runs on your computer. |
| "Always allow" is about `npm test`, not all of `npm`, and names the script for `node` and `python`. | One click should open what you just read ([what a card offers](reference.md#what-a-card-offers)). |
| Bypass still refuses what a deny rule names, and asks for an ask rule, for the files that hold the rules and before it signs for you. | Those are yours to decide in every mode. |
| Every session has its own mode, model and folder, and several run at once. | Work side by side does not share a switch. |
| No sign-in with Claude Pro or Max: Claude needs an API key. A ChatGPT plan can be signed in to. | [Their terms](configure.md#subscription-plans). |
| Keys cannot be changed. | They are few, and `⌘/` lists them. |

And what has no counterpart there: [flows](flows.md), several agents after a file, with people who sign; [spaces](spaces.md), a closed place per customer; [cases](cases.md), your own examples, tried again after each change; and [Dreaming](reference.md#dreaming), which makes skills and notes of your past sessions.
