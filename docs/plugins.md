# Plugins

A plugin is a Git repository (or a folder) that brings skills, commands, custom agents, hooks, MCP servers and mods in one package. Plugins made for Claude Code work here, and so do those of the open format at [agent-plugins.org](https://agent-plugins.org).

## Installing one

1. Settings → Plugins (or `/plugins`). Paste its Git link and press **Look inside**.
2. Read what it holds. Every hook and MCP server is shown with the exact command or address, and the variables of your environment it reads or sends.
3. **Install**. What goes in is the copy you were shown, even if the repository changes meanwhile.

Nothing of a plugin runs before you press Install. From then on its hooks and servers run as you, outside the shell sandbox and with no second question, so install only from people you trust. Its mods stay off until you turn each one on ([mods.md](mods.md#permissions)).

| Link | |
| --- | --- |
| `https://github.com/owner/repo`, `owner/repo` | The repository, on its default branch |
| `owner/repo#v1.2` | At a branch, a tag or a whole commit |
| `https://github.com/owner/repo/tree/main/plugins/fmt` | One folder of it (GitLab's links too) |
| `git@github.com:owner/repo.git` | Over SSH |
| `/Users/you/work/my-plugin`, `~/my-plugin` | A folder on this Mac. It is copied: press the refresh button after an edit. |

Only `https` and SSH links are fetched, with your own `git`. A private repository needs an SSH key without a prompt, or a sign-in helper in your `~/.gitconfig` (`gh auth setup-git` adds one for GitHub). A link with a password in it is refused.

**A marketplace**, a repository that lists several plugins (`.claude-plugin/marketplace.json`), opens as a list to pick from. Plugins it offers from npm or as an archive are listed, but cannot be installed.

## From the terminal

```bash
silo plugin install owner/repo
```

It shows the same review and asks. `silo plugin --help` lists the rest: `list`, `update`, `enable`, `disable`, `remove`. In a script nobody can answer, so nothing is installed without `--yes`. An open app picks a change up within a few seconds.

## Its parts, once installed

| Part | Named | Where |
| --- | --- | --- |
| Skill, command | `/fmt:tidy`, or `/tidy` when nothing else has that name | [Skills](skills.md) |
| Agent | `fmt:checker`, or `checker` | [Agents](agents.md) |
| Hook | by its command | Settings → Developer ([hooks.md](hooks.md)) |
| MCP server | `fmt: files`; its tools are `mcp__plugin_fmt_files__…`, for permission rules | [MCP servers](mcp.md), with a switch of its own |
| Mod | by its name | [Mods](mods.md) |

A skill or an agent of your own, or of the project, always keeps its name. What a plugin's tools do asks for approval like everything else; a skill's `allowed-tools` still wait for you to agree to them.

## Updating, turning off, removing

- **Newer version:** the refresh button on its row. The review opens again with every new or changed part marked, and what is gone. A script can change behind a command that stays the same; the repository shows how. Plugins never update by themselves.
- **Off:** its switch. Nothing of it is used, and nothing is lost.
- **Remove:** its folder, and what it kept, move to the Trash. Permissions given to its mods are forgotten.

## Where it is kept

`~/.silo-harness/plugins/`: a folder for each plugin, `.installed.json` (where each came from, at which commit, on or off) and `.data/<plugin>` (what a plugin keeps for itself; an update leaves it). It is a [protected path](reference.md#protected-paths): the agent asks before it writes there.

## Making one

Put any of these in a repository. No manifest is needed; without one the plugin goes by the repository's name.

```
.claude-plugin/plugin.json     name, version, description, author
skills/tidy/SKILL.md           skills
commands/explain.md            commands
agents/checker.md              custom agents
hooks/hooks.json               hooks: { "hooks": { "PostToolUse": [ … ] } }
.mcp.json                      MCP servers: { "mcpServers": { … } }
mods/count/mod.json            mods (this app only)
```

`${CLAUDE_PLUGIN_ROOT}` is the plugin's folder and `${CLAUDE_PLUGIN_DATA}` one of its own that outlives updates: in hooks, servers and the text of skills, commands and agents, and as environment variables of its processes. A hook runs in the session's folder; a server in the project, as your other servers do.

Before you publish, install it from its folder on your Mac.

### The open format

A `plugin.json` at the top whose `$schema` is `https://agent-plugins.org/schemas/1.1.0/plugin.schema.json` (or 1.0.0) is read by that format's own rules: `skills/`, `mcp.json` and, from 1.1.0, `hooks.json`, with `${PLUGIN_ROOT}` and `${PLUGIN_DATA}`. Its hooks get that format's input and answer in it; one that fails decides nothing. Commands and agents are not part of it.

## Not used here

Language servers, output styles, themes, workflows, monitors, channels, commands in `bin/`, options a plugin asks for when it is turned on (`userConfig`), packed servers (`.mcpb`), and plugins it depends on (install them yourself). The review names what a plugin has of these. A repository's `extraKnownMarketplaces` and `enabledPlugins` settings are ignored: a project cannot install a plugin.
