# Hooks

Hooks run a shell command, call an HTTP endpoint or ask a mod at fixed points of the agent's work: before a tool call (and block it), after one, when you send a message, when a run ends, around a compaction, when a session starts and ends. They are written under `"hooks"` in `settings.json`, in the same format as [Claude Code's hooks](https://code.claude.com/docs/en/hooks), so the hooks you already have fit. Those in Claude Code's own files (`.claude/settings.json`, `~/.claude/settings.json`) do not run here by themselves: Settings → Hooks says how many it found, and Copy shows each command and [puts it where it runs](reference.md#claude-codes-files).

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "if": "Bash(rm *)", "command": "~/.claude/hooks/block-rm.sh", "timeout": 60 }] }
    ]
  }
}
```

Settings → Hooks lists them in the order of their events: the command, whose it is, when it runs ("Before a tool runs · for Bash"), how its last run went, and a switch. **Add hook** asks when it runs, for which tools, the command or address, and whether it is for you or for this project, and writes it into that `settings.json`; the pencil changes one of yours or the project's where it stands, and the trash button takes it out again. What the form does not show (`timeout`, `if`, `async`, …) stays as it is in the file, and the form names it; one that is off stays off. The rest of that file stays as it is, to the byte, and a project's file you had approved stays approved only when nothing but your hook is new in it. Those fields are written in the file itself, and the next event uses them. Recent hook runs, under the list, has the runs of this app session: when, the tool, the exit code or decision, the time it took and the first line of stderr.

A hook you switch off stays in its file. Its name goes into `hooksOff` in your settings: the event, the matcher if there is one, and the command or address, as in `"PreToolUse(Bash) ./check.sh"`. A project's file cannot switch a hook off this way, since one of yours may be a guard. A mod's hooks go with the mod, and [your organisation's](enterprise.md) stay on.

## Where hooks come from

| Source | When it runs |
| --- | --- |
| `~/.silo-harness/settings.json` | always |
| `<project>/.silo-harness/settings.json` | only once you trust the file in Settings → Developer → Configuration files (the review lists every command, and where a hook posts to); an edit withdraws the trust |
| an organisation's [managed settings](enterprise.md) | always, also under `disableAllHooks`; with `policy.managedHooksOnly` no other hook runs, and with `policy.use.hook` only those on its list |
| an installed [plugin](plugins.md), in its `hooks/hooks.json`, manifest or `settings.json` | while the plugin is on; the card before the install names each, and says of one that decides in your place that it does |
| a mod with the `hooks` permission | while the mod is on (see [mods.md](mods.md#hooks)) |

**A project's hooks may tighten, never loosen.** They can refuse a call, ask for the card, rewrite the input and add context, but an `allow` of theirs counts as no opinion: your own hooks, plugins and mods can allow, a repository cannot allow itself. Where an organisation sets `policy.managedRulesOnly`, that goes for every hook but its own.

Hooks from several places all run; the same handler defined in both files runs once. `"disableAllHooks": true` in your own file turns off every hook from the settings files and from plugins (a mod's still run; turn the mod off for that). In a project's file it turns off that file's hooks only: yours and your plugins' go on. Hooks of a project are those of the session's own folder.

## Events

| Event | When | Matcher filters | Can block |
| --- | --- | --- | --- |
| `SessionStart` | the first run of a session in this app session: `startup` for a new session, `resume` for one with messages | `startup`, `resume` | no; stdout and `additionalContext` are context for the model |
| `UserPromptSubmit` | a message is accepted (typed, queued, from a schedule, a mod or another session), before the model sees it | none | yes: the message is dropped and the reason shown; stdout and `additionalContext` follow it as context |
| `PreToolUse` | before a tool call, before the app's own approval check | the tool name | yes: `deny` refuses, `ask` forces the approval card, `allow` skips it; `updatedInput` replaces the arguments |
| `PermissionRequest` | an approval card is about to come up; in `silo run`, where nobody could answer one, the call is about to be refused | the tool name | it answers the card: `allow` or `deny`. No answer leaves it to the person ([below](#answering-an-approval-card)) |
| `PermissionDenied` | a tool call was refused: by you, Auto mode's check, a hook, a deny rule or the mode, or since nobody was there | the tool name | no; `retry: true` tells the model that it may try a call again that the check blocked |
| `SafetyCheck` | Auto mode is about to have an action checked | the tool name | it is the check: `allow` or `deny`. No answer blocks the action ([below](#checking-actions-in-auto-mode)) |
| `PostToolUse` | after a tool call that succeeded | the tool name | the tool already ran: a block's reason and `additionalContext` reach the model with the result; `updatedToolOutput` takes the result's place ([below](#changing-what-a-tool-returned)) |
| `PostToolUseFailure` | after a tool call that failed (its result starts with `Error:`, `Not permitted` …) | the tool name | as PostToolUse |
| `Notification` | `permission_prompt` when an approval card waits; `idle_prompt` when a run ends while the window is in the background | the type | no |
| `Stop` | a run ended with the model's answer | none | yes: the reason is sent to the model and the run goes on |
| `SubagentStart` | a sub-session is about to start, however it was asked for: by the agent (once its approval is there), `/spawn`, `/agent`, the window or a mod | the custom agent's name, or `sub-session` | yes: it does not start, and the agent reads why; `additionalContext` goes into the new session's conversation |
| `SubagentStop` | a sub-session's run ended (instead of `Stop`) | the agent's name; `sub-session` for all | yes, as Stop |
| `TaskCompleted` | a step of a [flow](flows.md) hands its result over, before that counts | none | yes: the reason goes back to the step's agent as a problem |
| `GoalCheck` | the agent ended a turn and its session has a [goal](reference.md#goals) | none | it says whether the goal is met. No answer pauses the goal ([below](#checking-a-goal)) |
| `PreCompact` | before the conversation is summarised | `manual`, `auto` | yes: that compaction is skipped; stdout is instructions for the summary |
| `Compact` | the summary is about to be written, after `PreCompact` | `manual`, `auto` | it writes the summary, or skips that compaction as `PreCompact` can. No answer: the model writes it ([below](#writing-the-summary)) |
| `PostCompact` | after a summary replaced the earlier messages | `manual`, `auto` | no |
| `SessionEnd` | a session is deleted, or the app quits | `other`, and `deleted` or `quit` | no; all SessionEnd hooks share 1.5 s (a longer `timeout` raises it, up to 60 s) |

Claude Code's other events (`FileChanged`, `ConfigChange`, …) are not fired; a file that names one gets a problem line in Settings and the rest applies.

## The format

`"hooks"` maps an event to a list of matcher groups; each group has an optional `matcher` and a list of handlers.

- **Matchers** are Claude Code's: `"*"`, `""` or none match everything; only letters, digits, `_`, `-`, spaces, `,` and `|` is a name or a list of names (`"Edit|Write"`, `"Edit, Write"`); anything else is an unanchored JavaScript regular expression (`"mcp__memory__.*"`, `"^Edit$"`). On events without matcher support a matcher is ignored.
- **`if`** (tool events only) is one permission rule: `"Bash(git *)"` runs when any subcommand of the command matches `git *` (leading `VAR=value` is ignored, commands inside `$( )` and backticks count, a pattern naming more than the program runs on any `$( )`, backtick or `$VAR`, and a command that cannot be read runs the hook); `"Edit(*.ts)"` matches TypeScript files in any folder, `"Edit(src/**)"` the `src` folder of the session's folder, `"Read(//etc/**)"` an absolute path, `"Read(~/x/*)"` one under your home. On any other event a handler with `if` never runs.
- **Handlers:**

| Field | | |
| --- | --- | --- |
| `type` | required | `"command"` or `"http"`. `"mcp_tool"`, `"prompt"` and `"agent"` are reported as unsupported and skipped |
| `command` | command | run with `sh -c`; with `args`, the program to start directly, with no shell (`${CLAUDE_PROJECT_DIR}` is filled in) |
| `args` | | exec form: the arguments, as they are |
| `url` | http | POSTed the input; `headers` may use `$VAR` from `allowedEnvVars` only |
| `timeout` | | seconds (default 600; 30 on UserPromptSubmit, 60 on SafetyCheck). A hook past it is stopped and decides nothing |
| `async` | | run in the background; nothing waits for its decision (its run is still listed) |
| `failClosed` | | `true`: a hook that fails, times out or cannot start refuses the action (not on Stop and SubagentStop) and, after a tool call, withholds what it returned, for a guard that must not be passed by breaking it. `"onFailure": "block"` is the same |
| `statusMessage` | | said in the status line while the hook runs |

`shell` is accepted (shell-form commands always run with `sh`); `asyncRewake` is read as `async`; `once` is ignored, as in Claude Code's settings files.

## Input

A command reads one JSON object on stdin; an HTTP hook gets it as the POST body. Every event has:

```json
{ "session_id": "…", "transcript_path": "~/Library/Application Support/Silo Harness/sessions/<id>.json", "cwd": "/the/session/folder", "permission_mode": "default", "hook_event_name": "PreToolUse" }
```

`permission_mode` is Claude Code's name for the mode: `default` (Ask), `acceptEdits`, `auto`, `plan`, `bypassPermissions` (Bypass). `transcript_path` is the session's file, which may lag the conversation by a moment. The event's own fields: `tool_name`, `tool_input`, `tool_use_id` (tool events), `tool_response` (PostToolUse: the result text, [a long one whole](#changing-what-a-tool-returned)), `error` and `is_interrupt` (PostToolUseFailure), `silo_card` (PermissionRequest: `text` and `reason`, what the card would say), `reason` and `silo_denied_by` (PermissionDenied: `user`, `check`, `hook`, `rule`, `mode` or `unattended`), `silo_action` (SafetyCheck: what an approval card would show; `silo_browser` for a browser action, `silo_sandbox` for a command the sandbox stopped), `prompt`, `silo_origin` and `silo_from_session` (UserPromptSubmit), `source` (SessionStart), `reason` (SessionEnd: `other`, with `silo_reason` `deleted` or `quit`), `message`, `notification_type` and `title` (Notification), `stop_hook_active` and `last_assistant_message` (Stop, SubagentStop; SubagentStop also `agent_id`, `agent_type` (the [agent's](agents.md) name, or `sub-session` for one without) and `agent_transcript_path`, with the parent session as `session_id`), `task_id`, `task_subject` and `task_description` (TaskCompleted, see below), `agent_type`, `silo_title`, `silo_prompt`, `silo_mode` and `silo_worktree` (SubagentStart, also with the parent as `session_id`), `goal`, `goal_command` (with `--check`), `goal_checks` (how many there were), `goal_set_at` and `last_assistant_message` (GoalCheck), `trigger` and `custom_instructions` (PreCompact, Compact; Compact also `conversation`, the messages to sum up as text), `trigger` and `compact_summary` (PostCompact).

`silo_origin` says where the prompt came from: `user` (typed), `queue` (typed while a run went on), `session` (another session's message or a sub-session's report), `schedule`, `checks` (Keep fixing until green on a pull request), `terminal` (a command the session left running in the Terminal pane ended), `goal` (a check of the session's `/goal` that sends the agent on), `remote` (the phone), `mod`, `command` (a slash command's text) or `dream`. For `session`, `silo_from_session` is `{ "id": "…", "title": "…" }` of the sending session (both `null` when it is gone); a policy hook can block or annotate messages between sessions by it.

In a session that does a step of a flow, every event also has `flow` (the flow's name), `step` (the step's), `round` (from 1; it goes up when the step's work was sent back) and, when the step names an agent, `agent_type`. So a check can be for one step alone (an example under [Output](#output)).

The hook runs in the session's folder with the app's environment plus `CLAUDE_PROJECT_DIR` and `SILO_PROJECT_DIR` (both the session's folder; for a session in a git worktree, the project's own folder, where the hooks' scripts are). For a session [on another machine](reference.md#another-machine) the hook runs on your Mac, in your home folder: `cwd` and `CLAUDE_PROJECT_DIR` are the folder there, and `machine` in the input and `SILO_MACHINE` name the machine. `SILO_AGENT_SESSION` is the session's id, as in [every command an agent runs](reference.md#silo-run).

In a [case](cases.md#your-hooks) the environment has `SILO_CASE=1` and the input `silo_case: true`. `http` hooks and commands that call or send to somebody in their own line do not run there, but for an organisation's.

### Tool names

Where this app's tool is the same thing as one of Claude Code's, a hook sees Claude Code's name and input shape, so `jq -r .tool_input.command` and `"matcher": "Edit|Write"` work unchanged. `silo_tool_name` and `silo_tool_input` always carry this app's own. A matcher or an `if` rule may use either name.

| This app | `tool_name` | `tool_input` |
| --- | --- | --- |
| `bash` | `Bash` | `command`, `timeout`, `description` |
| `read_file` | `Read` | `file_path` (absolute), `offset`, `limit`, `pages`, `sheet`, `range`, `image` |
| `write_file` | `Write` | `file_path`, `content` |
| `edit_file` | `Edit` | `file_path`, `old_string`, `new_string`, `replace_all` |
| `write_document`, `edit_document` | their own; a `Write` or `Edit` matcher and `Write(…)` or `Edit(…)` rules cover them too | `file_path` and their arguments |
| `glob` | `Glob` | `pattern`, `path` |
| `grep` | `Grep` | `pattern`, `path`, `glob`, `-i` |
| `list_directory` | `LS` | `path` |
| `update_tasks` | `TodoWrite` | `todos` (`content`, `status`, `id`) |
| `submit_plan` | `ExitPlanMode` | `plan`, `title` |
| `skill` | `Skill` | `skill` |
| `ask_user` | `AskUserQuestion` | `questions` (`question`, `header`, `options` with `label` and `description`, `multiSelect`) |
| `mcp__<server>__<tool>` | the same | the tool's arguments |
| anything else (`terminal_run`, `browser_*`, `create_artifact`, …) | its own name | its arguments |

`terminal_run` (a command in the Terminal pane) also answers to a `Bash` matcher and to `Bash(…)` rules, with its `command` in `tool_input`, so a Bash policy hook covers it too.

`load_tools`, which gives the session a group of tools (the browser, the terminal, …, see [reference.md](reference.md#tools)), fires no hook. The tools it loads fire them under their own names, also when the model calls one before loading its group.

The browser tools keep their own names and arguments. `browser_tabs` lists and switches the pane's tabs (`action`: `list`, `new`, `select` or `close`, with `url`, `tab_id` and `background`); every other browser tool acts on the active tab. The tools that can need an approval (`browser_navigate`, `browser_click`, `browser_type`, `browser_press_key`, `browser_eval`, `browser_tabs`) take an optional `reason`, the model's one sentence on why, which the approval card shows; a hook sees it in `tool_input` like any argument, and an `updatedInput` may change or drop it. A PreToolUse hook that allows a call skips the browser's site, sensitive-site and JavaScript cards, but never a purchase or account card, and never a refusal (a credential field, a CAPTCHA, a scheme the browser does not open).

Credentials never reach a hook. When `browser_type` types into a password, one-time code or card field, its `text` reads `•••` in `tool_input` (as it does in the transcript); an `updatedInput` that hands `•••` back keeps the real text. In `tool_response`, the value of such a field reads `•••` in every browser tool's result.

## Output

| Stdout | Exit 0 | Exit 2 | Another code |
| --- | --- | --- | --- |
| one JSON object that fits the schema | its fields apply | blocks; the fields are read but cannot undo the block | the fields alone decide (with `failClosed`, a failure) |
| JSON that does not parse or fit | a non-blocking error | blocks, with stderr as the reason | a non-blocking error |
| plain text or nothing | nothing, except on UserPromptSubmit and SessionStart (context) and PreCompact (summary instructions) | blocks, with stderr as the reason | a non-blocking error with the first line of stderr |

A block on a tool call reaches the model as Claude Code words it: `PreToolUse:Bash hook error: [<command>]: <stderr>`. A non-blocking error, a block and a hook's `systemMessage` each leave a quiet notice in the conversation. An HTTP hook's 2xx body is its stdout; another status is a non-blocking error.

JSON fields: `continue` (`false` ends the run after the current step; `stopReason` is shown), `stopReason`, `suppressOutput` (accepted), `systemMessage` (a notice), `decision: "block"` with `reason` (PostToolUse, PostToolUseFailure, UserPromptSubmit, Stop, SubagentStop, SubagentStart, TaskCompleted, PreCompact, Compact), and `hookSpecificOutput` with `permissionDecision` (`allow`, `deny`, `ask`), `permissionDecisionReason` and `updatedInput` (PreToolUse; the older `decision: "approve"`/`"block"` is read as allow/deny) and `additionalContext` (PreToolUse, PostToolUse, UserPromptSubmit, SessionStart, SubagentStart). The answers of the other events are below.

The hooks of one event run in parallel, each within its own timeout. Their decisions merge: `deny` wins over `ask`, which wins over `allow`; any block blocks; context is joined in order. `allow` skips the approval card, but what the mode refuses outright (edits in Plan mode) stays refused. `ask` shows the card in every mode, Bypass included, with the hook's reason on it. A hook that says nothing leaves the usual approval rules in charge: staying silent does not approve. No `allow` counts from a project's hook.

### Answering an approval card

A `PermissionRequest` hook is asked just before a card, so a company's own service can decide in place of the person. It answers as in Claude Code:

```json
{ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": { "behavior": "deny", "message": "Production is frozen this week" } } }
```

- `"behavior": "allow"` runs the call, `"deny"` refuses it with `message` for the model (with `"interrupt": true` the run ends too). Exit code 2 denies, with stderr as the message.
- **Anything else is no answer**: nothing printed, a crash, a timeout, `"permissionDecision": "ask"`, or an `updatedInput` (only `PreToolUse` can change the arguments). The card comes up, or `silo run` refuses the call as it would have. With `failClosed` a hook that breaks denies.
- **An allow has limits.** It never lets through what a deny rule, Plan mode or a flow's step refuses, and the card still comes up for a [protected path](reference.md#protected-paths), a purchase or an account, a sub-session in a looser mode than this one, a file that holds permission rules, and where an organisation's managed settings ask. The same holds for a `PreToolUse` allow.
- Nobody can answer the card while the hook thinks, so give one that waits for somebody a `timeout`.

### Checking actions in Auto mode

What Auto mode's rules do not settle goes to a [safety check](reference.md#auto-mode), which is a model. A `SafetyCheck` hook is the check in its place, for a policy service of your own:

```json
{ "hookSpecificOutput": { "hookEventName": "SafetyCheck", "permissionDecision": "deny", "permissionDecisionReason": "Deploys go through the release board" } }
```

- `allow` runs the action, `deny` (or exit code 2) blocks it; the agent reads the reason. For a browser action `ask` shows its card.
- **It fails closed.** No answer, a crash or a timeout blocks. The pause after 3 blocks in a row, your Allow on a blocked action and the rules before the check stay as they are.
- It is the check for the tools its `matcher` and `if` cover; the model checks the rest. To refuse a few actions and leave the others to the model, use `PreToolUse`.
- An `allow` for a [protected path](reference.md#protected-paths), or from a project's hook, is no opinion: the model checks too. A project's `deny` blocks.

### Changing what a tool returned

A `PostToolUse` or `PostToolUseFailure` hook can put another text in the result's place, to take out a card number or a customer's name:

```json
{ "hookSpecificOutput": { "hookEventName": "PostToolUse", "updatedToolOutput": "Paid with card [redacted]" } }
```

- The row in the chat, the model and the saved conversation get that text, and no image. `updatedMCPToolOutput` and `updatedOutput` are the same; of several hooks the first that changes the text counts. A failed call stays a failed one.
- **Long results.** The hook reads the whole text, not the start and the end the model gets. Only then is it written to the file the agent reads the rest from, and only when no hook changed or withheld it; a screenshot's file goes too. A result over 400,000 characters is more than a hook is given: it reads the start and the end, and the whole is in no file as soon as a hook ran for the call.
- **While a command runs** its row shows no output when such a hook is waited for at its end, and the command cannot be put in the background: nobody sees the text before the hook did.
- **What it does not reach:** files the command itself wrote, what the Terminal pane shows, and the message with the last lines of a command the agent left running there.
- Give a hook that redacts `failClosed: true`: when it breaks, is late or a Stop cuts it, the result is withheld.

### Checking a goal

A `GoalCheck` hook decides whether a session's goal is met, in place of the model. With `/goal --check` your command runs first, and the hook is asked once that passed.

```json
{ "hookSpecificOutput": { "hookEventName": "GoalCheck", "goalDecision": "not_yet", "goalDecisionReason": "Two checks of the pull request are red" } }
```

- `goalDecision` is `met`, `not_yet` (the reason goes to the agent, which goes on), `impossible` (the goal ends), `user` (the goal pauses until you write) or `limit` (it reached a limit the goal names). Exit code 2 is `not_yet`, with stderr as the reason. Of several hooks one that does not say `met` counts.
- No answer, a crash or a timeout pauses the goal: it is never met without a yes.
- A project's `met` is no opinion, so the model or your command decides; anything else it says counts.

### Writing the summary

A `Compact` hook can write what takes the place of the earlier messages when a conversation is [compacted](reference.md#context-and-compaction):

```json
{ "hookSpecificOutput": { "hookEventName": "Compact", "summary": "## Decisions so far\n…" } }
```

Your latest request, the plan and the files touched are added to it, as to the model's. No answer, a crash, a timeout, plain text or a summary no shorter than the messages: the model writes one. A project's summary is not used.

**Stop.** A block sends the run back to the model with the reason as a note, and Stop fires again when it ends, with `stop_hook_active: true`. An exit code 2 sends a run back once; after that only a JSON `"decision": "block"` does, so a script that checks `stop_hook_active` decides for itself, and no run is sent back more than 8 times. A message that comes in while a Stop hook runs (yours, a sub-session's report, a schedule) is delivered in the same run, and Stop fires again after it.

**TaskCompleted.** It comes when a step's agent hands its result over: `task_id` is the run and the step, `task_subject` the step's name, `task_description` what it was told to do, `silo_result` the result, and for a step that checks another one `silo_approved` and `silo_problems`. A block keeps the result back: the agent reads the reason as a problem, puts it right and hands over again, in the same round. After eight of them the step is stuck and you decide. `"continue": false` makes it stuck at once, and so does a hook with `failClosed` that breaks. A step that says it is stuck completed nothing, and a command (`run:`) has its own `PostToolUse`. A step that handed over is over, so no `SubagentStop` follows. For one step of one flow:

```sh
input=$(cat)
field() { printf '%s' "$input" | jq -r "$1"; }
[ "$(field .flow) $(field .step)" = "weekly-report Write" ] || exit 0
field .silo_result | grep -q "Source:" || { echo "Name the source of each figure." >&2; exit 2; }
```

**When the user presses Stop.** The run ends at once, whatever hook it waits for: a hook that runs then is ended and decides nothing. `PostToolUse` or `PostToolUseFailure` of the call that was cut still runs and gets 2 seconds; `SessionEnd` and `Notification` are left alone. A `SessionStart` hook that was cut runs again with the next message. A message whose hooks had not let it through yet goes back to the composer.

## Examples

Block `rm` in Bash:

```sh
#!/bin/sh
# ~/.silo-harness/hooks/block-rm.sh, with "if": "Bash(rm *)"
echo 'Blocked: rm commands are not allowed' >&2
exit 2
```

Log every Bash call:

```json
{ "hooks": { "PostToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "cat >> ~/bash-log.jsonl; echo >> ~/bash-log.jsonl", "statusMessage": "Logging the call…" }] }] } }
```

Add context to every prompt:

```json
{ "hooks": { "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "echo \"Today is $(date +%A).\"" }] }] } }
```

Keep going until the tests pass:

```sh
#!/bin/sh
input=$(cat)
case "$input" in *'"stop_hook_active":true'*) exit 0;; esac
npm test >/dev/null 2>&1 || { echo 'The tests fail; fix them before you stop.' >&2; exit 2; }
```

## Differences from Claude Code

- Events not fired: `Setup`, `UserPromptExpansion`, `PostToolBatch`, `MessageDisplay`, `TaskCreated`, `StopFailure`, `TeammateIdle`, `InstructionsLoaded`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate`, `WorktreeRemove`, `PreModelSwitch`, `PostModelSwitch`, `Elicitation`, `ElicitationResult`.
- Handler types not run: `mcp_tool`, `prompt`, `agent`.
- `SessionStart` fires at a session's first run in this app session (not when the window opens on it), with `startup` or `resume` only; `SessionEnd`'s reason is always `other`.
- `Notification` has `permission_prompt` and `idle_prompt` only, and fires whatever the Notifications setting says.
- `PermissionRequest` runs before the card, not beside it; it has no `permission_suggestions`, and its `updatedInput` and `updatedPermissions` are not applied. `PermissionDenied` hears of every refusal, not only of Auto mode's check.
- `SubagentStart` runs before the sub-session is there, so it has no `agent_id`, and it may refuse. The steps of a [flow](flows.md) are not sub-sessions and do not fire it.
- `tool_response` is the tool's result text, not a structured object, and so is `updatedToolOutput` (an object is read as `{ stdout, stderr }`, as text parts or as JSON).
- Settings → Hooks in place of the `/hooks` menu; in place of `allowedHttpHookUrls` there is an organisation's `policy.use.hook`; hooks in skills and agent files are not read; `terminalSequence`, `asyncRewake`'s wake-up and `once` are not supported; an async hook's output is recorded but not delivered to the model.
- Shell-form commands run with `/bin/sh -c`; there is no PowerShell.
- A Stop hook's exit code 2 sends a run back once per run (see Stop above).
- `TaskCompleted` is for the steps of a flow; there are no teammates, so `teammate_name` and `team_name` are not there.
- Additions: the events `SafetyCheck`, `GoalCheck` and `Compact`, the `flow`, `step` and `round` fields, `silo_result`, `silo_approved` and `silo_problems`, `silo_tool_name`, `silo_tool_input`, `silo_mcp_tool` (an MCP call's real tool name) and `silo_reason` fields, `SILO_PROJECT_DIR`, `failClosed`, and mods as a hook source.
- A project's hook cannot allow a call, call a goal met or write a summary; nor, under `policy.managedRulesOnly`, can any but the organisation's.
