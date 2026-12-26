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
| `asks` | what you fill in at the start: `week: Which week? (the last full week)`. The brackets hold the default. `{week}` in a text is the answer, `{today}` the date |
| `copy: yes` | the run works in a [git worktree](reference.md#git-worktrees) of its own, which stays for you at the end |
| `model` | `provider:model` for every step; else your session's |

The text before the first step is the background: every step reads it.

A `##` heading is a step. Under it come its settings, a `- key: value` line each, then what to do. `###` headings under a `##` run side by side.

| Setting | |
| --- | --- |
| `gets: Write, Sales` | the results of these steps, whole. A step knows nothing else of what the others did |
| `may: look` | what it may do at most: `look` (the default), `run commands`, `change files`, `act outside` |
| `if not approved: back to Write, at most 3 times` | the step is a check: its problems go back by number. After the last time, you decide |
| `person: head of sales` | somebody reads what it gets, and [signs or sends it back](#signatures) |
| `run: npm test` | a command and no agent. With `if not approved`, its exit code decides |
| `gives: list of id, title` | the shape of the result; or `gives: one of refund, other` |
| `each: ticket in Sort, at most 30` | one session for each entry of that list, a few at a time. `{ticket}` is the entry |
| `only if: Sort is refund` | the step is skipped when `Sort` gave another word |
| `agent: number-reader` | one of your [custom agents](agents.md) |
| `model: ollama:qwen3` | another model for this step |

Every mistake is named by its line, with the nearest name when one is misspelled. A flow with mistakes does not start.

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
- **You can close the app.** The runs go on where they were when you open it. A step that was cut off goes on in its session. A command, and a step that may act outside, asks first, since nobody knows how far it got.

`/flow` lists your flows and runs, `/flow stop` ends one. When an agent started the flow, it hears once: when the run is over, or when it needs you.

## In Settings

Settings → Flows lists the flows of the project on screen, yours and your plugins'. A click on one opens its text. A mistake in it stands on its row with its line, and the flow does not start until that is put right. **New flow…** starts from a short flow that works, for you or for this project, **Import…** reads a file into the same editor, and **Copy** makes one of your own from any of them. **Try it** puts `/flow name` in the chat bar.

A flow that is turned off is not in the `/` menu, and neither you, the agent nor `silo run --flow` can start it. A run that goes on is not stopped. The names are saved as `flowsOff`, which a `settings.json` can also set.

## In the sidebar

A run is one row with the name of its flow: "Working: Check" with the step it is at, "Waits for you: Send", "Stuck: Check" or "Paused: Check" when it needs you, then Done, Failed or Stopped. It is under the session that started it, when that one is in the list, and its steps are folded under it (`→` or the arrow shows them). A click shows the run in the [Flow tab](reference.md#flow-tab). Its menu stops the run, or deletes the sessions of its steps.

A run that waits, is stuck or paused has the amber dot, and so has the session that started it: both are on top of the list, under **Waiting for you**, unless one of them is on screen. The Flow tab of every other session of the project has the dot too, and lists the run first, so you can open and sign it from there.

A step that did its work marks nothing unread. The run does, once, when it is over, unless it was in front of you.

## Limits

A run stops at the first limit it reaches: dollars, minutes of work, or tokens. What was handed over is kept, the step at work is stopped, and nothing new starts until you raise the limit or stop the run. Waiting for you is not work. Dollars count as far as [prices](configure.md#prices) are known; minutes and tokens always count.

A limit the file leaves out comes from your settings.json, and without one there from Silo: $5 and 60 minutes.

```json
{ "flows": { "limits": { "usd": 5, "minutes": 60 } } }
```

A project's settings.json cannot set this.

Your [limit for each request](reference.md#a-spending-limit) holds as well: each step is a request of its own. A step that reaches it pauses the run, and the run says that it was that limit. Go on, and the step may use as much again.

## Signatures

At a step with `person:` the run waits, for days if need be, and over a restart. You see the results it `gets` and the files the run changed. **Approve** and it goes on. **Send back** with a note and the step named in `if not approved` does it again; the checks in between start counting anew.

You sign what you were shown. If one of those files changes before you sign, you are shown it again. A signature is not a permission: the step after it asks for what it always asks for.

You decide in the same way when a check still says no after its last round, or when a step says that it cannot be done.

**From your phone.** The page of [Remote control](reference.md#remote-control) says which flows wait and shows the same text, with Approve and Send back. What changes meanwhile is shown anew, and an answer to the old text signs nothing. A text too long to show whole there is approved on your Mac. The record says that a signature came from the phone. The page asks nobody's name, so whoever has its link can sign.

## Flows that came with a project

A flow names commands and agents, and in a project or a [plugin](plugins.md) somebody else may have written it. Before its first start, and again after each change of the file or of an agent it names, Silo shows what it runs and asks. It does so in Bypass too. Your own flows, in `~/.silo-harness/flows/`, start without that question.

## On a schedule

A [scheduled task](reference.md#scheduled-tasks) can start a flow instead of sending a prompt: choose "Starts a flow" in the New task form and answer its questions, or ask the agent. It says how the run stands, days later too. A run that waits for a signature does not hold up next week's.

## Without the window

```
silo run --flow weekly-report --answer week="week 51"
silo run --resume <run> --approve
silo run --resume <run> --send-back "The second table is last month's."
```

At a signature the command prints what there is to sign and ends with exit code 4. `--resume` goes on from there, also after Ctrl-C. A run that reached a limit goes on with `--resume <run> --limits "$10"`. A project's flow needs `--yes`. Nobody is there to answer cards, so give a `--mode` and `--allow` rules that let the steps do their work; what was refused is listed at the end with the rule it needed. A run goes on in the mode it was started in, unless `--resume` comes with another `--mode`. The other options are those of [`silo run`](reference.md#silo-run). These runs are not the app's: each goes on only where it was started.

## The record of a run

```
silo flow record last record.md
silo run --flow weekly-report --record record.json
```

One file to keep, or to hand over with the work: the flow file as it was; each step with its model, agent, mode, time, tokens and cost; what each round gave and what was wrong with it; every signature with name, time, note and the hash of what was shown; what a step was refused; and what it did outside this computer. As Markdown, or as JSON with the same content when the name ends in `.json`.

In the app a run that is done or stopped has **Export** at the top of the Flow tab, as Markdown or JSON.

`silo flow record` takes the name of a run, of the app or of a command, or `last` for this folder's newest. `--record` writes the file when the run ends or waits for you.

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

- Flows: `.silo-harness/flows/` in the project, `~/.silo-harness/flows/` for all projects, and a plugin's `flows/` folder. The project's wins over yours of the same name, yours over a plugin's, and a plugin's over that of one it needs. They are read again when they change; a run keeps the file it began with. In a project on [another machine](reference.md#another-machine), only yours and the plugins' are there.
- Runs: `flows/<run>/` in the app's [data folder](reference.md#configuration), with `flow.md` (the file as it was), `journal.jsonl` (everything that happened, a line each) and `results/` (each step's result, each round). `silo run` keeps its own in `runs/flows/`, the newest 50.
