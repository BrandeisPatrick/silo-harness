# Plugins

A plugin is a Git repository (or a folder) that brings skills, commands, custom agents, flows, hooks, MCP servers and mods in one package, and settings and instructions with them: [a whole setup](#a-whole-setup-in-one-plugin) for a team or a customer. Plugins made for Claude Code work here, and so do those of the open format at [agent-plugins.org](https://agent-plugins.org).

## Installing one

1. Settings → Plugins (or `/plugins`) → **New** → **Import…**. Paste its Git link and press **Look inside**.
2. Read what it holds, and whose [signature](#signing-one) it has. Every hook and MCP server is shown with the exact command or address, what goes along with it (its `env`, its headers, the folder it starts in), and the variables of your environment it reads or sends. So is each setting it brings, with what holds now and what it would be. Tick those you want of the ones that ask ([which](#what-needs-your-yes)); the foot of the card counts those still open, and a click on it goes to the next.
3. **Install**. What goes in is the copy you were shown, even if the repository changes meanwhile.

Nothing of a plugin runs before you press Install. From then on its hooks and servers run as you, outside the shell sandbox and with no second question, so install only from people you trust. Its mods stay off until you turn each one on ([mods.md](mods.md#permissions)).

A plugin that is not set up yet says so on its row, with a dot: "2 settings wait for your yes · Your token is empty". A click on its name opens it, with those settings in it.

| Link | |
| --- | --- |
| `https://github.com/owner/repo`, `owner/repo` | The repository, on its default branch |
| `owner/repo#v1.2` | At a branch, a tag or a whole commit |
| `https://github.com/owner/repo/tree/main/plugins/fmt` | One folder of it (GitLab's links too) |
| `git@github.com:owner/repo.git` | Over SSH |
| `/Users/you/work/my-plugin`, `~/my-plugin` | A folder on this Mac. It is copied: press **Look for a newer one** after an edit. |

Only `https` and SSH links are fetched, with your own `git`. A private repository needs an SSH key without a prompt, or a sign-in helper in your `~/.gitconfig` (`gh auth setup-git` adds one for GitHub). A link with a password in it is refused.

**A marketplace**, a repository that lists several plugins (`.claude-plugin/marketplace.json`), opens as a list to pick from. Plugins it offers from npm or as an archive are listed, but cannot be installed.

### Settings a plugin asks for

A plugin can ask for an address, a token, a folder or a choice. The fields are on the card before you install it; those marked Required must be filled in. Change them later on its row in Settings → Plugins.

- They go where the plugin's own files name them: its servers, its hooks, the text of its skills and agents. The card says which address each one is sent to. A hook's program has them all, whether or not its line names one, so its row lists every secret of the plugin.
- **Secrets** are never shown again, and a model is never given one: a skill that names it reads `[the plugin's secret "API token"]`. They are kept [in your Keychain](configure.md#keys-in-the-keychain), as your providers' keys are; without one, in `.installed.json`, which only your account can read.
- An update keeps what still fits. A version that no longer calls something a secret does not get the one you typed: it asks for it again. One that would hand a saved secret to another address, to another package or image that a server is started from, or to a hook that is new or starts something else, asks for a yes to that; without it the new version does not get the secret until you type it again. What a script of the plugin does with a secret is not told from outside: the review shows how its text changed. Another plugin of the same name gets none of your values.

### Plugins that need others

What a plugin needs from its own marketplace is installed with it, and the card lays out each one in full, with every yes: what the plugin loosens of one that comes with it is asked as if that one were there. What it needs from elsewhere is named, with its link when the plugin gives one, for you to install. When one is missing, off, or another version than asked for, the row says so.

## From the terminal

```bash
silo plugin install owner/repo
```

It shows the same review and asks the same things, one by one. An open app picks a change up within a few seconds.

| | |
| --- | --- |
| `silo plugin list` | what is installed: version, commit, what of yours stands above it, what waits for your yes (`--json` for [a table of many machines](#a-table-of-many-machines)) |
| `silo plugin update [<name>]` | a newer version, with the text of what changed |
| `silo plugin diff <name>` | the files of yours whose own one an update changed too, with both changes; `--take <file>` puts the plugin's in the place of yours |
| `silo plugin rollback <name>` | the version before the last update again |
| `silo plugin agree <name> [<key>]` | what it would change of your settings, and your yes to one (`--undo` takes it back) |
| `silo plugin set <name> key=value` | a setting it asks for; a secret only from an environment variable, `--set-env token=MY_TOKEN` |
| `silo plugin enable`, `disable`, `remove <name>` | as in Settings |
| `silo plugin new <folder> [--from <project>]`, `check <folder>`, `sign <folder>` | for [making one](#making-one) |

### A table of many machines

`silo plugin list --json` prints `{"plugins": […]}`, one entry for each, by name. The fields a table is made of:

| Field | |
| --- | --- |
| `name`, `title`, `version` | |
| `source`, `commit` | the repository or folder it was installed from, and the commit (its first seven characters) |
| `hash` | of all its files as they were installed: the same on two machines when they have the same copy |
| `signed` | the public `key` its files are [signed](#signing-one) with, and `by`, what its marketplace calls that key; absent when nobody signed them |
| `changed` | files in its own folder that are not as installed; `null` when that cannot be told |
| `local` | your own files that are used in place of the plugin's; `moved` in it has those whose own one an update changed too: `file`, `version`, `theirs` (`changed` or `gone`), and `seen` once somebody looked |
| `unused` | your own files, over it or in its folder, that are not used, as your organisation allows it only [as it was signed](enterprise.md#plugins-we-signed) |
| `state` | `on`, `off`, or `refused` by your organisation (`refused` says why) |
| `yes` | what needed a yes and has it: `key`, `value`, and `by`, whose it is (`you`: the user of that machine; `organisation`: [who requires the plugin](enterprise.md#plugins-everybody-has)) |
| `waits` | what has none yet, so it is not used: `key`, `value`, and `asks`, why it needs one |
| `before` | the older version kept beside it: `version`, `commit`, `hash`, `updatedAt`; absent when there is none |
| `installedAt`, `updatedAt` | in milliseconds since 1970 |
| `problems` | what is missing or could not be read, a sentence each |

The rest is what its row in Settings shows: `parts`, `sets`, `settings`, `instructions`. A secret has no value there, only `"set": true`.

### In a script

Nobody can answer there, so nothing is installed without `--yes`. That says yes to the plugin, not to a setting that needs one of its own: name each of those with `--agree <key>`. In an update your own files stay, unless you give one up with `--take <file>`.

## Its parts, once installed

| Part | Named | Where |
| --- | --- | --- |
| Skill, command | `/fmt:tidy`, or `/tidy` when nothing else has that name | [Skills](skills.md) |
| Agent | `fmt:checker`, or `checker` | [Agents](agents.md) |
| Flow | by its name; one of the project or of yours with that name goes first, unless your organisation allows the plugin [only as it was signed](enterprise.md#plugins-we-signed) | [Flows](flows.md) |
| Hook | by its command | [Hooks](hooks.md), with a switch of its own |
| MCP server | `fmt: files`; its tools are `mcp__plugin_fmt_files__…`, for permission rules | [MCP servers](mcp.md), with a switch of its own |
| Mod | by its name | [Mods](mods.md) |

A skill or an agent of your own, or of the project, always keeps its name. An agent of a plugin that names a skill (`skills: tidy`) gets yours when you have one of that name, else its plugin's. What a plugin's tools do asks for approval like everything else; a skill's `allowed-tools` still wait for you to agree to them.

## Updating, turning off, removing

- **Newer version:** open its row and press **Look for a newer one**. The review opens again with every part marked that is New, or Changed (a setting whose default is another now, and the hooks and servers it goes into, too), what is gone, and the text of each file that is not the same, line by line. A flow that decides otherwise now comes first, with what: a signature taken out, another limit, a command ([more](flows.md#flows-that-came-with-a-project)). What you changed yourself is not marked: it stands in a list of its own. A setting that needs your yes and says something else than before asks again. Plugins never update by themselves.
- **A file of yours with the name of a part of it,** such as a copy of its flow you made to change it, is used instead, and stays as it is when the plugin moves on. Its row names each one, `silo plugin list` too, and a run says it first. The plugin's own is there as `plugin:name`: `/flow claims-kit:claim`, `silo run --flow claims-kit:claim`, `agent: claims-kit:reader`.
- **Files you changed** are yours to keep. The review names each, with your change and theirs:
  - **Keep mine** (the default): your file moves to `~/.silo-harness/plugins/local/<plugin>/`, and is used in place of the plugin's file of that name. No update writes there. One that changes the same file says so, and shows the difference; after it the plugin's row and `silo plugin list` say which files an update changed too, until you look at both changes (**Both changes** on its page, `silo plugin diff <name>`) or take the plugin's (**Use the plugin's**, `--take <file>`).
  - **Take theirs:** the new version's is used. Yours is kept in `~/.silo-harness/plugins/<plugin>.edits-<date>`; the plugin's row says where.
- **Back to the version before:** the button on its row right after an update, and later in its details, or `silo plugin rollback <name>`. The settings you had agreed to then hold again, but for a yes you took back since, and your own files stay. It has the values and secrets it had, with what you typed or cleared since; a secret typed for a new address does not go to the old one. One version is kept, so a second click goes forward again.
- **Another address:** install the plugin from there. When what is there is the version you have, only the address changes, and with it where updates come from: what you filled in, agreed to and changed stays (a kit that has moved from your folder to its repository). Another version from another address is another plugin to Silo, since anybody can take a name: it gets nothing of the old one's, and the review says so.
- **Off:** its switch. Nothing of it is used, and nothing is lost: your settings are as they were without it.
- **Remove:** its folder, and what it kept, move to the Trash, your files in `local/<plugin>` too. Permissions given to its mods are forgotten.
- **Two at once:** the app and any number of `silo` commands change the plugins one after another; each waits for the one before.
- **A folder nobody knows:** when a folder of the plugin's name is there without a record of where it is from, the review says what is in it. Install puts the plugin in its place and the folder in the Trash; the command does so with `--force`. `silo plugin remove <name>` clears it too.

One that [your organisation requires](enterprise.md#plugins-everybody-has) has a lock at its switch: it stays, and stays on.

## Where it is kept

`~/.silo-harness/plugins/`: a folder for each plugin, `local/<plugin>` (your files over its own), `.installed.json` (where each came from, at which commit, on or off, what you agreed to), `.files/` (what each file was as installed), `.moved/` (which of your files an update changed too), `.versions/` (each plugin as it came, and the version before) and `.data/<plugin>` (what a plugin keeps for itself; an update leaves it). It is a [protected path](reference.md#protected-paths): the agent asks before it writes there.

When `.installed.json` cannot be read, after an edit by hand for example, no plugin in it is used, and the page, `silo plugin list` and `silo run` say why. Put it right, and all is as it was. The next plugin you install or change begins a new one, and the old one is kept beside it as `.installed.json.broken-<date>`.

## Making one

```bash
silo plugin new my-setup      # a folder that installs, with a sentence in each file on what goes there
silo plugin new my-setup --from ~/work/purchasing    # … made of what a project already has
silo plugin check my-setup    # what is wrong with it, with file and line
```

`new --needs owner/repo` starts on top of another plugin.

`new --from <project>` is for a setup that grew in a project. It takes the project's flows, agents, skills and commands; its cases with their files, and the file or folder a case gives a flow as an answer; the scripts that these run, with the files beside a script that it uses; and of the project's settings.json what a plugin may set, hooks included. In all of them a path to such a script is written with `${CLAUDE_PLUGIN_ROOT}`. The project stays as it is.

It ends with a list of what it took, what it left behind and why, and what `check` says. A file does not go along when its name or a line of it looks like a key, or when it names somebody's folder (`/Users/anna/…`); the project's own place is taken out of the paths. Instructions and servers stay behind too, and so does a file that is only named, such as a rule book: put it into the plugin when it is the same for everybody. It cannot look into a Word file or a picture, and it does not know a customer's name when it sees one, so read the list, and the cases, before you give the plugin away.

`check` finds files and fields nobody reads, mistakes in flows, cases, hooks, rules and settings, instructions that are too long, and what would loosen a plugin it builds on. It also finds what is named and not there: a script of a hook or a file of a server (or one that may not be run), a file of its own by a path that leads there only in the project it was made in, the folder of a case that does not come with it, a `${user_config.…}` the plugin does not ask for, a tool nobody knows, the agent of a flow, the provider of a model, a model its provider does not list. A limit in dollars counts only models with a [price](configure.md#prices), and a plugin cannot set one: for its own models `check` asks for a limit in tokens beside it. It exits with 1 when the plugin would not install or something in it would not work as written, so it fits a CI job.

Put any of these in a repository. No manifest is needed; without one the plugin goes by the repository's name.

```
.claude-plugin/plugin.json     name, version, description, author
skills/tidy/SKILL.md           skills
commands/explain.md            commands
agents/checker.md              custom agents
flows/weekly.md                flows (this app only; each shows what it runs before its first start)
cases/claim-1042.md            cases (this app only): examples that show it works, for silo cases (cases.md)
hooks/hooks.json               hooks: { "hooks": { "PostToolUse": [ … ] } }
.mcp.json                      MCP servers: { "mcpServers": { … } }
mods/count/mod.json            mods (this app only)
settings.json                  settings, under those of whoever installs it (this app only)
INSTRUCTIONS.md                what every session is told (this app only)
prompts/finish.md              a part of the system prompt in your words (this app only)
```

`${CLAUDE_PLUGIN_ROOT}` is the plugin's folder and `${CLAUDE_PLUGIN_DATA}` one of its own that outlives updates: in hooks, servers, its own settings, the `run:` lines and texts of flows and the text of skills, commands and agents, and as environment variables of its processes. A hook runs in the session's folder; a server and a flow's command in the project, as your own do. So `python3 tools/totals.py`, which worked in the project the plugin was made in, finds nothing where it is installed: write `python3 "${CLAUDE_PLUGIN_ROOT}/tools/totals.py"`, and the rule that allows it as `Bash(python3 ${CLAUDE_PLUGIN_ROOT}/tools/totals.py:*)`. `silo plugin check` finds such paths and gives the line to write.

### Settings and needs, in `plugin.json`

```json
{
  "name": "deploy-kit",
  "dependencies": ["audit-logger", { "name": "vault", "version": "^2.0" }],
  "userConfig": {
    "api_token": { "type": "string", "title": "API token", "description": "From your account page", "sensitive": true, "required": true },
    "tone": { "type": "string", "title": "Tone", "description": "How it writes", "options": ["neutral", "warm"], "default": "neutral" }
  }
}
```

`type` is `string`, `number` (with `min`, `max`), `boolean`, `directory` or `file`; `multiple` makes a string a list. Write `${user_config.api_token}` in a server's entry, in a hook's `args`, in the `url` and `headers` of an `http` hook, or in a skill or an agent. A hook also has every setting in its environment, as `CLAUDE_PLUGIN_OPTION_API_TOKEN`, and must use that in a shell line, where a value filled in would be read as code. When you change a hook's line, those who saved a secret are asked before the new one has it.

Before you publish, run `silo plugin check` and install it from its folder on your Mac.

### Signing one

```bash
silo plugin sign my-setup --key-file ~/keys/my-team.pem --new-key    # --new-key only the first time
```

This writes `.silo-signature.json` into the folder: your public key, and an Ed25519 signature over every other file, its name and whether it is a program. Do it last, in a clean clone, and commit it; a file changed later needs a new one, and `silo plugin check` says so. The key file holds your private key: keep it out of the repository and in a safe place, as nobody can make it again.

- **Whose key it is** says the marketplace that lists the plugin, with the line the command prints: `"keys": { "The tools team": "MCowBQYDK2VwAyEA…" }` beside its `"plugins"`. The review then says "signed by The tools team". Without that it says that a key signed it which nobody here names, and of any other plugin "not signed".
- **An update has to keep the key.** Once a signed version is installed, one without that signature is refused, `--yes` or not: whoever gets into the repository does not have the key. With a new key, remove the plugin and install it again.
- **A key that is lost** is called back by the marketplace, in the same file: `"withdrawn": { "MCowBQYDK2VwAyEA…": "2026-12-01" }`, the key and since when. From that day on nothing signed with it is installed from there, as new or as an update, whatever date the files bear, and one that is installed says so once its marketplace was looked at again. It stays on: look at what it is, remove it, and install the version with your new key. Who installed the plugin straight from its repository hears nothing of this: tell them. An organisation takes the key out of [its own list](enterprise.md#plugins-we-signed).
- **An organisation** can allow only what [its own keys](enterprise.md#plugins-we-signed) signed.
- **What a marketplace adds** to a plugin in its own list is in no signature, so such a plugin counts as not signed.
- **What it does not say:** that the plugin is harmless, or the newest. Your own files over a plugin's are not in the signature: `silo plugin list` names those you changed in its folder, and where [your organisation](enterprise.md#plugins-we-signed) goes by the signature they are not used.

### The open format

A `plugin.json` at the top whose `$schema` is `https://agent-plugins.org/schemas/1.1.0/plugin.schema.json` (or 1.0.0) is read by that format's own rules: `skills/`, `mcp.json` and, from 1.1.0, `hooks.json`, with `${PLUGIN_ROOT}` and `${PLUGIN_DATA}`. Its hooks get that format's input and answer in it; one that fails decides nothing. Commands, agents, flows, settings and instructions are not part of it.

## A whole setup in one plugin

What a team lead sets up for the team, or an engineer for a customer, fits in one folder in Git: which models, which rules, what the agent is told, the agents, skills, flows, hooks and servers, and the [cases](cases.md) that show it works. Everybody installs it with one link, and what each person changes stays theirs. For one customer among several, install it in a [space](spaces.md): `silo --space acme plugin install …`.

[`docs/examples/acme-setup`](examples/acme-setup) is a complete one:

```
.claude-plugin/plugin.json     its name and version, and what it asks each person for: their token
settings.json                  a provider, a spending limit, permission rules
INSTRUCTIONS.md                what every session is told
prompts/finish.md              how an answer closes, in place of Silo's own words
skills/check-invoice/SKILL.md
agents/reviewer.md
flows/release-notes.md         written, checked, signed
hooks/hooks.json               runs hooks/no-live-database.js before each command
.mcp.json                      the ticket system
```

### settings.json

The same fields as [your own settings.json](configure.md#reference), as a layer under it:

```json
{
  "$schema": "https://brandeispatrick.github.io/silo-harness/settings.schema.json",
  "providers": {
    "acme": {
      "type": "openai-compatible",
      "label": "Acme",
      "baseURL": "${user_config.gateway}",
      "apiKey": "${user_config.token}",
      "model": "acme-large"
    }
  },
  "models": { "title": "acme:acme-small" },
  "limits": { "usd": 5, "tokens": 3000000 },
  "permissions": {
    "allow": ["Bash(npm test)", "Bash(npm run lint)"],
    "ask": ["Edit(infra/**)"],
    "deny": ["Read(**/.env)", "Bash(git push --force *)"]
  }
}
```

- **Order:** Silo's defaults, then plugins (one that others need before those), then what you choose in Settings, your settings.json, and the project's, which only tightens. So your own value always wins. The row of a setting says which plugin set it. Change it there and yours is used, with a button that takes the plugin's again.
- **Rules add up:** `ask` and `deny` rules, hooks, `tools.off` and the sites that always ask go with yours, and none of yours is lost.
- **Values each person gives:** `${user_config.token}` stands for a [setting the plugin asks for](#settings-and-needs-in-pluginjson), here and in `INSTRUCTIONS.md`. A secret one may only be the whole of a key's field, and never reaches a model.
- **Files of the plugin:** `${CLAUDE_PLUGIN_ROOT}/ca.pem`. No other variable is read: a plugin asks for what it needs.

### What needs your yes

Looks, limits that are lower than yours, and rules that ask or refuse apply with the plugin. The rest waits until you tick that very value on the card, or later on the plugin's row. Until then the plugin works without it. A yes is to one value: when an update brings another, the card says what holds until you agree to that one, and what you had agreed to: "Until you agree: Ask (you had agreed to Accept edits)".

| Needs a yes of its own | Why |
| --- | --- |
| a provider's or gateway's address, `provider`, a model (`agentModels`, `models`, `ollama.model`, `portkey.model`), `webSearch`, `voice`, `sendScreenshotsToModel` | your work goes there |
| `permissions.allow`, `permissionMode`, `sandbox`, `autoMode` (but `learn: false`), `subagents.mode`, `dreaming.mode`, sites the agent may use freely | the agent acts without asking you |
| `prompt.replace` (or a file `prompts/<part>.md`) and `prompt.off`, part by part | the agent is told something else than [Silo's own words](configure.md#the-system-prompt) |
| `env`, `worktrees.setup` | it decides what runs |
| `network` | everything goes through it |
| `browser.keepCookies` and `downloadsDir`, `historyTrashDays`, `retention`, `checkForUpdates` | it decides what is kept of you, and what you hear of |
| a limit above what holds now: `maxTurns`, `goalMaxChecks`, `limits`, `flows.limits`, `subagents`, `guards`, `compactThreshold`, `portkey.contextWindow`; `dreaming.daily`; `toolSet: "all"`; `autoCompact` and `pruneToolResults` off; `thinking` and `autoTitles` on where a plugin below has them off | you pay for it |

The yes is for the value you saw. An update that changes it asks again, and so does one that changes a file of the plugin it uses: the card shows a mark of that file behind the value, or of all the plugin's files when it does not come down to one (`cd` into the folder, a script that starts others). Each `allow` rule stands for itself. A limit is also held against the one the plugin has set until then: an update that raises it, or sets it no longer, asks, and without your yes the old one stays, unless it is more than you have without the plugin: then yours holds.

**Never from a plugin:** a key in the file, `keychain`, `prices`, `audit`, `workingDirectory`, `disableAllHooks`, `hooksOff`, and variables that hold a key, name a proxy or a certificate, or that Silo itself goes by. For `systemPromptExtra` and `prompt.append` there is `INSTRUCTIONS.md`.

### INSTRUCTIONS.md

Told to every session in every project, under the plugin's name, before your own instructions and the project's. A session is told 32 KB of instructions in all; when that is not enough, the plugins' are cut first, and the card says so. Auto mode's safety check does not take it for something you said.

### On top of another

A setup for one customer can build on the one for all of them: name it in `dependencies`, with its link for whoever does not have it.

```json
{ "name": "acme-setup", "dependencies": [{ "name": "house-setup", "version": "^1.0.0", "source": "your-company/house-setup" }] }
```

What the upper one says goes over the lower one: settings, the words of the prompt, and a flow of the same name. Rules that ask or refuse stay, and raising a limit of the lower one needs a yes.

## Not used here

Language servers, output styles, themes, workflows, monitors, channels, commands in `bin/` and packed servers (`.mcpb`). An older version of a needed plugin is not looked for in its repository's tags. The review names what a plugin has of these. A repository's `extraKnownMarketplaces` and `enabledPlugins` settings are ignored: a project cannot install a plugin.
