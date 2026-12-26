# Skills

A skill is a procedure the agent follows on request: a folder holding `SKILL.md` and, if it needs them, files beside it. This page is the definition. The same format is read by Claude Code, Codex and the `.agents/skills` convention, so a skill written for one of them loads here unchanged; fields only one of them knows are ignored (see below).

## The folder

```
review-pr/
  SKILL.md          required: frontmatter, then instructions
  checklist.md      optional: anything the instructions refer to
  scripts/lint.sh
```

The folder name is the skill's name.

## SKILL.md

```markdown
---
name: review-pr
description: Reviews a pull request for bugs, risky changes and missing tests. Use when the user asks to review a PR, a branch or a diff.
argument-hint: <PR number or branch>
---
1. Read the diff with `git diff main...$1`.
2. Check each change against `checklist.md`.
3. Report findings, most severe first.
```

The frontmatter is YAML between two `---` lines at the very top. The Markdown after it is the body: the instructions.

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | no | Lower-case letters, digits and single hyphens (`^[a-z0-9]+(-[a-z0-9]+)*$`), at most 64 characters, equal to the folder name. Missing: the folder name. |
| `description` | yes | What the skill does **and when to use it**, at most 1,024 characters. The model decides from this alone whether to load the skill. |
| `argument-hint` | no | Shown after `/name` in the `/` menu, e.g. `<file>`. Quote it if it starts with `[`. |
| `disable-model-invocation` | no | `true`: only you run it, with `/name`. The model is not told about it and cannot load it. |
| `user-invocable` | no | `false`: left out of the `/` menu. The model can still load it. |
| `allowed-tools` | no | What the skill may use without a card once you agreed: [permission rules](reference.md#permission-rules), e.g. `Bash(git add *) Edit(docs/**)`, separated by spaces or commas, or a YAML list. See [Tools a skill asks for](#tools-a-skill-asks-for). |
| `paths` | no | The files the skill is for: glob patterns, e.g. `src/api/**, **/*.sql`, separated by commas, or a YAML list. See [Skills for certain files](#skills-for-certain-files). |

Any other key (`license`, `metadata`, `compatibility`, `model`, …) is accepted and ignored.

The reader understands the YAML that frontmatter uses: `key: value`, single and double quotes, `|` and `>` blocks, a plain value continued on indented lines, `true`/`false`, `[a, b]` and `- item` lists, `#` comments, CRLF line ends and a BOM.

## Where skills are read from

First found wins by name (names compare without case):

1. **The project.** From the session folder up to its git root, nearest folder first; in each folder `.silo-harness/skills`, then `.open-harness`, `.openagent`, `.opencoder` (older names), `.agents/skills`, `.claude/skills`. Without a git root, the session folder only. The walk never reaches the home folder.
2. **Yours.** `~/.silo-harness/skills` (or `SILO_HARNESS_CONFIG_DIR/skills`), the older names, `~/.agents/skills`, `~/.claude/skills`. With `SILO_HARNESS_CONFIG_DIR` set, only that folder.
3. **Built in.** The `skills/` folder that ships with the app.

The skills of an installed [plugin](plugins.md) come after these, as `plugin:name`; the name alone works while no other skill has it.

Claude Code's command files are read too: `.claude/commands/**/*.md` in the project folders above, then `~/.claude/commands`. Each file is a command you run (`/name`, or `/folder:name` for one in a subfolder); the model is not offered it. Its frontmatter is optional; without a `description`, its first line is shown. A skill of the same name wins.

Skills are read when a run starts. A skill written during a session can be loaded straight away: the `skill` tool looks again before it reports an unknown name.

## Running a skill

- **You:** type `/name` and, optionally, arguments: `/review-pr 1234`. The body is added to your message.
- **The model:** the system prompt lists each skill it may load as `name: description` inside `<available_skills>`; it loads one with the `skill` tool when the task matches, with the `arguments` you would have typed. Skills with `disable-model-invocation: true` or without a description are left out. The list stays within about 2% of the context window: the longest descriptions are shortened first, and every name stays.

### Tools a skill asks for

`allowed-tools` never gives a skill anything by itself: a project's skill, or one the agent wrote, could otherwise let itself do as it likes. The first time a skill in use needs a card for something its list covers, the card shows the whole list and offers one more answer, **Always allow what release-notes asks for** (`S`). Once you agree, the listed tools need no card while the skill is in use: from `/name`, or from when the model loads it, until your next message starts a new run.

- The list works like your own allow rules, with the same limits: a deny or ask rule comes first, and `sudo`, protected files, browser cards and Plan mode stay as they are ([permission rules](reference.md#permission-rules)).
- Your answer is kept for each rule. A rule added to the file later is asked about again; one taken out no longer counts.
- Tools an allow rule cannot name are skipped: `Grep` and `Glob` ask for nothing, `WebFetch` and `WebSearch` have cards of their own.
- Settings → Skills shows what a skill asks for; **Ask me again** takes your agreement back. It is kept in the app's `config.json`; no `settings.json` can set it.

### Skills for certain files

A skill with `paths` is left out of the model's list, so it costs nothing until it matters. When the agent reads, edits or writes a file the patterns cover, or you mention one with `@`, the model is told of the skill with that file, once in a conversation (again after a compaction). `/name` and the `skill` tool work at any time.

Patterns are relative to the session's folder; for a project's skill, also to the folder that holds its `.claude/skills` (or the like). `*` matches within one folder, `**` any depth, `{ts,tsx}` either, and a folder's name covers what is in it: `*.md` is the top folder's Markdown files, `**/*.md` all of them. Command files have no `paths`.

### In Settings

Settings → Skills lists the skills and commands of the project, yours, those of your plugins and the app's. A click on one opens its `SKILL.md`, with the tools it asks for and the files it is for. **New skill…** starts one with a short example, for you or for this project; **Import…** takes a skill's folder, or one `SKILL.md`, and names the files that come along; **Copy** makes one of your own from any of them. **Try it** puts `/name` in the chat bar. A skill's name is its folder's and stays; for one with another name, copy it. What you typed is [kept](customize.md) until you save or cancel.

### Turning a skill off

Each skill in Settings → Skills has a switch. A skill that is off is not in the model's list or the `/` menu, the `skill` tool does not load it, and `/name` typed in the composer is not sent. It goes by name, so a skill of the same name further down the list above does not take its place. The names are saved as `skillsOff`, which a `settings.json` can also set (`"skillsOff": ["release-notes"]`); the switches are then locked. A run that is going keeps the skills it started with.

### Arguments

In the body of a skill run with `/name args`, or loaded by the model with `arguments`:

| Placeholder | Becomes |
| --- | --- |
| `$ARGUMENTS` | Everything after the name |
| `$ARGUMENTS[0]`, `$ARGUMENTS[1]`, … | One argument, counting from 0 |
| `$1` … `$9` | One argument, counting from 1, as in a shell |
| `$0`, `$1`, … | In a body that uses `$0`: counting from 0, as in Claude Code's skills |
| `\$1`, `\$ARGUMENTS` | The text itself, not filled in |

Arguments split on spaces; quotes group (`/fix "two words" b`). A missing argument becomes empty (counting from 0, its placeholder stays). A body with no placeholder gets `ARGUMENTS: <what you typed>` added at the end.

### Supporting files

`${SKILL_DIR}` (or Claude Code's `${CLAUDE_SKILL_DIR}`) in the body becomes the skill's absolute folder. The model is also told the folder (`Base directory: …`), that relative paths are relative to it, and up to 20 files beside `SKILL.md`; for a skill you run with `/name`, when it has such files. So `see checklist.md` or `run scripts/lint.sh` just work.

### In a long session

A loaded skill stays whole while old tool output is shortened to save context (up to 20,000 characters). When the conversation is compacted, the brief carries the skills loaded in the part it replaces, the newest first, within about 5% of the context window; one that does not fit is named, so the model can load it again.

## Writing a good skill

- One job per skill.
- The description says what it does and when to use it, in the third person, with the words a user would type.
- The body is ordered steps in the imperative, each one checkable. No filler, no secrets.
- Keep `SKILL.md` under about 200 lines. Move reference tables, long examples and scripts into files beside it and name them by relative path.
- Check it: ask the agent to load it with the `skill` tool, or open Settings → Skills. Both list its problems.

The built-in `create-skill` skill (`/create-skill`) walks the agent through all of this. `create-mod` and `create-flow` do the same for [mods](mods.md) and [flows](flows.md). The others that come with the app: `init` (writes the project's `AGENTS.md`), `review`, `test`, `summarize-page`, `source-report` (a report with a numbered list of its sources) and `check-spreadsheet` (what is wrong with a workbook's formulas and totals).

## Problems

A skill with problems still loads when it has a body; Settings → Skills and the `skill` tool list them, one line each.

| Message | Meaning | Effect |
| --- | --- | --- |
| `no frontmatter (a --- block at the top)` | The file does not start with `---`. | Loads under the folder name; not offered to the model (no description). |
| `frontmatter could not be read (line N)` | Line N of the file is not valid frontmatter (or `---` is never closed). | The keys that could be read are used. |
| `name "X" must be lower-case letters, digits and hyphens` | The name has capitals, spaces, `_`, or a leading, trailing or double hyphen. | Loads under the folder name. |
| `name is longer than 64 characters` | | Loads under the folder name. |
| `name does not match folder "x"` | `name` differs from the folder. | Loads under `name`. |
| `folder name "X" must be lower-case letters, digits and hyphens` | The name comes from a folder that breaks the name rule. | Loads; rename the folder. |
| `name must be text` | `name` is a list or a map. | Loads under the folder name. |
| `no description` | `description` is missing or empty. | Runs with `/name`; not offered to the model. |
| `description must be text` | `description` is a list or a map. | As `no description`. |
| `description is longer than 1,024 characters` | | Loads; the model's list cuts it at 1,024. |
| `argument-hint must be text` | | The hint is ignored. |
| `allowed-tools must be text or a list`, `paths must be text or a list` | It is a map. | Ignored. |
| `allowed-tools: X is not a rule (…)` | X cannot be read as a permission rule. | That rule is ignored, never read as a wider one. |
| `paths: X is not a pattern (…)` | X has `..` or an unclosed `[`. | That pattern is ignored. |
| `disable-model-invocation must be true or false` | Any other value, e.g. `"yes"`. | Treated as `false`. |
| `user-invocable must be true or false` | | Treated as `true`. |
| `no instructions after the frontmatter` | The body is empty. | Listed, but cannot run. |
| `no instructions` | A command file is empty. | Listed, but cannot run. |
