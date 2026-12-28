# Spaces: one closed place per customer

When you work for several customers, a space keeps each one apart: a window of its own, with its own sessions, memory, keys, sign-ins, approvals and settings. In a meeting, only this customer is on screen. Without a space, Silo is as it always was.

## Making one

**File → New space…** asks for a name and a colour, and opens the space in a window of its own. Its name stands in the title bar with a small dot in that colour, and in the Dock icon's menu. **File → Open space** lists them all; one that is open comes to the front. The same from the command line:

```sh
silo space new acme --colour blue --git "Ada Lovelace <ada@acme.example>"
silo --space acme                     # opens its window
silo --space acme run "fix the test"  # any command, in the space
```

`silo .` needs no `--space`: a folder that one space has worked in opens in that space's window ([details](configure.md#open-a-folder)).

A name has letters, digits, `-` and `_`. In a terminal the space's window opened, `silo` is in the space by itself (`SILO_SPACE`). A command Silo prints there for you to paste has the `--space` in it, so it works in any terminal.

A new space is empty. Set up a provider and a key in it, as at the first launch, and open the customer's project; until then it works in a folder of its own.

## What is apart

Each space is a folder, and its window is a process of its own that reads only that one:

| In `~/.silo-harness/spaces/<name>/` | What |
| --- | --- |
| `space.json` | The space itself, below |
| `settings.json`, `SILOHARNESS.md`, `skills/`, `agents/`, `prompts/`, `mods/`, `plugins/`, `flows/`, `cases/` | As in `~/.silo-harness`, for this space only |
| `data/` | Sessions, history, the browser's profile (cookies, sign-ins), MCP and ChatGPT sign-ins, learned approvals, trusted projects, dreams, scheduled tasks |
| `Silo/` | The folder a session starts in when you chose none |
| `tmp/` | Long command output, removed after a day |

Its keys are in the Keychain under its own name, "Silo Harness (acme)". A key, an approval or a trusted project of one space counts in no other. Scheduled tasks and dreams run while the space's window is open.

`space.json` is yours to edit; it counts from the next start of the space:

```json
{
  "name": "acme",
  "colour": "blue",
  "git": { "name": "Ada Lovelace", "email": "ada@acme.example" },
  "useMine": ["skills", "agents"]
}
```

