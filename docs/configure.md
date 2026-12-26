# Configure Silo Harness from a file or the command line

Silo Harness works with any service that speaks the OpenAI chat-completions API: OpenRouter, Portkey, OpenAI, Anthropic, Groq, DeepSeek, Together, Ollama, LM Studio, or a gateway of your own, and with [a ChatGPT plan](#subscription-plans). You can set all of it in Settings, or in a plain file, `~/.silo-harness/settings.json`, or with the `silo` command. The file and the command are made so that a coding agent (Claude Code, Codex, …) can do the setup for you: ask it to "set Silo Harness up for OpenRouter" and point it at [For coding agents](#for-coding-agents).

The running app reads the file again within a second of a change; nothing needs a restart.

- [Shortest working examples](#shortest-working-examples)
- [The command line](#the-command-line)
- [Reference](#reference)
- [For coding agents](#for-coding-agents)

## Shortest working examples

Each block is a whole `~/.silo-harness/settings.json`. `provider` chooses the provider new sessions start with; `providers` names as many as you like. The key comes from an environment variable (`apiKeyEnv`, or the type's usual one); the `env` block of the same file counts, which is the reliable place for it, because the app started from the Dock or Finder does not see what your shell profile exports.

### OpenRouter

```json
{
  "$schema": "https://brandeispatrick.github.io/silo-harness/settings.schema.json",
  "env": { "OPENROUTER_API_KEY": "sk-or-…" },
  "provider": "openrouter",
  "providers": {
    "openrouter": { "type": "openrouter", "model": "anthropic/claude-sonnet-4.5" }
  }
}
```

### Portkey with a virtual key

```json
{
  "env": { "PORTKEY_API_KEY": "…" },
  "provider": "portkey-vk",
  "providers": {
    "portkey-vk": { "type": "portkey", "virtualKey": "openai-prod-1a2b3c", "model": "gpt-4o-mini" }
  }
}
```

### Portkey with a config id

```json
{
  "env": { "PORTKEY_API_KEY": "…" },
  "provider": "portkey-routing",
  "providers": {
    "portkey-routing": { "type": "portkey", "config": "pc-fallback-1a2b3c", "model": "gpt-4o-mini", "contextWindow": 128000 }
  }
}
```

The built-in `portkey` block (Settings → Models → Connection, with the gateway as the provider) keeps working as before; a named entry is the way to have several Portkey setups side by side.

### Anthropic

```json
{
  "env": { "ANTHROPIC_API_KEY": "sk-ant-…" },
  "provider": "anthropic",
  "providers": {
    "anthropic": { "type": "anthropic", "model": "claude-sonnet-5-5", "contextWindow": 200000 }
  }
}
```

### OpenAI

```json
{
  "env": { "OPENAI_API_KEY": "sk-…" },
  "provider": "openai",
  "providers": {
    "openai": { "type": "openai", "model": "gpt-4.1-mini", "models": ["gpt-4.1-mini", "gpt-4.1"] }
  }
}
```

### A ChatGPT plan

No key: press **Sign in** beside **ChatGPT plan** on the welcome screen, or **Continue with ChatGPT** in Settings → Models, sign in in your browser, and Silo's requests use your ChatGPT plan. The details are under [Subscription plans](#subscription-plans).

### Ollama

Ollama on this Mac needs nothing: it is the default. For another machine, or a second Ollama:

```json
{
  "provider": "ollama-box",
  "providers": {
    "ollama-box": { "type": "ollama", "baseURL": "http://192.168.1.20:11434/v1", "model": "qwen3:14b", "numCtx": 32768 }
  }
}
```

### LM Studio

```json
{
  "provider": "lmstudio",
  "providers": {
    "lmstudio": { "type": "lmstudio", "model": "qwen2.5-coder-14b-instruct", "contextWindow": 32768 }
  }
}
```

### Any OpenAI-compatible gateway

```json
{
  "env": { "GATEWAY_TOKEN": "…" },
  "provider": "work",
  "providers": {
    "work": {
      "type": "openai-compatible",
      "label": "Work gateway",
      "baseURL": "https://llm.example.com/v1",
      "apiKeyEnv": "GATEWAY_TOKEN",
      "model": "default",
      "headers": { "X-Team": "platform" },
      "contextWindow": 200000,
      "maxOutput": 8192
    }
  }
}
```

## The command line

`silo` is inside the app: `/Applications/Silo Harness.app/Contents/Resources/bin/silo`. It runs with the app's own Electron, so nothing else has to be installed, and it does not need the app to be running. Settings → Developer → This Mac → Command line tool → Install links it as `~/.local/bin/silo` (no administrator password). Before the app was renamed the command was `open-harness`; Install takes away the old link the app made. From a checkout: `node bin/silo.js` (after `npm run build`).

```bash
silo provider add openrouter --type openrouter --model anthropic/claude-sonnet-4.5
silo provider use openrouter
silo provider test
```

| Command | What it does |
| --- | --- |
| `silo .`, `silo <folder>` | Opens the window with that folder; when it is open already, that window works there ([below](#open-a-folder)). |
| `provider list` | Every provider; `*` marks the one in use. |
| `provider add <name> --type <type> [--base-url URL] [--key-env VAR \| --key-stdin \| --key-command CMD] [--model ID] [--models a,b] [--header K=V]… [--label TEXT] [--context-window N] [--max-output N] [--virtual-key VK] [--portkey-config ID] [--portkey-provider SLUG] [--num-ctx N] [--think auto\|on\|off] [--use] [--replace]` | Adds a named provider to your settings.json. `--use` also selects it. |
| `provider remove <name>` | Removes it (and the choice of it, if it was the one in use). |
| `provider use <name> [--model ID]` | Selects it, and sets its model. Works for `ollama` and `portkey` too. |
| `provider test [<name>]` | One tiny chat completion: `ok  OpenRouter · anthropic/claude-sonnet-4.5  (812 ms)`, or the service's error in plain words. |
| `config path` | Where settings.json and config.json are. |
| `config get [<key>]` | What the app uses: one field, a block by its name (`config get limits`), or all of them. Keys show as `set` / `not set`. |
| `config set <key> <value>` | Sets a field in settings.json, checked by the app's own rules (`config set theme dark`, `config set maxTurns 60`, `config set dreaming.time 04:30`). |
| `config set <key> --stdin` | For a secret (`portkey.apiKey`, `env.SOME_API_KEY`): the value is read from standard input. |
| `config unset <key>` | Removes a field from settings.json. |
| `run [options] "<what to do>"` | Runs the agent once in this folder, without the window ([reference.md](reference.md#silo-run), `silo run --help`). |
| `cases [<name>…]`, `cases list` | Tries your own examples, and says which came out right ([cases.md](cases.md), `silo cases --help`). |
| `flow list`, `flow record <run> [<file>]`, `flow record --all <folder>` | The runs of flows there are, and the record of one or of each ([flows.md](flows.md#the-record-of-a-run)). |
| `acp`, `acp --setup` | The agent in your editor's own panel (Zed, JetBrains), and what to put into its settings ([editors.md](editors.md)). |
| `space new\|list\|show\|remove`, `--space <name>` | A closed place per customer, and any command in it ([spaces.md](spaces.md)). |
| `audit [--from <day>] [--to <day>] [--session <id>] [--csv]` | What was done and what allowed it, from the [audit log](records.md#the-audit-log). |
| `usage [--since 30d] [--by project,model,day,purpose] [--csv]` | What the model calls of all sessions came to ([usage](records.md#usage)). |
| `doctor [--reach]` | What the app would use right now (files, provider, base URL, model, proxy, whether the key is set, what your organisation locked) and what is wrong. It calls nobody; `--reach` [tries every connection](#check-the-connections). |
| `doctor --policy` | What your [organisation's settings](enterprise.md) hold here, with each lock tried. Exit code 0 when all of them hold. |

<a id="open-a-folder"></a>**Open a folder.** `silo .` starts the app with the folder you are in. While its window is open, that window comes to the front: a session with nothing in it yet moves to the folder, one with a conversation stays as it is and a new one works there, and one that works there already is left alone. A folder that one of your [spaces](spaces.md) has worked in opens in that space's window, and with more than one the command asks for `--space <name>`. There is one window to a data folder, so starting the app a second time brings the first one forward too. A word that is neither a folder nor a command is answered with what to type instead, and a sentence with `silo run`.

Every command but `run`, `cases` and `acp`, which have their own output, takes `--json` (`{"ok": true, …}` or `{"ok": false, "error": "…"}`) and `--help`. The exit code is 0 on success, 1 when something is wrong, 2 for a mistake in the command itself, 5 for what your organisation does not allow, with a one-line reason.

A key is never taken from a command-line argument, which would stay in your shell history: `--key-env VAR` names the variable that holds it, and `--key-stdin` reads it from standard input (`pbpaste | silo provider add openrouter --type openrouter --key-stdin`, or type it at the prompt, where it is not shown) and stores it as `apiKey` in your settings.json.

But for `run`, `acp`, `plugin` and `space`, the command writes only your settings.json (and what it changed there into the audit log), atomically, and changes only the lines that say something else than before: your order, indent and long numbers stay. `SILO_HARNESS_CONFIG_DIR` moves the folder it uses, as it does for the app; `SILO_HARNESS_USER_DATA` tells it where the app's data folder (with config.json) is, if not in the usual place. `--space <name>`, or `SILO_SPACE`, puts any command into a [space](spaces.md), whose data and default folder no other variable moves.

### silo run in CI

On GitHub, the [action](github-action.md) does this for you and comments on the pull request. Elsewhere, install the command from the release (Node 20.19 or newer; Linux, macOS):

```bash
npm install -g https://github.com/BrandeisPatrick/silo-harness/releases/download/v0.24.0/silo-cli-0.24.0.tgz
```

A CI machine has no settings of yours, so keep them in the repository and give the key as a variable. `ci/silo/settings.json`:

```json
{
  "provider": "openrouter",
  "providers": { "openrouter": { "type": "openrouter", "model": "anthropic/claude-sonnet-4.5" } },
  "permissions": { "allow": ["Bash(npm test:*)"], "deny": ["Bash(git push:*)"] }
}
```

```bash
export SILO_HARNESS_CONFIG_DIR="$PWD/ci/silo"   # OPENROUTER_API_KEY comes from the CI's secrets
git diff origin/main | silo run --no-secrets --timeout 10m --max-turns 40 --json "review this change" > review.json
```

- The agent's commands run in zsh; on Linux in bash where there is no zsh, or else in sh. The shell sandbox is macOS only. On Linux Silo keeps its data in `~/.local/share/silo-harness`.
- What a pull request brings (its diff, its files) can try to talk the agent into things. Keep `--mode ask` or `plan` for changes from people you do not know, allow only the commands the job needs, and give the job no secret but the model's key: `Bash(npm test:*)` runs whatever the pull request put in `npm test`.
- With [`--schema`](reference.md#silo-run) the answer has a fixed shape, so the job's next step can read it.
- The agent's commands get the job's environment. `--no-secrets` leaves out every variable whose name ends in `_KEY`, `_TOKEN`, `_SECRET` or `_PASSWORD`, the model's key among them.

## Reference

### Where settings live

| File | What it is |
| --- | --- |
| `~/.silo-harness/settings.json` | Yours. Always applied. The command line writes here, and so does Settings → Models → Add provider. |
| `<project>/.silo-harness/settings.json` | A project's. Applied only once you [trust it](#trusting-a-projects-file); an edit withdraws the approval. Wins over yours. |
| `.claude/settings.json`, `.claude/settings.local.json` of a project, `~/.claude/settings.json` | Claude Code's. Their ask and deny rules hold; [nothing else of them does](reference.md#claude-codes-files) until you copy it. |
| a plugin's `settings.json` | [A whole setup](plugins.md#a-whole-setup-in-one-plugin) brings settings under yours. What loosens something or sends your work somewhere waits for your yes to that value. |
| `/Library/Application Support/Silo Harness/managed-settings.json` | Your organisation's, if there is one (`/etc/silo-harness/` on Linux). Over all the others, and nobody but an administrator can change it. See [For an organisation](enterprise.md). |
| `~/Library/Application Support/Silo Harness/config.json` | What the window's Settings write. It also keeps the MCP servers' trust (`mcpTrusted`, `mcpTrustedEntries`) and the values typed for a project's servers (`mcpProjectValues`), which only Settings → MCP servers changes. |

Precedence: defaults < plugins < config.json < your settings.json < the project's < your organisation's. A field a file sets is read-only in Settings (a lock on its control says so) and is never written into config.json. A value of the wrong type, or an unknown key, is skipped and reported (in Settings → Developer → Configuration files, in `silo doctor`); the rest of the file still applies. `${VAR}` and `${VAR:-default}` are expanded in every string. The schema, for editors and agents: [settings.schema.json](https://brandeispatrick.github.io/silo-harness/settings.schema.json) (put it in `"$schema"`).

### Trusting a project's file

"Review" in Settings → Developer → Configuration files shows what the file would change before anything applies, each value as it is and as it would be:

1. **Where your conversation goes**: a provider with an address of the file's own, another provider than yours, or a hook that posts to a site, with the variables it may send.
2. **What runs on your Mac**: every command of its hooks and new worktrees, in full, and variables such as `PATH` or `NODE_OPTIONS` that decide what runs.
3. **The rest**, and which settings are the same as yours already.

**An address for a provider has a tick of its own, off at first.** Without it the rest of the file applies and that provider is not used; "Allow" under the file adds it later. An address on this Mac, or of a provider of yours, needs none. You are asked again for another address.

When the file changes it stops applying, and Review shows only what is different from what you approved. A change you make in Settings (a hook, for one) keeps the approval, when the file was the approved one right before it. Silo does not write a project's file that is a link to one outside the project. "Stop applying" takes back all of it.

### What a project's file may set

The file comes with the repository, so it is someone else's text: it may tighten what you allow, never loosen it. What it may not set is skipped and named under the file in Settings → Developer → Configuration files; the rest applies once you trust it.

| In a project's file | |
| --- | --- |
| `permissionMode` | `ask`, `acceptEdits` or `plan`. `auto` and `bypass` run without asking you, so only you set those |
| `maxTurns`, `goalMaxChecks` | lower than yours only: they limit what a run may spend. `compactBeforePriceStep` may not be turned off |
| `systemPromptExtra`, `prompt.append`, `skillsOff`, `agentsOff`, `flowsOff`, `tools.off`, `browser.sensitive` | added to yours, never instead of them |
| `providers` | providers of its own, and `provider` to choose one. An entry with the name of one of yours is skipped, and no entry carries, chooses or moves a key ([keys](#keys)) |
| `portkey` | `model`, `virtualKey`, `contextWindow`, `configId` (an id, not a config written out) and `provider` (not when you set a `providerApiKey`) |
| `env` | any variable but keys, those Silo and your providers go by (`HOME`, `SHELL`, `TMPDIR`, `SILO_…`, proxies, certificates, `ANTHROPIC_BASE_URL` and the like), and a copy of one of your keys |
| `hooks`, `worktrees.setup` | commands, which run on your Mac. `disableAllHooks` turns off that file's hooks only |
| `browser` | `sensitive` and `openChatLinksInPane` |
| `permissions` | `ask` and `deny`, added to yours at once, trusted or not ([rules](#permission-rules)). Never `allow` |
| `ollama`, `theme`, `sendScreenshotsToModel`, `autoTitles`, `autoCompact`, `compactThreshold`, `pruneToolResults`, `toolSet`, `toolActivity`, `toolConcurrency`, `thinking`, `notifications`, `keepAwake`, `timingLog`, `costCode` | as in yours |
| Yours alone | `workingDirectory`, `keychain`, `autoMode`, `sandbox`, `webSearch`, `voice`, `dreaming`, `agentModels`, `models`, `prompt.replace`, `prompt.off`, `hooksOff`, `prices`, `audit`, `retention`, `telemetry`, `historyTrashDays`, `textSize`, `checkForUpdates` |

A `${VAR}` in its strings may not name a key (`…KEY`, `…TOKEN`, `…SECRET`, `…PASSWORD`), and a provider entry may not have one at all.

### Providers

`"provider"` is the name of the provider in use, which new sessions start with ([a session that has replied keeps its own](reference.md#a-model-per-session)): `ollama` (the `ollama` block), `portkey` (the `portkey` block, any gateway) or a key of `"providers"`. The names `ollama` and `portkey` cannot be used for a named entry.

| Type | Label | Base URL | Key variable | Source |
| --- | --- | --- | --- | --- |
| `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | [quickstart](https://openrouter.ai/docs/quickstart) |
| `portkey` | Portkey | `https://api.portkey.ai/v1` | `PORTKEY_API_KEY` | [API reference](https://portkey.ai/docs/api-reference/inference-api/introduction) |
| `openai` | OpenAI | `https://api.openai.com/v1` | `OPENAI_API_KEY` | [API reference](https://developers.openai.com/api/reference/overview) |
| `anthropic` | Anthropic | `https://api.anthropic.com/v1/` | `ANTHROPIC_API_KEY` | [OpenAI SDK compatibility](https://platform.claude.com/docs/en/api/openai-sdk) |
| `groq` | Groq | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | [OpenAI compatibility](https://console.groq.com/docs/openai) |
| `deepseek` | DeepSeek | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` | [first API call](https://api-docs.deepseek.com/) |
| `together` | Together AI | `https://api.together.ai/v1` | `TOGETHER_API_KEY` | [OpenAI compatibility](https://docs.together.ai/docs/openai-api-compatibility) |
| `ollama` | Ollama | `http://localhost:11434/v1` | none | [OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility) |
| `lmstudio` | LM Studio | `http://localhost:1234/v1` | none | [OpenAI endpoints](https://lmstudio.ai/docs/app/api/endpoints/openai) |
| `chatgpt` | ChatGPT plan | `https://api.openai.com/v1` | none: [you sign in](#subscription-plans) | [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) |
| `openai-compatible` | OpenAI-compatible | none: `baseURL` is required | none unless `apiKeyEnv` or `apiKey` | |

OpenRouter entries also send `HTTP-Referer` and `X-OpenRouter-Title` (OpenRouter's app attribution); an entry's own `headers` win.

Fields of an entry (only `type` is required):

| Field | Types | What it is |
| --- | --- | --- |
| `type` | all | One of the types above. |
| `label` | all | How the window names it. Default: the type's label (with the entry's name when two entries share a type). |
| `baseURL` | all but `chatgpt` | Overrides the type's endpoint; required for `openai-compatible`. |
| `apiKeyEnv` | all but `chatgpt` | The variable that holds the key. Default: the type's. Naming one makes the key required. |
| `apiKey` | all but `chatgpt` | The key itself. Allowed in your settings.json and config.json; ignored, with a problem line, in a project's file. |
| `keyCommand` | all but `chatgpt`, `ollama` | A command that prints the key, for keys that end after a while ([below](#a-key-from-a-command)). It wins over the two above. Not in a project's file. |
| `model` | all | The model to run. |
| `models` | all | Models to offer in the model picker. The window also asks the service (`GET /models`) where it can. |
| `headers` | all but `chatgpt` | Extra request headers, `"Name": "value"`; `${VAR}` is expanded. |
| `contextWindow` | all | The model's window in tokens (default 128000; for `chatgpt`, what OpenAI lists for the model): the context meter and auto-compaction go by it. For `ollama`, `numCtx` is the window instead. A local server that says it gives the model less is believed (see [Context and compaction](reference.md#context-and-compaction)). |
| `maxOutput` | all but `chatgpt` | The most tokens one reply may have, sent as `max_tokens`. Default: the service decides. |
| `virtualKey`, `config`, `provider` | `portkey` | `x-portkey-virtual-key`, `x-portkey-config`, `x-portkey-provider`. With `provider`, put the upstream key in `headers` as `"Authorization": "Bearer ${UPSTREAM_KEY}"`. |
| `numCtx`, `think` | `ollama` | `num_ctx` (also the context window) and the thinking mode, as in the `ollama` block. An `ollama` entry uses Ollama's native API, like the block. |
| `effort` | all but `ollama`, `lmstudio` | Reasoning effort: `low`, `medium`, `high`, `xhigh` or `max`. Unset: the model's default. See [Effort](#effort). |

A bad field is skipped and reported; an entry without a usable `type`, or an `openai-compatible` one without `baseURL`, is skipped whole. A missing key is an error that names the variable to set, shown in Settings, under the chat bar and by `silo doctor`.

What the model can do (images, tools) is detected for Ollama; for the other services it is unknown, so the app does not refuse an image it cannot be sure about.

### Subscription plans

**ChatGPT.** Silo uses OpenAI's sign-in for open-source apps, so a run counts toward your ChatGPT plan (or its credits) instead of an API bill.

- Sign in: **Sign in** beside **ChatGPT plan** on the welcome screen while nothing else is set up, or **Continue with ChatGPT** in Settings → Models. Your browser opens OpenAI's page, where you allow Silo to use your plan. The first model OpenAI lists for the account is chosen; the others are in the model menu.
- While it is in use, the model menu says **Using ChatGPT plan**; **Manage usage** there and in Settings → Models opens [your usage in ChatGPT](https://chatgpt.com/settings/usage), where you can also set a limit for Silo. At a limit the run stops and says so; nothing moves to another provider on its own.
- Settings → Models → Account: add another account, choose which one pays, sign out. Signing out ends the session at OpenAI too. If you did not allow the plan, **Allow plan use** asks again.
- `silo run` uses the sign-in made in the app; it cannot sign in itself. `/cost` counts the tokens and gives no dollar figure.
- The sign-in is kept in `chatgpt.json` in the app's data folder, readable by you only, and its tokens go to `auth.openai.com` and `api.openai.com` alone: an entry of type `chatgpt` takes no `baseURL`, `headers` or key, so no settings file can send them elsewhere. A trusted project may choose the entry, as any other.
- In settings.json: `"provider": "chatgpt", "providers": { "chatgpt": { "type": "chatgpt", "model": "…" } }`; `silo provider add` refuses the type, since the sign-in is made in the app.

**Plans that give you a key** work as an `openai-compatible` entry, with the plan's own address and the key from its page:

| Plan | `baseURL` |
| --- | --- |
| [Kimi Code](https://www.kimi.com/code/docs/) | `https://api.kimi.com/coding/v1` |
| [MiniMax Token Plan](https://platform.minimax.io/docs/token-plan/other-tools) | `https://api.minimax.io/v1` |
| [OpenCode Go](https://opencode.ai/docs/go/) | `https://opencode.ai/inference/go/v1` |
| [Ollama Cloud](https://docs.ollama.com/cloud) | `https://ollama.com/v1` |

Read the plan's terms first: some allow only the tools they name. **Claude Pro and Max** cannot be used here: Anthropic [does not allow](https://code.claude.com/docs/en/legal-and-compliance) other apps to use those sign-ins, so Claude needs an API key.

### Effort

The pill after the model under the chat bar sets the reasoning effort of the session on screen (`/effort <level>` does the same, `/effort default` goes back to the model's own). New sessions start with the `effort` of the provider's entry, which **Use for new sessions** in the model menu writes. A change applies from the next model request, and to the sub-sessions started after it; titles, compaction summaries and Auto mode's check keep their own settings.

- Anthropic: sent as `output_config.effort`, for the models that take it (Claude Opus 4.6 and later, Sonnet 4.6 and later, Haiku 5.5, Fable, Mythos). A level the model lacks runs as the nearest one (`xhigh` on the 4.6 models runs as `high`). Where the app turns thinking off, `xhigh` and `max` turn it on, since the API refuses the pair.
- OpenRouter: `reasoning.effort`. OpenAI, a ChatGPT plan, Groq, DeepSeek, Together, Portkey and OpenAI-compatible services: `reasoning_effort`. There the levels are Default (nothing sent), Low, Medium and High. A service that refuses the field gets the request again without it, and the window says so once.
- Ollama keeps its own Thinking setting; LM Studio documents no effort field. No pill for either, or for the built-in Gateway block.

Changing the effort re-writes the cached prompt once, so the app never changes it on its own.

### Thinking

`thinking` (Settings → Models → Advanced → **Think before acting**): `auto`, the default, or `off`. It applies on Anthropic's own API only (a provider of type `anthropic`, or a base URL on `api.anthropic.com`).

- `auto`: every Claude model that has adaptive thinking (Opus 4.6 and later, Sonnet 4.6 and later, Haiku 5.5, Fable, Mythos) is asked for it, `thinking: {"type": "adaptive", "display": "summarized"}` (the 4.6 models show summaries by default and get `{"type": "adaptive"}`). The model decides when and how much to think, as in Claude Code, and the thinking shows in the conversation. The effort pill still sets how much.
- `off`: the requests as before 0.20: thinking off where the model allows it (`disabled` on Haiku 5.5, Opus 5 and Sonnet 5, `between_tools` on Sonnet 5.5; at `xhigh` and `max` those models think anyway, since the API refuses off there), nothing sent to the 4.x models, and adaptive thinking on the models that always think (Opus 5.5, Fable, Mythos). Faster, and it costs less.
- Models without adaptive thinking (Haiku 4.5, Sonnet 4.5, Opus 4.5 and older) are sent the same under both.
- It holds for a whole run: a change applies from your next message. Sub-sessions follow it. Auto mode's check, titles and compaction summaries keep no thinking either way.
- A trusted project's settings.json may set it. Other providers ignore it: the effort pill is what applies there (Ollama keeps its own Thinking setting).

### Keys

- Keys never appear whole in the window (Settings → Models shows dots and the last four characters, and where the key comes from), in logs, in the transcript, in what mods can read, or in the command's output.
- A key typed in Settings → Models (under API key, or in Add provider) is saved where the app reads it from, in your own files only: in the provider's entry, or in the `env` block of your settings.json when the entry names an `apiKeyEnv`; for the built-in gateway, in the `portkey` block. On a Mac the key itself goes to your Keychain ([below](#keys-in-the-keychain)); a file that holds one is readable by you only (mode 600). A key from your shell's environment or from a project's settings.json is shown read-only, with where it comes from: change it there.
- A key in the `env` block is in the app's environment, so the commands the agent runs see it too. A key stored as `apiKey` (what `--key-stdin` does) is not. That holds in the Keychain too.
- A project's settings.json (applied only once you trust it) can define providers and choose one, but a repository must not carry, override or redirect a secret. In a project's file:
  - a key is never accepted: `apiKey`, `keyCommand`, `portkey.apiKey`, `portkey.providerApiKey`, and `env` variables whose names end in `KEY`, `TOKEN`, `SECRET` or `PASSWORD` are ignored with a problem line;
  - the variable that holds the key is never chosen there: `apiKeyEnv` is ignored with a problem line and the type's usual variable is used (`OPENAI_API_KEY` for `openai`, …); an `openai-compatible` entry applies without a key;
  - a service that takes a key (any type but `ollama`, `lmstudio` and `openai-compatible`) keeps its documented address: an entry that sets its own `baseURL` is skipped whole;
  - no value of an entry may contain a `${VAR}` reference, and an entry for a service that takes a key may not add `headers`, which could name another account or address;
  - the built-in gateway block's `portkey.baseURL` is ignored (the gateway key would follow it); `portkey.model`, `virtualKey` and `configId` still apply, since they go to the address you chose, and `portkey.provider` too unless you set a `providerApiKey`, which would follow it;
  - an entry with the name of one of your own providers is skipped, and yours is used;
  - a `baseURL` of its own for `ollama`, `lmstudio` or `openai-compatible` (no key), and `ollama.baseURL`, needs [a yes of its own](#trusting-a-projects-file), unless it is on this Mac. For a provider with another variable or address, define it in your own settings.json and select it from the project with `"provider"`.

#### Keys in the Keychain

A key you type in Settings, or pipe into `silo provider add --key-stdin` or `silo config set … --stdin`, is stored in the macOS Keychain, as "Silo Harness: providers.openrouter.apiKey" in Keychain Access. The settings file then says where it is, so the file can go into a backup or a dotfiles repository without the key:

```json
{ "providers": { "openrouter": { "type": "openrouter", "apiKey": "keychain:providers.openrouter.apiKey" } } }
```

- **Keys from before** stay in their files until you press **Move** in Settings → Models → **Keep keys in your Keychain**, which takes all of them. A key that was in a synced folder or a backup is still there: replace it at the provider.
- **What it covers:** providers' keys, keys in your `env` block, the web search key, and the secrets you give [plugins](plugins.md#settings-a-plugin-asks-for). Sign-ins (a ChatGPT plan, MCP servers) are still in owner-only files.
- **What it does not do:** hide a key from other programs you run. They can ask macOS for it as Silo does, with Apple's `security` command. The agent cannot without asking you: the command counts as reading the keychain, and the [sandbox](reference.md#the-shell-sandbox) has no way to it.
- **Another Mac** with the same settings file has its own Keychain, so it asks for the key once. Over SSH the Keychain is locked until you run `security unlock-keychain`.
- `"keychain": false` in your settings.json keeps keys in the files. So does a copy of Silo with its own folders (`SILO_HARNESS_CONFIG_DIR`), such as a CI job. A [space](spaces.md) has Keychain items of its own, "Silo Harness (acme): …".

#### A key from a command

Some companies hand out keys that last an hour. `keyCommand` names the command that fetches one:

```json
{
  "providers": {
    "work": {
      "type": "openai-compatible",
      "baseURL": "https://llm.example.com/v1",
      "model": "default",
      "keyCommand": "gcloud auth print-access-token"
    }
  }
}
```

- **What it prints:** the key alone, or JSON with `token` and `expiresAt` (a date, or seconds since 1970) or `expiresIn` (seconds). What `az account get-access-token` prints works as it is.
- **When it runs:** when the first request needs a key, a minute before the key ends, and once more when the service refuses it (401). It has 60 seconds, so a sign-in page may open in your browser. Without an expiry the key is used until it is refused.
- **Where the key is:** in memory only, never in a file, a log or the window. Settings → Models says "Key from a command".
- **How it runs:** in `/bin/sh`, in your home folder, with the PATH of your login shell. Only your own files may name one: a project's `keyCommand` is ignored with a problem line, since it would run a command of the repository's choosing. Your [organisation](enterprise.md) may turn these commands off.
- `silo provider add work --type openai-compatible --base-url … --key-command "…"` writes the entry, and `silo provider test work` tries it.

### The network

For a company's network: a proxy, a certificate authority of its own, or no internet at all.

```json
{
  "network": {
    "proxy": "http://proxy.example.com:8080",
    "noProxy": ["example.com", "10.0.0.0/8"],
    "caFile": "~/certs/example-ca.pem"
  }
}
```

| Field | What it is |
| --- | --- |
| `proxy` | The HTTP proxy, `http://` or `https://`; `"none"` for no proxy, whatever the environment and macOS say. SOCKS is not supported. |
| `noProxy` | Hosts reached without it: a name (and what is under it), an address, a range. |
| `caFile` | A PEM file with certificate authorities to believe, beside the public ones and those macOS knows. |
| `clientCert`, `clientKey` | Your certificate and its key, PEM files, for a server that asks who you are. The key may be in the certificate's file. It must not have a password. |
| `offline` | `true`: the app asks nothing of the public internet ([below](#offline)). |

- **Without this block** Silo reads `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and `NODE_EXTRA_CA_CERTS`, from the environment or the `env` block, and then asks macOS for its proxy. An app opened from the Dock does not see what your `.zshrc` exports, so write it here.
- **What goes this way:** everything the app asks for itself: models, Ollama on another machine, web tools, MCP servers over HTTP and their sign-in, HTTP hooks, voice, the update check, and Git for plugins and pull requests. This Mac's own addresses never go through a proxy.
- **Programs Silo starts** (MCP servers, hooks, commands, terminals) get the same values as environment variables; one that is running keeps the old ones until it starts again. They do not get macOS's proxy: set `network.proxy` for that.
- **The Browser pane** goes the way macOS says unless `proxy` is set. It believes the certificates macOS believes, so `caFile` does not count there: add the authority to your keychain.
- **A proxy that wants a password:** `"http://name:${PROXY_PASSWORD}@proxy.example.com:8080"`, or the whole address through `silo config set network.proxy --stdin`. Write special characters as in a web address (`@` is `%40`). It is not shown in the window or in logs, but the programs Silo starts need it, so the agent's commands can read it.
- **Changes apply at once**, without a restart.

**Only your own settings.json and your [organisation's](enterprise.md) may set `network`.** A project's file may not, nor may its `env` block set the variables above: a proxy or a certificate authority of a repository's choosing could read everything you send. Both are ignored there with a problem line.

#### Check the connections

`silo doctor --reach`, or **Check connections** in Settings → Developer → Network, calls each thing you use: the model, its list of models, the search service, MCP servers over HTTP, the update check, the Git hosts of your plugins, and your [telemetry](telemetry.md) server.

```
ok      Work gateway · default            llm.example.com      412 ms
ok      Work gateway: its list of models  llm.example.com      98 ms
FAILED  MCP server · tickets              tickets.example.com  73 ms
        Could not reach tickets.example.com through the proxy proxy.example.com:8080: the proxy does not allow it (403 Forbidden). Ask who runs the proxy, …

2 of these show a certificate signed by Example Internal CA, which is not a public authority.
```

The model is asked for one word, which costs a little. The last line also shows you when a proxy opens the encrypted traffic to read it. With `--json` the results are under `reach`, and the exit code is 1 when one failed.

#### Offline

With `"offline": true` there is no update check, no `web_search` or `web_fetch`, and nothing from public CDNs in artifacts. Each says so when it comes up. A SearXNG and a [telemetry](telemetry.md) server on your own network still work.

It is not a sandbox. The model, MCP servers, hooks, the Browser pane, plugins you install and the agent's commands still connect to what they are pointed at. The [shell sandbox](reference.md#the-shell-sandbox) is what keeps commands off the network.

### The browser

The `browser` block is what Settings → Browser edits.

| Field | Default | What it is |
| --- | --- | --- |
| `keepCookies` | `true` | Keep the Browser pane's cookies and site data when the app quits; `false` clears them at quit. |
| `downloadsDir` | `""` | Where the pane's downloads are saved (`~` allowed); empty is the Downloads folder. |
| `openChatLinksInPane` | `false` | Web links (http, https) clicked in the chat open in a new tab of the pane instead of the default browser. |
| `alwaysAllowed` | `[]` | Sites the agent may read and act on without the site card: what "Always allow example.com" saves (`https://example.com`, `http://localhost:3000`, `file:/path`), or a pattern (`*.example.com`). An entry covers only its scheme; one without a scheme covers https only, and http too on `localhost`, `127.0.0.1` and `[::1]`. A sensitive site still asks before acting. |
| `sensitive` | `[]` | Your own sites that always ask before the agent acts, beside the built-in list: `host` (and its subdomains), `*.host`, `host:port`, or a prefix such as `login.`. |
| `exempt` | `[]` | Your own hosts the agent may use with no card and where it may type test passwords, beside `localhost`, `127.0.0.1`, `[::1]`, `*.localhost` and `*.test`: `host`, `*.host`, `host:port`, or a folder (`/path`, `~/path`) whose files count. |

```json
{
  "browser": { "keepCookies": true, "openChatLinksInPane": true, "exempt": ["myapp.local:8080"], "sensitive": ["intranet.example.com"] }
}
```

**A project's settings.json may set `sensitive`, which adds to yours, and `openChatLinksInPane`.** The rest is ignored there with a problem line: `alwaysAllowed` and `exempt` decide where the agent acts without asking you, `keepCookies` would clear your sign-ins, and `downloadsDir` could be a folder whose files are opened at login. The saved permission answers, the zoom per site and the downloads list are the browser's own files in the data folder, not settings.

### Auto mode

The `autoMode` block tells Auto mode's safety check about your setup (see [Auto mode](reference.md#auto-mode)).

| Field | Default | What it is |
| --- | --- | --- |
| `environment` | `""` | Free text the check reads: which accounts, clusters and hosts are what, e.g. "aisolutions-dev is a dev AWS account". |
| `allow` | `[]` | Plain-language rules the check allows, e.g. "Deploys to staging", "Deleting pods in the dev namespace". |
| `model` | `""` | The check's model: `"<provider>:<model>"` with a provider of Settings → Models or `providers`, or a model id of the session's provider. Empty: Claude Haiku 5.5 when the session runs a larger Claude model on Anthropic's own API, otherwise the session's own model. Settings → Models → Advanced → Safety check model sets it from a list of your providers' models ("Same as the session" is empty) and says what the check runs on now; **Test** beside it sends 24 of the eval's labelled actions to that model and scores how it judges them. |
| `learn` | `true` | Record your answers on approval cards and give them to the check (Settings → Permissions → Advanced → Learn from my answers). |

```json
{
  "autoMode": {
    "environment": "aisolutions-dev is a dev AWS account; the staging cluster is disposable.",
    "allow": ["Deploys to staging", "terraform apply in infra/dev"],
    "model": "openrouter:anthropic/claude-haiku-4.5"
  }
}
```

**Only your own settings.json may set `autoMode`.** A project's file may not, since a repository could otherwise allow its own actions or send your conversation to a model of its choosing; it is ignored there with a problem line.

### Shell sandbox

The `sandbox` block turns on the shell sandbox (see [The shell sandbox](reference.md#the-shell-sandbox)). Settings → Permissions has the same four settings (Run commands in a sandbox, Local ports, Websites, Extra writable folders).

| Field | Default | What it is |
| --- | --- | --- |
| `enabled` | `false` | In Auto mode, commands that stay in the project and temp folders run in a macOS sandbox without the safety check; Plan mode's reads run read-only. |
| `loopback` | `false` | Sandboxed commands may reach this Mac's own ports, except databases, Docker, Ollama and Silo's own. |
| `allowSites` | `[]` | Websites sandboxed commands may reach, by name: `registry.npmjs.org`, `*.pypi.org`, `nexus.corp:8443`. None: no network. |
| `allowWrite` | `[]` | Folders sandboxed commands may also write: absolute or `~/…`, never `/`, your home folder or a folder above it. |

```json
{
  "sandbox": { "enabled": true, "loopback": true, "allowSites": ["registry.npmjs.org"], "allowWrite": ["~/scratch"] }
}
```

**Only your own settings.json (or Settings) may set `sandbox`.** A project's file may not, since a repository could otherwise turn it on, open local ports, add websites or make more folders writable; it is ignored there with a problem line.

### Permission rules

The `permissions` block of your own settings.json holds rules for every project, in Claude Code's format (see [Permission rules](reference.md#permission-rules)). Settings → Permissions lists them read-only; rules you want in one project only are added there.

```json
{
  "permissions": {
    "allow": ["Bash(npm run test:*)", "Edit(~/notes/**)"],
    "ask": ["Bash(git push:*)"],
    "deny": ["Bash(rm:*)", "Read(.env)"]
  }
}
```

**A project's file may ask and deny, never allow.** `permissions.ask` and `permissions.deny` in `<project>/.silo-harness/settings.json` are added to yours. They only tighten, so they hold at once, before you trust the file; Settings → Permissions lists them under the project, read-only, and a refusal or a card names the file. The same two lists in [Claude Code's files](reference.md#claude-codes-files) count as well. `allow` is ignored there with a problem line: a repository must not grant itself permissions. A list holds up to 500 rules of up to 300 characters, a path up to four wildcards.

A rule that does not parse is ignored and listed with the reason.

### The system prompt

What the agent is told about itself and its work is a list of named parts. For an agent that answers customers or reads reports, put your own words in place of those that make it a coding agent, in your own `settings.json`:

```json
{
  "prompt": {
    "replace": {
      "identity": "You answer questions from customers of Acme, from the order system only.",
      "work": "~/.silo-harness/support-work.md"
    },
    "off": ["tasks", "progress"],
    "append": "Sign every answer with the ticket's number."
  }
}
```

- **`replace`** gives a part your text, or the file that holds it: one line that starts with `~/`, `/`, or `./` for beside settings.json. A file `~/.silo-harness/prompts/<part>.md` does the same without a setting; the setting wins over it.
- **`off`** leaves parts out. **`append`** adds text at the end, after `systemPromptExtra`; so does the file `~/.silo-harness/prompts/append.md`.

| Part | What it says |
| --- | --- |
| `identity` | who the agent is |
| `tools`, `groups` | the tools it starts with, and those it can load |
| `work` | how it searches, reads, runs commands and reports what it found |
| `finish`, `progress` | when it is done and how it closes; what it says on the way |
| `skills`, `mentions`, `tasks` | what a skill and a file named with @ are, and the task list |
| `images`, `agents`, `schedules`, `sessions`, `flows`, `mods` | what a feature needs the agent to know |

**What always stays.** `place` (where it runs, and what an approval means there), `permissions` (what to do when an action is not permitted), the rules for text from `browser` and `web` pages and from MCP servers, and how a `--schema` `answer` is given. No setting, file or agent changes those; only an [organisation](enterprise.md) may. Instructions files, the list of skills and the MCP servers have switches of their own.

A [custom agent](agents.md#its-place-in-the-prompt) can do the same in its file. A project's file may only `append`. A [plugin](plugins.md#a-whole-setup-in-one-plugin) can replace and leave out parts once you agreed to its words; yours go over them. The parts are read when a run starts, so a change counts from your next message. A part that cannot be used stays as it was, with a line in Settings → Developer → Configuration files and in `silo doctor`.

To see the text as it is sent, type `/prompt` in a session, or run `silo run --show-prompt`, which asks no model.

### Prices

The cost estimate (see [Cost](reference.md#cost)) knows Claude's list prices on Anthropic's own API. For any other model, or to override those, set `prices`: dollars per million tokens, by model id. `cacheRead` and `cacheWrite` are optional and default to the input price. Only your own settings.json sets prices: a project's file may not, so a repository cannot make its sessions look free. Where an organisation limits the dollars of a request, [its prices count](enterprise.md#what-to-set).

```json
{
  "prices": {
    "qwen3:8b": { "input": 0, "output": 0 },
    "example-model": { "input": 1, "output": 5, "cacheRead": 0.1 },
    "long-model": { "input": 2, "output": 12, "long": { "over": 200000, "input": 4, "output": 18 } }
  }
}
```

`long` is for a model that costs more past a length: a request whose prompt is over `over` tokens is priced at those numbers, all of it, and a session is [shortened before it gets there](reference.md#context-and-compaction). A price without `long` says that the model has no such step.

### Bundled defaults

Someone who repackages the app can ship it with settings already filled in. Put a `defaults.json` in the app's Resources folder, `<App>.app/Contents/Resources/defaults.json` (with electron-builder, an `extraResources` entry, or `-c.extraResources` on the command line). The public build has no such file and behaves exactly as described above. `SILO_HARNESS_DEFAULTS` (an absolute path) points at one for a local trial, and `silo` finds the one in its own app.

The file has the shape of config.json, not settings.json, and may hold just the fields to pre-fill. It is read once at launch and never written.

```json
{
  "provider": "acme",
  "providers": {
    "acme": {
      "type": "openai-compatible",
      "baseURL": "https://gateway.example.com/v1",
      "model": "example/model-a",
      "models": ["example/model-a", "example/model-b"]
    }
  },
  "autoMode": { "model": "example/model-b" }
}
```

Precedence: defaults < bundled defaults < config.json < your settings.json < the project's. A provider in config.json with the same name as a bundled one changes only the fields it sets.

- Keys never ship this way. An `env` block, `portkey.apiKey`, `portkey.providerApiKey`, `webSearch.apiKey` and every provider's `apiKey` and `providerApiKey` are dropped (one warning in the log); keys come from the person's own settings.json or the key variable.
- A bundle sets defaults, not consent: trust records, approvals, allow rules, the bypass mode and MCP servers' `env` and `headers` are dropped.
- An unreadable file, or one that is not a JSON object, is ignored with a warning, and unknown keys are skipped.
- A bundled value the person has not changed is not written into config.json, so a newer app with a longer `models` list reaches existing installs. A value they changed, such as the model picked in the model picker, is kept.
- The person adds their key under Settings → Models → API key: it is saved in their config.json as that provider's `apiKey` alone (even when the bundle names an `apiKeyEnv`), and the rest of the entry keeps following the bundle. A bundled provider cannot be removed there.
- Settings → Developer → Reset settings… goes back to the bundle's values and takes the saved key with it; Full reset… does the same and more. Neither touches the bundled file, which is inside the app.

### The other settings

`permissionMode`, `maxTurns`, `sendScreenshotsToModel`, `systemPromptExtra`, `theme`, `textSize`, `autoTitles`, `keychain` (see [Keys in the Keychain](#keys-in-the-keychain)), `autoCompact`, `compactThreshold`, `compactBeforePriceStep`, `pruneToolResults`, `toolSet`, `toolActivity`, `thinking` (see [Thinking](#thinking)), `notifications`, `keepAwake`, `historyTrashDays`; the `ollama` block (`baseURL`, `model`, `numCtx`, `think`), the `portkey` block (`baseURL`, `apiKey`, `model`, `virtualKey`, `provider`, `providerApiKey`, `configId`, `contextWindow`), `dreaming` (`daily`, `time`, `mode`, `skills`, `mods`, `memory`); `browser` (see [The browser](#the-browser)); in your own file `network` (see [The network](#the-network)); `env`; `hooks`, commands run before and after the agent acts, in Claude Code's format (a project's run only once you trust its file; see [hooks.md](hooks.md)), and `disableAllHooks`; and in your own file `workingDirectory`, the folder the app opens in. The schema has the allowed values of each.

What a project's file may set of these: [above](#what-a-projects-file-may-set).

`textSize` (90, 100, 110, 125 or 150, default 100; yours alone): how large the window's text is, in percent. Settings → Appearance → Text size and `⌘+` `⌘−` `⌘0` are the same thing. Set in a settings.json it is locked there, and the keys count until the app is started again. See [Text size](reference.md#text-size).

`toolConcurrency` (1 to 10, default 4): how many read-only tool calls of one reply run at the same time; `1` runs every call one after another. See [latency.md](latency.md).

`goalMaxChecks` (1 to 1000, default 25): how many checks in a row may send the agent back to work toward a `/goal` before it is paused and waits for you. See [Goals](reference.md#goals).

`guards` (`continuations`, 0 to 20, default 2; `repeatWarn`, 2 to 50, default 3; `repeatStop`, 3 to 50, default 5; in your own file only): how often a reply cut at the output limit is continued, and after how many identical calls in a row with the same result the agent is told to try something else and then stopped. See [Retries](reference.md#retries).

`limits` (`usd`, `tokens`, both off unless set; yours alone): what one request may cost, its sub-sessions included, before it stops and waits for you, e.g. `"limits": { "usd": 5 }`, or in Settings → General. A project's file may not set it, only lower `maxTurns`, the model calls of a request. See [A spending limit](reference.md#a-spending-limit).

`audit.off` (default `false`; in your own file only): `true` keeps no [audit log](records.md#the-audit-log).

`retention` (in your own file only; default: everything is kept): after how many days [things go](records.md#how-long-things-are-kept): `sessionsDays`, `trashDays` (which is `historyTrashDays`), `runsDays` and `auditDays`.

`telemetry` (`endpoint`, `headers`; in your own file only; default: off): a server of yours that gets the runs, model calls and tool calls as numbers, in OpenTelemetry's format. See [telemetry.md](telemetry.md).

`costCode` (a label of up to 64 letters, digits, spaces and `. _ / : # -`; default none): what the model calls are counted under in the [usage totals](records.md#usage), as `"costCode": "ACME-12"` in the file of a customer's project.

`skillsOff` (a list of names, default none): skills that are turned off, as with the switches in Settings → Skills. See [skills.md](skills.md#turning-a-skill-off).

`tools.off` (a list, default none): tools the agent goes without, as in `"tools": { "off": ["browser_*", "WebSearch", "mcp__github"] }`. An entry is a tool's name ([the tools](reference.md#tools); Claude Code's names work too), a pattern with `*`, or an MCP server. The model is not told of these tools, so they cost no tokens, and a call to one by name does not run. It holds in every session, sub-sessions and custom agents included; a change counts from your next message. Settings → Tools has a switch for each, which writes this list ([customize.md](customize.md#tools)). To refuse only some commands or files, write a [deny rule](reference.md#permission-rules).

`hooksOff` (a list of names, default none; in your own file only): hooks that are turned off, as with the switches in Settings → Hooks, e.g. `["PreToolUse(Bash) ./check.sh"]`. See [hooks.md](hooks.md).

`flowsOff` (a list of names, default none): flows that are turned off, as with the switches in Settings → Flows. See [flows.md](flows.md#in-settings).

`agentsOff` (a list of names, default none): custom agents that are turned off. `agentModels` (names to `"<provider>:<model>"` or `"inherit"`, in your own file only): the model each one runs on, whatever its file asks for. Both as in Settings → Agents. See [agents.md](agents.md#settings--agents).

`models` (in your own file only): a model of its own, usually a smaller one, for the calls the app makes beside a session's replies: `compaction` (the summary of a long conversation), `title`, `goal` (the check of a [goal](reference.md#goals)), `commit` (the message suggested in the Diff pane) and `report` (what a merged sub-session or fork did). Each is `"<provider>:<model>"`, with the name of a provider you have set up:

```json
{ "models": { "compaction": "anthropic:claude-haiku-5-5", "title": "ollama:qwen3:8b" } }
```

Without one, or when it cannot be used, the session's own model does it; Settings → Developer → Configuration files says what is wrong. A summary reads no more of the conversation than fits the window of the model that writes it. That model's service gets the conversation, so a project's file may not set this.

`subagents` (in your own file only): the limits on [sub-sessions](reference.md#sessions) and their permission mode, as in Settings → Agents → Advanced. `maxRunning` (1 to 12, default 4): how many of one session run at the same time. `maxChildren` (1 to 100, default 12): how many one session may start in all. `maxDepth` (1 to 4, default 2): how deep they nest; with `1` a sub-session starts none of its own. `maxTotal` (1 to 12, default 6): how many sessions run at the same time in the whole app, yours included. Every running session makes its own requests, so higher numbers cost more at once. `mode` (`plan`, `ask`, `acceptEdits`, `auto` or `bypass`, default `""`: that of the session that starts one): the [permission mode](agents.md#permission-mode) they start in.

`voice` (in your own file only): `provider`, the name of the provider that writes down what you say in the chat bar (default `""`: off), and `model`, its speech-to-text model (default: the service's usual one), as `"voice": { "provider": "openai" }`. See [Voice input](reference.md#voice-input).

`flows.limits` (in your own file only; default `{ "usd": 5, "minutes": 60 }`): where a run of a [flow](flows.md#limits) stops and asks, for what its file leaves out; `tokens` too, if you want.

`flows.signers` (in your own file only; default none): which accounts may sign as what in a flow, as `"flows": { "signers": { "finance director": ["mriedel"] } }`: the word the flow has after `person:`, and names as `id -un` prints them. `"*"` is for every other word ([who may sign](flows.md#who-may-sign)).

`worktrees.setup` (a command, default none): runs in each new git worktree before the session's first message there, as `"worktrees": { "setup": "npm ci" }`. In a project's file it counts once you trust the file, which names it; `/worktree setup` wins over both files ([worktrees](reference.md#git-worktrees)).

`timingLog` (on unless set to `false`; `SILO_TIMING=1` in the environment forces it on) appends each run's timing, numbers only, to `timing/timing.jsonl` in the app's data folder; `/timing` shows the last run's without it, and `/report` the whole session's from its history log. See [latency.md](latency.md).

## For coding agents

You are setting up Silo Harness for the person you work with. Do it with the `silo` command; edit `~/.silo-harness/settings.json` by hand only if the command is not available, and then keep every key that is already in the file.

1. Find the command. In order: `silo` on the PATH; `/Applications/Silo Harness.app/Contents/Resources/bin/silo`; in a checkout of the repository, `node bin/silo.js` after `npm run build`. Check it with `silo --help`.
2. See what is there: `silo doctor --json` and `silo provider list --json`.
3. Add the provider the person asked for, with the type from the table in [Providers](#providers) (use `openai-compatible` with `--base-url` for anything else) and the model they want:
   `silo provider add openrouter --type openrouter --model anthropic/claude-sonnet-4.5 --use --json`
4. The key. Ask the person; never invent one. If it is already in an environment variable the app can see, name it with `--key-env VAR`. Otherwise have them store it without showing it to you: they run `silo provider add … --key-stdin --replace` themselves and paste the key at the prompt, or put it in the `env` block of `~/.silo-harness/settings.json`. Remember that the app opened from the Dock does not see variables exported in a shell profile.
5. Check it: `silo provider test --json`. `"ok": true` with the model and the time means the app can use it. Otherwise the `error` says what the service answered (a refused key, an unknown model, an unreachable address); fix that and test again.
6. Tell the person what you set: the provider name, the model, and that the app has picked it up already (it re-reads the file within a second).

Never:

- put a key in a project's `.silo-harness/settings.json`, in a repository, in a commit, or in any file other than the person's own `~/.silo-harness/settings.json`;
- pass a key as a command-line argument, or print, echo or log one (no `cat ~/.silo-harness/settings.json` when it holds keys: use `silo config get` and `doctor`, which never show them);
- invent a base URL for a service: use the type, or the URL the person or the service's documentation gives;
- edit `config.json` while the app is running (the window owns it), or remove keys you did not add.
