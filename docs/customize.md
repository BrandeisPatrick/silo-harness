# Customize

Everything Silo does can be changed: for you, for one project, or for the people you build it for. **Customize** in the
sidebar shows every part in one list: what it is, what holds now, and where that comes from. A click opens the place
where you change it.

| Part | What you can change |
| --- | --- |
| Model | The model and the service it runs on ([configure.md](configure.md)) |
| Instructions | The files every session is told first, and an extra prompt ([below](#instructions)) |
| Tools | Which tools the agent has ([below](#tools)) |
| Permissions | What runs by itself, what asks you first, what is refused ([reference.md](reference.md#permission-rules)) |
| Limits | How many model calls, dollars and tokens a request may take before it asks you ([reference.md](reference.md#a-spending-limit)) |
| Agents | Workers with instructions and tools of their own ([agents.md](agents.md)) |
| Flows | Several agents, one after another, from a file ([flows.md](flows.md)) |
| Skills and commands | Know-how for certain tasks, and your `/commands` ([skills.md](skills.md)) |
| Hooks | Your commands, run before and after the agent acts ([hooks.md](hooks.md)) |
| MCP servers | Tools from other programs and services ([mcp.md](mcp.md)) |
| Plugins | Skills, agents, hooks, servers and settings in one package ([plugins.md](plugins.md)) |
| Mods | Panels, looks and tools for the app ([mods.md](mods.md)) |
| Window | Theme, wallpaper, chat bar and conversation |

Under each value stands whose it is: **Built in**, **You**, **This project**, **Plugin** or **Organisation**. A part that
your [organisation](enterprise.md) turned off says "Off", and one it narrows has a line with a lock that says how.

## This project

Switch to **This project** to see what the files of the project on screen say. They count for everyone who works in it.
Only the parts a project may set are listed: a repository is someone else's text, so it can make your rules stricter and
never looser.

**Model**, **Tools**, **Permissions**, **Limits** and **Window** open a form under the row, with what a project may set and
a word on what is yours alone. Save writes the project's `settings.json` and changes only those lines; an empty field takes
its line out. A file you start here counts at once. One that came with the repository, or that a pull changed, does
nothing before you approve it, and the row and the form say so ([configure.md](configure.md#trusting-a-projects-file)).
Only its rules that ask or refuse hold from the start.

The other rows open their page in Settings, **Flows** the tab beside the chat. Something new you make from here is made in
the project: the form that opens has its name chosen under **For**.

## Instructions

Settings → Instructions lists the files the agent reads at the start of every session, in the order it reads them: those
of your plugins first, then yours in the config folder, then the project's from its top folder down to the session's. The
last has the last word. **Show** goes to the plugin a file is from ([plugins.md](plugins.md#instructionsmd)).
**Edit** opens a file under its row, and **Write** starts one that is not there yet; a save goes to the file, and to
nothing else. When the files together are more than the 32 KB that are sent, those further up are shortened or left out,
and their rows say so. A file that somebody changed while you were writing is not overwritten.
What you typed stays until you save it or say it can go, also over a quit; the forms for an agent and a hook do the same.
A file keeps its encoding, its byte order mark and its line ends. One in UTF-16 is shown as not editable: save it as UTF-8
in your editor first.

The **Extra system prompt** under them is part of your settings (`systemPromptExtra`) and goes with every request.

## Tools

Settings → Tools has every tool of the agent, by kind, and those of your MCP servers and mods: what it does, how a call
to it goes (it runs by itself, the permission mode decides, or a rule does) and a switch, with one switch for each kind.
The switch writes `tools.off` in your own `settings.json`. A tool that is off is not described to the model, so it costs
no tokens; the change counts from your next message. Turning `bash` off takes the terminals along, which run commands as
well. A lock marks a tool that the project's file, a plugin or a rule takes away: a click on it goes there.

## Agents

Settings → Agents lists the workers a session can start, and **New agent** writes one: a name, when to use it, and its
instructions are enough. Three come with the app, to use as they are or to copy ([agents.md](agents.md#settings--agents)).

## A part of your own

A feature of the app registers its part where it is wired up, and the page shows it without any other change:

```ts
import { whose } from '../parts';

app.parts.register({
  id: 'voice',
  name: 'Voice',
  what: 'Speaks and listens.',
  group: 'The app',
  opens: { settings: 'general' },
  now: (cwd) => ({ text: app.configIn(cwd).voice?.provider ?? 'Off', from: whose(app, cwd, 'voice') }),
});
```

`now` is one line for a person and never holds a secret; `from` says whose it is. Add `project(cwd)` when a project's files
may set the part: it returns what they say, '' for nothing, and `opens` when that is another place. Add `held` with the
keys an organisation can hold it by, and the row says when it does. Call `app.parts.changed()` when the part shows
something that is not in the settings. The rest is in
[architecture.md](architecture.md).