- **`colour`**: `grey`, `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple` or `pink`.
- **`git`**: whose name commits made in the space carry, yours from the Diff pane and the agent's, on another machine too. No repository's config is changed. Without it, what git is set to.
- **`useMine`**: which of your own the space also reads from outside it: `skills`, `agents`, `instructions` and `mcp` (your MCP servers; you sign in to each again here). None by default, so your own `~/.claude` and `~/.agents` are not read either; the rules in `~/.claude/settings.json` never are, as those in your settings.json are not. The box in **New space…** sets the first three. Your changes to the [system prompt](configure.md#the-system-prompt) are never read here.

The agent does not reach from one space into another. What would do so asks you each time ("Belongs to another space"), in every mode but Bypass, with Allow and Deny only: no rule, hook or earlier answer opens it. `silo run` refuses it. That is:

- a folder another space has worked in, wherever it is: see below;
- a file tool or a command that names another space's folder, also through a variable the command sets, a pattern (`[[:alpha:]]paces`), the folder it is told to work in (`env -C`, `git -C`, `GIT_WORK_TREE`), what the line gives it to read (`xargs cat <<< …`), or one nobody can tell below `~/.silo-harness`. A list in a file (`xargs cat < list`) is only seen when it runs: such a command asks as any other does, and goes to Auto mode's check;
- a command that takes a folder above them whole: `tar`, `cp -r`, `grep -r`, `find`, `git add -A` or `git grep --no-index` on `~/.silo-harness` or your home folder. `ls ~/.silo-harness` does not ask;
- the `silo` command told to work in another space, or in none from inside one: `--space`, `SILO_SPACE`, `silo space show`, `open` and `remove`. `silo space list` does not ask.

Words alone do not count: a commit message, what `grep` looks for, or an `echo` whose text is only shown or kept.

What runs outside every space is held the same way from all of them.

**The customer's project is the customer's.** A space writes down each folder its sessions work in; `silo space show` lists them. Reading, searching or writing there asks in every other space, and in a session outside all of them, where the card also names the space.

- A folder that two spaces have worked in belongs to both, and asks in neither. So to use one in this space too, open it here once. The same goes for a session outside every space that works in the folder itself.
- The deepest folder counts. When acme works in `~/work/acme`, it is acme's alone, also for a space that works in `~/work`.
- A search with the file tools from a folder above leaves the other's files out and says so. A command that takes the folder above whole (`grep -r x ~/work`, `tar`, `cp -r`) asks.
- The home folder, Desktop, Documents, Downloads and the temp folder are too wide to be one customer's: work in them, or beside a project, belongs to nobody.

A variable that the `env` or `network` block of a space's `settings.json` sets, such as a key, is there for every program started in the space. `silo` takes them out again when it is started from there for another space, for none, or to open another window; `SILO_SETTINGS_ENV` holds their names, each with a hash of its value. One that a script or your shell's profile has set to something else since is yours, and stays. Only what no program runs without stays, such as `PATH`.

## What is not apart

A space is not a wall between programs. All spaces belong to the same macOS user, so a program you allow to run can read the other spaces' folders and projects, and ask the Keychain for their keys. On a Mac, commands in the [shell sandbox](reference.md#the-shell-sandbox) cannot. When a customer requires more, use a macOS user or a Mac for them.

[Your organisation's settings](enterprise.md) hold in every space, over the space's own.

Also shared, because they are the Mac's: your shell's start-up files and what they set, `~/.gitconfig` and Git's sign-ins, `~/.ssh`, programs such as `aws` or `gh` with their own sign-ins, the clipboard and the Downloads folder.

What you send to a model goes to the provider the space uses. Give each space its own key, and the provider's bill is apart too.

## What a customer cost

```sh
silo space cost --month 2026-11
silo space cost acme --json
```

A line for each space, for the month you bill; without `--month` it is this one, and `--json` is for a program. The dollars and tokens are those of the space's [usage totals](records.md#usage), an estimate from the prices known when each call was made; calls without a price are named. The runs are those in its [audit log](records.md#the-audit-log), without sub-sessions; `–` when there is no log of that month. A space that was removed is not in it: print it before.

## Removing one

```sh
silo space remove acme --receipt acme-removed.json
```

It lists what the space holds (sessions, keys and sign-ins by name, settings, size, runs of flows with how many wait for a signature and how many were signed, days of its records) and asks. Then its keys and sign-ins are deleted, those of its Browser pane too, and its folder goes to the Trash. A key that is in its settings files and not in the Keychain (from before keys moved there, or with `"keychain": false`) is taken out of them first, and so are the headers, variables and addresses with a password of its servers and providers; the receipt names each by its field. A settings file that cannot be read goes as it is: the list and the receipt say that keys in it may still be in the Trash. A space whose window is open, or that a `silo run` works in, is not removed. On an older macOS, whose command line has no Trash, the folder waits in `spaces/.removed` until the app is next open; the receipt says so.

**Its records go with it.** The space's [audit log and usage totals](records.md) are in its folder, and so are its [runs of flows](flows.md#the-record-of-a-run) with what somebody signed. Where [your organisation](enterprise.md) keeps the audit log on, the log stays: before anything is deleted it is moved to `audit/spaces/acme-2026-12-26/` in the [data folder](reference.md#configuration) outside every space, by the space's name and the day. The list and the receipt say so, `silo audit --removed acme` prints it, and `silo audit` checks it with your own. If it cannot be moved, nothing is removed. What you want to keep, write out first:

```sh
silo --space acme audit --json > acme-audit.json
silo --space acme usage --since 3650d --csv > acme-usage.csv
silo --space acme flow record --all acme-flows
```

The last one writes the record of every run of a flow into the folder `acme-flows`, a file for each: what was done, and who signed what.

**When something cannot be deleted**, such as a key while the Keychain is locked, the command says so and ends with exit code 1. The space is still there: run the command again when the Keychain is open. The same holds for a removal that was cut off. What the first try had deleted is kept in a list until then, so the receipt of the second has all of it, and says which of it went when.

The receipt says what was removed and when, how many runs of flows went with it and how many of them were signed, as JSON a person can read. It also says what was not: your projects in other folders, and what model providers and other services keep. Your own audit log, the one outside every space, gets a line with your user name, the time and the receipt's SHA-256: `shasum -a 256 acme-removed.json` shows whether a receipt is the one that was written.

| Command | |
| --- | --- |
| `silo space list` | Every space, with its plugins and their versions; `*` marks the one you are in |
| `silo space show [<name>]` | What one holds |
| `silo space cost [<name>] [--month 2026-12]` | What each came to in a month (this one without `--month`): runs, model calls, tokens and dollars, to bill by |
| `silo space new <name> [--colour C] [--git "Name <address>"] [--mine skills,agents,instructions,mcp]` | Makes one |
| `silo space remove <name> [--receipt <file>] [--yes]` | Removes one; `--yes` without asking |
