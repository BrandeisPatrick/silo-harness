# Silo in your editor

Silo's agent runs in the agent panel of Zed, of the JetBrains IDEs (IntelliJ IDEA, WebStorm, PyCharm and the others), and of any other editor that speaks the [Agent Client Protocol](https://agentclientprotocol.com). It uses the providers, permission rules, skills, hooks and MCP servers you set up in Silo. The app need not be running.

<img src="screenshots/zed.png" width="820" alt="Zed with Silo in its agent panel: the agent read src/greet.js, shows the edit it wants to make as a diff, and asks Allow once, Allow edits for this session, or Deny">

## Setting it up

You need a provider and a model in Silo first (Settings → Models, or `silo provider add`). Then print the lines for your editor, with the right path in them:

```sh
silo acp --setup
```

If `silo` is not found: Settings → Developer → This Mac → Command line tool puts it on your PATH, or run it as `"/Applications/Silo Harness.app/Contents/Resources/bin/silo" acp --setup`.

**Zed.** Open the settings file (`zed: open settings file` in the command palette), add the lines, and choose **Silo** under **+** in the agent panel:

```json
{
  "agent_servers": {
    "Silo": {
      "type": "custom",
      "command": "/Applications/Silo Harness.app/Contents/Resources/bin/silo",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

**JetBrains IDEs.** In **AI Chat**, open the menu in the upper right corner and choose **Add Custom Agent**. The IDE opens `~/.jetbrains/acp.json`; add the lines, then choose **Silo** in the list of agents. No JetBrains AI subscription is needed.

```json
{
  "default_mcp_settings": {},
  "agent_servers": {
    "Silo": {
      "command": "/Applications/Silo Harness.app/Contents/Resources/bin/silo",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

**Another editor.** It starts the same command with the argument `acp` and talks to it over standard input and output (protocol version 1).

What a new thread starts with can be added to `args`:

| Argument | Meaning |
|---|---|
| `--mode <mode>` | The permission mode: `ask`, `acceptEdits`, `auto`, `plan` or `bypass`. Default: the one the app is in, but `ask` when that is Bypass. |
| `--provider <name>`, `--model <id>` | The provider and model, instead of the ones in use in the app. |
| `--no-mcp` | Without the MCP servers set up in Silo. |

## In the panel

- **Edits are diffs.** An edit that needs your OK shows its diff with the question; one that was made shows it afterwards. The file open in the editor changes with it.
- **The questions are the app's**: once, for this session, or not. An answer for the session ends when the thread is closed. For something you always allow, write a [permission rule](reference.md#permission-rules) into `settings.json`.
- **Mode, model and effort** are menus under the message. A choice there is the thread's alone, and it is still there when you open the thread again. A tighter mode holds for the thread's sub-sessions too, since the panel does not show theirs.
- **Plan mode** shows the plan and asks: build it with edits allowed, build it asking before each action, or keep planning.
- **When the agent asks you something**, its choices are a form, in an editor that can show one.
- **`@` and pictures.** Files and passages you add go with the message, as they are in the editor, saved or not.
- **`/`** lists `/compact`, [`/goal`](reference.md#goals), `/agent` and the other commands for sub-sessions, and your [skills](skills.md).
- **Sub-sessions and [custom agents](agents.md)** work in the thread that starts them. What one does, and what it asks you, is shown there with its name in front ("Check the parser: Edit src/a.ts"). The turn lasts until they are done and their reports are answered; stopping it stops them too.
- **MCP servers.** Silo's own, plus those the editor passes on. Of two with the same name, Silo's is used. A project's `.mcp.json` works once you have trusted it in the app.
- **Conversations** are kept in `editor/` in Silo's [data folder](reference.md#configuration), the newest 200 (or those of [so many days](records.md#how-long-things-are-kept)), apart from the app's own: a thread of the editor is not in the app's sidebar, nor the other way round. The editor opens them again after a restart.

## What only the app has

The Browser, Terminal and Diff panes, artifacts, `/worktree`, scheduled tasks, dreams, mods and the phone page. The agent is not offered the tools for them; pages are read with `web_fetch`. A command may take ten minutes at most, so start a dev server in the editor's own terminal.

## When something is wrong

- **"Set it up in Silo (Settings → Models)".** No model is set, or its key is missing. A key that is only a variable in your shell profile may not reach an editor started from the Dock: save it in Silo, or name it in `env` above.
- **An MCP server is not available.** The thread says which one and why, once, before the first answer. One that needs a sign-in gets it in the app (Settings → MCP servers).
- **Logs.** What Silo writes to standard error is in the editor's log: `dev: open acp logs` in Zed; **Get ACP Logs** in the menu of AI Chat in a JetBrains IDE.
