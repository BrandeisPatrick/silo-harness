# Silo on your pull requests

A GitHub Action that runs Silo's agent in a workflow, with the model you choose and your own key. On a pull request it reviews the change and writes one comment, which each later push updates. With a prompt of your own it does anything else [`silo run`](reference.md#silo-run) does.

## A review on each pull request

1. Add the model's key to the repository's secrets (Settings → Secrets and variables → Actions), here as `OPENROUTER_API_KEY`.
2. Add `.github/workflows/silo.yml`:

```yaml
name: Silo review
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: BrandeisPatrick/silo-harness@v0.24.0
        with:
          provider: openrouter
          model: anthropic/claude-sonnet-4.5
          api-key: ${{ secrets.OPENROUTER_API_KEY }}
```

The agent gets the title, the description and the diff, and reads the files around a change in the checkout. In the mode it starts with, `ask`, it changes nothing and runs no command you did not allow.

## Inputs

| Input | Meaning |
| --- | --- |
| `prompt` | What to do. Default on a pull request: a review for bugs, security problems and untested cases, without style remarks. Needed on any other event. |
| `provider`, `model`, `api-key`, `base-url` | The model: a [provider type](configure.md#providers) such as `openrouter`, `openai` or `anthropic`, the model's id there, and the key. `base-url` is for `openai-compatible`. |
| `config` | Instead of those: a folder in the repository with a `settings.json`, for more than a model (hooks, MCP servers, rules). Its key comes from the variable it names, set with `env:`. |
| `mode` | `ask` (default), `acceptEdits`, `auto`, `plan` or `bypass`, as in [`silo run`](reference.md#silo-run). |
| `allow`, `deny` | [Permission rules](reference.md#permission-rules), one per line, such as `Bash(npm test:*)`. |
| `goal`, `check`, `schema` | A condition to work towards; the command that says whether it holds, by its exit code (`allow` must cover it); a file with the shape the answer must have. |
| `max-turns`, `timeout` | Where it stops: 60 turns, 15 minutes. |
| `comment` | `false` for no comment. The answer is always in the job's summary. |
| `working-directory`, `github-token`, `package` | The folder to work in; the token that reads the diff and writes the comment (default: the job's); another copy of the command. |

**Outputs:** `ok`, `result`, `answer` (with `schema`), `changed`, `refused`, `usd` and `audit`. The answer is text a model wrote after reading a stranger's change, so give it to a script as a variable, never inside the script:

```yaml
      - run: node scripts/triage.js
        env:
          ANSWER: ${{ steps.silo.outputs.answer }}   # not: run: triage "${{ steps.silo.outputs.answer }}"
```

## Other uses

Changes the agent makes stay in the checkout, for the steps after it to commit:

```yaml
      - uses: BrandeisPatrick/silo-harness@v0.24.0
        with:
          prompt: Update the examples in docs/ to match the code, and run the tests.
          mode: acceptEdits
          allow: |
            Bash(npm ci)
            Bash(npm test:*)
          provider: openrouter
          model: anthropic/claude-sonnet-4.5
          api-key: ${{ secrets.OPENROUTER_API_KEY }}
```

To keep a record of what the agent did, and which rule or mode allowed each call, save the file that `audit` names. It is the run's [audit log](records.md#the-audit-log), without prompts or file contents, and it is there for a run that failed too:

```yaml
      - uses: actions/upload-artifact@v4
        if: always() && steps.silo.outputs.audit
        with:
          name: silo-audit
          path: ${{ steps.silo.outputs.audit }}
```

### Cases on each pull request

[Cases](cases.md) are your own examples with what a good answer has. They need no action: the job installs the command and runs them.

```yaml
name: Silo cases
on: pull_request
permissions:
  contents: read
jobs:
  cases:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - run: npm install -g https://github.com/BrandeisPatrick/silo-harness/releases/download/v0.24.0/silo-cli-0.24.0.tgz
      - run: silo cases --yes --no-secrets --report cases.html
        env:
          SILO_HARNESS_CONFIG_DIR: ${{ github.workspace }}/ci/silo
          OPENROUTER_API_KEY: ${{ secrets.OPENROUTER_API_KEY }}
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: silo-cases
          path: cases.html
```

`ci/silo/settings.json` names the model, as for [`silo run` in CI](configure.md#silo-run-in-ci). The job fails when a case does, and also when one could not run. `--yes` agrees to the scripts and flows in the checkout, a stranger's too, so run this only for people who may push to the repository.

## What keeps it safe

A pull request is text from someone else, and it can try to talk the agent into things.

- **Keys.** The agent never gets GitHub's token. Its commands do not get the model's key, nor any variable whose name ends in `_KEY`, `_TOKEN`, `_SECRET` or `_PASSWORD`. A command that would print one is refused, and the key is taken out of what the agent says.
- **Commands.** Allow only what the job needs. `Bash(npm test:*)` runs whatever the pull request put into `npm test`, and code that runs in a job can get at everything in it. For changes from people you do not know, allow no command and keep `mode: ask`.
- **Forks.** GitHub gives a pull request from a fork no secrets, so the action says so and stops, and the job stays green. Do not work around that with `pull_request_target` and a checkout of the fork's branch: their code would run beside your secrets.
- **The checkout.** `persist-credentials: false` leaves GitHub's token out of the files the agent can read.
- **Mentions.** An `@name` in the comment notifies nobody.

## Without the action

The release's `silo-cli-<version>.tgz` is the `silo` command alone, for any system with Node 20.19 or newer: `npm install -g <its address>`. See [`silo run` in CI](configure.md#silo-run-in-ci).
