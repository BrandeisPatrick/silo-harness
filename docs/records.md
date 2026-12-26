# Records

What Silo keeps of the agent's work beside the conversations. Everything here is on your Mac, in the app's data folder; nothing of it is sent anywhere. To have numbers on a server of yours, see [telemetry](telemetry.md).

## The audit log

A line for each thing that was done, and what allowed it. It is on from the start, small, and separate from the conversations: deleting a session leaves its lines.

```bash
silo audit --from 7d
```

```
2026-12-25 14:12:46  6ee70714  app       run started: /Users/me/project, ask mode, claude-sonnet-4.5 at openrouter.ai
2026-12-25 14:12:46  6ee70714  app       read_file src/login.ts: allowed by the mode (ask)
2026-12-25 14:12:49  6ee70714  app       bash npm test: allowed by the rule Bash(npm test:*)
2026-12-25 14:13:02  6ee70714  app       bash git push: allowed by a person on the phone
2026-12-25 14:13:04  6ee70714  app       run ended: done, 4 model calls, 3 tool calls, 18230 tokens, $0.06, 18.4 s
```

**What is in it:**

| Line | What it says |
| --- | --- |
| A run starts, ends | The folder, permission mode, model and its host; why it ended, how long it took, calls, tokens and cost. |
| A tool call | The tool and what it was about: a path, a host or a command. Whether it was allowed, and by what: the mode, a rule (its text, and the plugin it came with: `Bash(npm test:*) of the plugin acme-kit`), a hook (its name), Auto mode's check, the sandbox, an earlier answer, or a person, in the window, on the phone or in an editor. Where [your organisation](enterprise.md) said yes or no, or had you asked, it says so with the key and the entry of its file (`permissions.deny: Bash(curl:*)`). |
| A changed mode, setting or rule | What it was and what it is now. |
| Trust given to a project's file, MCP server or flow | The folder and what was trusted. |
| A key added or removed | Its name, never the key. |
| Plugins and MCP servers | Added, removed, on, off; updated or rolled back, with both versions (`rolled back from 0.1.2 to 0.1.1`) and the commit; each value of a plugin's settings you [said yes to](plugins.md#what-needs-your-yes). |
| Remote control | A new link, and each address that connected with it. |
| A flow's signature | The step, the plugin the flow is from with the version the run goes by (`plugin` in JSON and CSV; the start of each step and a run that went have it too), approved, sent back, let through (they went on without [what could not be done](flows.md#what-could-not-be-done), or with what a check refused), or refused when the account [may not sign](flows.md#who-may-sign), and where: in the window, on the phone or on the command line. One that a [case](cases.md) gave in its copy says "approved by the case" (`from`: `case`): nobody signed. |
| A session deleted, restored, or removed for good | Its id. |
| A [space](spaces.md#removing-one) removed | In the log outside every space: its name, and the SHA-256 of the receipt when one was written. Where your organisation keeps the log on, also where the space's own log went and the hash of its last line. |
| What went for its [age](#how-long-things-are-kept) | How many sessions, runs and days of this log. A run of a flow has a line of its own: its name, whether somebody signed in it, let something through or sent it back, and why it went. |

Each line also has the time, your account's name on this Mac, Silo's version, and whether it came from the app, `silo run`, `silo cases`, `silo acp` or the `silo` command. The same change can have two lines, when the `silo` command makes it while the app is open.

**What is not in it:** prompts, answers, file contents, search words, session names. Keys and tokens in a command are hidden where Silo recognises them, so do not write a password into a command.

**Of a command** the line has what ran, also a script on the lines after it (`bash <<EOF`, `crontab - <<EOF`, `kubectl apply -f - <<EOF`). The text of a here-document is left out only where the command shows that it is stored, in a file, a commit or a message, and nothing later in the command starts it or a program that reads such files: `cat > notes.md <<EOF` alone, but not with `make` after a `Makefile`, and not where the file's name is in a variable. Everything else is told. Of more than 600 characters the middle is left out. Then the line ends with `[1290 of 1502 characters left out, SHA-256 of the whole 3fa8…]`: with the command from the conversation you can check that it is the same one (`printf %s '…' | shasum -a 256`). The hash is of the text with its secrets hidden as in the line, so nobody can try passwords on it.

**Where:** `audit/` in the [data folder](reference.md#configuration), a file for each day (in UTC) with a JSON object per line, readable by you only. Files are kept, or go after as many days as you [set](#how-long-things-are-kept); a full reset moves them to the Trash with everything else.

**Each line carries the hash of the line before it.** `silo audit` checks them all: a line that was changed, removed or put in between is said on standard error, and the exit code is 1. So are lines missing at the beginning: when `auditDays` removes old days, a line says where it cut the log (`cut`, the hash of the last line that went), and nothing else explains a beginning that is gone. Lines that were changed or missing among those old days are counted in that line, so the check goes on saying so. Files you delete by hand show as missing too. This shows tampering; it does not prevent it. Whoever can write to your files, a command the agent runs among them, can also work out new hashes, and lines cut off the end leave no trace. Where that matters, copy the files somewhere else as they are written.

**What it cannot see:** a change made to a settings file while neither the app nor the `silo` command runs, and what a program started by a command does on its own.

**If it cannot be written** (a full disk), you are told once and the work goes on. The lines wait and are written when there is room again; if too many had to be given up, a line says how many.

**Print it:**

| | |
| --- | --- |
| `silo audit --from 2026-12-01 --to 2026-12-07` | Some days. A time (`2026-12-01T09:00`) or how long ago (`7d`, `12h`) works too. |
| `silo audit --session 6ee70714` | One session and all it started, and what those started. |
| `silo audit --removed acme` | The log of a [removed space](spaces.md#removing-one), where your organisation keeps the log on. The logs kept so are in `audit/spaces/`; `silo audit` names them and checks them too, their end as well. |
| `silo audit --csv > audit.csv` | For a spreadsheet. |
| `silo audit --json` | For a program. |

**In a script:** `silo run`, `silo cases` and `silo acp` write the same lines. `silo run --audit run.jsonl` also puts this run's into a file of its own, for a CI job to keep; the [GitHub Action](github-action.md) has it as the output `audit`.

**Turn it off** in your own `settings.json`: `"audit": { "off": true }`. A project's file cannot, and you cannot where [your organisation](enterprise.md) keeps it on: then a full reset leaves it too.

## How long things are kept

Nothing goes by itself unless you say so, but for the trash, which keeps a deleted session for 30 days, and the runs of scripts and editors, of which the newest are kept. In your own `~/.silo-harness/settings.json`:

```json
{ "retention": { "sessionsDays": 90, "trashDays": 30, "runsDays": 30, "auditDays": 730 } }
```

| Setting | What goes after so many days | Not set |
|---|---|---|
| `sessionsDays` | Sessions nothing was written in, with their sub-sessions, to the trash. They come back from Settings → History | Kept |
| `trashDays` | What is in the trash, for good; `0` deletes at once. The same setting as `historyTrashDays`, over which it goes | 30 days |
| `runsDays` | Runs of `silo run`, conversations of `silo acp`, results of [`silo cases`](cases.md#what-is-kept), and runs of flows that are over, for good. With it the days decide, not the number | The newest 50, 200 and 300, and all of the app's flows. Of the runs of `silo run --flow` also every one that waits, or that somebody signed or sent back: such a run never goes because there are many |
| `auditDays` | Days of the audit log, and the kept log of a removed space once its last day is that old | Kept |

A session stays, however old, while it runs or is on screen, while a scheduled task goes on in it, while a dream in it has proposals for you, and while a flow that waits for somebody needs it. A run of a flow that is not over stays too. The usage totals stay: they are numbers.

It is done shortly after the app opens and once a day; `silo run`, `silo cases` and `silo acp` do it as they start, for runs and the log only. The audit log gets a line with how much went, one for each run of a flow, and one more when days of its own go; when that one cannot be written, those days stay. A project's file may not set any of it. [Your organisation's](enterprise.md#what-to-set) number is the most for sessions, trash and runs, and the only one for the audit log.

## Usage

What the model calls came to: tokens, and dollars where the price is known. Settings → Usage shows the last 7 and 30 days by project and by model, and **Export CSV** saves the days it shows. In a [space](spaces.md) these are the space's calls alone, and the heading says its name. The command has more:

```bash
silo usage --since 30d --by project
silo usage --since 2026-12-01 --csv > december.csv
```

- **What counts:** every call the agent makes, its safety checks, titles, summaries, goals and commit messages, and mods' calls, in the app, in `silo run`, in `silo cases` and in an editor's panel. Not counted: the provider test in Settings, and calls whose provider reports no tokens.
- **When:** as each call is made, with the [price](configure.md#prices) known then. Deleting a session or changing a price later does not change it, and calls made before this existed are not in it.
- **Without a price:** those calls are counted and named, and are not in the dollars. That is every call on a ChatGPT plan, and a model you have set no price for.
- **By what:** `--by project`, `model`, `day`, `purpose` (`turn`, `check`, `title`, `compaction` …) or several with commas. A session in a git worktree counts for its project. `--csv` without `--by` has them all.
- **A label for invoices:** `"costCode": "ACME-12"` in a project's `.silo-harness/settings.json`, once you [trust it](configure.md#trusting-a-projects-file), or in your own. It is a column of its own in the CSV.

**A file that cannot be read**, after a crash or an edit by hand, is named by `silo usage`, which then ends with exit code 1, and on the Usage page: its calls are not in the numbers. Silo writes nothing over it; the next call that day sets it aside as `<day>.unreadable-…` and starts a new one.

It is kept in `usage/` in the [data folder](reference.md#configuration), a small file for each day (where you are) with folders, model names and numbers. The dollars are an estimate; the provider's bill is the truth.
