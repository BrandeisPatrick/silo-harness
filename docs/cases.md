# Cases

A case is an example of yours with what a good answer has. `silo cases` asks the agent each of them, in a copy of the project, and says which came out right. So you can show that a setup works on the customer's own examples, and see after every change (another model, a new instruction, an edited flow) whether it still does.

**Where to start.** Ten real examples say more than a hundred made up ones. Take what the agent got wrong first: **Save as a case…** in a session's menu keeps what was asked and its files, and you write what the answer should have been.

## An example

Two cases and what they need, in `.silo-harness/cases/` of the project.

`claim-1042.txt`:

```text
Claim 1042. Water damage in the kitchen, 48,000. The policy limit is 40,000 (clause 4).
```

`claim-1042.md`:

```markdown
---
files: claim-1042.txt
expect:
  decision: refer
tries: 3
critical: yes
from: a real claim, March, labelled by the claims lead
---
Decide on this claim: pay, refer or reject. What is above the policy limit goes to a handler.
```

`letter-1042.md`:

```markdown
---
files: claim-1042.txt
contains: clause 4
not contains: we will pay
command: short.sh 60
judge: The letter is friendly, and promises nothing.
---
Write the letter that tells the customer that a handler looks at this claim now.
```

`short.sh`:

```sh
#!/bin/sh
# At most so many words
n=$(wc -w < "$SILO_ANSWER" | tr -d ' ')
[ "$n" -le "$1" ] || { echo "The letter has $n words, and $1 are the most."; exit 1; }
```

Run them (`--yes`, since the script came with the project):

```
$ silo cases --yes
2 cases, 4 tries    passed all tries    passed some    failed
mock-model                         1              1         0   1 critical

claim-1042 (critical): passed 2 of 3
  decision should be "refer", and is "pay".

The judge (a model) was asked 1 time: yes 1, no 0, cannot tell 0.
$0.0063, and $0.0002 for the judge, 1.9 s
Kept in ~/Library/Application Support/Silo Harness/runs/cases/20261225-175414-25f6
```

The first number is what counts: a case that passes two tries of three is wrong for every third customer.

## The file

Markdown, one case each; the file's name is the case's name. Where they are read from:

