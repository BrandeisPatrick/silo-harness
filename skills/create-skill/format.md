# The skill format

The rules the app checks. The full page is docs/skills.md in the Silo Harness repository.

## Frontmatter fields

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | no | Lower-case letters, digits and single hyphens (`^[a-z0-9]+(-[a-z0-9]+)*$`), at most 64 characters, equal to the folder name. Missing: the folder name. |
| `description` | yes | What the skill does **and when to use it**, at most 1,024 characters. The model decides from this alone whether to load the skill. |
| `argument-hint` | no | Shown after `/name` in the `/` menu, e.g. `<file>`. Quote it if it starts with `[`. |
| `disable-model-invocation` | no | `true`: only you run it, with `/name`. The model is not told about it and cannot load it. |
| `user-invocable` | no | `false`: left out of the `/` menu. The model can still load it. |
| `allowed-tools` | no | What the skill may use without a card once you agreed: permission rules, e.g. `Bash(git add *) Edit(docs/**)`, separated by spaces or commas, or a YAML list. The user agrees to the list on a card the first time it matters; list only what the steps need. |
| `paths` | no | The files the skill is for: glob patterns, e.g. `src/api/**, **/*.sql`, separated by commas, or a YAML list. Such a skill is not in the model's list; it is offered when the session gets to such a file. |

Any other key (`license`, `metadata`, `compatibility`, `model`, …) is accepted and ignored.

## Where skills are read from

First found wins by name (names compare without case):

1. **The project.** From the session folder up to its git root, nearest folder first; in each folder `.silo-harness/skills`, then `.open-harness`, `.openagent`, `.opencoder` (older names), `.agents/skills`, `.claude/skills`. Without a git root, the session folder only. The walk never reaches the home folder.
2. **Yours.** `~/.silo-harness/skills` (or `SILO_HARNESS_CONFIG_DIR/skills`), the older names, `~/.agents/skills`, `~/.claude/skills`. With `SILO_HARNESS_CONFIG_DIR` set, only that folder.
3. **Built in.** The `skills/` folder that ships with the app.

Claude Code's command files are read too: `.claude/commands/**/*.md` in the project folders above, then `~/.claude/commands`. Each file is a command you run (`/name`, or `/folder:name` for one in a subfolder); the model is not offered it. Its frontmatter is optional; without a `description`, its first line is shown. A skill of the same name wins.

Skills are read when a run starts. A skill written during a session can be loaded straight away: the `skill` tool looks again before it reports an unknown name.

## Arguments

In the body of a skill run with `/name args`, or loaded by the model with `arguments`:

| Placeholder | Becomes |
| --- | --- |
| `$ARGUMENTS` | Everything after the name |
| `$ARGUMENTS[0]`, `$ARGUMENTS[1]`, … | One argument, counting from 0 |
| `$1` … `$9` | One argument, counting from 1, as in a shell |
| `$0`, `$1`, … | In a body that uses `$0`: counting from 0, as in Claude Code's skills |
| `\$1`, `\$ARGUMENTS` | The text itself, not filled in |

Arguments split on spaces; quotes group (`/fix "two words" b`). A missing argument becomes empty (counting from 0, its placeholder stays). A body with no placeholder gets `ARGUMENTS: <what you typed>` added at the end.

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
