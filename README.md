<p align="center"><img src="build/icon.png" width="84" alt=""></p>
<h1 align="center">Silo Harness</h1>
<p align="center"><b>An open-source, Claude Code–style Mac app that runs any model, local or hosted.</b></p>
<p align="center">Write down how your agents work together and where a person signs. Hand the whole setup to a team or a customer. And it gets better the more you use it: Dreaming turns your past sessions into skills, memory and mods for you to keep.</p>
<p align="center">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="macOS" src="https://img.shields.io/badge/macOS-Apple%20silicon-lightgrey.svg">
  <a href="https://github.com/BrandeisPatrick/silo-harness/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/BrandeisPatrick/silo-harness?label=download"></a>
</p>
<p align="center"><a href="https://github.com/BrandeisPatrick/silo-harness/releases/latest">Download</a> · <a href="https://brandeispatrick.github.io/silo-harness/">Website</a> · <a href="docs/reference.md">Reference</a></p>
<p align="center"><img src="docs/screenshots/demo.gif" width="820" alt="Silo Harness: the agent adds rate limiting to an API and runs the tests, then builds a panel for the app's rail on request"></p>
<p align="center">If it is useful to you, a ⭐ helps other people find it.</p>

## Try it in a minute

1. [Download the app](https://github.com/BrandeisPatrick/silo-harness/releases/latest) (Apple silicon), drag it into Applications and open it. It isn't notarized yet: the first time, macOS stops it; allow it in System Settings → Privacy & Security → Open Anyway.
2. Give it a model, one of three ways:

   **Your ChatGPT plan.** Press **Sign in** beside **ChatGPT plan** on the welcome screen. No API key; it counts toward the plan you have ([details](docs/configure.md#subscription-plans)).

   **A hosted model.** Press **Add a key** on the welcome screen, choose the service and paste its key. Or from a terminal: copy an [OpenRouter](https://openrouter.ai/keys) key, then run (the key is read from the clipboard, so it never lands in your shell history):

   ```bash
   pbpaste | "/Applications/Silo Harness.app/Contents/Resources/bin/silo" provider add openrouter --type openrouter --model anthropic/claude-sonnet-4.5 --key-stdin --use
   ```

   **Or fully local**, with no account and nothing leaving your Mac:

   ```bash
   brew install ollama && ollama serve &
   ollama pull qwen3:8b
   ```

You know Claude Code or Codex? [What works here as there](docs/coming-from.md): your files, rules, commands and keys.

The app picks the change up while it runs. Other providers (OpenAI, Anthropic, Portkey, Groq, DeepSeek, Together, LM Studio, any OpenAI-compatible service) are in [configure.md](docs/configure.md); a coding agent can do the setup for you from that page. Under the chat bar, the model pill switches the model of that session and the pill after it sets its reasoning effort where the model takes one; other sessions keep theirs.

## Why

<p align="center"><img src="docs/screenshots/flow-window.png" width="820" alt="The Silo Harness window with a flow at work: its agents under the session that started it, the conversation, and the Flow tab, where the review sent the letter back once and reads it again"></p>

- **Agents that work together, your way.** A [flow](docs/flows.md) is a Markdown file that says who does what, who checks it, when it goes back and where a person signs. Code decides what comes next, never a model. You see the run as it goes, and it stops at the dollars, minutes or tokens you set.
- **Made to be changed.** [Customize](docs/customize.md) lists every part of Silo, what holds now and whose word that is: the model, instructions, tools, permissions, limits, [agents](docs/agents.md), flows, [skills](docs/skills.md), [hooks](docs/hooks.md), servers, mods and the window. For you, or for one project.
- **Ready for a customer.** A closed [space](docs/spaces.md) for each one; [the whole setup in one plugin](docs/plugins.md#a-whole-setup-in-one-plugin), installed with one link; and [cases](docs/cases.md), your own examples that show whether the agent gets them right after every change.
- **Ready for a company.** [One file](docs/enterprise.md) that an administrator puts on each Mac fixes models, permission modes, limits and what is off. An [audit log](docs/records.md#the-audit-log) keeps what the agent did, plugins can be signed, and there is no account and no server of ours.
- **Local first.** Runs on `qwen3:8b` through Ollama; nothing leaves your Mac. Built for small context windows: compaction that clears old tool output before it summarises, a context breakdown, and a tool set sized to the model.
- **Made for reading.** One calm column of text on a measured type scale, a chat bar that is a single bar, tool activity folded into one line that opens to the rows. Few boxes, nothing competing with the words.
- **The Claude Code workflow.** Permission modes, approval cards, plan mode, rewind, a task list in the chat, queued messages, `/goal` to keep it at work until something holds, `@` file mentions, `#` memory. A message you send while the agent works waits in a queue above the chat bar; its Send now stops the current step and sends it at once, and the rest of the queue keeps waiting.
- **Sessions side by side.** Several run at once. The agent starts sub-sessions and merges them back, as [custom agents](docs/agents.md) with their own tools and model if you like; forks and sub-sessions nest in the sidebar; any session finds another by its name; scheduled tasks run on a rhythm; your phone can follow along.
- **Mods.** The rail, the tabs, the look of the conversation and of the chat bar, and the background are mods: sandboxed folders of web files with a documented protocol, reloaded when a file is saved. Ask the agent for one and turn it on.
- **Dreaming.** Once a day, or when you ask, a dream reads your recent sessions and suggests skills, mods and memory lines from what you keep asking for, each with the evidence; you apply or dismiss them, and can undo what you applied.
- **A browser you can sign in with.** Tabs for each session, a profile of its own and sign-in popups. The agent asks before it uses each site (in Auto mode its safety check decides, and asks you when unsure), a purchase or a new account always waits for you, and what you type into a password, code or card field never reaches the agent.
- **Nothing is lost.** An append-only history log survives crashes, rewinds and compactions; deleted sessions go to a trash.
- **Word, Excel and PDF.** The agent reads them and writes them. In a Word file its changes are tracked, for you to accept or reject ([details](docs/reference.md#word-excel-and-powerpoint)).
- **See everything.** Tool rows with diffs, images inline in replies, a Diff pane with undo and comments on its lines, a real Terminal pane, a built-in browser the agent drives, artifacts beside the chat.
- **Your Claude Code setup counts.** Project instructions (`AGENTS.md`, `CLAUDE.md`), skills, commands, agents and `.mcp.json` servers are read where they are. What `.claude/settings.json` forbids or asks for holds here; its allow rules and hooks are yours to copy ([details](docs/reference.md#claude-codes-files)).
- **Standard extensions.** MCP servers (`.mcp.json`), skills (`SKILL.md`), `settings.json`, and [plugins](docs/plugins.md) that bring several of these from one Git link, Claude Code's included.
- **Few parts of others.** Electron + TypeScript, ten packages, no bundler, no framework.

## From source

```bash
git clone https://github.com/BrandeisPatrick/silo-harness.git && cd silo-harness
npm install && npm start
```

## Features

| | |
| --- | --- |
| <img src="docs/screenshots/flow.png" width="400"> | **Flows.** Each run is drawn as it goes: steps side by side, what a check sent back, and the place where you sign, with the result and the files you sign for. Click a step to read along in its session. Ask the agent for a flow, or write the file yourself ([docs/flows.md](docs/flows.md)). |
| <img src="docs/screenshots/customize.png" width="400"> | **Customize.** Every part you can change, in one list, with what holds now and whether it is built in, yours, the project's, a plugin's or your organisation's. |
| <img src="docs/screenshots/setup.png" width="400"> | **A whole setup in one link.** Before a plugin is installed you read what it brings and tick each setting it would change. What you change yourself stays yours, also over an update ([docs/plugins.md](docs/plugins.md)). |
| <img src="docs/screenshots/cases.png" width="400"> | **Cases.** Your own examples with what a good answer has. Run them after a new model, a new instruction or an edited flow, in the window or as `silo cases` ([docs/cases.md](docs/cases.md)). |
| <img src="docs/screenshots/space-acme.png" width="400"> | **Spaces.** A window for each customer, with its own sessions, memory, keys, sign-ins and settings ([docs/spaces.md](docs/spaces.md)). |
| <img src="docs/screenshots/tool-activity.png" width="400"> | **Tool activity in one line.** Each run of tool calls folds into a quiet line that says what happened ("Read 3 files, edited 2 files, ran 2 commands"), with the lines added and removed and anything that failed or was denied; click it to see every row. When a turn has its answer, its working folds under one "Worked for 53s" line. |
| <img src="docs/screenshots/mods.png" width="400"> | **Mods.** Environment, Context, Tasks, Plan, Outputs, Sub-sessions and Skills in the rail; Side chat and Scheduled as tabs. All written against the protocol in [docs/mods.md](docs/mods.md). |
| <img src="docs/screenshots/hyperspace.png" width="400"> | **Looks.** A mod can restyle just the conversation or just the chat bar, and bring a background; Settings → Appearance has a tab for each (Background, Chat bar, Conversation) to pick one, or a whole set. Hyperspace, a bundled set, jumps to lightspeed while the agent works. |
| <img src="docs/screenshots/sidebar.png" width="400"> | **Sessions.** Several at once, grouped by day, forks, sub-sessions and flows nested under where they came from, what waits for you on top, search inside conversations. |
| <img src="docs/screenshots/images.png" width="400"> | **Images in replies.** The model shows a screenshot or a chart inline; tool rows carry thumbnails. |
| <img src="docs/screenshots/settings.png" width="400"> | **Settings.** One control per row, applied as you change it, searchable; a Mods section with permissions in plain words. |
| <img src="docs/screenshots/remote.png" width="220"> | **Remote control.** Follow a session and answer its approval cards from your phone. Off until you turn it on. |
| <img src="docs/screenshots/approval.png" width="400"> | **Approvals.** Enter allows, `a` for the session, `p` for the project. Auto mode blocks only risky actions, with a reason. |
| <img src="docs/screenshots/dreaming.png" width="400"> | **Dreaming.** Once a day, or when you ask, a dream reads your recent sessions and suggests skills, memory lines and mods, each quoting your words and linking the sessions it came from. You apply or dismiss each one, and can undo what you applied. |

Also: a command palette (`⌘K`) that finds every action, session and setting by name, [work on another machine over SSH](docs/reference.md#another-machine), [Silo in Zed and the JetBrains IDEs](docs/editors.md), [`silo run`](docs/reference.md#silo-run) for scripts, a [GitHub Action](docs/github-action.md) that reviews pull requests, scheduled tasks, plan mode, rewind, artifacts, skills, MCP servers, compaction, a history log with a trash, vision models, macOS notifications and keep-awake. Details, keys and tools: [docs/reference.md](docs/reference.md). What changed: [CHANGELOG.md](CHANGELOG.md).

## A mod in two files

```json
{ "protocol": 1, "id": "word-count", "name": "Word count", "version": "0.1.0", "permissions": ["session:read"],
  "contributes": { "views": [{ "id": "main", "title": "Word count", "entry": "panel.html", "seat": "rail" }] } }
```

```html
<link rel="stylesheet" href="/@harness/harness.css">
<div class="h-row"><span class="h-label">Assistant words</span><span class="h-value" id="n">0</span></div>
<script src="/@harness/harness.js"></script>
<script>
  let words = 0;
  harness.on('message.assistant', (m) => {
    words += (m.text.match(/\S+/g) || []).length;
    document.getElementById('n').textContent = words;
  });
</script>
```

Put them in `~/.silo-harness/mods/word-count/`, turn the mod on, and the panel is in the rail. Or ask the agent: "make a mod that shows …".

## Develop

```bash
npm run typecheck   # both tsconfigs
npm test            # headless suites (mock model, no Ollama needed)
npm run test:live   # the real app, hidden, on a throwaway profile; set ANTHROPIC_API_KEY to run against the API
npm run package     # the app in release/mac-arm64
```

`src/main` is the agent, the session runtime and the features; `src/renderer` the window; `src/shared` the contracts between them; `mods/` the built-in mods; `modkit/` what mod pages load, and a playground. How it fits together: [docs/architecture.md](docs/architecture.md). Version numbers and the release steps: [docs/releasing.md](docs/releasing.md). MIT.
