# Customize

Everything Silo does can be changed: for you, for one project, or for the people you build it for. **Customize** in the
sidebar shows every part in one list: what it is, what holds now, and where that comes from. A click opens the place
where you change it.

| Part | What you can change |
| --- | --- |
| Model | The model and the service it runs on ([configure.md](configure.md)) |
| Instructions | The files every session is told first, and an extra prompt |
| Tools | Which tools the agent has |
| Permissions | What runs by itself, what asks you first, what is refused ([reference.md](reference.md#permission-rules)) |
| Limits | When a request stops and asks you to go on ([reference.md](reference.md#a-spending-limit)) |
| Agents | Workers with instructions and tools of their own ([agents.md](agents.md)) |
| Flows | Several agents, one after another, from a file ([flows.md](flows.md)) |
| Skills and commands | Know-how for certain tasks, and your `/commands` ([skills.md](skills.md)) |
| Hooks | Your commands, run before and after the agent acts ([hooks.md](hooks.md)) |
| MCP servers | Tools from other programs and services ([mcp.md](mcp.md)) |
| Plugins | Skills, agents, hooks and servers in one package ([plugins.md](plugins.md)) |
| Mods | Panels, looks and tools for the app ([mods.md](mods.md)) |
| Window | Theme, wallpaper, chat bar and conversation |

Under each value stands whose it is: **Built in**, **You**, **This project**, **Plugin** or **Organisation**.

## This project

Switch to **This project** to see what the files of the project on screen say. They count for everyone who works in it.
Only the parts a project may set are listed: a repository is someone else's text, so it can make your rules stricter and
never looser. A setting opens at the project's `settings.json`, which does nothing before you approve it
([reference.md](reference.md#settingsjson)); something new you make from here is made in the project.

## A part of your own

A feature of the app registers its part where it is wired up, and the page shows it without any other change:

```ts
app.parts.register({
  id: 'voice',
  name: 'Voice',
  what: 'Speaks and listens.',
  group: 'The app',
  opens: { settings: 'general' },
  now: (cwd) => ({ text: app.configIn(cwd).voice?.provider ?? 'Off', from: whose(app, cwd, 'voice') }),
});
```

`now` is one line for a person and never holds a secret. Add `project(cwd)` when a project's files may set the part, and
call `app.parts.changed()` when it shows something that is not in the settings. The rest is in
[architecture.md](architecture.md).
