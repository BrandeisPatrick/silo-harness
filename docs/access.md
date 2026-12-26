# What Silo Harness touches on your Mac

The rule: macOS asks you for access only when something you started needs it. The app itself asks for nothing at launch except its own folder in Documents.

## Files

| Where | What |
| --- | --- |
| `~/Documents/Silo` | The default working folder, made at launch. Pick another under Settings → General or in the folder menu. |
| `~/.silo-harness` | Your `settings.json`, instructions, skills, mods and installed plugins. Each [space](spaces.md) has a folder of its own in `spaces/`, with everything this table lists. |
| `~/Library/Application Support/Silo Harness` | Settings made in the app, sessions, the trash, terminal logs, artifacts, browser data, saved site answers, MCP sign-ins (`mcp-auth.json`) and the ChatGPT sign-in (`chatgpt.json`); both readable by you only. |
| Its `audit/` | The [audit log](records.md#the-audit-log): what the agent did and what allowed it, without prompts or file contents. On until you turn it off, and kept when you delete a session. |
| Its `usage/` | The [usage totals](records.md#usage): tokens and cost for each day, project and model. Kept when you delete a session. |
| The system temp folder, `silo-harness/` | Oversized MCP results, removed after a day. |

Sessions read and write in the working folder. Anything outside it follows the permission mode, and secret paths (keys, `.env`, other apps' data), or links to them, always ask.

So does a command that follows links through a folder (`grep -R`, `rg -L`, `find -L … -exec`, `cp -RL`, `tar -h`, `rsync -L`, `zip -r`, `diff -r`, a Mac's `cp -r`) or names files by a pattern (`cat docs/**/*.md`) when one of them leads to a secret. Silo looks at the first 5,000 entries for that, `node_modules` and `.git` last. Not caught: a link beyond those, one on another machine, file names handed on by a pipe (`find . | xargs cat`), and what a script or a build reads by itself. In the [sandbox](reference.md#the-shell-sandbox) a secret cannot be read, however a command gets to it.

## When macOS can ask

| Prompt | What causes it |
| --- | --- |
| Documents | The first launch, for `~/Documents/Silo`. |
| Desktop, Downloads, a removable or network disk | A session or command works with files there. |
| Local network | You point the app at something on your network: a model server, an MCP server, a local page, a SearXNG instance, or remote control from your phone. |
| Camera, microphone, location | A page in the Browser pane asks, and you allow it on the bar first. Or a command run in a session uses them. The microphone also for [voice input](reference.md#voice-input), once you turned it on and click its button. |
| Notifications | The first time a run finishes or needs approval (Settings → General → Notifications). |
| Control another app | A command run in a session uses AppleScript. |
| Bluetooth | Only a command run in a session. Pages in the Browser pane are refused USB, HID, serial and Bluetooth devices. |

Each prompt says in a sentence why it appeared.

## Never asked

Contacts, Calendars, Reminders, Photos, Accessibility, Screen Recording and Full Disk Access. The app has no code that uses them, and no login item, global shortcut or default-app registration.

The Keychain holds [your API keys](configure.md#keys-in-the-keychain), stored and read with Apple's `security` command, so macOS does not ask. Silo reads nothing else in it.

## Network

| Connection | When |
| --- | --- |
| Your model provider | Every request you send. |
| Your speech service | [Voice input](reference.md#voice-input), off until you choose one: each recording, when you end it. |
| GitHub, once a day | The update check in the packaged app. Off under Settings → General → Check for updates. |
| A plugin's Git repository | When you look inside a link, or look for a newer version. |
| Public websites | `web_fetch`, `web_search` and the Browser pane, each behind the site approval. See [web.md](web.md). |
| MCP servers | The ones you add. See [mcp.md](mcp.md). |
| A telemetry server of yours | [Off until you name one](telemetry.md): numbers about runs, model calls and tool calls, never a text. |
| Other machines | Over your own `ssh`, when a session [works on one](reference.md#another-machine). |
| Your phone | Remote control, off until you turn it on. It listens on your network only then, over [HTTPS](reference.md#remote-control) if you like. |

Behind a company's proxy, or with no internet at all: [the `network` block](configure.md#the-network). Settings → Developer → Network → Check connections shows which of these answer.

Nothing is sent to us, and there is no account. The [audit log](records.md#the-audit-log) stays on this Mac.

An organisation can fix this for every Mac it looks after: which services, sites and servers, which modes, what is off. See [For an organisation](enterprise.md), which also lists the hosts to allow.

## Removing it

- Sessions: Settings → Developer → Reset → Delete all sessions.
- Mods: Settings → Developer → Reset → Delete all custom mods.
- MCP sign-ins: Sign out on each server under Settings → MCP servers.
- The app's settings: Settings → Developer → Reset → Reset settings… moves `config.json` to the Trash; sessions, mods, plugins and your `settings.json` stay. The app relaunches.
- Back to the first launch: Settings → Developer → Reset → Full reset… moves everything in `~/Library/Application Support/Silo Harness` and your mods and plugins to the Trash, and your `settings.json` too if you tick its box (off by default). Your projects and skills stay. The app relaunches.
- Everything: quit, then move the two folders above and the app to the Trash.
