# Custom agents

A custom agent is a Markdown file with a name, a description and instructions, and if you want its own tools and model. A [sub-session](reference.md#sessions) can run as one: a reviewer with a few tools, on a small model, while the session that started it goes on. The format is Claude Code's, so files in `.claude/agents` load here unchanged. Write one in [Settings → Agents](#settings--agents) or in your editor; three [come with the app](#built-in).

## The file

`.claude/agents/code-reviewer.md`:

```markdown
---
name: code-reviewer
description: Reviews changed code for bugs and missing tests. Use it after a change, before a commit.
tools: Read, Grep, Glob, Bash
model: haiku
---
You review code. Read the diff with `git diff`, then the files around it.
Report each problem with its file and line, most severe first. Change nothing.
```

The frontmatter is YAML between two `---` lines at the very top; the Markdown after it is the agent's instructions.

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | What the agent is called. The file name does not matter. A file without a `name` is not an agent, so a README can sit beside them. |
| `description` | yes | What it does **and when to use it**. The model decides from this alone whether to start it. Without one, only you can, with `/agent`. |
| `tools` | no | The only tools it gets, separated by commas or as a YAML list. Missing: all of them. See [Tools](#tools). |
| `disallowedTools` | no | Tools it does not get. |
| `model` | no | `haiku`, `sonnet`, `opus`, `fable`, a model id, `<provider>:<model>`, or `inherit`. Missing: the model of the session that starts it. See [Model](#model). |
| `effort` | no | `low`, `medium`, `high`, `xhigh` or `max`. Missing: the session's effort on the session's model, the default on another. |
| `skills` | no | [Skills](skills.md) whose text goes with the instructions from the start. |
| `isolation` | no | `worktree`: it works in a [git worktree](reference.md#git-worktrees) of its own. |
| `mode` | no | The [permission mode](#permission-mode) it works in: `plan`, `ask`, `acceptEdits`, `auto` or `bypass`. Claude Code's `permissionMode` is read too, with its names (`default`, `bypassPermissions`). Missing: the mode of the session that starts it. |
| `maxTurns` | no | How many model calls one request may take, when that is less than the app's `maxTurns`. |
| `prompt` | no | `replace`: its instructions stand in place of what says that it is a coding agent. See [Its place in the prompt](#its-place-in-the-prompt). |
| `omitClaudeMd` | no | `true`: the `AGENTS.md`, `CLAUDE.md` and other instructions files stay out of its prompt. |

`hooks`, `mcpServers` and `memory` are not used; where that matters, Settings → Agents says so. Any other key is ignored.

## Where agents are read from

First found wins by name (names compare without case), in subfolders too:

1. **The project.** From the session folder up to its git root, nearest folder first; in each folder `.silo-harness/agents`, then `.claude/agents`. Without a git root, the session folder only.
2. **Yours.** `~/.silo-harness/agents` (or `SILO_HARNESS_CONFIG_DIR/agents`), then `~/.claude/agents`. With `SILO_HARNESS_CONFIG_DIR` set, only that folder.

The agents of an installed [plugin](plugins.md) come after these, as `plugin:name`; the name alone works while no other agent has it. The app's own come last.

A file is read when its agent starts. The sub-session keeps what it read: editing the file later changes the next one, not one that is there. A fork of it is the same agent.

## Built in

| Agent | For | Tools | Mode |
| --- | --- | --- | --- |
| `Explore` | A broad search, or a question that takes many files to answer | Those that read files and the web | Plan |
| `Plan` | How to make a change: the steps, the files, the risks | The same | Plan |
| `General` | A whole piece of work beside yours | All | That of the session |

They run on the model of the session that starts them. Turn one off, or copy it to change it: an agent of yours or the project's with the same name takes its place.

## Starting one

- **Ask for it:** "have the code-reviewer agent look at this", or `@agent-code-reviewer`. The model knows each agent's name and description, and starts one with `session_spawn` and `agent` when the task fits. The card names the agent, its model, its tools and its permission mode.
- **Yourself:** `/agent code-reviewer Check the parser`. `/agent` alone lists them.

It is a sub-session like any other: it runs in the background, sits under its parent in the sidebar with [what it does](reference.md#sessions), reports back when it finishes, and counts toward the same limits, which you can change under Advanced in Settings → Agents. It knows nothing of the conversation but its brief. The Environment card names the agent of the session on screen.

- **In a script:** `silo run --agent code-reviewer "review this change"` makes the run itself that agent, with its tools and model (`--model` stands over its own). An agent that `silo run` starts as a sub-session works too ([what holds for them](reference.md#silo-run)). Its file may give the run a tighter mode than `--mode`, never a looser one, and the run works in its folder even when the file asks for a worktree.
- **In an editor's panel:** as in the app, with the same words and the same `/agent`.

## Tools

Use Claude Code's names or this app's; both work.

| In the file | Gives |
| --- | --- |
| `Read`, `Grep` | `read_file`, `grep` |
| `Write`, `Edit` | `write_file` and `write_document`, `edit_file` and `edit_document` |
| `Glob` | `glob`, `list_directory` |
| `Bash` | `bash` and the `terminal_*` tools |
| `WebFetch`, `WebSearch` | `web_fetch`, `web_search` |
| `Skill`, `TodoWrite`, `AskUserQuestion` | `skill`, `update_tasks`, `ask_user` |
| `Agent` | The tools for sub-sessions |
| `mcp__github`, `mcp__github__list_issues`, `mcp__*` | All of a server's tools, one of them, every server's |
| `browser_*`, `edit_file`, … | This app's own names, with `*` for any ending |

- **A limit, not a permission.** What an agent does asks for your approval as everywhere else, under its [permission mode](#permission-mode).
- **A command pattern gives the whole tool.** `Bash(git diff *)` is all of `Bash` here; Settings says so.
- **A name that is no tool gives nothing.** When none of them exists, the agent does not start, rather than start with every tool.
- It is told only of the skills, agents and MCP servers its tools reach.

## Model

In this order:

1. The model you picked for it in Settings → Agents, from any of your providers.
2. The one its file asks for. `haiku` and the like mean the newest of that family your session's provider lists; the family the session is on already means its very model. An id is found however the provider spells it (`claude-haiku-4-5`, `anthropic/claude-haiku-4.5`).
3. The model of the session that starts it.

When the provider does not have the model a file asks for, the agent runs on the session's. The card, Settings → Agents and the result say so: "sonnet not found, uses gpt-5".

**A project's file never moves work to another provider.** `<provider>:<model>` counts in your own files; in a project's, only for the provider the session is on. A repository could otherwise send your code to a service you did not choose for it.

The model under the chat bar of its session shows what it runs on, and changes it for that session.

## Permission mode

A sub-session, custom agent or not, has a [permission mode](reference.md#permission-modes) of its own from the start. It is the one of the session that starts it, or the one you set for sub-sessions (Settings → Agents → Advanced, or `subagents.mode` in your own [settings.json](configure.md#the-other-settings)). An agent's file and the call that starts it may ask for another; of the two the tighter one holds. From tight to loose: Plan, Ask, Accept edits, Auto, Bypass.

- **The card always names it,** in words: "Mode: Accept edits. Edits in the folder run; commands still ask."
- **A looser one is yours to give.** The card then says that it is looser and, when an agent's file asks for it, whose file. It shows in Auto too, and no hook answers it for you. Your setting for sub-sessions, or a mode in your own agent file, counts as your word already and asks no more than any sub-session does; only in Auto a looser mode in your file is still asked, since an agent could have written it.
- **`/agent` has no card.** Your own file's mode is used as it is. A project's or a plugin's may only tighten: a looser mode there is left out, and the result says so.
- **In `silo run`** nobody is there to give a looser one: a sub-session gets the mode of the run at most, whatever asked for more, and is told so. With `--resume` that holds for those of before as well, and a run of an agent gets no looser mode than its file asked for at the start, whatever became of the file.
- **In Plan mode** the agent may offer a sub-session, and that always asks. It plans too, whatever you set for sub-sessions, unless the card names another mode.
- It stays that sub-session's own: what you change in the session above does not reach it. Change it under its own chat bar.

## Its place in the prompt

An agent's instructions go after the app's own [system prompt](configure.md#the-system-prompt), which says that it is a coding agent and how one works. For another kind of work, leave that out:

```markdown
---
name: support
description: Answers a customer's question from the order system. Use it for a support ticket.
tools: mcp__orders, Read
prompt: replace
---
You answer customers of Acme. Look the order up first; never guess a date.
```

`prompt: replace` puts these instructions in place of the parts `identity`, `work`, `finish`, `progress` and `tasks`. To change single parts, name them, with their text or a file beside the agent's, which is read as the agent starts:

```yaml
prompt:
  identity: You are Acme's night desk.
  work: ./night-desk.txt
  off: [tasks]
  append: Sign as the night desk.
```

What the prompt says of permissions and of text from outside stays, whatever the file says, and the instructions grant none. An agent of a project only adds (`append`); a plugin's has its text in the file itself.

## Settings → Agents

Every agent of the project on screen, yours, your plugins' and the app's own, with its model when it is not the session's, a switch, and what is wrong with its file.

- **New** → **New agent…** asks for a name, when to use it, the instructions, the tools, the model, the permission mode and whether it works in a worktree of its own, and writes the file: for you into `~/.silo-harness/agents`, for this project beside the agents it has (else into `.silo-harness/agents`).
- **Import…** reads an agent's file into the form, also one written for Claude Code. Nothing is saved before you press Create.
- **A click on one** opens the same form. Only the lines you changed are written; what the form does not show (`effort`, `skills`, `hooks`, comments) stays in the file. A file that somebody changed meanwhile is not overwritten, and one that is not UTF-8 keeps its encoding.
- **For** names the project an agent belongs to. A form you left open is saved there, also when another project is on screen by then.
- **What you typed** stays when Settings closes, the window reloads or the app quits. Cancel and Escape ask before they throw it away.
- **Copy** makes one of your own from any of them, also from one of the app or a plugin, which cannot be changed in place.
- **Try it** saves what you typed and opens a new session that runs as the agent, in this folder, or in a worktree when its file asks for one. As with `/agent`, only your own file may loosen the permission mode.

- **Off:** the model is not told of it, and it does not start. Saved as `agentsOff`, a list of names.
- **Model for you**, in the form of a project's agent, and **Model** in that of a plugin's or the app's: it goes before the file's, and is saved as `agentModels`, e.g. `{ "code-reviewer": "ollama:qwen3:8b" }`, or `"inherit"` for the session's.

Both can be set in your `settings.json`; a project's may set `agentsOff` only.

## Problems

| Message | Effect |
| --- | --- |
| `frontmatter could not be read (line N)` | The keys that could be read are used. |
| `no description: only you can start it, with /agent` | The model is not told of it. |
| `description is longer than 1,024 characters` | The model gets the first 1,024. |
| `no instructions after the frontmatter` | It cannot start. |
| `tools: no such tool here: X` | X gives nothing. |
| `none of its tools exist here, so it cannot start` | Correct `tools`, or remove it to give all of them. |
| `tools: Bash(…) gives all of Bash; …` | Said, so you know. |
| `mode: no such mode here: X` | The agent works in the mode of the session that starts it. `dontAsk` is one of these. |
| `prompt: …` | That part of the prompt stays as it was. |
| `… is not used`, `hooks in an agent file do not run here` | The field has no effect. |
