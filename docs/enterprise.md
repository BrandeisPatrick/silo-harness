# For an organisation

For the person who must say yes, and the one who sets it up: what leaves the Mac, what you can fix for everyone, how to check that it holds, and what it does not stop.

An administrator puts one file on the Mac. What it sets is over every other setting, in the window, `silo run`, [your editor's panel](editors.md), scheduled tasks and sub-sessions, and nobody at the keyboard can change it. Without the file nothing here applies.

## What leaves the Mac, and when

| To | When | What |
| --- | --- | --- |
| The model service you chose | Every request of a session, its title, its summary, a goal's check and Auto mode's; some of these on [another model](configure.md#the-other-settings) if someone sets one | The conversation: your messages, the files and command output the agent read, screenshots when that is on |
| A speech service | [Voice input](reference.md#voice-input), off until someone chooses one | The recording |
| A search service | The agent searches the web, behind a card | The search words |
| Websites | The agent reads a page, or someone browses in the Browser pane | An ordinary web request. A page the agent wrote may load scripts and fonts from five public hosts, and nothing else |
| MCP servers | The ones that are added | What the agent passes to a tool |
| A plugin's repository | Someone looks inside a link, installs or updates | A Git request |
| The address of a [hook](hooks.md) | The ones with `http`, at the events they name | What happened: a tool call and its result, a message |
| Hosts a mod names | A mod that asked for the network and got it | What the mod sends |
| GitHub | Pull requests, through the person's own `git` and `gh` | What a pull request holds |
| `api.github.com` | Once a day in the packaged app | A question for the newest version |
| Other machines | Over the person's own `ssh`, when a session works on one | Commands and files of that session |
| A phone | [Remote control](reference.md#remote-control), off until turned on | The session, on the local network |

There is no account and no server of ours, and no [telemetry](telemetry.md) but the one you set up for yourselves. Sessions, logs and settings stay in the person's home folder ([what is where](access.md#files)). A command the agent runs can reach whatever the person's own shell can, unless it runs in the [sandbox](reference.md#the-shell-sandbox).

## Hosts to allow

Only the ones you use. `silo doctor --reach` [calls each](configure.md#check-the-connections) and says which answer:

| For | Hosts |
| --- | --- |
| Your own gateway | its host, and nothing else for the model |
| Anthropic, OpenAI, OpenRouter | `api.anthropic.com`, `api.openai.com`, `openrouter.ai` |
| Groq, DeepSeek, Together, Portkey | `api.groq.com`, `api.deepseek.com`, `api.together.ai`, `api.portkey.ai` |
| A ChatGPT plan | `auth.openai.com`, `chatgpt.com` |
| Web search | `html.duckduckgo.com`, or `api.search.brave.com`, `api.tavily.com`, `api.exa.ai`, or your SearXNG |
| Plugins, pull requests | the repository's host, `api.github.com` for GitHub |
| New versions | `api.github.com`, `github.com` |
| Pages the agent writes | `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`, `unpkg.com`, `fonts.googleapis.com`, `fonts.gstatic.com`; without them such a page shows without its library or font |

## The file

| System | Place |
| --- | --- |
| macOS | `/Library/Application Support/Silo Harness/managed-settings.json` |
| Linux | `/etc/silo-harness/managed-settings.json` |

Files in a `managed-settings.d` folder beside it count too (`managed-settings.d/20-hosts.json`), in the order of their names, a later one over an earlier one. So one team can keep the base and another add to it.

- **It has the keys of [settings.json](configure.md#reference)**, and a `policy` block that only this file may have. For an editor: [managed-settings.schema.json](https://brandeispatrick.github.io/silo-harness/managed-settings.schema.json).
- **One value wins** over the person's and the project's. **What restricts is added** to theirs: `permissions` (`deny`, `ask`), `tools.off`, `skillsOff`, `agentsOff`, `flowsOff`, `hooksOff`, `browser.sensitive`, and `hooks`. Its rules and hooks hold under `disableAllHooks` too, and nobody switches one of its hooks off by name.
- **`prompt` goes over everybody's**, part by part: your words in place of [a part of the system prompt](configure.md#the-system-prompt), the fixed ones too, or a text at the end. A text in a file of its own stands beside this one (`"./permissions.md"`) and is read with the same care; anywhere else it is not used.
- **`permissionMode` is where a session starts.** Which modes there are at all is `policy.allowedModes`.
- **Root must own it, and root alone may write it**: the file, its folder and `managed-settings.d`. A link does not count.
- **A file that is there and cannot be trusted stops everything.** If it fails that check, cannot be read or is not JSON, no run starts anywhere, and the reason is shown.
- **One wrong entry** is skipped and reported, and the rest holds. In `policy` it is the other way round: a wrong entry closes. The lock counts as on, and a lock this version does not know lets no run start.
- **A change counts within seconds**, without a restart, in the app, in `silo run` and in an editor's panel. A run that is under way goes on under it from its next step: rules, tools that are off, limits, modes, and which services and models may be asked. Another model you set is for the next message.
- **No variable and no setting moves the file.**
- `${VAR}` is filled in from the person's environment. Write a value that must hold in full.

## What to set

Lists are `{ "allow": [...], "deny": [...] }`. No list: everything is allowed. An `allow` list closes the rest, an empty one closes all, and `deny` wins. Entries say what a thing is, never what someone called it.

| Goal | Key | How to check |
| --- | --- | --- |
| Code goes to our gateway only | `policy.use.provider`: hosts, `localhost` for models on the Mac | Settings → Models: another service is grey, with the reason |
| Only models we approved | `policy.use.model`: ids, `*` for any part | The model menu greys the others. Also counts for agents, voice input, Auto mode's check and the [small jobs](configure.md#the-other-settings) (`models`): one that is not allowed is done by the session's model |
| Everything goes through our proxy | `network.proxy`, with `network.noProxy` for the hosts that need none and `network.caFile` for our certificate authority ([the network](configure.md#the-network)) | Settings → Developer → Network |
| Nothing from the public internet | `"network": { "offline": true }` ([what that is](configure.md#offline)) | Settings → Developer → Network |
| Keys are typed in, never fetched by a command | `policy.features`: `keyCommand` `false`. The [command](configure.md#a-key-from-a-command) of a service in this file still runs, for that service's address alone | Settings → Models: a service with one is grey |
| Nobody runs without questions | `policy.allowedModes`: `plan`, `ask`, `acceptEdits`, `auto`, `bypass` | `silo run --mode bypass "hi"` ends with exit code 5 |
| Auto mode's commands stay in a sandbox | `policy.sandboxRequired`. What opens it further ([`sandbox`](configure.md#shell-sandbox): `allowWrite`, `allowSites`, `loopback`) is only what this file says | `silo doctor --policy`, which names what is open |
| Nobody loosens the rules | `policy.managedRulesOnly`: only this file's `allow` rules count, no card offers a lasting yes, and no hook but yours says yes for anyone (to a call, in Auto mode's check, to a goal). What that check runs on and is told (`autoMode`: `model`, `environment`, `allow`) is only what this file says | Settings → Permissions |
| Some files and commands are never touched | `permissions.deny`, [the format](reference.md#permission-rules) | Ask the agent to read one |
| What the agent did can be looked up | `"audit": { "off": false }`: the [audit log](records.md#the-audit-log) stays on, and all of it is kept, or `retention.auditDays` days. A call this file refused is in it with the key and the entry behind it | `silo audit`: "refused by your organisation (permissions.deny: Bash(curl:*))" |
| We see runs, tokens and cost of everybody | `telemetry`: `endpoint`, `headers`, to an OpenTelemetry server of yours; numbers and names, never a text ([what is sent](telemetry.md)) | `silo doctor --reach` |
| Old sessions and runs go | `retention`: `sessionsDays`, `trashDays`, `runsDays` ([what goes](records.md#how-long-things-are-kept)) | `silo doctor --policy` |
| Every action is logged centrally | `hooks` with an `http` or `command` handler on `PostToolUse` and `PostToolUseFailure` ([hooks](hooks.md)) | Your log |
| Only our hooks run | `policy.managedHooksOnly` | Settings → Developer → Hooks |
| Other hooks run only what we know, and post only to our hosts | `policy.use.hook`: an address (`https://hooks.acme.example/*`) or a command (`/opt/acme/bin/* *`; without the `*` at the end only the command with no arguments). A command that uses the shell (`;`, `\|`, `$`) is allowed by its whole text only. This file's own hooks need no entry | Settings → Developer → Hooks |
| The agent is told our rules | `prompt`: `replace`, `off`, `append` | `/prompt` in a session |
| Only MCP servers we know | `policy.use.mcp`: an address (`https://mcp.acme.example/*`) or a command (`npx -y @acme/server *`; a `*` at the end takes any more arguments) | Settings → MCP servers |
| Only plugins from our repositories | `policy.use.plugin`: `github.com/acme/*`, or a folder | Settings → Plugins → a link from elsewhere |
| Only plugins we signed | `policy.use.plugin`: `{ "signedBy": "Acme" }`, with the key under `plugins.keys` ([below](#plugins-we-signed)) | `silo doctor --policy` |
| Everybody has our plugins | `plugins.required` ([below](#plugins-everybody-has)) | Settings → Plugins: a lock at its switch |
| Only some websites, or all but some | `policy.use.web`: hosts, for the Browser pane, pages the agent reads, the search service, mods and commands in the sandbox | Open one that is not allowed |
| No remote control, voice, mods, browser, plugins, schedules, flows or other machines | `policy.features`: `remoteControl`, `voice`, `mods`, `browser`, `plugins`, `schedules`, `flows`, `machines`, each `false` | Customize says "Off" for each; so do its page in Settings, the Scheduled page and the Flow tab |
| No old versions | `policy.minimumVersion`: an older one starts no run and asks no model for anything. Raise it when everyone has the new one | `silo doctor --policy` |
| What one request may cost | `limits`: `usd`, `tokens` ([what counts](reference.md#a-spending-limit)). With `usd`, say in [`prices`](configure.md#prices) what your gateway's models cost: one without a known price is not asked, unless `limits.tokens` is there too. `flows.limits` is only for a flow whose own file names none | It stops there and asks |
| Only some people sign | `flows.signers`: the word a flow has after `person:`, and the accounts, `{ "finance director": ["mriedel"], "*": [] }` ([what it holds, and what not](flows.md#who-may-sign)). It holds for every flow, and a list that cannot be read lets nobody sign | Open a run that waits as somebody else: there is no Approve |
| We hand out new versions ourselves | `"checkForUpdates": false` | Settings → General |

**The lists of hooks and MCP servers are asked about what starts**: the command with its settings filled in, and the file its name leads to. One on the list is refused all the same when somebody gives it a variable that can make it run something else, such as `PATH`, `NODE_OPTIONS`, `npm_config_registry`, `PYTHONPATH` or `GIT_SSH_COMMAND`, in its own `env`, a plugin's or a settings file's; the reason names the variable. To allow one, write it before the command, with what it may be: `NODE_OPTIONS=--max-old-space-size=* /opt/acme/bin/server *`. What the `env` of this file sets is allowed.

**Closed modes, models and parts hold wherever work starts**: in a session, a sub-session, a scheduled task, a [flow](flows.md), a [case](cases.md), `silo run` and an editor's panel. An agent's file, a flow or a session of before that asks for a mode that is closed works in the nearest stricter one and says so. An agent whose model is not allowed runs on the session's model; a flow with a step on such a model does not start, and names the step. A scheduled task waits until it may run.

With `flows` off, none starts from anywhere. One that is at work stands still before its next step, and nobody signs what waits, on the Mac or a phone, until they are on again.

**The audit log is yours to decide, all of it.** Where this file keeps it on, nobody turns it off or shortens it: not in their settings, a space's or a project's, not with `silo config set`, and a full reset leaves it. The log of a [space that is removed](spaces.md#removing-one) stays too, beside the person's own. How long it is kept is what this file says, or for ever. **For sessions, the trash and runs your number is the most**: who writes a shorter one in their own `settings.json` has it, a longer one does not count.

**A limit in dollars is counted with prices nobody lowers.** With `prices` in this file, only those count. Without, a person's own price counts for a Claude model whose list price the app knows, and where it is no lower than that; for any other model it is none. Models on Ollama cost nothing, and a ChatGPT plan is paid for already: both are used as before, and only `limits.tokens` ends those.

With `sandboxRequired`, a command that cannot run in the sandbox does not run in Auto mode. It writes in the folder the person opened, those they added to the session, and the temp folders. The sandbox is macOS's own, so on Linux Auto mode then runs no command.

A proxy set here is for every host: only the exceptions in this file count, not those of the person or their shell. Write it under `network`, not in `env`, where it would be skipped and reported. The Browser pane believes the certificates macOS believes, so hand your authority to macOS too.

An `allow` list for websites also closes `localhost`, the search service and the hosts a page loads its parts from. Name the ones people need.

### Plugins everybody has

```json
"plugins": {
  "required": [
    { "source": "acme/silo-setup", "ref": "v3", "agreed": ["permissions.allow"] },
    { "source": "https://git.acme.example/tools/market", "name": "review" }
  ],
  "failClosed": false
}
```

`source` is a repository, a link to a folder in one, or a folder of the Mac; `ref` its branch, tag or commit; `name` which plugin, where it holds [several](plugins.md); `signedBy` who must have [signed it](#plugins-we-signed). Each is fetched when the app, `silo run` or an editor's panel starts, and by `silo plugin update`, as the person: a private repository needs their access. It is there and on, and nobody here switches it off, removes it, or puts another of its name in its place.

It needs no entry in `policy.use.plugin`: it is let in by its place and its `name`, also where its marketplace points to a repository of somebody else's, and nothing else from there is. An entry in `deny` still keeps it out. With such a list, what it needs has to be required or allowed as well.

- **Your yes in place of theirs.** What a plugin changes of the person's settings and [needs a yes](plugins.md#what-needs-your-yes) waits for theirs, except what you name under `agreed` (`permissions.allow`, `providers.acme`, as `silo plugin agree` names it). That holds for what later versions say under the same name too.
- **What it needs.** The other plugins it [needs](plugins.md#plugins-that-need-others) come with it from the same marketplace, and stay, and stay on, as it does. What they ask a yes for is asked: to answer that too, name such a plugin here yourself, as you do one of another marketplace.
- **One of the person's own of that name** gives way, also where only capitals differ. That is said once: in the conversation, or on the error output of `silo run` and `silo plugin update`, with the folder where their changes to it are kept. If yours cannot be put in, theirs stays as it was.
- **New versions** come with `silo plugin update` or **Look for a newer one** on its row, or at the next start when you change `ref`. A tag or a commit keeps everybody on the version you looked at.
- **One that cannot be had** is said once, and work goes on with what is there; the app tries again every five minutes. With `"failClosed": true` no run starts until all of them are in use.
- **With `network.offline`** nothing is fetched by itself: name a folder your management tool fills.
- **One that asks for a setting** it cannot do without is not installed by itself. The person adds it in Settings → Plugins, where they fill it in.
- **It is no lock.** Its files are in the person's folder, so its hooks and allow rules do not count where `managedHooksOnly` and `managedRulesOnly` hold. What must hold is in this file.

### Plugins we signed

```json
"plugins": {
  "keys": { "Acme": "MCowBQYDK2VwAyEA…" },
  "required": [{ "source": "acme/silo-setup", "signedBy": "Acme" }]
},
"policy": { "use": { "plugin": { "allow": [{ "signedBy": "Acme" }] } } }
```

`keys` says whose key is whose: under a name of yours, the line that [`silo plugin sign`](plugins.md#signing-one) prints. `signedBy` takes these names alone; what a marketplace calls its keys counts for nothing here. It stands in `policy.use.plugin` beside repositories and folders, in `allow` and in `deny`, and either kind of entry in `allow` is enough.

- **Who signed a plugin is known once it is fetched.** With such an entry a link from anywhere is fetched and looked at, and refused then: "Your organisation does not allow plugins from github.com/some/tools that are not signed by Acme." A marketplace's list says so above it.
- **One that is there and not allowed any more** is off, and says why. Nothing of it is deleted: once it is allowed again, it is as it was.
- **What a person changed in it does not count.** Where a plugin is allowed for who signed it, and would not be without that, it runs as it was signed: [their own files over it](plugins.md#updating-turning-off-removing), and what they changed in its folder, stay where they are, and are not used. Its row says so and names them. One that is allowed for its place keeps them.
- **Its flows go before the person's own.** That holds for every plugin allowed for who signed it alone, required or not: `silo run --flow claim`, `/flow claim` and a schedule take the flow of the plugin, whatever flow of that name lies in the project or in the person's folder. The agents it names are the plugin's, and the skills those agents name or ask for are too. Theirs is still there as `yours:claim` or `project:claim`, or by its file, and the first line of a run and its record say which one it was. Turned off with `flowsOff`, neither starts.
- **Agents and skills by themselves keep the person's own first.** `--agent reader` and `/letter` are theirs where they have one of that name, and the plugin's is `claims-kit:reader`. Such a file takes no signature out of anything: it does what the person could as well have typed.
- **Another key.** Name both for a while, `"Acme": ["<new>", "<old>"]`, sign the plugins with the new one, then take the old one out: what only that one signed is off from then on. A version with a key you name takes the place of one with another key, which otherwise needs the plugin removed first. For a plugin you require nobody can do that: when its makers change their key, a new `ref` is not enough, and the new key has to stand under `keys`.
- **A required plugin with `signedBy`** is not installed without that signature, and one a person installed from there without it is off.
- **A name without a key**, or with one that cannot be read, is reported. In `allow` the entry counts for nothing; in `deny` it shuts the list.

## Three files to start from

| | [open.json](enterprise/open.json) | [standard.json](enterprise/standard.json) | [strict.json](enterprise/strict.json) |
| --- | --- | --- | --- |
| Models | any | your gateway, and models on the Mac | your gateway, approved ids |
| Modes | all but Bypass | all but Bypass, Auto in the sandbox | Plan and Ask |
| Rules and hooks | yours added | yours added | only yours, and each action logged |
| Records | as each person has it | the audit log stays on | the same, kept two years; sessions go after 90 days |
| MCP servers, plugins | any | yours | your servers, no plugins |
| Off | nothing | remote control, other machines | every extra part, keys from a command |
| Websites | all but a few | all but a few | only the ones listed |

`standard.json`:

```json
{
  "$schema": "https://brandeispatrick.github.io/silo-harness/managed-settings.schema.json",
  "provider": "acme",
  "providers": {
    "acme": {
      "type": "openai-compatible",
      "label": "Acme gateway",
      "baseURL": "https://models.acme.example/v1",
      "apiKeyEnv": "ACME_MODEL_KEY",
      "model": "acme/large",
      "models": ["acme/large", "acme/small"]
    }
  },
  "audit": { "off": false },
  "permissions": {
    "ask": ["Bash(git push:*)"],
    "deny": ["Read(~/.ssh/**)", "Read(~/.aws/**)", "Bash(sudo:*)"]
  },
  "policy": {
    "allowedModes": ["plan", "ask", "acceptEdits", "auto"],
    "sandboxRequired": true,
    "minimumVersion": "0.23.0",
    "features": { "remoteControl": false, "machines": false },
    "use": {
      "provider": { "allow": ["models.acme.example", "localhost"] },
      "mcp": { "allow": ["https://mcp.acme.example/*", "npx -y @acme/tools-server *"] },
      "plugin": { "allow": ["github.com/acme/*"] },
      "web": { "deny": ["pastebin.com", "*.pastebin.com"] }
    }
  }
}
```

**Keys do not belong in the file**: everyone on the Mac can read it. `apiKeyEnv` names a variable, and each person fills it in once, which puts it in their Keychain:

```bash
silo config set env.ACME_MODEL_KEY --stdin
```

## Rolling it out

1. Take one of the three and put in your hosts. An editor that knows the schema marks what is misspelt.
2. Put it on one Mac:

   ```bash
   sudo install -d -o root -g wheel -m 755 "/Library/Application Support/Silo Harness"
   sudo install -o root -g wheel -m 644 managed-settings.json "/Library/Application Support/Silo Harness/"
   ```

   On Linux the folder is `/etc/silo-harness` and the group `root`. In a device management tool, send a package or a script that does the same.
3. As the person who uses the Mac, not with `sudo`:

   ```bash
   silo doctor --policy
   ```

   It prints the files, their SHA-256, every setting and every lock, and tries each lock with one thing that is allowed and one that is not, without a model or a connection. Exit code 0: every lock holds. `--json` gives the same to a script, so a management tool can compare `sha256` with your own copy. (`silo` is `/Applications/Silo Harness.app/Contents/Resources/bin/silo` where nobody put it on the PATH.)
4. Try one allowed and one refused thing in the window. A locked setting shows a lock and "Set by your organisation"; a choice that is not allowed is grey and says why. Settings → Developer names the file, and **Customize** in the sidebar shows every part with what this file turned off or limits, for a check on one page.
5. Send it to a few people, then to everyone. Name who looks after the file: the app tells people to ask them.

To take it back, remove the file. What people had set themselves is still there.

## What it does not stop

- **Someone with admin rights** can change or remove the file. A management tool that puts it back is the answer to that.
- **A changed copy of the app**, or another program: these are settings of this app, not of the Mac. The command on Linux is plain files that whoever installed it can edit, so install it as root. Give people the app from one place, and keep network rules in the network.
- **What Node.js is told before `silo` starts.** `NODE_OPTIONS`, `NODE_PATH` and the like can load a script of the person's first. The `silo` inside the Mac app drops them where a managed file is; the Linux package has no step before Node. Close it there with a command of root's own in front, and hand out that one (`/usr/local/bin/silo`):

  ```sh
  #!/bin/sh
  exec env -u NODE_OPTIONS -u NODE_PATH -u NODE_REPL_EXTERNAL_MODULE /usr/bin/node /opt/silo/bin/silo.js "$@"
  ```

  Whoever starts Node, or the Mac app's own program, by hand with options of their own is past it: that is another program, as above.
- **Version 0.23.0 and older** read none of this, `minimumVersion` included: replace those copies.
- **A shell command that goes round a `Read` rule.** `Read` and `Edit` rules hold for the agent's file tools, searches and listings from a folder above included. `cat ~/.aws/config` is a command: it needs a `Bash` rule, and a script that opens the file gets past that one too, since a rule reads the command's text. In the sandbox no command reads the [usual secrets](reference.md#the-shell-sandbox) (`~/.ssh`, `~/.aws`, `.env`, keys); other files your `Read` rules name are not in that list.
- **What a command reaches.** Provider and website lists do not hold for `curl`, `git` or `npm` outside the sandbox. Ask and Accept edits put a card before them, a `deny` rule refuses by name; Bypass runs them, so leave it out of `allowedModes`.
- **Hooks and MCP servers run outside the sandbox**, with the rights of the person. The MCP list says which may start, not what they do then or which hosts they go on to. Name a command by its full path (`/opt/acme/bin/server`): `npx` is whatever program the person's PATH finds, and it runs what the project's own `node_modules` has under that name before it fetches anything. Variables of the person's own shell reach a server too; only those of settings files and plugins are refused.
- **Where an allowed host sends a request on.** A gateway, a proxy on `localhost` or a redirect takes it further, and the lists see the first address only.
- **What a command is called.** A `deny` entry for an MCP server or a hook knows the command as it is written; a copy under another name gets past it. Use `allow`.
- **What the agent is told.** People and projects may still change the parts of the prompt that you do not, and add to it. The prompt guides the agent; rules, modes and lists are what hold.
- **What a service does not report.** Tokens are the ones the model service names in its answer. One that names none counts as nothing against `limits`.
- **What a person writes to Auto mode's check.** It goes by what they ask for, in the chat and in their instruction files, and runs on the session's own service unless you set `autoMode.model`. Name the services with `policy.use.provider`; what must never run needs a `deny` rule.
- **What a person does themselves** in the Terminal pane, or in another app.
- **Where a plugin came from is the person's own record.** `policy.use.plugin` reads it in `plugins/.installed.json` of their folder, beside the plugin's files, and they can edit both, who signed it included; a `git` of theirs can also be told to fetch another address for one you allow (`insteadOf`). What the plugin does is still under what you set: rules, modes, websites, and the lists for hooks and MCP servers, which look at the command that starts, whatever brought it. `managedRulesOnly` and `managedHooksOnly` take no rule or hook from it, and `features.plugins: false` loads none.
- **No report of what was done comes to you by itself.** [Telemetry](telemetry.md) sends numbers. Each session's full log ([History](reference.md#history)) and the [audit log](records.md#the-audit-log) are on the Mac, as files of the person: whoever deletes them by hand deletes them. `silo audit` tells when lines were changed or taken out, not when the whole folder went. For a copy of your own use a hook, as in `strict.json`. It logs, it does not guard: when its server does not answer within `timeout` seconds, the work goes on. A hook that must not be passed needs `"failClosed": true`.
