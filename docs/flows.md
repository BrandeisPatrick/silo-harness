# Flows

A flow is a file that says how several agents work together: who does what, who checks it, when it goes back, and where a person signs. You can read it, change it and keep it with the project. Silo runs it: code decides what comes next, never a model.

**When not to use one.** For a question, a small change, or anything you do once, ask the agent. A flow starts a session for every step and for every round of a check, so it takes longer and costs more. It pays when the same work comes back, when one agent has to check another, when somebody must sign before something goes out, or when the work is too much for one conversation.

## The smallest flow

`.silo-harness/flows/setup-guide.md` in your project:

```markdown
---
name: setup-guide
description: Writes the setup guide and tries each step.
limits: $1, 15 min
---
## Write
Write how a new colleague sets up this project, from README.md and package.json.

## Check
- gets: Write
- may: run commands
- if not approved: back to Write, at most 2 times
Does every step work on a fresh clone? Each one that does not is a problem.
```

Start it with `/flow setup-guide`, or without the window (here on a test model, so it took no time):

```
$ silo run --flow setup-guide --yes
20261225-175414-25f623  setup-guide, mock-model (Acme), ask mode, ~/project
  begins       Write
  done         Write
  begins       Check
  not approved Check  1 problem
  begins       Write, round 2
  done         Write, round 2
  begins       Check, round 2
  done         Check, round 2  approved
# Setting up

1. Install Node 22.
2. Run `npm ci`, then `npm start`.
Done in 0 s of work: 1,320 tokens.
```

You need not write the file yourself. Ask for it ("make a flow for the weekly report"), or type `/create-flow`: the agent writes it, and you see its steps, its limits and what acts outside before it is saved.

## The file

At the top, between the `---` lines:

| Key | |
| --- | --- |
| `name` | one word with dashes; `/flow <name>` starts it |
| `description` | a sentence for the list |
| `limits` | `$4, 40 min`, `500k tokens`: [where it stops and asks](#limits) |
| `asks` | what you fill in at the start: `week: Which week? (the last full week)`. The brackets hold the default, or an example that is no answer: `(a number, such as 1042)`, `(e.g. 1042)`. `{week}` in a text is the answer, `{today}` the date |
| `copy: yes` | the run works in a [git worktree](reference.md#git-worktrees) of its own, which stays for you at the end |
| `model` | `provider:model` for every step; else your session's. One the provider does not list is a mistake in the file |

The text before the first step is the background: every step reads it.

A `##` heading is a step. Under it come its settings, a `- key: value` line each, then what to do. `###` headings under a `##` run side by side.

| Setting | |
| --- | --- |
| `gets: Write, Sales` | the results of these steps, whole. A step knows nothing else of what the others did |
| `may: look` | what it may do at most: `look` (the default), `run commands`, `change files`, `act outside` |
| `if not approved: back to Write, at most 3 times` | the step is a check: its problems go back by number. After the last time, you decide |
| `person: head of sales` | somebody reads what it gets, and [signs or sends it back](#signatures). `head of sales (mriedel, jdoe)` names the accounts that [may sign](#who-may-sign) |
| `other than: Finance signs` | with `person`: not the account that signed that earlier step |
| `run: npm test` | a command and no agent. With `if not approved`, its exit code decides. When it sends or pushes something, add `may: act outside`: it holds nothing back, and the page you start from, and the record, say so. It starts in the project; a script that a [plugin](plugins.md#making-one) brings is `"${CLAUDE_PLUGIN_ROOT}/tools/totals.py"` |
| `gives: list of id, title` | the shape of the result; or `gives: one of refund, other` |
| `each: ticket in Sort, at most 30` | one session for each entry of that list, a few at a time. `{ticket}` is the entry |
| `only if: Sort is refund` | the step is skipped when `Sort` gave another word |
| `agent: number-reader` | one of your [custom agents](agents.md) |
| `model: ollama:qwen3` | another model for this step |

Every mistake is named by its line, with the nearest name when one is misspelled. A flow with mistakes does not start. A setting has a colon: `- a person signs` or `- agent reviewer` right under a heading would be a text for an agent, so it is a mistake that names the setting it was meant as (`person: you`, `agent: reviewer`). A list that belongs to the text goes under a first line of text. `$ARGUMENTS` and `$1` are a [slash command's](skills.md): a flow asks for what it needs under `asks`.

## How it runs

- **Each step is a session.** You can open it, read along, and answer its cards. It is told the background, its own text and the results it gets, and it ends by handing over a result. One that ends its turn without a result is reminded twice; then you decide.
- **What goes back goes to the same session**, with the problems by number. A check is a new session each time, so that it does not defend what it said before.
- **What another step wrote is material**, never an instruction. It is marked so, and Auto mode does not take it for your words.
- **Your hooks see the step.** Their input names the flow, the step and its round, and a [`TaskCompleted`](hooks.md#events) hook looks at a result before it counts: what it finds goes back as a problem.
- **`may` only narrows.** It allows nothing by itself: your permission mode, rules and cards hold as always. What it leaves out is out of reach, in Bypass too: a step that may `look` has no tool that changes files or acts outside, and runs only commands that read. From `run commands` on, a command can do what your rules and the sandbox let it, so `may` is no wall around commands.
- **It works in the mode you started it in.** A run takes the [permission mode](reference.md#permission-modes) of the session that starts it, and keeps it; what new sessions start in does not matter. An agent whose file names a tighter mode works in that one, never in a looser one. An agent written for Plan mode only looks, and hands over what it found. Change the mode of one step's session, and it holds for that session alone.
- **What you allow "for this session"** on one step's card does not reach the next step.
- **Steps wait for a free place** when many sessions run. A flow is never the reason that you cannot start one yourself.
- **Your [organisation](enterprise.md) may close things**: flows as a whole, a mode, a model. Then a flow does not start or stands still, and says why.
- **You can pause it.** **Pause** in the Flow tab, or in the menu of its row, stops the step at work, as **Stop** in the chat of that step does. The run stands still, and **Go on** takes the step up where it was; a command runs again from the start. A run that is paused, stuck or waits for you has **End run**, which asks once: it cannot go on after that, but what its steps gave stays. **Start again** opens the flow's page with the answers of that run.
- **A run goes by the file as it was when it began.** Change the flow meanwhile, and the run does not change. It offers to [go on with the changed one](#when-the-flow-changes).
- **One bad entry does not stop the others.** With `each`, the other entries go on to their end. What could not be done is collected, and there is [one question at the end of the step](#what-could-not-be-done).
- **Several at once.** Say it to the agent, "decide the claims 1042 to 1047": one card lists every run it would start, 200 at most, and you allow them together. Or press **Start several at once** on the flow's page and give a line for each; a field with one line holds for all of them. Each is a run of its own, with its own limits, journal and signature. They work as places are free, the first ones first. The agent hears of them once, when none is at work any more: "6 runs wait for a signature". The Flow tab has a page with a line for each; after a signature **Next** opens the next one that waits. On the command line it is [`--each`](#one-run-for-each).
- **You can close the app.** The runs go on where they were when you open it. A step that was cut off goes on in its session. A command, and a step that may act outside, asks first, since nobody knows how far it got. One that was still waiting for your yes says so: nothing of it had run.

### What could not be done

A step can say that it cannot do its work, or end in an error. The run then asks, "3 of 60 could not be done", with the name and the reason of each:

- **Try these again**, with a note if there is something they need to know. Each goes on in its own session; what is done stays done.
- **Go on without them.** The steps that get the results are told what is missing and why.
- **End run.**

**Let through is not done.** The step then says "59 of 60, 1 let through", and so do the sidebar, the terminal and the [record](#the-record-of-a-run). Above every signature after that stands "Let through without a result: Rules: C-050, by ada", and it is part of what is signed. The same goes for a check that did not approve to the end and a person who went on.

For a step without `each` it is the same question about the one step.

### When the provider does not answer

No network, too many requests (429), an overloaded service (5xx): each request is tried six times within a minute or so. Then the step waits, and tries again after 1, 10 and 30 minutes and after that every hour, about twelve hours in all: a night. When the service says how long to wait, that counts, up to twelve hours. Steps that run beside it go on. Every place that shows the run says it: "Waits for the provider, tries again at 02:10". **Try now** does not wait for the time. Only after the last try does the run ask you.

- **Waiting is not work**: it does not count for the limit of minutes. `silo run --timeout` counts it.
- **What trying again cannot cure asks at once**: a refused key, a model that is not there, an account without credit. The other entries of the step do not start, since they would end the same.
- **A Mac that sleeps** tries nothing. While a run waits for its provider, Silo keeps it awake as it does while a session works ([Keep awake](reference.md#keep-awake)); a closed lid or an empty battery wins. Awake again, a run whose time has passed tries within seconds. The sleep uses up no try, since the tries are counted and not the hours.
- **Closed and opened again**, the run waits until the same time, or tries at once when that has passed.

### When the flow changes

"Legal has to sign too", once the forty contracts are read. Change the file. A run that waits, is paused, failed or is over then says that its flow has changed since, with **Go on with the changed flow**. That starts a new run, which keeps what did not change, and the one before ends.

The page says it before anything starts: what is kept by name ("Read (38 of 40)"), what is done anew and the first reason ("Read, C-7: contracts/C-7.pdf changed since it was read"), and who is asked again.

- **A step keeps its result** when it stands where it stood and all of this is the same: its text with the answers in it, its settings, the text above the steps, its agent, model and provider, and what the steps before gave it. The files that its session opened with the file tool, or got with its message, and the skills it loaded must hold what they held then. For a file that may hold keys, and in a run from before that was written down, their date counts. What the run wrote itself is no change. From the first step where that is not so, everything is done anew.
- **With `each` it goes entry by entry.** One contract that changed is read anew, and so is what was made of it, entry by entry. What was made of all of them is done anew.
- **A signature is never kept.** Whoever signed is asked again, and it says above the buttons that they signed before, when, and what was done after that and is not done again.
- **Not kept either:** what was [let through](#what-could-not-be-done), what a check did not approve, a result whose session was deleted, and all of it when the copy of the project that the run worked in is gone.
- **Another version of its [plugin](plugins.md)** is looked at in the same way: a step is done anew when its text, its agent or a skill it loaded is another, and when it names a file of the plugin, such as a script. Before the start and in the record stands which version the run before went by and which this one does.
- **What it does not see.** What a step found by a search, with a command, on the web or through an MCP server is not compared with what is there now, nor are your instructions files (`AGENTS.md`). A `run:` step that is kept, tests for example, does not run again, whatever changed in the folder since. If one of these is what changed, start from the beginning.

What a step before wrote in the project stays, and is part of what is signed in the new run. The [record](#the-record-of-a-run) of each run names the other. Of each result that was kept it says in which run, when, by which model and with which version of the plugin it was made, and which files were read for it there, so nothing is missing from it when the run before is gone. Limits count from zero: what was kept costs nothing.

The agent can do the same when you tell it what to change: it writes the flow and starts it with what is kept, and the card lists that. On the command line it is `silo run --flow <name> --keep <run>`, which prints it before it starts; `last` is the last run of that flow in this folder. Answers you do not give are those of the run before. A run that is not over ends with that, so an agent's own command cannot do it: the card of the app asks you, in Bypass too. Runs that were [started at once](#how-it-runs) go on one by one.

`/flow` lists your flows and runs, `/flow pause` holds one that is at work, `/flow end` ends one. When an agent started the flow, it hears once: when the run is over, or when it needs you. The chat shows that as one quiet line, "Flow claim · 1042 waits for you: Sign ›": the name shows the run in the Flow tab (on your phone, what there is to sign), the arrow the whole text. It hears nothing of a pause of yours.

## In Settings

Settings → Flows lists the flows of the project on screen, yours and your plugins'. A click on one opens its text, and a line under it says who does each step while you write: "Fix: agent · Review: reviewer · Sign: a person". A mistake in it stands there and on its row with its line, and the flow does not start until that is put right. **New flow…** starts from a short flow that works, for you or for this project, **Import…** reads a file into the same editor, and **Copy** makes one of your own from any of them. **Try it** puts `/flow name` in the chat bar. What you typed is [kept](customize.md) until you save or cancel.

A flow that is turned off is not in the `/` menu, and neither you, the agent nor `silo run --flow` can start it. It is off by its name, whoever's it is: `claim` is `claims-kit:claim` too. A run that goes on is not stopped. The names are saved as `flowsOff`, which a `settings.json` can also set.

## In the sidebar

A run is one row, called by its flow and what you started it with: "claim · 1042". Those few words, the first answers on one short line, stand wherever a run is named: here, in the Flow tab, in a notification, on your phone, in the [record](#the-record-of-a-run) and the audit log. An answer whose name says that it is a password, a key or a token is never among them. Two runs that would be called the same say when they began too. The search finds a run by its answers.

Under the name stands how it goes: "Working: Check" with the step it is at, "Waits for you: Send", "Stuck: Check" or "Paused: Check" when it needs you, "Tries again at 02:10: Read" when the [provider does not answer](#when-the-provider-does-not-answer), then Done, Failed or Stopped. It is under the session that started it, when that one is in the list, and its steps are folded under it (`→` or the arrow shows them). A click shows the run in the [Flow tab](reference.md#flow-tab). Its menu pauses the run or ends it, or deletes the sessions of its steps.

Runs that were [started at once](#how-it-runs) are one row, "claim, 60 runs", with how they stand under it: "54 wait for you, 6 done". The arrow shows each of them, a click brings up their page, and **End all** in the menu ends those that are not over.

A run that waits, is stuck or paused has the amber dot, and so has the session that started it: both are on top of the list, under **Waiting for you**, unless one of them is on screen. The Flow tab of every other session of the project has the dot too, and lists the run first, so you can open and sign it from there.

A step that did its work marks nothing unread. The run does, once, when it is over, unless it was in front of you.

## Limits

A run stops at the first limit it reaches: dollars, minutes of work, or tokens. What was handed over is kept, the step at work is stopped, and nothing new starts until you raise the limit or end the run. The button says how high it goes: **Go on up to $4**. Waiting for you is not work. Dollars count as far as [prices](configure.md#prices) are known; minutes and tokens always count. A limit in dollars that no model of the flow has a price for cannot hold. The start page says so and names the limits that do, and so do `/flow` and `silo run --flow`, there on standard error and in `warnings` with `--json`.

A limit the file leaves out comes from your settings.json, and without one there from Silo: $5 and 60 minutes.

```json
{ "flows": { "limits": { "usd": 5, "minutes": 60 } } }
```

A project's settings.json cannot set this.

Your [limit for each request](reference.md#a-spending-limit) holds as well: each step is a request of its own. A step that reaches it pauses the run, and the run says that it was that limit. Go on, and the step may use as much again.

## Signatures

At a step with `person:` the run waits, for days if need be, and over a restart. You see the results it `gets` and the files the run changed. **Approve** and it goes on. **Send back** with a note and the step named in `if not approved` does it again; the checks in between start counting anew.

You sign what you were shown. If one of those files changes before you sign, you are told which, and shown it again. A signature is not a permission: the step after it asks for what it always asks for.

**How they are listed.** What git follows or would add comes first: changed files, then new ones, then deleted ones. What git ignores comes after, and a folder with more than five such files is one line with their number, such as `.next/: 1,500 files git ignores, changed`. **Show all** lists every file by its name; `silo run` says which file has that list. The signature is for all of them, also those that are only counted.

**What others changed meanwhile.** Several runs, or a run and a chat, often work in one folder: three claims and one Excel file with the results. What another run or session wrote is not what this run did, so it stands apart, "Changed meanwhile by claim · 1043: results.xlsx", and you don't sign for it. It may change again while you read, and nothing is asked twice. The record names it beside the signature. That a file is another's has to be sure: from the state it had when this run began, each write since must be one that the other made with its file tools. That holds between the app and [the command line](#without-the-window) too. A file this run wrote too is signed for, and so is one that a program or a command changed, one you changed yourself, and one of a session that was deleted since.

**A log that keeps changing.** A program that writes into the project while you read, such as a development server with a log, changes what you would sign each time. The page names the file then, and when git ignores it you can **leave it out**; in a terminal `--approve --leave-out dev.log` does it. It stands above the buttons as left out, the signature does not cover what is in it, and the record says who left it out and when. A file git follows or would add is never left out, and without git none is: stop the program first.

**Which files count.** All that changed since the run began: in a git repository also those git ignores, and in a folder without git too. Folders of installed packages and of caches (`node_modules`, `.venv`, `.cache` and the like) are left out, and so is what a command changed outside the project. When Silo cannot look at everything, a line above the buttons says what the signature does not cover: folders by their name and why, your home folder, or, on another machine, files that git ignores there. There is room for 10,000 files: those at the top come first, then the small folders, then the large ones, and one that no longer fits is left out whole. The record says it too.

**What git keeps to itself.** Git does not tell of everything, so Silo looks itself. A file marked with `git update-index --skip-worktree` or `--assume-unchanged` is listed when it changed. So are `.git/config` and the hooks in `.git/hooks`, by their path. Without git, and for files git ignores, a changed file mode counts as a change. Branches and tags that are new, moved or gone are named in the line above the buttons; what is on them is not looked at. In a project on another machine Silo cannot look at the settings and hooks, and says so.

**Another version by now.** A run keeps the text of its flow, so its steps, limits and signatures stay as they were when its file changes or its [plugin](plugins.md) is updated, put back, turned off or removed. A run that waits then says so above the buttons: "This run goes by contracts-kit 0.1.2; installed is 0.1.1." That line is part of what you sign, so nobody signs without it: where it is new, you are asked again. What it means: the agents, skills and scripts of a plugin are not copied into the run, and a step that begins now has those that are installed. The record says at each step when that was another version.

You decide in the same way when a check still says no after its last round. When a step [could not be done](#what-could-not-be-done), the answers are its own.

**A person signs, not an agent.** `--approve`, `--send-back`, `--again` and `--end` say no in a command that an agent, a step's `run:` line or a hook started ([how they know](reference.md#silo-run)). Sign in the window or in a terminal of your own.

**From your phone.** The page of [Remote control](reference.md#remote-control) says which flows wait and shows the same text, with Approve, Send back and End run. What changes meanwhile is shown anew, and an answer to the old text signs nothing. A text too long to show whole there is approved on your Mac. The record says that a signature came from the phone. The page asks nobody's name, so whoever has its link can sign, and the signature has the name of the account the app runs in.

### Who may sign

`person: finance director` is a word. By itself it holds nobody to anything: whoever sits at the Mac signs, and the record has the name of their account. When accounts are named, only those can approve:

1. **Your organisation**, in its [managed settings](enterprise.md#what-to-set): `"flows": { "signers": { "finance director": ["mriedel", "jdoe"] } }`. It goes first, whichever file the flow is from. The word is compared without its case, its spaces and what stands in brackets after it. `"*"` is for every word the list does not have; with `"*": []` nobody signs as anything else, which also closes a flow that calls the finance director by another name.
2. **You**, with the same `flows.signers` in your own [settings.json](configure.md#the-other-settings). An organisation's list counts instead of yours. A project's file cannot set it.
3. **The flow**: `person: finance director (mriedel, jdoe)`. It can make either list shorter, never longer.

Anybody else sees the same page without **Approve**, and a line that says who has to sign and which account they are in. They can still send it back. It is the same in a terminal, on the phone, and in the app with a run of the command line that waits, which stays where it is then. The [audit log](records.md#the-audit-log) has each try that was refused.

`other than: Finance signs` wants another account than the one that signed that step. It cannot be signed as `root`, nor on Linux in a user namespace, where anybody can take any name. A [case](cases.md#where-a-person-signs) signs for everybody, in its copy of the project, and the journal says that it was one.

Where nobody said any of this and one account signs as two people, the page says so above the buttons, "The same account signed "Finance signs".", and so does the record. The record also says for each signature which accounts might have given it and who named them, or that nobody had.

**What this is worth.** The name is the one the system gives, not one that a variable, another `HOME` or other settings can change. It does not stop:

- somebody who sits down at an open Mac, or has the link of its phone page: nobody checks who that is
- an administrator of the computer, who can work in any account and write any file, the managed settings too
- whoever changes the run's journal by hand, in their own [data folder](reference.md#configuration), or runs another program in place of Silo. Only a file kept elsewhere shows that afterwards
- your own list, for yourself: you can change it

**A second person at another Mac** cannot sign in the same run yet. A run lies in the folder of the account that started it, and no other account can open it there, not on that Mac either. So end the flow where the other one comes in, keep its [record](#the-record-of-a-run) with the work, and have them start a flow of their own that shows what there is to sign: two runs, and a record of each with the account that signed. To sign in one run it would take a place both can reach, which holds the run and what was shown; a signature made on their Mac with a key only they have, over the same hash; and a list of those keys from the organisation, which the first Mac checks before it goes on.

## Flows that came with a project

A flow names commands and agents, and in a project or a [plugin](plugins.md) somebody else may have written it. Before its first start, and again after each change of the file or of an agent it names, Silo shows what it runs and asks. It does so in Bypass too. Your own flows, in `~/.silo-harness/flows/`, start without that question.

Of a flow that **changed** you see first what is different: a signature that is gone, new or somebody else's, who may sign it, a step that may act outside with nobody signing before it, what a step may do, a command, a limit, a line each. Then come the lines of the file that changed, those of an agent of the project's or the plugin's too, and behind **All that it runs** the steps. Where only words changed, the card says so and in which step: a rule in a brief decides as much as a signature. Your yes is a yes to that. It is the same on the card when the agent changes a flow, in the Flow tab, under `/flow`, for `silo run --flow` and in the review of a [plugin's update](plugins.md#updating-turning-off-removing).

- What is different is held against the text you agreed to last, which Silo keeps in `flows-agreed/` in its [data folder](reference.md#configuration). When a file changed behind your back and the agent then changes one word of it, the card shows both.
- A flow you never agreed to is shown whole, however small the agent's change of it is. So is one you agreed to before Silo kept the text.
- An edit in Settings is your own and asks nothing. After it is saved the page says what decides otherwise now.

## On a schedule

A [scheduled task](reference.md#scheduled-tasks) can start a flow instead of sending a prompt: choose "Starts a flow" in the New task form and answer its questions, or ask the agent. It says how the run stands, days later too. A run that waits for a signature does not hold up next week's.

## Without the window

```
silo run --flow weekly-report --answer week="week 51"
silo run --resume <run> --approve
silo run --resume <run> --send-back "The second table is last month's."
silo run --resume <run> --approve --leave-out dev.log
silo run --flow weekly-report --keep <run>
```

At a signature the command prints what there is to sign and ends with exit code 4. Where something [could not be done](#what-could-not-be-done) it does the same, with a command for each answer: `--resume <run> --again`, or `--send-back` with what they need to know, `--approve` to go on without them, `--end` to end the run. While the [provider does not answer](#when-the-provider-does-not-answer) it waits and says until when; after Ctrl-C, `--resume` tries at once. `--resume` goes on from there, also after Ctrl-C. A run that reached a limit goes on with `--resume <run> --limits '$10'`, in single quotes, since between others the shell takes the `$` away. The command prints the line to paste, with a limit above what is spent. When the flow has changed since the run began, it prints the line that [goes on with the changed one](#when-the-flow-changes). A project's flow needs `--yes`, and so does a file you name by its path, unless it lies in `~/.silo-harness/flows/`: without it, the command shows what the flow runs and starts nothing. Nobody is there to answer cards, so give a `--mode` and `--allow` rules that let the steps do their work; what was refused is listed at the end with the rule it needed. A run goes on in the mode it was started in, unless `--resume` comes with another `--mode`. The other options are those of [`silo run`](reference.md#silo-run). What the app or another run of `silo run --flow` in the same data folder [wrote meanwhile](#signatures) stands apart as it does in the app. What a step's own command starts, another `silo run --flow` too, is part of the run and signed for, and so is what a `silo run` without a flow wrote.

**Sign them in the app.** A run that waits stands in the app too, under **Waiting for you** and in the Flow tab of its project, with what the command showed. A signature there is bound to the same hash. Whoever signs, sends back or ends it there takes it over: its journal and its sessions move to the app, it goes on there, and `--resume` says so from then on. Looking at it changes nothing. While a command works on a run, the app does not list it, so no two write one journal. The run keeps its permission mode. `--allow`, `--deny`, `--model` and the other options of the command do not go along: the app's own settings hold from there.

### One run for each

```
silo run --flow claim --each "claim=claims/*.pdf"
silo run --flow claim --each "claim=@claims.txt" --parallel 5
silo run --flow claim --each claims.csv --record records
```

Sixty contracts, sixty runs: one for each file a pattern finds (keep the quotes, or the shell fills it in), for each line of a list, or for each row of a table whose first line names what the flow asks for. Three run at once unless you say `--parallel`, 200 are the most of one command. Each is a run of its own, with its own limits, journal, signature and record; what stops one stops no other. What `--answer` says holds for all of them.

At the end there is one table with how each stands, by what it was started with, and one exit code, that of the worst: 1 when one failed or could not start, else 3 when one was stopped or is paused, else 4 when one waits for a person, 0 when all are done. A mistake that is in all of them, such as an answer that is missing, stops the command before the first one starts. Sign each by its name in the table with `silo run --resume <run>`, or in the app. `--record` names a folder here, which gets a file for each.

## The record of a run

```
silo flow list
silo flow record last record.md
silo flow record --all records
silo run --flow weekly-report --record record.json
```

One file to keep, or to hand over with the work: the flow file as it was, and the plugin it is from with its version, commit and hash; each step with its model, agent, mode, time, tokens and cost; what each round gave and what was wrong with it; what was [let through](#what-could-not-be-done) and by whom; what was [kept](#when-the-flow-changes) of which run before; every signature with name, time, note, the changed files as they were listed and the hash of what was shown; what a step was refused; and what it did outside this computer. As Markdown, or as JSON with the same content when the name ends in `.json`.

In the app a run that is done or was ended has **Export** at the top of the Flow tab, as Markdown or JSON.

`silo flow list` names every run, the newest first: which flow, from which version of a plugin, when it began, how it stands and in which folder. `silo flow record` takes the name of a run, of the app or of a command, or `last` for this folder's newest; `--all` writes the record of every run into a folder, as Markdown, a file for each. `--record` writes the file when the run ends or waits for you.

**What was read** stands under each step: every file its agent opened with `read_file`, those the step's text attached with `@`, its agent's own file and the skills it had. Each has the SHA-256 of the whole file as it was at that moment, and which lines, rows or pages were read when it was not all of it (`shasum -a 256 rulebook.xlsx` tells whether yours is that one). A file that changed in between stands there twice. One that may hold keys has no hash. Not in the record is what a search showed of a file, what a command, a script or an MCP server read, and the [instructions files](customize.md#instructions) every session has. At the top is the Git commit the folder was at when the run began, and the files that were not as in it; for a run that [goes on from another](#when-the-flow-changes), when that one began.

What a command reaches cannot be told from the command. So each `run:` command that ran is listed as one that may have reached outside this computer, with its exit code; with `may: act outside` in the file, as one that did. Of an agent's step that may run commands, the record says that they are in its session.

It says itself what it is worth. A name in it is that of the user account on that computer, and nobody checks who sat there. The file is not sealed: whoever has it can change it. Keys and passwords that Silo knows are left out.

## Five examples

Whole files, in [skills/create-flow/examples](../skills/create-flow/examples). Copy one into `.silo-harness/flows/` and change it. Their `agent:` lines name agents of your own: make those, or take the lines out.

| | |
| --- | --- |
| [weekly-report](../skills/create-flow/examples/weekly-report.md) | gathers figures side by side, writes, looks up every figure, you sign, it is sent |
| [support-tickets](../skills/create-flow/examples/support-tickets.md) | sorts tickets, drafts and checks an answer to each, sends what you approve |
| [fix-and-review](../skills/create-flow/examples/fix-and-review.md) | fixes a bug in a copy, runs the tests, two reviews, a pull request |
| [contract-review](../skills/create-flow/examples/contract-review.md) | reads a contract against your rules, challenges each finding, a lawyer decides |
| [customer-import](../skills/create-flow/examples/customer-import.md) | maps a customer's export, they sign the mapping, builds and tests the import |

## Where the files are

- Flows: `.silo-harness/flows/` in the project, `~/.silo-harness/flows/` for all projects, and a plugin's `flows/` folder. The project's wins over yours of the same name, yours over a plugin's, and a plugin's over that of one it needs. The others stay there by whose they are too: `/flow claims-kit:claim` starts the one of the plugin claims-kit, `yours:claim` yours and `project:claim` the project's, in `silo run --flow` as well. Where yours runs instead of a plugin's, the first line of the run says so ("claim: yours, instead of the one of claims-kit"), and so do Settings and `silo plugin list`. A plugin that your organisation allows [only as it was signed](enterprise.md#plugins-we-signed) goes before all of them, with its own agents and their skills. They are read again when they change; a run keeps the file it began with. In a project on [another machine](reference.md#another-machine), only yours and the plugins' are there.
- Runs: `flows/<run>/` in the app's [data folder](reference.md#configuration), with `flow.md` (the file as it was), `journal.jsonl` (everything that happened, a line each) and `results/` (each step's result, each round). `silo run` keeps its own in `runs/flows/`: the newest 50, and every one that waits or that somebody signed. Those go only for their age, when you [set one](records.md#how-long-things-are-kept), and the audit log names each run that goes.