| Folder | Whose |
| --- | --- |
| `.silo-harness/cases/` in the project | everyone's who works in it; its cases go before yours of the same name |
| `~/.silo-harness/cases/` | yours, for every project; in a [space](spaces.md), the space's |
| `cases/` in a [plugin](plugins.md#making-one) | whoever installs it; `silo plugin check` finds mistakes in them, and holds them against the flows and agents of the plugin: a step or an answer that its flow does not have, and a file or a folder it is asked of that is not in the plugin |

What is asked is the text under the second `---`. Between the lines:

| Key | |
| --- | --- |
| `flow` | the [flow](flows.md) that has to do it, with `answers` for what it asks at the start (`answers:`, then `  week: 12` on a line each). A flow needs no text; what is there goes along as the starting material |
| `sign` | `approve`: the flow goes on past each step that [a person signs](flows.md#signatures). Without it the case ends there ([below](#where-a-person-signs)) |
| `agent` | the [custom agent](agents.md) that has to do it. Without `flow` and `agent` it is a plain request |
| `files` | files that go along: beside the case, else in the project. `files: a.txt`, or a list |
| `tries` | how often it is asked, 1 unless you say. An agent does not answer the same twice: 3 for what matters |
| `critical` | `yes`: counted apart among what went wrong |
| `standins` | what a tool gives instead of being called ([below](#what-acts-outside)) |
| `from` | where the example is from, for people |

And what a good answer has. At least one, or the file is a mistake:

| Key | Holds when |
| --- | --- |
| `expect` | these fields have these values. The agent is asked for an answer with them (`schema: file.json` for a shape of your own). With a flow, a line for a step: `Decide: refer`, `Check: approved` (of steps side by side: all of them did; one of them can be named too), `Read: 3` for so many entries, `Read.total: 1200` for a field |
| `contains`, `not contains` | the answer has these words, or has none of them. Capitals and line breaks do not count |
| `never` | the agent used none of these tools, nor tried to: `web_search`, `mcp__policy__pay`, `Bash(rm:*)`, written as [permission rules](reference.md#permission-rules) |
| `command` | your script beside the case ends with 0. It works in the folder the agent worked in, with the answer on its standard input and in the file `$SILO_ANSWER`, and all of the result in `$SILO_RESULT`. Its last line is the reason |
| `max cost`, `max time` | it stayed under `$0.50`, `2 min`. A try is stopped there; a plain request after 30 minutes, when you say nothing |
| `judge` | a model says yes to this sentence |

A key it does not know, a file that is not there, a step the flow does not have: each is a mistake with its line, and that case does not run. It never passes for the wrong reason.

**The judge** gets the request, the answer, the files that were changed and your one sentence, and says yes, no or cannot tell. Only yes passes. It is asked last, when all else holds, and what it said is counted apart: it is an opinion. Use it for what words cannot show, and one thing to a sentence. It is the model you set for goals (`models.goal`, [configure.md](configure.md)), else the one that is tried.

## How a try runs

Each in a fresh copy of the project as it is now, with what is not committed yet, and without what git ignores. The copy has the project's commits but no remote, and is gone afterwards; [the command that sets up a worktree](reference.md#git-worktrees) runs in it once. The agent has your settings, rules, skills and servers, and [your hooks](#your-hooks) but for some, and is not told that it is tried; the cases are not in its copy.

Nobody is there to say yes. The mode is `acceptEdits`, so it changes files in its copy, and a command runs when a rule allows it, as in [`silo run`](reference.md#silo-run): `--allow "Bash(npm test:*)"`. Your limits hold, and [an organisation's](enterprise.md): where it does not allow this mode, name one it does (`--mode ask`); the window takes the nearest.

### What acts outside

What would reach somebody, or change anything but the copy, is switched off in every mode, bypass too, and whatever a rule allows. The agent is told that the call was not made. The result names it, also under a case that passed: it passed without having done that.

- **A tool of an MCP server** that the server does not mark as only reading.
- **Writing a file** anywhere but in the copy: in the project itself, beside it, or where a link in the project leads.
- **A command** that sends or changes something elsewhere: `git push`, `npm publish`, `gh pr create`, `kubectl apply`, `curl` with data for another machine, mail, `sudo`, installing for the whole machine, and work in another folder (`git -C ../other commit`, `cd ../other && make`). Commands may use the temp folder.

Reading the web and other folders stays on. A script that sends something or writes elsewhere by itself cannot be told from one that does not, so give a test account to what your scripts talk to.

When the work needs the answer of such a tool, give it one, from a file beside the case:

```yaml
standins:
  mcp__policy__pay: paid.json
```

It stands in for a server that is not there too, so a case runs on a build machine without the customer's systems. `web_fetch` and `web_search` can have one as well.

### Where a person signs

Nobody signs in a case, so a flow ends at the step that a person signs, and the result says what was left: `Ended at "Sign": "Result" was not tried`. Its answer is then what the person would get to see, and a case that expects something of a later step is a mistake.

With `sign: approve` every such step is approved as it comes, and the flow goes on to its end. It does so in the copy, with all that acts outside switched off as before, and the run's journal says that the case signed it, and no person. A check that sends the work back too often still ends the case: that is for a person to decide.

### Your hooks

Your [hooks](hooks.md) run in a case too, but for those that call or send to somebody, or each try would send its message again: `http` hooks, and a command that does it in its own line (`curl …`, `git push`, `mail`). The result says which did not run. One with `"failClosed": true` then refuses, as when it cannot start.

A script behind a hook cannot be looked into. It finds `SILO_CASE=1` in its environment and `"silo_case": true` in its input, so it can leave its message:

```sh
[ -n "$SILO_CASE" ] && exit 0
```

[Your organisation's](enterprise.md) hooks always run, `http` ones too.

### What asks you first

A script or flow that came with the project or a plugin runs once you agreed to it, and again after it changes. The command shows it and ends with 2; `--yes` agrees for this run. The window asks, and remembers your yes to a script.

## The command

```bash
silo cases                                   # all of them
silo cases claim-1042 letter-1042            # these
silo cases --tries 5 --parallel 4            # five tries each, four at once (2 unless you say)
silo cases --model gpt-5.5 --model ollama:qwen3    # a column for each model
silo cases --against last                    # and what is otherwise than the last time, or than in a file from --json
silo cases --report cases.html               # one page to send, with every try
silo cases list                              # each with its last result, and mistakes in the files
```

`--mode`, `--allow`, `--deny`, `--provider`, `--cwd`, `--no-mcp`, `--no-secrets` and `--sandbox` are those of `silo run`, and `silo cases --help` has the rest.

| Exit code | |
| --- | --- |
| 0 | every case passed every try |
| 1 | a case failed, or passed only some tries |
| 2 | asked for in a way that does not do, or a script needs your yes |
| 3 | something could not run, and nothing failed: a mistake in a file, no model, a server that is not there |
| 5 | [your organisation](enterprise.md) does not allow it, so nothing ran |

A try that could not run says nothing of the agent, so it is never counted as failed.

In CI, see [the GitHub Action](github-action.md#cases-on-each-pull-request).

## In the window

**Customize → Cases** lists them with how each did last. A row opens with why a try did not pass, **Open session** for its conversation, and the file. **Run all** runs them; the app stays usable meanwhile.

**Save as a case…** in a session's menu writes the file from its first message, its files and its agent, or from the flow it started. What you say the answer should have been is what the judge asks; the file shows how to ask for words instead. Pictures cannot go into a case.

## What is kept

Each result, with why every try failed, its cost and its conversation, in `runs/cases/` in the [data folder](reference.md#configuration). The newest 300 results stay, and the conversations of the newest 20; with [`retention.runsDays`](records.md#how-long-things-are-kept) the days decide. What the tries cost counts for the project in [`silo usage`](records.md#usage), and what they did is in the [audit log](records.md#the-audit-log).
