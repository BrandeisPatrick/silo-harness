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
