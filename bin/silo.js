#!/usr/bin/env node
// silo: set Silo Harness up from the command line and run its agent from a script (silo run), without the app's window
// (and without the app running).
// It reads and writes your settings.json (~/.silo-harness/settings.json, or SILO_HARNESS_CONFIG_DIR), keeping every
// key it does not know about; the running app sees the change within a second. It reads config.json (the window's
// settings) to tell what the app would use. The rules are the app's own: this script loads the built app (dist/).
//
// Run `silo --help`. In the app it is Contents/Resources/bin/silo; in a checkout `node bin/silo.js`.
// It was called open-harness before the app was renamed; the old folders and variables are still read.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Inside the app this script is Resources/app.asar/bin/silo.js: a repackaged app's defaults.json sits in Resources, and
// there is no Electron main process here to say so (the app finds it from process.resourcesPath).
if (!process.env.SILO_HARNESS_DEFAULTS && path.basename(path.join(__dirname, '..')) === 'app.asar') {
  process.env.SILO_HARNESS_DEFAULTS = path.join(__dirname, '..', '..', 'defaults.json');
}

const DIST = path.join(__dirname, '..', 'dist', 'main');
function load(name) {
  try {
    return require(path.join(DIST, name));
  } catch (err) {
    fail(`could not load the app's code (${path.join(DIST, name)}): ${err && err.message}. In a checkout, run npm run build first.`, 1);
  }
}

// ---------- Output ----------

let JSON_OUT = false;
/** silo run --stream, wherever --space stands: an error is a line of JSON too */
let STREAM = false;
class CliError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}
function fail(message, code = 1) {
  throw new CliError(message, code);
}
function emit(human, data) {
  if (JSON_OUT) process.stdout.write(JSON.stringify({ ok: true, ...data }, null, 2) + '\n');
  else if (human) process.stdout.write(human.replace(/\n?$/, '\n'));
}

// ---------- Help ----------

const HELP = {
  main: `silo: configure Silo Harness and run its agent from the command line.

Usage: silo <command> [options]

Run
  run "<what to do>"                 run the agent once, without the window, for a script or CI (silo run --help)
  acp                                the agent in your editor's own panel: Zed, a JetBrains IDE (silo acp --setup)
  flow record <run> [<file>]         what was done in the run of a flow, step by step, and who signed what
  cases [<name> ...]                 try the agent on your own examples, and say which came out right (silo cases --help)

Providers
  provider list                      every provider, the one in use marked with *
  provider add <name> --type <type>  add a named provider to your settings.json
  provider remove <name>             remove one
  provider use <name> [--model <id>] use it (and set its model)
  provider test [<name>]             one tiny chat completion: ok, the model and the time it took

Plugins
  plugin list                        the installed ones
  plugin install <link>              show what a plugin holds, then install it: a Git link, owner/repo, or a folder
  plugin update [<name>]             look for a newer version of one, or of all (plugin rollback <name>: back again)
  plugin set <name> [<key>=<value>]  its settings, or change one
  plugin enable|disable|remove <name>
  plugin new|check <folder>          write one of your own, and see what is wrong with it

Settings
  config path                        where settings.json and config.json are
  config get [<key>]                 what the app uses (keys are never shown)
  config set <key> <value>           set a field in your settings.json (checked like the app checks it)
  config unset <key>                 remove it from your settings.json

Records
  audit [--from <day>] [--csv]       what was done here and what allowed it, from the audit log (silo audit --help)

  usage [--since 30d] [--by <what>]  what the model calls came to: tokens and cost by project, model, day or purpose

  doctor [--reach | --policy]        what the app would use right now, and what is wrong; --reach calls everything in use,
                                     --policy tries each lock of your organisation's

Spaces: one closed place per customer, with its own sessions, keys, sign-ins and settings (silo space --help)
  space new <name>                   make one
  space list | show | remove <name>
  --space <name> [<command>]         any command in that space; without a command, its window opens

Options on every command
  --json     machine-readable output: {"ok": true, ...} or {"ok": false, "error": "..."}
  --help     help for a command

A key is never taken from the command line (it would stay in your shell history): name its variable with
--key-env, or pipe it in with --key-stdin. See https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/configure.md`,
  acp: `Usage: silo acp [options]

Silo's agent in the agent panel of your editor: Zed, the JetBrains IDEs and any other that speaks the Agent Client
Protocol. The editor starts this command and talks to it over standard input and output; you do not run it yourself.

  silo acp --setup       print what to put into the editor's settings

  --mode <mode>          what a new thread starts in: MODES
                         (default: the mode the app is in; never bypass unless you say it here)
  --provider <name>      the provider a new thread starts with (default: the one in use)
  --model <id>           and its model
  --no-mcp               without Silo's own MCP servers

Each thread has its own folder, mode and model; you change them in the panel. Conversations are kept apart from the
app's. See https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/editors.md`,
  run: `Usage: silo run [options] "<what to do>"

Runs the agent once in this folder, without the window: for a script, a git hook or a CI job. The answer goes to
standard output, what the agent is doing to standard error. What is piped in goes along with the prompt; with no
prompt it is the prompt.

  silo run "why does the login test fail?"
  git diff main | silo run "review this change"
  silo run --mode acceptEdits --allow "Bash(npm test:*)" "fix the failing test"

Nobody is there to answer, so an action that would ask is refused; the agent goes on without it, and the run says
which rule would allow it.

  --mode <mode>       MODES
                      ask (the default): reads, and does what your permission rules allow
                      acceptEdits: also edits files in the folder
                      auto: also runs commands, each looked at by Auto mode's safety check
                      plan: only looks, and answers with a plan
                      bypass: does anything without asking; only for a machine you can throw away
  --allow "<rule>"    a permission rule for this run, e.g. "Bash(npm test:*)", Edit, mcp__github (repeat it)
  --deny "<rule>"     never do this, whatever the mode (repeat it)
  --provider <name>   use this provider, and
  --model <id>        this model, for this run only
  --agent <name>      run as this custom agent: its instructions, tools and model (docs/agents.md)
  --cwd <folder>      work in this folder instead
  --add-dir <folder>  work in this folder too (may be repeated)
  --max-turns <n>     stop after this many turns
  --max-usd <n>       stop once the run has cost this many dollars, e.g. 0.50 (for models whose price is known)
  --max-tokens <n>    stop once it has used this many tokens, those from the prompt cache included
  --goal "<what>"     keep working until this holds, checked each time the agent stops (with no prompt it is the prompt)
  --check "<command>"  this command says whether the goal holds: met at exit code 0, else the agent goes on with the end of
                      its output (e.g. "npm test"; without --goal, that it passes is the goal)
  --schema <file>     the answer is JSON that fits this JSON schema, for a program to read (a file, or the schema itself)
  --timeout <time>    stop after this long: 90 (seconds), 10m, 1h
  --sandbox           Auto and Plan mode's commands in the shell sandbox (macOS)
  --no-mcp            start no MCP servers
  --no-secrets        the agent's commands do not get the variables whose names end in _KEY, _TOKEN, _SECRET, _PASSWORD
  --resume <run>      go on with an earlier run: its name (the first line shows it), or "last" for this folder's newest
  --json              one JSON object at the end: result, refused, changed, tokens, usd, ...
  --stream            a JSON object per line for everything that happens, the result last
  --quiet             only the answer, and errors
  --show-prompt       print the system prompt such a run sends, and ask no model (docs/configure.md says how to change it)
  --audit <file>      add what the run does, and what allowed it, to this file: a JSON line each (docs/records.md)

A flow (several agents working after a file, docs/flows.md) runs to its end, or to where a person has to sign:

  silo run --flow weekly-report --answer week="week 51"
  silo run --resume <run> --approve
  silo run --resume <run> --send-back "The second table is last month's."

  --flow <name|file>  start this flow; the options above but --agent, --goal, --check, --schema, --add-dir, --max-usd
                      and --max-tokens hold for each of its steps
  --answer <a>=<text> what the flow asks for (repeat it)
  --yes               agree to what a flow runs that is not in your own flows folder; without it, that is shown and nothing starts
  --resume <run>      go on with the run of a flow; with --approve, or --send-back "<note>", when it waits for a person
  --limits "<what>"   with --resume, for a run that reached a limit: "$10, 2 h"
  --record <file>     write the record of the run here when it ends or waits (JSON when the name ends in .json);
                      later: silo flow record <run>

Exit code: 0 done, 1 it failed, its goal was not met or no answer fits the schema, 2 wrong usage, 3 stopped early (a turn or time limit, a loop, a hook),
4 a flow waits for a person or a run stopped at --max-usd or --max-tokens, 5 your organisation does not allow it
(docs/enterprise.md), 130 interrupted (Ctrl-C; 143 for a kill).`,
  cases: `Usage: silo cases [<name> ...] [options]
       silo cases list

A case is a Markdown file in .silo-harness/cases (or your own, in ~/.silo-harness/cases): what is asked, and between the
--- lines what a good answer has. Each try works in a fresh copy of the folder, where nothing that acts outside is done.

Options
  --tries <n>            how often each case is tried, instead of what its file says
  --parallel <n>         how many tries at once (2)
  --model <id>           the model; give it twice or more for a column each (<provider>:<id> for one of another provider)
  --against <last|file>  what is otherwise than in the last result, or in one that --json wrote
  --report <file.html>   write it as one page to read or send
  --json                 print the result as JSON
  --mode <mode>          MODES (acceptEdits)
  --allow <rule>, --deny <rule>, --provider <name>, --cwd <dir>, --no-mcp, --no-secrets, --sandbox, --quiet
                         as for silo run
  --yes                  agree to the scripts and flows that came with the project

list shows every case with its last result, and the mistakes in the files.

Exit codes: 0 every case passed every try, 1 a case failed, 2 asked for in a way that does not do, 3 something could not
run (a file with a mistake, no model, stopped), 5 your organisation does not allow it.

The guide: docs/cases.md`,
  flow: `Usage: silo flow record <run> [<file>]

The record of a run of a flow, to keep or to hand over: the flow file as it was, each step with its model, agent, time
and cost, each round's problems, every signature with name, time, note and hash, what was refused, and what was done
outside this computer. It is printed as Markdown, or written to <file> (JSON when the name ends in .json).

  silo flow record last record.md
  silo flow record 20261225-195746-1a2b3c record.json

<run> is a run of "silo run --flow" or of the app, or "last" for this folder's newest.

  --cwd <folder>   the folder "last" is about
  --json           {"ok": true, "record": {...}}

A name in it is that of the user account; who sat there is not checked, and the file is not sealed.`,
  provider: `Usage: silo provider <list|add|remove|use|test> ...

  provider list
  provider add <name> --type <type> [--base-url <url>] [--key-env <VAR> | --key-stdin | --key-command <cmd>]
               [--model <id>] [--models <id,id,...>] [--header Name=Value]... [--label <text>] [--context-window <tokens>]
               [--max-output <tokens>] [--virtual-key <vk>] [--portkey-config <id>] [--portkey-provider <slug>]
               [--num-ctx <tokens>] [--think auto|on|off] [--use] [--replace]
  provider remove <name>
  provider use <name> [--model <id>]
  provider test [<name>]

Types: TYPES`,
  'provider add': `Usage: silo provider add <name> --type <type> [options]

Adds a named provider to your settings.json ("providers": { "<name>": { ... } }).

  --type <type>            TYPES
  --base-url <url>         the OpenAI-compatible endpoint (required for openai-compatible; others have one)
  --key-env <VAR>          the environment variable that holds the key (default: the type's, e.g. OPENROUTER_API_KEY)
  --key-stdin              read the key from standard input; it is kept in the macOS Keychain, elsewhere in your settings.json
  --key-command <cmd>      a command that prints the key, or JSON with "token" and "expiresAt"; it runs when a key is
                           needed, shortly before it ends, and once when the service refuses it
  --model <id>             the model to run
  --models <id,id,...>     models to offer in the window's picker
  --header Name=Value      an extra request header (repeat it; \${VAR} in the value is expanded by the app)
  --label <text>           how the window names it
  --context-window <n>     the model's context window in tokens (default 128000)
  --max-output <n>         most tokens one reply may have (max_tokens)
  --virtual-key <vk>       portkey: x-portkey-virtual-key
  --portkey-config <id>    portkey: x-portkey-config
  --portkey-provider <s>   portkey: x-portkey-provider
  --num-ctx <n>            ollama: num_ctx
  --think auto|on|off      ollama: thinking mode
  --use                    also make it the provider in use
  --replace                replace an entry of that name instead of refusing

The names "ollama" and "portkey" belong to the built-in providers.`,
  'provider remove': 'Usage: silo provider remove <name>\n\nRemoves a named provider from your settings.json. If it was the provider in use there, that choice is removed too.',
  'provider use': 'Usage: silo provider use <name> [--model <id>]\n\nMakes <name> the provider in use ("provider" in your settings.json). With --model, also sets its model.',
  'provider test': 'Usage: silo provider test [<name>]\n\nSends one tiny chat completion through the provider (default: the one in use) and says ok with the model and the\ntime it took, or the service\'s error in plain words. Exit code 0 when it answered.',
  'provider list': 'Usage: silo provider list\n\nEvery provider: the two built-in ones (ollama, portkey) and every named one. * marks the one in use.',
  config: `Usage: silo config <path|get|set|unset> ...

  config path                  where settings.json (yours) and config.json (the window's) are
  config get [<key>]           a field the app uses, or all of them; keys show as set / not set
  config set <key> <value>     e.g. config set theme dark, config set maxTurns 60, config set ollama.model qwen3:8b
  config set <key> --stdin     for a secret (portkey.apiKey, portkey.providerApiKey, env.SOME_KEY): read from standard input
  config unset <key>

Keys: KEYS, env.<NAME>, workingDirectory. Providers are changed with "silo provider".`,
  plugin: `Usage: silo plugin <list|install|update|rollback|agree|set|enable|disable|remove|new|check|sign> ...

  plugin list                                     what is installed: version, commit, what of yours stands above it, and
                                                  what waits for your yes; for a table of many machines, --json
  plugin install <link> [--pick <name>] [--set <key>=<value>] [--agree <key>] [--yes] [--force]
  plugin update [<name>] [--agree <key>] [--take <file>] [--yes]
                                                  without a name also gets those your organisation requires
  plugin rollback <name>                          the version before the last update again
  plugin agree <name> [<key> ...] [--undo]        what it would change of your settings, and your yes to it
  plugin set <name> [<key>=<value> ...] [--set-env <key>=<VAR>]
  plugin enable <name>
  plugin disable <name>
  plugin remove <name>
  plugin new <folder> [--needs <git>]             write a plugin to start from, on top of another one
  plugin check <folder>                           what is wrong with it, with file and line; exits 1 when it would not install or work as written
  plugin sign <folder> --key-file <file> [--new-key]  sign its files with your private key, so that a user sees whose they are

<link> is a Git link (https://github.com/owner/repo, or one of its folders), owner/repo, or a folder. Plugins made for
Claude Code and those of agent-plugins.org both work. install and update first show what the plugin holds, with the exact
commands its hooks and servers run, and then ask; with nobody to ask (a script) they only show it, unless --yes says so.

  --pick <name>   which plugin, when the link holds several (a marketplace)
  --set k=v       a value for a setting the plugin asks for (repeat it; an empty value puts back the default)
  --set-env k=VAR the same, taken from the environment variable VAR: the only way to give a secret
  --agree <key>   your yes to a setting of the plugin's that loosens something or sends something somewhere (repeat it);
                  without it such a setting is left out, also with --yes
  --take <file>   in an update, the new version's in the place of a file you changed (repeat it); without it yours stays
  --yes           install without asking
  --force         put it in the place of a folder that is there without a record (that goes to the Trash)

The app sees a change at once when it is open.`,
  space: `Usage: silo space <new|list|show|remove> ...

A space is a closed place for one customer: its own window, sessions, memory, keys, sign-ins, approvals and settings, in a
folder of its own. Nothing of yours is read in it unless you say so.

  silo space new <name> [--colour <colour>] [--git "<name> <address>"] [--mine <what>]
  silo space list
  silo space show [<name>]
  silo space remove <name> [--receipt <file>] [--yes]

  --colour <colour>   the dot beside its name: COLOURS
  --git "Ada <ada@acme.example>"
                      whose name commits made in the space carry (default: what git is set to)
  --mine <what>       which of your own it also reads, with commas: SHARES
  --receipt <file>    write down what was removed, and when, as JSON
  --yes               remove without asking

  silo --space <name>             opens its window
  silo --space <name> run "..."   any command, in the space (SILO_SPACE=<name> does the same)

remove shows what goes, asks, deletes the space's keys and sign-ins, and puts its folder in the Trash. A space whose
window is open is not removed.
See https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/spaces.md`,
  audit: `Usage: silo audit [options]

The audit log: each run, each tool call with what allowed or refused it, and each change of a setting, rule, key or
plugin. Oldest first, times where you are. It holds no prompts and no file contents.

  silo audit --from 2026-12-01 --to 2026-12-07
  silo audit --from 7d --csv > week.csv

  --from <when>     a day (2026-12-01), a time (2026-12-01T09:00) or how long ago (7d, 12h); without it, from the start
  --to <when>       up to then; a day counts to its end
  --session <id>    one session and those it started: its id, or the first characters of it
  --csv             rows for a spreadsheet
  --json            the lines as they are

Each line carries the hash of the one before it. A line that does not fit is said on standard error, and the exit code
is 1. See https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/records.md`,
  usage: `Usage: silo usage [options]

What the model calls of all sessions came to, deleted ones too: the app's, silo run's and those of your editor's panel.

  silo usage --since 7d --by model
  silo usage --since 2026-12-01 --by project,day --csv > december.csv

  --since <when>    the last days (30d, 4w; today is one of them) or a day (2026-12-01); 30d without it
  --by <what>       project (the default), model, day, purpose, or several with commas
  --csv             rows for a spreadsheet, by day, project, model and purpose unless --by says otherwise
  --json            the same as JSON

The cost is an estimate from the prices known when each call was made (docs/configure.md, Prices). Calls without a price
are counted and named, and are not in the sum. A project's settings.json may give its calls a label, "costCode". See
https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/records.md`,
  doctor: `Usage: silo doctor [--reach | --policy]

What the app would use right now (files, provider, model, key set or not, proxy, what your organisation locked) and
what is wrong, if anything. It reads the settings and calls nobody. Exit code 0 when the provider in use can be used.

  --reach   also call each thing in use, the way the app does: the model, its list of models, web search when a service
            is chosen, the MCP servers over HTTP, the update check and the Git hosts of installed plugins. One line each:
            it answered and how fast, or why not and what to do. The model is asked for one word and the search service
            for one result, which costs a little. Exit code 1 when one of them failed.
  --policy  what your organisation's managed settings hold here: the files, their SHA-256, each setting and each lock,
            and for each lock one thing that is allowed and one that is not, tried without a model or a connection.
            Exit code 0 when every lock holds, and when there are no managed settings.`,
};

function helpFor(topic) {
  if (topic === 'space') {
    const { SPACE_COLOURS, SPACE_SHARES } = load('platform/index.js');
    return HELP.space.replace('COLOURS', Object.keys(SPACE_COLOURS).join(', ')).replace('SHARES', SPACE_SHARES.join(', '));
  }
  const { PROVIDER_TYPES } = load('config/index.js');
  const { settableFields } = load('config/index.js');
  return (HELP[topic] || HELP.main).replace('TYPES', PROVIDER_TYPES.join(', ')).replace('KEYS', settableFields().join(', ')).replace('MODES', load('run.js').RUN_MODES.join(', '));
}

// ---------- Arguments ----------

/** What only `silo run` takes, and what it takes of the others */
const RUN_VALUE_FLAGS = ['mode', 'allow', 'deny', 'provider', 'cwd', 'add-dir', 'max-turns', 'max-usd', 'max-tokens', 'timeout', 'resume', 'goal', 'check', 'schema', 'flow', 'answer', 'send-back', 'limits', 'record', 'audit', 'agent'];
const RUN_BOOL_FLAGS = ['sandbox', 'no-mcp', 'no-secrets', 'stream', 'quiet', 'approve', 'show-prompt'];
const RUN_FLAGS = new Set([...RUN_VALUE_FLAGS, ...RUN_BOOL_FLAGS, 'model', 'json', 'help', 'yes']);
/** Those only a flow takes, and those it does not */
const FLOW_ONLY = ['flow', 'answer', 'approve', 'send-back', 'limits', 'record', 'yes'];
const NOT_A_FLOW = ['goal', 'check', 'schema', 'add-dir', 'max-usd', 'max-tokens', 'show-prompt', 'agent'];
/** What `silo cases` takes */
const CASES_FLAGS = new Set(['tries', 'parallel', 'model', 'against', 'report', 'mode', 'allow', 'deny', 'provider', 'cwd', 'no-mcp', 'no-secrets', 'sandbox', 'quiet', 'yes']);
/** What `silo acp` takes */
const ACP_FLAGS = new Set(['setup', 'mode', 'provider', 'model', 'no-mcp']);
/** What `silo audit` takes */
const AUDIT_FLAGS = new Set(['from', 'to', 'session', 'csv']);
/** … and `silo usage` */
const USAGE_FLAGS = new Set(['since', 'by', 'csv']);
/** Flags that may be repeated: each value is kept */
const LIST_FLAGS = new Set(['header', 'allow', 'deny', 'set', 'set-env', 'add-dir', 'answer', 'agree', 'take']);
const VALUE_FLAGS = new Set(['type', 'base-url', 'key-env', 'key-command', 'model', 'models', 'header', 'label', 'context-window', 'max-output', 'virtual-key', 'portkey-config', 'portkey-provider', 'num-ctx', 'think', 'pick', 'set', 'set-env', 'agree', 'take', 'needs', 'key-file', 'space', 'colour', 'color', 'git', 'mine', 'receipt', 'from', 'to', 'session', 'since', 'by', 'tries', 'parallel', 'against', 'report', ...RUN_VALUE_FLAGS]);
const BOOL_FLAGS = new Set(['key-stdin', 'json', 'help', 'use', 'replace', 'stdin', 'version', 'yes', 'setup', 'reach', 'undo', 'force', 'new-key', 'policy', 'csv', ...RUN_BOOL_FLAGS]);
/** Flags that would carry a secret: refused outright. */
const SECRET_FLAGS = new Set(['key', 'api-key', 'apikey', 'token', 'secret']);

function parseArgs(argv) {
  const pos = [];
  const flags = { header: [], allow: [], deny: [], set: [], 'set-env': [], 'add-dir': [], answer: [], agree: [], take: [] };
  /** Each --model there is: silo cases takes more than one */
  const models = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (a === '-h') {
      flags.help = true;
      continue;
    }
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    let name = a.slice(2);
    let value;
    const eq = name.indexOf('=');
    if (eq >= 0) {
      value = name.slice(eq + 1);
      name = name.slice(0, eq);
    }
    if (SECRET_FLAGS.has(name)) fail(`--${name}: a key is never taken from the command line (it would stay in your shell history). Use --key-env <VAR> or --key-stdin.`, 2);
    if (BOOL_FLAGS.has(name)) {
      if (value !== undefined) fail(`--${name} takes no value`, 2);
      flags[name] = true;
    } else if (VALUE_FLAGS.has(name)) {
      if (value === undefined) {
        value = argv[++i];
        if (value === undefined) fail(`--${name} needs a value`, 2);
      }
      if (LIST_FLAGS.has(name)) flags[name].push(value);
      else flags[name] = value;
      if (name === 'model') models.push(value);
    } else fail(`unknown option --${name} (see --help)`, 2);
  }
  return { pos, flags, models };
}

const int = (flag, v) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) fail(`--${flag}: expected a whole number above 0, got "${v}"`, 2);
  return n;
};

// ---------- Files ----------

function settingsFile() {
  return load('config/index.js').userSettingsPath();
}

/** config.json, in the data folder (platform/space.ts dataDir: the space's, SILO_HARNESS_USER_DATA, or the app's own) */
function configJsonFile() {
  return path.join(load('platform/index.js').dataDir(), 'config.json');
}

const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The user's settings.json as an object ({} when there is none). Refuses a file it could not write back faithfully. */
function readSettings() {
  const file = settingsFile();
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { file, data: {}, exists: false };
    fail(`could not read ${file}: ${err.message}`);
  }
  if (!raw.trim()) return { file, data: {}, exists: true };
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    fail(`${file} is not valid JSON (${err.message}). Fix it first; nothing was changed.`);
  }
  if (!isRecord(data)) fail(`${file} must hold a JSON object ({ ... }). Fix it first; nothing was changed.`);
  return { file, data, exists: true };
}

/** Writes settings.json atomically (a temporary file renamed over it), two-space JSON, owner-only when it is new. */
function writeSettings(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let mode = 0o600;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {
    /* new file */
  }
  const tmp = path.join(path.dirname(file), `.settings.json.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  fs.renameSync(tmp, file);
}

/** What the app would use now: config.json with the settings files applied, the way the app loads it. */
function effective() {
  const { readStoredConfig, normalizeConfig } = load('config/index.js');
  const { SettingsLayer } = load('config/index.js');
  const layer = new SettingsLayer();
  const stored = readStoredConfig(configJsonFile());
  // (a ChatGPT plan's sign-in is the app's, kept beside its settings)
  load('providers/index.js').useChatGptFile(path.join(path.dirname(configJsonFile()), 'chatgpt.json'));
  const cfg = normalizeConfig(layer.load(stored));
  layer.addCheck(load('providers/index.js').modelProblems);
  layer.addCheck(load('agent/index.js').promptProblems);
  return { cfg, stored, layer, info: layer.info(cfg) };
}

async function readSecretFromStdin(what) {
  if (process.stdin.isTTY) {
    process.stderr.write(`Paste ${what}, then press Enter (it is not shown): `);
    return new Promise((resolve) => {
      let buf = '';
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.setEncoding('utf8');
      const onData = (chunk) => {
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n' || ch === '\u0004') {
            process.stdin.setRawMode(false);
            process.stdin.pause();
            process.stdin.off('data', onData);
            process.stderr.write('\n');
            return resolve(buf.trim());
          }
          if (ch === '\u0003') {
            process.stdin.setRawMode(false);
            process.stderr.write('\n');
            process.exit(130);
          }
          if (ch === '\u007f') buf = buf.slice(0, -1);
          else buf += ch;
        }
      };
      process.stdin.on('data', onData);
    });
  }
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch (err) {
    fail(`could not read standard input: ${err.message}`);
  }
  return raw.trim();
}

// ---------- Describing ----------

function ownerOf(info, name) {
  const o = info.owned[`providers.${name}`];
  if (o === 'managed') return "your organisation's settings";
  if (o === 'user') return 'settings.json';
  if (o === 'project') return 'project settings.json';
  if (name === 'ollama' || name === 'portkey') return 'built in';
  return 'config.json';
}

function keyText(v) {
  if (v.type === 'chatgpt') return v.key === 'none' ? 'signed in' : 'signed out';
  if (v.key === 'none') return 'not needed';
  if (/\.keyCommand$/.test(v.keySource)) return 'from a command';
  return `${v.key === 'set' ? 'set' : 'not set'}${v.keySource ? ` (${v.keySource})` : ''}`;
}

function providerRows(cfg, info) {
  const { listProviders, providerView } = load('providers/index.js');
  return listProviders(cfg).map((r) => {
    const v = providerView(r, info.owned[`providers.${r.name}`]);
    return { name: v.name, type: v.type, label: v.label, active: v.name === cfg.provider, baseURL: v.baseURL, model: v.model, models: v.models, contextWindow: v.contextWindow, key: v.key, keySource: v.keySource, headers: v.headers, definedIn: ownerOf(info, v.name), ...(v.error ? { error: v.error } : {}), ...(r.problems.length ? { problems: r.problems } : {}) };
  });
}

function table(rows, cols) {
  const widths = cols.map((c) => Math.max(c.title.length, ...rows.map((r) => String(c.get(r)).length)));
  const line = (cells) => cells.map((x, i) => String(x).padEnd(widths[i])).join('  ').trimEnd();
  return [line(cols.map((c) => c.title)), ...rows.map((r) => line(cols.map((c) => c.get(r))))].join('\n');
}

/** A secret-free copy of a provider entry. */
function redactEntry(e) {
  if (!isRecord(e)) return e;
  const out = { ...e };
  if (out.apiKey !== undefined) out.apiKey = out.apiKey ? 'set' : 'not set';
  if (out.keyCommand !== undefined) out.keyCommand = load('platform/index.js').scrub(String(out.keyCommand));
  if (isRecord(out.headers)) out.headers = Object.fromEntries(Object.keys(out.headers).map((k) => [k, 'set']));
  return out;
}

/** A key for a settings file: on a Mac it goes to the Keychain, and the file gets its name there */
function keepKey(name, key) {
  return effective().cfg.keychain === false ? key : load('platform/index.js').keepSecret(name, key);
}

// ---------- Commands ----------

/** Refuses to write a setting an organisation set: it would never count. (How long things are kept: at most as long as it says) */
function notTheirs({ info, layer }, key, what, value) {
  const most = load('config/index.js').mostDays(key);
  if (most !== undefined && Number(value) <= most) return;
  if (most !== undefined) fail(`your organisation keeps this ${most} days at most (${info.managed.path}); nothing was changed`, 5);
  const owner = key.startsWith('env.') ? layer.envOwners()[key.slice(4)] : info.owned[key];
  if (owner === 'managed') fail(`your organisation sets ${what} (${info.managed.path}); nothing was changed`, 5);
}

async function providerCmd(sub, pos, flags) {
  const { PROVIDER_TYPES, providerNameProblem, validateProviderEntry } = load('config/index.js');
  switch (sub) {
    case 'list': {
      const { cfg, info } = effective();
      const rows = providerRows(cfg, info);
      emit(
        table(rows, [
          { title: ' ', get: (r) => (r.active ? '*' : '') },
          { title: 'NAME', get: (r) => r.name },
          { title: 'TYPE', get: (r) => r.type },
          { title: 'LABEL', get: (r) => r.label },
          { title: 'MODEL', get: (r) => r.model || '-' },
          { title: 'KEY', get: (r) => keyText(r) },
          { title: 'DEFINED IN', get: (r) => r.definedIn },
        ]) + (rows.find((r) => r.active && r.error) ? `\n\nThe provider in use cannot be used yet: ${rows.find((r) => r.active).error}` : ''),
        { active: cfg.provider, providers: rows },
      );
      return;
    }
    case 'add': {
      const name = pos[0];
      if (!name) fail('provider add needs a name, e.g. provider add openrouter --type openrouter', 2);
      if (pos.length > 1) fail(`unexpected argument "${pos[1]}"`, 2);
      const np = providerNameProblem(name);
      if (np) fail(np, 2);
      if (!flags.type) fail(`--type is required: one of ${PROVIDER_TYPES.join(', ')}`, 2);
      if (flags.type === 'chatgpt') fail('sign in from the app: Settings → Models → Continue with ChatGPT', 2);
      if ([flags['key-env'], flags['key-stdin'], flags['key-command']].filter(Boolean).length > 1) fail('use one of --key-env, --key-stdin and --key-command', 2);
      const entry = { type: flags.type };
      if (flags.label !== undefined) entry.label = flags.label;
      if (flags['base-url'] !== undefined) entry.baseURL = flags['base-url'];
      if (flags['key-env'] !== undefined) entry.apiKeyEnv = flags['key-env'];
      if (flags['key-command'] !== undefined) entry.keyCommand = flags['key-command'];
      if (flags.model !== undefined) entry.model = flags.model;
      if (flags.models !== undefined) entry.models = flags.models.split(',').map((s) => s.trim()).filter(Boolean);
      if (flags.header.length) {
        entry.headers = {};
        for (const h of flags.header) {
          const i = h.indexOf('=');
          if (i <= 0) fail(`--header: expected Name=Value, got "${h}"`, 2);
          entry.headers[h.slice(0, i).trim()] = h.slice(i + 1);
        }
      }
      const cw = int('context-window', flags['context-window']);
      if (cw) entry.contextWindow = cw;
      const mo = int('max-output', flags['max-output']);
      if (mo) entry.maxOutput = mo;
      if (flags['virtual-key'] !== undefined) entry.virtualKey = flags['virtual-key'];
      if (flags['portkey-config'] !== undefined) entry.config = flags['portkey-config'];
      if (flags['portkey-provider'] !== undefined) entry.provider = flags['portkey-provider'];
      const nc = int('num-ctx', flags['num-ctx']);
      if (nc) entry.numCtx = nc;
      if (flags.think !== undefined) entry.think = flags.think;
      // Checked before the key is asked for, so a typo does not cost a paste.
      const pre = validateProviderEntry(name, entry, { scope: 'user' });
      if (!pre.entry || pre.problems.length) fail(pre.problems.map((p) => `${p.key}: ${p.message}`).join('; '), 2);
      const before = effective();
      if (flags.use) notTheirs(before, 'provider', 'which provider is in use');
      notTheirs(before, `providers.${name}`, `the provider "${name}"`);
      const no = load('providers/index.js').notAllowed(String(pre.entry.baseURL ?? load('config/index.js').PRESETS[entry.type]?.baseURL ?? ''), entry.model, entry.keyCommand);
      if (no) fail(no, 5);
      let typed = false;
      const { file, data } = readSettings();
      const existing = isRecord(data.providers) ? data.providers[name] : undefined;
      if (existing !== undefined && !flags.replace) fail(`there is already a provider named "${name}" in ${file}; pass --replace to replace it, or remove it first`);
      if (flags['key-stdin']) {
        const key = await readSecretFromStdin(`the ${name} key`);
        if (!key) fail('no key on standard input; nothing was changed');
        entry.apiKey = key;
        typed = true;
      }
      const checked = validateProviderEntry(name, entry, { scope: 'user' });
      if (!checked.entry || checked.problems.length) fail(checked.problems.map((p) => `${p.key}: ${p.message}`).join('; '), 2);
      if (typed) entry.apiKey = keepKey(`providers.${name}.apiKey`, entry.apiKey);
      else if (isRecord(existing)) load('platform/index.js').dropSecret(existing.apiKey);
      data.providers = { ...(isRecord(data.providers) ? data.providers : {}), [name]: entry };
      if (flags.use) data.provider = name;
      writeSettings(file, data);
      const { cfg, info } = effective();
      const row = providerRows(cfg, info).find((r) => r.name === name);
      const notes = [];
      if (row && row.key === 'missing') notes.push(row.error);
      if (row && !row.model) notes.push(`No model yet: silo provider use ${name} --model <id>`);
      if (!flags.use && cfg.provider !== name) notes.push(`To use it: silo provider use ${name}`);
      if (flags.use && cfg.provider !== name) notes.push(`A project's settings.json chooses "${cfg.provider}", which wins over yours in that folder.`);
      emit(`${existing !== undefined ? 'Replaced' : 'Added'} provider "${name}" (${row ? row.label : entry.type}) in ${file}.${flags.use ? ' It is now the provider in use.' : ''}${notes.length ? '\n' + notes.join('\n') : ''}`, { file, provider: row, replaced: existing !== undefined, notes });
      return;
    }
    case 'remove': {
      const name = pos[0];
      if (!name) fail('provider remove needs a name', 2);
      const { file, data } = readSettings();
      if (!isRecord(data.providers) || !(name in data.providers)) {
        const { cfg, info } = effective();
        const where = name === 'ollama' || name === 'portkey' ? 'is built in and cannot be removed' : cfg.providers && name in cfg.providers ? `is defined in ${ownerOf(info, name) === 'project settings.json' ? "the project's settings.json" : info.owned[`providers.${name}`] === 'managed' ? info.managed.path : configJsonFile()}, not in your settings.json; remove it there` : 'does not exist';
        fail(`the provider "${name}" ${where}`);
      }
      if (isRecord(data.providers[name])) load('platform/index.js').dropSecret(data.providers[name].apiKey);
      delete data.providers[name];
      if (!Object.keys(data.providers).length) delete data.providers;
      const wasUsed = data.provider === name;
      if (wasUsed) delete data.provider;
      writeSettings(file, data);
      const { cfg } = effective();
      emit(`Removed provider "${name}" from ${file}.${wasUsed ? ` It was the provider in use; the app now uses "${cfg.provider}".` : ''}`, { file, removed: name, active: cfg.provider });
      return;
    }
    case 'use': {
      const name = pos[0];
      if (!name) fail('provider use needs a name (see: silo provider list)', 2);
      const before = effective();
      const { providerNames, resolveProvider, withModel } = load('providers/index.js');
      const names = providerNames(before.cfg);
      if (!names.includes(name)) fail(`there is no provider named "${name}". Known: ${names.join(', ')}`);
      notTheirs(before, 'provider', 'which provider is in use');
      const wanted = providerRows(before.cfg, before.info).find((r) => r.name === name);
      const model = flags.model !== undefined ? String(flags.model).trim() : wanted.model;
      const no = resolveProvider(withModel(before.cfg, name, model), name).refused;
      if (no) fail(no, 5);
      const { file, data } = readSettings();
      data.provider = name;
      if (flags.model !== undefined) {
        const model = String(flags.model).trim();
        if (!model) fail('--model needs a model id', 2);
        if (name === 'ollama' || name === 'portkey') data[name] = { ...(isRecord(data[name]) ? data[name] : {}), model };
        else if (isRecord(data.providers) && isRecord(data.providers[name])) data.providers[name] = { ...data.providers[name], model };
        else fail(`the provider "${name}" is defined in ${ownerOf(before.info, name) === 'project settings.json' ? "the project's settings.json" : configJsonFile()}; set its model there (nothing was changed)`);
      }
      writeSettings(file, data);
      const { cfg, info } = effective();
      const row = providerRows(cfg, info).find((r) => r.name === name);
      const notes = [];
      if (cfg.provider !== name) notes.push(`A project's settings.json chooses "${cfg.provider}", which wins over yours in that folder.`);
      if (row && row.error) notes.push(`It cannot be used yet: ${row.error}`);
      emit(`Now using ${row.label}${row.model ? ` · ${row.model}` : ''} ("${name}"), set in ${file}.${notes.length ? '\n' + notes.join('\n') : ''}`, { file, provider: row, notes });
      return;
    }
    case 'test': {
      const { cfg } = effective();
      const { resolveProvider, testProvider, providerNames } = load('providers/index.js');
      const name = pos[0] || cfg.provider;
      if (!providerNames(cfg).includes(name)) fail(`there is no provider named "${name}". Known: ${providerNames(cfg).join(', ')}`);
      const r = resolveProvider(cfg, name);
      const res = await testProvider(r);
      if (!res.ok) {
        if (JSON_OUT) {
          process.stdout.write(JSON.stringify({ ok: false, error: res.error, test: res }, null, 2) + '\n');
          process.exitCode = 1;
          return;
        }
        fail(res.error);
      }
      emit(`ok  ${res.label} · ${res.model}  (${res.ms} ms)`, { test: res });
      return;
    }
    case undefined:
      fail('provider needs a command: list, add, remove, use or test (see --help)', 2);
    // eslint-disable-next-line no-fallthrough
    default:
      fail(`unknown command "provider ${sub}" (see --help)`, 2);
  }
}

/** Reads a field path of an object, or undefined. */
const getPath = (o, p) => p.split('.').reduce((v, k) => (isRecord(v) ? v[k] : undefined), o);

function displayValue(key, v) {
  const { SECRET_FIELDS } = load('config/index.js');
  if (SECRET_FIELDS.includes(key) || (/^env\./.test(key) && /(KEY|TOKEN|SECRET|PASSWORD)$/i.test(key))) return v ? 'set' : 'not set';
  if (key === 'telemetry.headers') return isRecord(v) ? Object.fromEntries(Object.keys(v).map((k) => [k, 'set'])) : v;
  if (key === 'network.proxy') return load('platform/index.js').shownProxy(v) || v;
  if (/^providers\.[^.]+$/.test(key)) return redactEntry(v);
  if (key === 'providers' && isRecord(v)) return Object.fromEntries(Object.entries(v).map(([n, e]) => [n, redactEntry(e)]));
  return v;
}

async function configCmd(sub, pos, flags) {
  const settings = load('config/index.js');
  switch (sub) {
    case 'path': {
      const file = settingsFile();
      const cfgFile = configJsonFile();
      emit(`settings.json  ${file}${fs.existsSync(file) ? '' : '  (not there yet)'}\nconfig.json    ${cfgFile}${fs.existsSync(cfgFile) ? '' : '  (not there yet)'}`, { settings: file, settingsExists: fs.existsSync(file), config: cfgFile, configExists: fs.existsSync(cfgFile) });
      return;
    }
    case 'get': {
      const { cfg, info } = effective();
      const key = pos[0];
      const fields = [...settings.settableFields(), 'workingDirectory', 'providers'];
      const sourceOf = (k) => info.owned[k] === 'user' ? 'settings.json' : info.owned[k] === 'project' ? 'project settings.json' : info.owned[k] === 'managed' ? "your organisation's settings" : 'config.json or default';
      if (!key) {
        const all = {};
        for (const f of fields) all[f] = displayValue(f, getPath(cfg, f));
        emit(JSON.stringify(all, null, 2), { config: all, owned: info.owned });
        return;
      }
      if (/^env\.[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        const { data } = readSettings();
        const v = getPath(data, key);
        const shown = displayValue(key, v);
        emit(v === undefined ? `${key} is not set in your settings.json` : typeof shown === 'string' ? shown : JSON.stringify(shown), { key, value: shown === undefined ? null : shown, source: 'settings.json' });
        return;
      }
      if (!fields.includes(key) && !/^providers\.[^.]+$/.test(key)) fail(`"${key}" is not a setting (see: silo config --help)`, 2);
      const v = displayValue(key, getPath(cfg, key));
      if (v === undefined) fail(`"${key}" is not set`);
      emit(typeof v === 'string' ? v : JSON.stringify(v, null, 2), { key, value: v, source: sourceOf(key) });
      return;
    }
    case 'set': {
      const key = pos[0];
      if (!key) fail('config set needs a key and a value, e.g. config set theme dark', 2);
      if (/^providers(\.|$)/.test(key) || key === 'provider') {
        if (key === 'provider') fail('use: silo provider use <name>', 2);
        fail('providers are changed with: silo provider add / remove / use', 2);
      }
      const secret = settings.SECRET_FIELDS.includes(key) || (/^env\./.test(key) && /(KEY|TOKEN|SECRET|PASSWORD)$/i.test(key));
      let value;
      if (flags.stdin) {
        if (pos.length > 1) fail('give the value on standard input or as an argument, not both', 2);
        value = await readSecretFromStdin(key);
      } else {
        if (secret) fail(`${key} holds a secret, which is never taken from the command line. Pipe it in: silo config set ${key} --stdin`, 2);
        if (pos.length < 2) fail(`config set ${key} needs a value`, 2);
        if (pos.length > 2) fail(`config set takes one value; quote it if it has spaces`, 2);
        value = pos[1];
        if (key === 'network.proxy' && load('platform/index.js').shownProxy(value).includes('…@') && !String(value).includes('${')) fail(`the address holds a password, which is never taken from the command line. Pipe it in: silo config set ${key} --stdin`, 2);
      }
      notTheirs(effective(), key, key, value);
      const { file, data } = readSettings();
      if (/^env\./.test(key)) {
        const name = key.slice(4);
        const { ENV_NAME } = load('platform/index.js');
        if (!ENV_NAME.test(name)) fail(`${name} is not a valid variable name`, 2);
        data.env = { ...(isRecord(data.env) ? data.env : {}), [name]: secret ? keepKey(key, String(value)) : String(value) };
      } else if (key === 'workingDirectory') {
        const dir = path.resolve(String(value).replace(/^~(?=$|\/)/, os.homedir()));
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`no such folder: ${dir}`);
        data.workingDirectory = String(value);
      } else {
        // As written if that is valid (a string), else read as JSON (numbers, true/false).
        let v = value;
        let msg = settings.checkSetting(key, v);
        if (msg === 'unknown') fail(`"${key}" is not a setting you can set (see: silo config --help)`, 2);
        if (msg && !flags.stdin) {
          try {
            const parsed = JSON.parse(String(value));
            const m2 = settings.checkSetting(key, parsed);
            if (!m2) {
              v = parsed;
              msg = null;
            }
          } catch {
            /* keep the first reason */
          }
        }
        if (msg) fail(`${key}: ${msg}`, 2);
        const no = key === 'permissionMode' ? settings.policy.why('mode', v) : null;
        if (no) fail(no, 5);
        if (secret) v = keepKey(key, v);
        const [a, b] = key.split('.');
        if (b === undefined) data[a] = v;
        else data[a] = { ...(isRecord(data[a]) ? data[a] : {}), [b]: v };
        value = v;
      }
      writeSettings(file, data);
      emit(`Set ${key} in ${file}.`, { file, key, value: displayValue(key, value) });
      return;
    }
    case 'unset': {
      const key = pos[0];
      if (!key) fail('config unset needs a key', 2);
      const { file, data } = readSettings();
      const parts = key.split('.');
      if (parts.length > 2) fail(`"${key}" is not a setting (providers are removed with: silo provider remove)`, 2);
      const [a, b] = parts;
      let had = false;
      if (b === undefined) {
        had = a in data;
        delete data[a];
      } else if (isRecord(data[a])) {
        had = b in data[a];
        load('platform/index.js').dropSecret(data[a][b]);
        delete data[a][b];
        if (!Object.keys(data[a]).length) delete data[a];
      }
      if (!had) {
        emit(`${key} was not set in ${file}; nothing changed.`, { file, key, changed: false });
        return;
      }
      writeSettings(file, data);
      emit(`Removed ${key} from ${file}.`, { file, key, changed: true });
      return;
    }
    case undefined:
      fail('config needs a command: path, get, set or unset (see --help)', 2);
    // eslint-disable-next-line no-fallthrough
    default:
      fail(`unknown command "config ${sub}" (see --help)`, 2);
  }
}

/** The way to the network, when anything decides about it */
function networkLine(n) {
  const parts = [];
  if (n.proxy) parts.push(`${n.proxy} (${n.from})`);
  else if (n.from === 'network.proxy') parts.push('no proxy (network.proxy)');
  if (n.caFile) parts.push(n.caFile.problem ? `${n.caFile.from}: ${n.caFile.problem}` : `${n.caFile.count} certificate ${n.caFile.count === 1 ? 'authority' : 'authorities'} from ${n.caFile.path}`);
  if (n.clientCert) parts.push(n.clientCert.problem ? `network.clientCert: ${n.clientCert.problem}` : `client certificate ${n.clientCert.path}`);
  if (n.offline) parts.push('offline');
  return parts.join('; ');
}

/** The connections as lines: ok, FAILED or - (not tried), what, its host and the time; under a failed one the reason */
function reachLines(reach, status) {
  const word = (r) => (r.skipped ? '-' : r.ok ? 'ok' : 'FAILED');
  const width = (get) => Math.max(...reach.map((r) => get(r).length));
  const [names, hosts] = [width((r) => r.name), width((r) => r.host)];
  const issuers = [...new Set(reach.map((r) => r.issuer).filter(Boolean))];
  const other = (r) => (r.via && r.via !== status.proxy ? `  through ${r.via}` : '');
  return [
    ...reach.flatMap((r) => [
      `${word(r).padEnd(6)}  ${r.name.padEnd(names)}  ${r.host.padEnd(hosts)}  ${r.skipped ?? `${r.ms} ms${other(r)}`}`.trimEnd(),
      ...(r.error ? [`        ${r.error}`] : []),
    ]),
    ...issuers.map((i) => `\n${reach.filter((r) => r.issuer === i).length} of these show a certificate signed by ${i}, which is not a public authority.`),
  ];
}

/** What an organisation set here, for the end of doctor's list; nothing on a copy nobody manages */
function managedLines(m) {
  if (!m) return [];
  return ['', `managed by      ${m.files.join('\n                ')}`, ...m.locks.map((l) => `                ${l.text}`), '                (silo doctor --policy tries each lock)'];
}

/** doctor --policy: what is in force from an organisation's managed settings, and each lock tried */
async function doctorPolicy() {
  const { cfg, info, layer } = effective();
  const { policy } = load('config/index.js');
  load('plugins/index.js'); // says which required plugins are there
  const r = await load('app/index.js').checkPolicy(cfg);
  if (!r) {
    const at = policy.place();
    return emit(`This copy is not managed: there is no ${at || 'place for managed settings on this system'}.`, { managed: false, path: at });
  }
  const m = info.managed;
  const settings = Object.fromEntries(Object.keys(info.owned).filter((k) => info.owned[k] === 'managed').map((k) => [k, displayValue(k, getPath(cfg, k)) ?? null]));
  const added = m.lists || {};
  const env = Object.entries(layer.envOwners()).filter(([, o]) => o === 'managed').map(([name]) => name);
  const { replace = {}, off = [], append } = (cfg.prompt && cfg.prompt.managed) || {};
  const prompt = { replaced: Object.keys(replace), leftOut: off, added: !!append };
  const promptText = [prompt.replaced.length ? `replaces ${prompt.replaced.join(', ')}` : '', off.length ? `leaves out ${off.join(', ')}` : '', append ? 'adds a text at the end' : ''].filter(Boolean).join('; ');
  const problems = m.problems.map((p) => `${p.file}: ${p.key}: ${p.message}`);
  const failed = r.locks.filter((l) => !l.holds).map((l) => l.key);
  const row = (name, text) => `${name.padEnd(14)}  ${text}`;
  const tries = (t) => {
    const right = t.is === t.should;
    return `    ${right ? 'ok   ' : 'WRONG'}  ${t.is.padEnd(7)}  ${t.what}${right ? '' : ` (should be ${t.should})`}${t.said ? `\n${' '.repeat(20)}${t.said}` : ''}`;
  };
  const lines = [
    row('managed by', m.files.join(`\n${' '.repeat(16)}`)),
    ...(m.hash ? [row('sha256', m.hash)] : []),
    ...(m.stop ? ['', m.stop] : []),
    '',
    'Settings',
    ...Object.entries(settings).map(([k, v]) => (v === null || v === '' ? `  ${k}: not set, and nobody else sets it` : `  ${k} = ${typeof v === 'string' ? v : JSON.stringify(v)}`)),
    ...Object.entries(added).map(([k, v]) => `  ${k}: adds ${v.join(', ')}`),
    ...env.map((name) => `  env.${name}`),
    ...(promptText ? [`  prompt: ${promptText}`] : []),
    `  rules: ${r.rules.allow} allow, ${r.rules.ask} ask, ${r.rules.deny} deny; hooks: ${r.hooks}`,
    '',
    r.locks.length ? 'Locks' : 'No locks: the files hold no "policy".',
    ...r.locks.flatMap((l) => [`  ${l.key}: ${l.text}`, ...l.tries.map(tries), ...(l.note ? [`    ${l.note}`] : [])]),
    ...(problems.length ? ['', 'Problems', ...problems.map((p) => `  - ${p}`)] : []),
    ...(r.locks.length ? ['', failed.length ? `These locks do not hold: ${failed.join(', ')}.` : 'Every lock holds.'] : []),
  ];
  const data = { managed: true, path: m.path, files: m.files, sha256: m.hash ?? null, stop: m.stop ?? null, settings, added, env, ...(promptText ? { prompt } : {}), rules: r.rules, hooks: r.hooks, locks: r.locks, problems: m.problems };
  if (JSON_OUT) process.stdout.write(JSON.stringify({ ok: r.ok, ...data, ...(r.ok ? {} : { error: m.stop ?? `These locks do not hold: ${failed.join(', ')}` }) }, null, 2) + '\n');
  else process.stdout.write(lines.join('\n') + '\n');
  if (!r.ok) process.exitCode = 1;
}

async function doctor(flags) {
  const { cfg, info, stored } = effective();
  const rows = providerRows(cfg, info);
  const active = rows.find((r) => r.active) || { name: cfg.provider, label: cfg.provider, error: `There is no provider named "${cfg.provider}".`, key: 'missing', keySource: '', model: '', baseURL: '', type: '?' };
  const problems = [];
  for (const f of info.files) {
    const label = f.scope === 'user' ? 'settings.json' : "the project's settings.json";
    if (f.error) problems.push(`${label} ${f.error}`);
    if (f.scope === 'project' && f.exists && !f.applied) problems.push(`${label} (${f.path}) is not applied: ${f.changed ? 'it changed since you trusted it' : 'you have not trusted it'} (Settings → Developer → Configuration files).`);
    if (f.applied || f.scope === 'user') for (const i of f.invalid) problems.push(`${i.key.startsWith('prompts/') ? path.join(path.dirname(settingsFile()), i.key) : `${label}: ${i.key}`}: ${i.message}`);
  }
  for (const p of info.managed?.problems ?? []) problems.push(`${p.file}: ${p.key}: ${p.message}`);
  if (info.managed?.stop) problems.unshift(info.managed.stop);
  for (const r of rows) for (const p of r.problems || []) if (r.definedIn === 'config.json') problems.push(`config.json: ${p}`);
  if (active.error) problems.unshift(`The provider in use: ${active.error}`);
  const { changes: promptParts } = load('agent/index.js').resolvePrompt(cfg);
  // The app opened from the Dock or Finder does not see what a shell profile exports.
  const notes = [];
  if (active.key === 'set' && active.keySource && /^[A-Z_][A-Z0-9_]*$/.test(active.keySource)) {
    const fromFile = info.files.some((f) => f.applied && f.keys.includes(`env.${active.keySource}`));
    if (!fromFile) notes.push(`${active.keySource} is set in this shell. The app sees it only when started from this shell (open -a "Silo Harness"); started from the Dock or Finder it does not. To be sure, put it in the "env" block of ${settingsFile()} or store the key with --key-stdin.`);
  }
  const app = load('app/index.js');
  const network = await app.networkStatus(cfg);
  if (network.problem) problems.push(`${network.problem}.`);
  // (the same goes for a proxy and a certificate file)
  const named = [network.proxy && network.from, network.caFile && network.caFile.from].filter((n) => /^[A-Z_]+$/.test(n || '') && !info.files.some((f) => f.applied && f.keys.some((k) => k.toUpperCase() === `ENV.${n}`)));
  if (named.length) notes.push(`${named.join(' and ')} ${named.length > 1 ? 'are' : 'is'} set in this shell. The app started from the Dock or Finder does not see ${named.length > 1 ? 'them' : 'it'}; network.proxy and network.caFile in ${settingsFile()} count for both.`);
  if (flags.reach && process.platform === 'darwin' && !network.from) notes.push('The app also asks macOS for a proxy, which this command cannot. Settings → Developer → Check connections shows what the app reaches.');
  const ownerOfProvider = info.owned.provider === 'user' ? 'settings.json' : info.owned.provider === 'project' ? "the project's settings.json" : info.owned.provider === 'managed' ? "your organisation's settings" : 'config.json (the window)';
  const userFile = info.files.find((f) => f.scope === 'user');
  const projectFile = info.files.find((f) => f.scope === 'project');
  const space = load('platform/index.js').currentSpace();
  const lines = [
    ...(space ? [`space           ${space.name}`] : []),
    `settings.json   ${settingsFile()}${userFile && userFile.exists ? '' : '  (not there yet)'}`,
    `config.json     ${configJsonFile()}${fs.existsSync(configJsonFile()) ? '' : '  (not there yet: the app has not been set up from the window)'}`,
    `project file    ${projectFile ? `${projectFile.path}${projectFile.exists ? (projectFile.applied ? '  (applied)' : '  (not applied)') : '  (none)'}` : '(none)'}`,
    `folder          ${cfg.workingDirectory}`,
    '',
    `provider        ${active.label} ("${active.name}", ${active.type}), chosen in ${ownerOfProvider}`,
    `base URL        ${active.baseURL || '-'}`,
    `model           ${active.model || '-'}`,
    `key             ${keyText(active)}`,
    ...(networkLine(network) ? [`network         ${networkLine(network)}`] : []),
    ...(promptParts.length ? [`system prompt   ${promptParts.map((p) => `${p.id} ${p.how === 'off' ? 'left out' : 'replaced'} (${p.from})`).join(', ')}; silo run --show-prompt prints it`] : []),
    ...managedLines(info.managed),
    '',
    problems.length ? `Problems:\n${problems.map((p) => `  - ${p}`).join('\n')}` : `No problems found in the settings.${flags.reach ? '' : ' Nothing was called yet: silo doctor --reach tries the connections.'}`,
    ...(notes.length ? ['', ...notes] : []),
  ];
  let ok = !active.error && !(userFile && userFile.error) && !info.managed?.stop;
  let reach;
  let failed = '';
  if (flags.reach) {
    if (!JSON_OUT) process.stdout.write(lines.join('\n') + '\n\n');
    if (process.stderr.isTTY) process.stderr.write('Trying the connections…\r');
    const { FileTokenStore } = load('mcp/index.js');
    reach = await app.checkReach(cfg, { tokens: new FileTokenStore(path.join(path.dirname(configJsonFile()), 'mcp-auth.json')), version: appVersion() });
    if (process.stderr.isTTY) process.stderr.write('\x1b[K');
    const [bad, tried] = [reach.filter((r) => !r.ok && !r.skipped).length, reach.filter((r) => !r.skipped).length];
    if (bad) failed = `${bad} of ${tried} connections failed`;
    lines.length = 0;
    lines.push(...reachLines(reach, network), '', failed ? `${failed}.` : `${tried === 1 ? 'The connection' : `All ${tried} connections`} answered.`);
    if (bad) ok = false;
  }
  const data = { usable: ok, ...(space ? { space: space.name } : {}), files: { settings: settingsFile(), config: configJsonFile(), project: projectFile ? projectFile.path : null }, folder: cfg.workingDirectory, provider: active, chosenIn: ownerOfProvider, promptParts, problems, notes, network, ...(info.managed ? { managed: { files: info.managed.files, sha256: info.managed.hash ?? null, locks: info.managed.locks } } : {}), ...(reach ? { reach } : {}), storedProvider: stored.provider };
  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({ ok, ...data, ...(ok ? {} : { error: active.error || (userFile && userFile.error) ? problems[0] : failed }) }, null, 2) + '\n');
  } else process.stdout.write(lines.join('\n') + '\n');
  if (!ok) process.exitCode = 1;
}

// ---------- Run ----------

/** Seconds as timeout(1) takes them: 90, 90s, 10m, 1h */
function duration(text) {
  if (text === undefined) return undefined;
  const m = /^(\d+(?:\.\d+)?)([smh]?)$/.exec(text.trim());
  const ms = m ? Number(m[1]) * { '': 1000, s: 1000, m: 60_000, h: 3_600_000 }[m[2]] : 0;
  if (!(ms > 0) || ms > 2 ** 31 - 1) fail(`--timeout: expected a time like 90, 90s, 10m or 1h, got "${text}"`, 2);
  return ms;
}

/**
 * What was piped in, '' for nothing (a terminal, /dev/null). A pipe or a file is read to its end. A program that starts
 * silo with an input it never closes (Node's spawn does, over a socket) would keep the run waiting for ever, so a
 * socket that brings nothing in 3 seconds counts as nothing, unless it must bring the prompt.
 */
async function readPiped(needed, say) {
  let st;
  try {
    st = fs.fstatSync(0);
  } catch {
    return '';
  }
  if (process.stdin.isTTY || !(st.isFIFO() || st.isFile() || st.isSocket())) return '';
  const chunks = [];
  let slow;
  await new Promise((resolve, reject) => {
    slow = setTimeout(() => {
      if (!st.isSocket() || needed) return say('Waiting for the end of standard input (add < /dev/null when nothing is piped in).');
      say('Nothing came on standard input in 3 seconds: going on without it.');
      process.stdin.destroy();
      resolve();
    }, 3000);
    process.stdin.on('data', (c) => {
      if (st.isSocket()) clearTimeout(slow);
      chunks.push(c);
    });
    process.stdin.on('end', resolve);
    process.stdin.on('error', reject);
  }).finally(() => clearTimeout(slow));
  const buf = Buffer.concat(chunks);
  if (buf.subarray(0, 8000).includes(0)) fail('standard input is not text', 2);
  return buf.toString('utf8');
}

const RUN_EXIT = { max_turns: 3, loop: 3, timeout: 3, hook: 3, max_spend: 4 };
const seconds = (n) => (n < 60 ? `${n} s` : `${Math.floor(n / 60)} min ${Math.round(n % 60)} s`);
const some = (n, one, more = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;

/** Why a sub-session's turn ended, when it is not done */
const TURN_ENDS = { aborted: 'stopped', max_turns: 'at its turn limit', max_spend: 'at the spending limit', loop: 'stopped in a loop', error: 'with an error', plan: 'with a plan' };

/** The run as a person follows it, on standard error */
function runProgress(say, note) {
  const calls = new Map();
  const refused = new Set();
  const names = new Map();
  /** A call of a sub-session, by whose it is (two sessions may give their calls the same id) */
  const key = (ev) => `${ev.session ?? ''} ${ev.id}`;
  const by = (ev) => (ev.session ? `${names.get(ev.session)}: ` : '');
  return (ev) => {
    if (ev.type === 'start') note(`${ev.run}  ${ev.agent ? `${ev.agent}, ` : ''}${ev.model} (${ev.provider}), ${ev.mode} mode, ${ev.folder}`);
    else if (ev.type === 'session') {
      names.set(ev.session, ev.title);
      note(ev.state === 'running' ? `  begins  ${ev.title} (${ev.agent ? `${ev.agent}, ` : ''}${ev.model}, ${ev.mode} mode)` : `  ends    ${ev.title}${ev.reason === 'done' ? '' : ` (${TURN_ENDS[ev.reason] ?? ev.reason})`}`);
    }
    else if (ev.type === 'text' && !ev.last) note(ev.text.trim());
    else if (ev.type === 'tool') calls.set(key(ev), ev.action);
    else if (ev.type === 'refused' && ev.id) refused.add(key(ev));
    else if (ev.type === 'tool_end') note(`  ${refused.has(key(ev)) ? 'refused' : ev.ok ? 'ok     ' : 'failed '} ${by(ev)}${calls.get(key(ev)) ?? ev.name}${ev.ms >= 1000 ? `  (${seconds(Math.round(ev.ms / 1000))})` : ''}`);
    else if (ev.type === 'notice') say(`${by(ev)}${ev.text}`);
  };
}

/** After the answer: what the run did, and the actions it could not do with the rule that would allow each */
function runSummary(r) {
  const tokens = r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite;
  const lines = [[r.ok ? 'Done' : 'Ended', `in ${seconds(r.seconds)}:`, [some(r.toolCalls, 'tool call'), some(tokens, 'token'), ...(r.usd === undefined ? [] : [`$${r.usd.toFixed(r.usd < 0.01 ? 4 : 2)}`]), ...(r.changed.length ? [`changed ${r.changed.join(', ')}`] : [])].join(', ')].join(' ')];
  if (r.goal) lines.push(`Goal ${r.goal.met ? 'met' : 'not met'} after ${some(r.goal.checks, 'check')}.`);
  return [...lines, ...refusedLines(r.refused)].join('\n');
}

/** Lines for the actions nobody was there to allow, with the rules that would */
function refusedLines(refused) {
  if (!refused.length) return [];
  const rules = [...new Set(refused.flatMap((x) => x.allow || []))];
  return [
    `${some(refused.length, 'action was', 'actions were')} refused, since nobody was there to allow ${refused.length === 1 ? 'it' : 'them'}:`,
    ...refused.map((x) => `  ${x.action}${x.reason ? ` (${x.reason})` : ''}`),
    ...(rules.length ? [`To allow next time: ${rules.map((x) => `--allow "${x}"`).join(' ')}`] : []),
  ];
}

// ---------- A flow ----------

/** A person is needed: 4, so that a script can tell it from a run that failed */
const FLOW_EXIT = { waiting: 4, stuck: 4, paused: 3, stopped: 3 };
const FLOW_STATES = { running: 'begins', waiting: 'waits', done: 'done', refused: 'not approved', stuck: 'stuck', failed: 'failed', skipped: 'skipped' };

/** What --flow and --resume of a flow's run take */
function flowOptions(words, flags, given) {
  const not = NOT_A_FLOW.find(given);
  if (not) fail(`--${not} does not go with a flow: its file says ${not.startsWith('max-') ? 'where it stops (limits:)' : 'what is done'}`, 2);
  if (words.length) fail(`a flow takes no prompt ("${words.join(' ')}"): what it asks for goes in --answer name="…"`, 2);
  if (given('flow') === given('resume')) fail(given('flow') ? '--flow starts a new run and --resume goes on with one: give one of them' : '--approve, --send-back, --answer, --limits, --record and --yes are for a flow: silo run --flow <name>, or --resume <run>', 2);
  const sign = given('approve') || given('send-back');
  if (given('approve') && given('send-back')) fail('--approve and --send-back do not go together', 2);
  if (given('flow') && (sign || given('limits'))) fail(`--${given('limits') ? 'limits' : given('approve') ? 'approve' : 'send-back'} is for a run that waits: silo run --resume <run>`, 2);
  if (given('resume') && (given('answer') || given('yes'))) fail(`--${given('yes') ? 'yes' : 'answer'} is for the start of a flow: silo run --flow <name>`, 2);
  const answers = {};
  for (const a of flags.answer) {
    const at = a.indexOf('=');
    if (at < 1) fail(`--answer: expected name=value, got "${a}"`, 2);
    answers[a.slice(0, at).trim()] = a.slice(at + 1);
  }
  return { flow: flags.flow, answers, agree: flags.yes === true, limits: flags.limits, ...(given('record') ? { record: flags.record && path.resolve(flags.record) } : {}), ...(sign ? { sign: { approve: flags.approve === true, ...(given('send-back') ? { note: flags['send-back'] } : {}) } } : {}) };
}

/** The flow as a person follows it, on standard error: a line for each step that begins or ends */
function flowProgress(say, note) {
  return (ev) => {
    if (ev.type === 'start') note(`${ev.run}  ${ev.resumed ? 'goes on with ' : ''}${ev.flow}, ${ev.model} (${ev.provider}), ${ev.mode} mode, ${ev.folder}`);
    else if (ev.type === 'step') note(`  ${(FLOW_STATES[ev.state] ?? ev.state).padEnd(12)} ${ev.step}${ev.round > 1 ? `, round ${ev.round}` : ''}${ev.state !== 'running' && ev.seconds ? `  (${seconds(ev.seconds)})` : ''}${ev.note ? `  ${ev.note}` : ''}`);
    else if (ev.type === 'refused') note(`  refused      ${ev.step ? `${ev.step}: ` : ''}${ev.action}`);
    else if (ev.type === 'notice') say(ev.text);
  };
}

function flowSummary(r) {
  const money = r.spent.usd === undefined ? [] : [`$${r.spent.usd.toFixed(r.spent.usd < 0.01 ? 4 : 2)}`];
  return [
    `${r.ok ? 'Done' : 'Ended'} in ${seconds(Math.round(r.spent.minutes * 60))} of work: ${[some(r.spent.tokens, 'token'), ...money].join(', ')}. Each step's result: ${r.results}`,
    ...(r.record ? [`The record of the run: ${r.record}`] : []),
    ...(r.worktree ? [`It worked in ${r.worktree.path}, on the branch ${r.worktree.branch}.`] : []),
    ...(r.waits?.files ? [`Changed so far: ${r.waits.files.join(', ')}`] : []),
    ...(r.waits?.uncovered ? [r.waits.uncovered] : []),
    ...refusedLines(r.refused),
  ].join('\n');
}

/** `silo flow record`: what is kept of a run, printed or written to a file */
function flowCmd(sub, args, flags) {
  if (sub !== 'record') fail(`${sub ? `unknown command "flow ${sub}"` : 'flow needs a command: record'} (see: silo flow --help; a flow is started with silo run --flow <name>)`, 2);
  const extra = Object.keys(flags).filter((f) => !['cwd', 'json'].includes(f) && !(Array.isArray(flags[f]) && !flags[f].length));
  if (extra.length) fail(`flow record does not take --${extra[0]} (see: silo flow --help)`, 2);
  const [run, file, more] = args;
  if (!run || more) fail('flow record takes a run and, if you like, a file: silo flow record <run|last> [<file>]', 2);
  const { flowRecord } = load('run.js');
  const json = file ? /\.json$/i.test(file) : JSON_OUT;
  // Standard output is the record's alone
  console.log = console.info = console.error;
  let text;
  try {
    text = flowRecord({ dataDir: path.dirname(configJsonFile()), cwd: path.resolve(flags.cwd ?? '.'), run, format: json ? 'json' : 'markdown' });
  } catch (err) {
    fail(err.message, err.usage ? 2 : 1);
  }
  if (!file) return emit(text, json ? { record: JSON.parse(text) } : {});
  try {
    fs.writeFileSync(file, text);
  } catch (err) {
    fail(`${file} could not be written (${err.code || err.message})`);
  }
  emit(`Written to ${file}`, { file: path.resolve(file) });
}

/** What --schema names: a file, or the schema itself when it starts with { */
function schemaFlag(v) {
  if (v === undefined) return undefined;
  let text = v;
  if (!v.trim().startsWith('{')) {
    try {
      text = fs.readFileSync(v, 'utf8');
    } catch (err) {
      fail(`--schema: ${v} could not be read (${err.code || err.message})`, 2);
    }
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    fail(`--schema: ${text === v ? 'what follows it' : v} is not JSON: ${err.message}`, 2);
  }
}

/** What a run is started with, whatever it does */
function runHow(flags, mode) {
  return {
    dataDir: path.dirname(configJsonFile()),
    appRoot: path.join(__dirname, '..'),
    version: appVersion(),
    cwd: path.resolve(flags.cwd ?? '.'),
    folders: flags['add-dir'].map((f) => path.resolve(f)),
    mode,
    provider: flags.provider,
    model: flags.model,
    allow: flags.allow,
    deny: flags.deny,
    sandbox: flags.sandbox,
    mcp: !flags['no-mcp'],
    secrets: !flags['no-secrets'],
  };
}

/** silo run --show-prompt: the prompt goes to standard output as it is sent, what is said of it to standard error */
async function showPrompt(runPrompt, how) {
  const { prompt, note, changes } = await runPrompt(how).catch((err) => fail(err.message, err.policy ? 5 : err.usage ? 2 : 1));
  emit(prompt, { prompt, note, changes: changes ? changes.split('\n') : [] });
  if (!JSON_OUT) process.stderr.write(`\nsilo: ${prompt.length.toLocaleString('en-US')} characters. A note with the folder, the date and the mode goes with the first message.\n${changes ? `${changes}\n` : ''}`);
  await new Promise((resolve) => process.stdout.write('', resolve));
  process.exit(0);
}

async function runCmd(words, flags) {
  const extra = Object.keys(flags).filter((f) => !RUN_FLAGS.has(f) && !(Array.isArray(flags[f]) && !flags[f].length));
  if (extra.length) fail(`run does not take --${extra[0]} (see: silo run --help)`, 2);
  if (flags.json && flags.stream) fail('--json and --stream do not go together', 2);
  const { RUN_MODES, isFlowRun, runFlow, runPrompt, runSilo } = load('run.js');
  const mode = flags.mode ?? 'ask';
  if (!RUN_MODES.includes(mode)) fail(`--mode: expected ${RUN_MODES.join(', ')}, got "${mode}"`, 2);
  const given = (f) => (Array.isArray(flags[f]) ? flags[f].length > 0 : flags[f] !== undefined);
  const flow = FLOW_ONLY.some(given) || (given('resume') && isFlowRun(path.dirname(configJsonFile()), flags.resume));
  const flowRun = flow && flowOptions(words, flags, given);
  const timeoutMs = duration(flags.timeout);
  const maxTurns = int('max-turns', flags['max-turns']);
  const maxTokens = int('max-tokens', flags['max-tokens']);
  const maxUsd = flags['max-usd'] === undefined ? undefined : Number(flags['max-usd']);
  if (maxUsd !== undefined && !(maxUsd > 0 && Number.isFinite(maxUsd))) fail(`--max-usd: expected dollars above 0, such as 0.50, got "${flags['max-usd']}"`, 2);
  const schema = schemaFlag(flags.schema);
  const audit = flags.audit === undefined ? undefined : path.resolve(flags.audit);
  if (audit) {
    try {
      fs.closeSync(fs.openSync(audit, 'a', 0o600));
    } catch (err) {
      fail(`--audit: ${audit} could not be written (${err.code || err.message})`, 2);
    }
  }
  // Standard output is the answer's alone: what the app's code logs goes to standard error
  console.log = console.info = console.error;
  await requiredPlugins(PLUGIN_WAIT_MS.run);
  if (flags['show-prompt'] && !flow) return showPrompt(runPrompt, { ...runHow(flags, mode), agent: flags.agent, schema });
  const quiet = flags.quiet || flags.json || flags.stream;
  const dim = process.stderr.isTTY && !process.env.NO_COLOR ? (s) => `\x1b[2m${s}\x1b[22m` : (s) => s;
  const say = (text) => void (flags.quiet || process.stderr.write(`silo: ${text}\n`));
  const note = (text) => void process.stderr.write(`${dim(text)}\n`);
  const typed = words.join(' ').trim() || (flags.goal ?? '').trim();
  const piped = flow ? '' : await readPiped(!typed && !flags.check, say);
  if (!flow && !typed && !flags.check && !piped.trim()) fail('run needs something to do: silo run "<what to do>" (see: silo run --help)', 2);

  load('platform/index.js').noteRunning('silo run');

  const stop = stoppable();
  // The reader went away (silo run ... | head -1): nobody is left to answer
  process.stdout.on('error', () => process.exit(1));
  const follow = quiet ? (ev) => ev.warn && say(ev.text) : (flow ? flowProgress : runProgress)(say, note);
  const line = (ev) => process.stdout.write(JSON.stringify(ev) + '\n');
  let r;
  const { folders, ...how } = { ...runHow(flags, mode), maxTurns, timeoutMs, resume: flags.resume, audit };
  const tell = flags.stream ? line : follow;
  try {
    r = flow
      ? await runFlow({ ...how, ...flowRun, mode: flags.mode }, tell, stop.signal)
      : await runSilo({ ...how, folders, prompt: typed || piped, piped: typed && piped.trim() ? piped : undefined, goal: flags.goal, check: flags.check, agent: flags.agent, schema, maxUsd, maxTokens }, tell, stop.signal);
  } catch (err) {
    fail(err.message, err.policy ? 5 : err.usage ? 2 : 1);
  }
  if (flags.json) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
  else if (!flags.stream && r.result.trim()) process.stdout.write(r.result.replace(/\n*$/, '\n'));
  if (!quiet) note(flow ? flowSummary(r) : runSummary(r));
  if (r.error && !flags.stream && !flags.json) process.stderr.write(`silo: ${scrubbed(r.error)}\n`);
  // Whatever still holds the process open (a server's pipe) must not keep the script waiting
  const status = stop.code() || (r.ok ? 0 : (flow ? FLOW_EXIT[r.state] : RUN_EXIT[r.reason]) ?? 1);
  await new Promise((resolve) => process.stdout.write('', resolve));
  process.exit(status);
}

// ---------- Cases ----------

/** Ctrl-C and kill let what runs end what it started; a second one leaves at once. `code()`: the exit code after one */
function stoppable() {
  const ctl = new AbortController();
  let code = 0;
  for (const [name, n] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.on(name, () => {
      if (code) process.exit(n);
      code = n;
      ctl.abort();
    });
  }
  return { signal: ctl.signal, code: () => code };
}

async function casesCmd(words, flags, models) {
  const extra = Object.keys(flags).filter((f) => !CASES_FLAGS.has(f) && f !== 'json' && !(Array.isArray(flags[f]) && !flags[f].length));
  if (extra.length) fail(`cases does not take --${extra[0]} (see: silo cases --help)`, 2);
  const { RUN_MODES } = load('run.js');
  const mode = flags.mode ?? 'acceptEdits';
  if (!RUN_MODES.includes(mode)) fail(`--mode: expected ${RUN_MODES.join(', ')}, got "${mode}"`, 2);
  const { listCases, siloCases } = load('cases-run.js');
  const { listText, MOST_PARALLEL, reportPage, resultText } = load('cases/index.js');
  // Standard output is the result's alone: what the app's code logs goes to standard error
  console.log = console.info = console.error;
  const { folders, model, ...how } = runHow(flags, mode);
  if (words[0] === 'list') {
    if (words.length > 1) fail('cases list takes no names', 2);
    const cases = await listCases(how).catch((err) => fail(err.message, err.policy ? 5 : err.usage ? 2 : 3));
    emit(cases.length ? listText(cases) : `There are no cases for ${how.cwd}. A case is a Markdown file in .silo-harness/cases (docs/cases.md).`, { cases });
    if (cases.some((c) => c.problems.length)) process.exitCode = 3;
    return;
  }
  const tries = int('tries', flags.tries);
  const parallel = int('parallel', flags.parallel);
  if (tries > 50) fail('--tries: 50 at most', 2);
  if (parallel > MOST_PARALLEL) fail(`--parallel: ${MOST_PARALLEL} at most`, 2);
  const report = flags.report === undefined ? undefined : path.resolve(flags.report);
  if (report !== undefined && (!fs.existsSync(path.dirname(report)) || (fs.existsSync(report) && fs.statSync(report).isDirectory()))) fail(`--report: ${flags.report} is not a file that can be written`, 2);
  const stop = stoppable();
  load('platform/index.js').noteRunning('silo cases');
  const quiet = flags.quiet || flags.json;
  const say = (text) => void (quiet || process.stderr.write(`${text}\n`));
  const told = (ev) => {
    if (ev.type === 'text') return say(ev.text);
    if (ev.type !== 'off') return;
    const { came } = ev;
    say(`${came.state === 'passed' ? 'passed ' : came.state === 'failed' ? 'failed ' : 'not run'}  ${ev.case}${models.length > 1 ? `, ${ev.column}` : ''}${ev.of > 1 ? `, try ${ev.try} of ${ev.of}` : ''}${came.why ? `: ${scrubbed(came.why)}` : ''}`);
  };
  let done;
  try {
    done = await siloCases({ ...how, names: words, models, tries, parallel, against: flags.against, agree: flags.yes === true }, told, stop.signal);
  } catch (err) {
    fail(err.message, err.policy ? 5 : err.usage ? 2 : 3);
  }
  if (report) {
    try {
      fs.writeFileSync(report, reportPage(done.result));
    } catch (err) {
      process.stderr.write(`silo: the report could not be written to ${report} (${err.code || err.message})\n`);
    }
  }
  say('');
  process.stdout.write(flags.json ? `${JSON.stringify(done.result, null, 2)}\n` : `${resultText(done.result, done.dir)}\n`);
  await new Promise((resolve) => process.stdout.write('', resolve));
  process.exit(stop.code() || done.code);
}

// ---------- In an editor ----------

const appVersion = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;

function acpSetup() {
  // In the app this file is inside the archive, and the command lies beside it: Contents/Resources/bin/silo
  const command = path.join(__dirname, 'silo').replace(`${path.sep}app.asar${path.sep}`, path.sep);
  const server = { command, args: ['acp'], env: {} };
  const zed = { agent_servers: { Silo: { type: 'custom', ...server } } };
  const jetbrains = { default_mcp_settings: {}, agent_servers: { Silo: server } };
  const show = (v) => JSON.stringify(v, null, 2);
  emit(
    `Zed: open the settings file (zed: open settings file) and add
${show(zed)}
Then choose Silo under + in the agent panel.

JetBrains IDEs: in AI Chat, open the menu in the upper right corner, choose Add Custom Agent, and add to ~/.jetbrains/acp.json
${show(jetbrains)}

Any other editor that speaks the Agent Client Protocol: it starts the command above, with the argument acp.`,
    { zed, jetbrains },
  );
}

async function acpCmd(words, flags) {
  if (words.length) fail('acp takes no arguments (see: silo acp --help)', 2);
  const extra = Object.keys(flags).filter((f) => !ACP_FLAGS.has(f) && f !== 'json' && !(Array.isArray(flags[f]) && !flags[f].length));
  if (extra.length) fail(`acp does not take --${extra[0]} (see: silo acp --help)`, 2);
  if (flags.setup) return acpSetup();
  const { RUN_MODES } = load('run.js');
  if (flags.mode && !RUN_MODES.includes(flags.mode)) fail(`--mode: expected ${RUN_MODES.join(', ')}, got "${flags.mode}"`, 2);
  if (process.stdin.isTTY) process.stderr.write('silo: this is for an editor to start; it waits for one on standard input (see: silo acp --setup). Ctrl-C ends it.\n');
  // Standard output is the protocol's alone: what the app's code logs goes to standard error
  console.log = console.info = console.error;
  const { serveEditor } = load('acp.js');
  load('platform/index.js').noteRunning("an editor's panel");
  await requiredPlugins(PLUGIN_WAIT_MS.acp);
  // An editor that is closed ends its agents: what they started ends with them
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => process.stdin.destroy());
  await serveEditor({
    dataDir: path.dirname(configJsonFile()),
    appRoot: path.join(__dirname, '..'),
    version: appVersion(),
    mode: flags.mode,
    provider: flags.provider,
    model: flags.model,
    mcp: !flags['no-mcp'],
    input: process.stdin,
    output: process.stdout,
  });
  process.exit(0);
}

// ---------- Plugins ----------

/** The values --set and --set-env give (and `plugin set`'s own arguments), by key */
function settingsFrom(flags, settings, pairs = []) {
  const values = {};
  const split = (text, what) => {
    const at = text.indexOf('=');
    if (at < 1) fail(`${what} needs <key>=<${what === '--set-env' ? 'VAR' : 'value'}>, not "${at < 0 ? text : ''}"`, 2);
    return [text.slice(0, at), text.slice(at + 1)];
  };
  for (const text of [...pairs, ...flags.set]) {
    const [key, value] = split(text, '--set');
    if (value && settings.find((s) => s.key === key)?.secret) fail(`${key} is a secret, which is never taken from the command line (it would stay in your shell history). Use --set-env ${key}=<VAR>.`, 2);
    values[key] = value;
  }
  for (const text of flags['set-env']) {
    const [key, name] = split(text, '--set-env');
    if (!process.env[name]) fail(`--set-env ${key}: the environment variable ${name} is not set`, 2);
    values[key] = process.env[name];
  }
  return values;
}

/** `usual`: the answer of an empty line */
function askYesNo(question, usual = false) {
  const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.on('close', () => resolve(false));
    rl.question(`${question} [${usual ? 'Y/n' : 'y/N'}] `, (a) => {
      resolve(a.trim() ? /^y(es)?$/i.test(a.trim()) : usual);
      rl.close();
    });
  });
}

/**
 * The answers to a review, by plugin: which of the settings that need one get a yes (--agree <key>), and which files of
 * yours give way to the new version's (--take <file>).
 */
function answersFrom(flags, reviewed) {
  const answers = { agree: {}, take: {}, over: flags.force ? reviewed.filter((r) => r.inWay).map((r) => r.name) : [] };
  const give = (what, wanted, has, none) => {
    for (const x of wanted) {
      const of = reviewed.filter((r) => has(r, x));
      if (!of.length) fail(`${none} "${x}" (see what it says above, or: silo plugin --help)`, 2);
      for (const r of of) (answers[what][r.name] ??= []).push(x);
    }
  };
  give('agree', flags.agree, (r, x) => r.sets.some((s) => s.key === x && s.asks), 'nothing in it needs a yes to');
  give('take', flags.take, (r, x) => (r.mine ?? []).some((m) => m.file === x), 'you did not change a file');
  return answers;
}

/** The questions a review leaves open, one at a time: each value that needs a yes, each file of yours it meets */
async function askEach(reviewed, answers) {
  const { editText, setText } = load('plugins/index.js');
  for (const r of reviewed) {
    for (const key of new Set(r.sets.filter((s) => s.asks && !s.agreed).map((s) => s.key))) {
      if (answers.agree[r.name]?.includes(key)) continue;
      const rows = r.sets.filter((s) => s.key === key && !s.agreed);
      if (await askYesNo(`\n${rows.map((s) => setText(s)).join('\n')}\nUse this?`)) (answers.agree[r.name] ??= []).push(key);
    }
    for (const m of r.mine ?? []) {
      if (answers.take[r.name]?.includes(m.file)) continue;
      if (!(await askYesNo(`\n${editText(m)}\nKeep yours?`, true))) (answers.take[r.name] ??= []).push(m.file);
    }
  }
}

/** Shows a review, asks, installs. Without a terminal and without --yes it only shows it. */
async function agreeAndInstall(svc, r, verb, flags) {
  const { reviewText } = load('plugins/index.js');
  const values = settingsFrom(flags, r.settings);
  const reviewed = [...r.brings, r];
  if (!JSON_OUT) process.stdout.write(`${reviewText(r)}\n\n`);
  const answers = answersFrom(flags, reviewed);
  const canAsk = process.stdin.isTTY && process.stdout.isTTY && !JSON_OUT;
  if (!flags.yes && !(canAsk && (await askYesNo(`${verb} ${r.name}?`)))) {
    svc.cancel(r.token);
    if (!canAsk && !JSON_OUT) {
      process.stderr.write(`silo: nothing was installed. Add --yes to ${verb.toLowerCase()} it.\n`);
      process.exitCode = 1;
    }
    return null;
  }
  for (const x of reviewed.filter((r) => r.inWay && !answers.over.includes(r.name))) {
    if (!flags.yes && (await askYesNo(`\n${x.inWay}\nPut ${x.name} in its place? The folder goes to the Trash.`))) answers.over.push(x.name);
    else {
      svc.cancel(r.token);
      fail(`${x.inWay} Add --force to put ${x.name} in its place, and the folder in the Trash.`, 1);
    }
  }
  if (!flags.yes) await askEach(reviewed, answers);
  const plugin = await svc.install(r.token, values, answers);
  if (!JSON_OUT) for (const x of reviewed) {
    const now = svc.list().find((p) => p.name === x.name);
    const waits = [...new Set(now?.sets.filter((s) => s.asks && !s.agreed && !s.waits).map((s) => s.key) ?? [])];
    if (now?.kept && (x.edited || answers.take[x.name])) process.stdout.write(`Your own files that ${x.name} no longer uses are in ${now.kept}.\n`);
    if (x.mine?.some((m) => !answers.take[x.name]?.includes(m.file))) process.stdout.write(`The files you had changed in ${x.name} are kept, in ${now.local.dir}.\n`);
    if (waits.length) process.stdout.write(`Not used until you say yes: ${waits.join(', ')} (silo plugin agree ${x.name}).\n`);
    const lost = x.settings.filter((s) => s.set && !now?.settings.some((n) => n.key === s.key && n.set));
    for (const s of lost) process.stdout.write(`Your saved "${s.title}" did not go to this version of ${x.name}. To give it one: silo plugin set ${x.name} --set-env ${s.key}=<VAR>\n`);
  }
  return plugin;
}

/** A folder may be given as a shell gives one: "./tools", "../tools" */
const linkOf = (text) => (/^\.{1,2}(\/|$)/.test(text) || (!/^[\w.-]+\/[\w.-]+(?:#.*)?$|^[~/]|:/.test(text) && fs.statSync(text, { throwIfNoEntry: false })?.isDirectory()) ? path.resolve(text) : text);

/** How long a run, and an editor that starts one, wait for a plugin their organisation requires */
const PLUGIN_WAIT_MS = { run: 60_000, acp: 20_000 };

/** Gets the plugins an organisation requires that are not here; what could not be had is said, and the run goes on (or is refused: policy.why) */
async function requiredPlugins(waitMs) {
  const { policy } = load('config/index.js');
  if (!policy.current()?.required.plugins.length) return;
  // (loaded in any case: it is what says whether they are there)
  const { svc } = openPlugins();
  if (svc.due()) await noted(() => svc.getRequired((text) => void process.stderr.write(`silo: ${text}\n`), { waitMs }));
  svc.close();
}

/** The installed plugins, held against your settings. `aside`: where what was replaced or removed last is */
function openPlugins() {
  const { Plugins, REMOVED_DIR } = load('plugins/index.js');
  const { cfg, layer } = effective();
  // The Trash is the app's to use: what is removed here waits in a folder until the app moves it there
  let aside = '';
  const svc = new Plugins({
    layer,
    keychain: () => cfg.keychain !== false,
    trash: async (dir) => {
      const to = path.join(svc.dir, REMOVED_DIR);
      fs.mkdirSync(to, { recursive: true });
      aside = path.join(to, `${path.basename(dir)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
      fs.renameSync(dir, aside);
    },
  });
  return { svc, aside: () => aside };
}

async function pluginCmd(sub, args, flags) {
  if (!sub) fail('plugin needs a command: list, install, update, rollback, agree, set, enable, disable, remove, new, check or sign (see: silo plugin --help)', 2);
  const { checkPlugin, checkText, listText, needOf, newPlugin, settingLines, setText, signPlugin } = load('plugins/index.js');
  const { svc, aside } = openPlugins();
  const [name, extra] = args;
  const only = (n, what) => {
    if (extra || (!name && n)) fail(`plugin ${sub} takes ${what} (see: silo plugin --help)`, 2);
  };
  try {
    if (sub === 'list') {
      if (name) fail('plugin list takes no arguments', 2);
      const plugins = svc.list();
      return emit(plugins.length ? listText(plugins) : 'No plugins. Add one: silo plugin install <link>', { plugins: JSON_OUT ? await svc.report() : plugins });
    }
    if (sub === 'new') {
      only(1, 'one folder');
      const dir = path.resolve(name);
      const need = flags.needs ? await needOf(svc, linkOf(flags.needs)) : undefined;
      const made = newPlugin(dir, need);
      return emit(`${made.name} is in ${dir}:\n${made.files.map((f) => `  ${f}`).join('\n')}\n\nTry it:  silo plugin check ${name}\n         silo plugin install ${linkOf(name) === name ? dir : name}`, { name: made.name, dir, files: made.files, ...(need ? { needs: need } : {}) });
    }
    if (sub === 'check') {
      only(1, 'one folder');
      const found = await checkPlugin(svc, path.resolve(name));
      const ok = !found.findings.some((f) => f.wrong);
      if (!ok) process.exitCode = 1;
      return emit(checkText(found), { ok, installs: !!found.facts, name: found.name, version: found.version, findings: found.findings });
    }
    if (sub === 'sign') {
      only(1, 'one folder');
      if (!flags['key-file']) fail('plugin sign needs --key-file <file>: your private key, kept outside the folder (add --new-key to make one there)', 2);
      const { key, file } = await signPlugin(path.resolve(name), path.resolve(flags['key-file']), { newKey: flags['new-key'] === true });
      return emit(`Signed: ${file}\nCommit it with the rest. A file changed after this needs a new signature.\n\nThe public key, for the marketplace that lists the plugin:\n  ${key}`, { file, key });
    }
    if (sub === 'install' || sub === 'add') {
      only(1, 'one link');
      const got = await svc.fetch(linkOf(name));
      let review = got.review;
      if (got.catalog) {
        const { catalog } = got;
        if (!flags.pick) {
          svc.cancel(catalog.token);
          const wide = Math.min(32, Math.max(...catalog.plugins.map((p) => p.name.length)));
          return emit(`${catalog.name || catalog.source} holds ${catalog.plugins.length} plugins. Install one with --pick <name>:\n${catalog.plugins.map((p) => `  ${p.name.padEnd(wide)}  ${(p.problem ?? p.description).slice(0, 100)}`).join('\n')}`, { installed: false, catalog });
        }
        review = await svc.pick(catalog.token, flags.pick);
      } else if (flags.pick && flags.pick !== review.name) fail(`there is one plugin there, ${review.name}, and not "${flags.pick}"`, 2);
      if (review.same) return emit(`${review.name} is installed, and this is the same version.`, { installed: true, same: true, plugin: svc.list().find((p) => p.name === review.name) });
      const plugin = await agreeAndInstall(svc, review, review.replaces ? 'Update' : 'Install', flags);
      return emit(plugin ? `Installed ${plugin.name}.` : '', plugin ? { installed: true, plugin } : { installed: false, review });
    }
    if (sub === 'update') {
      only(0, 'one name, or none for all');
      // (first those an organisation requires that are not here)
      const had = svc.list().map((p) => p.name);
      const lacked = [];
      if (!name && svc.due()) await svc.getRequired((text) => lacked.push(text), { asked: true });
      const got = name ? [] : svc.list().filter((p) => !had.includes(p.name)).map((p) => p.name);
      for (const text of lacked) if (!JSON_OUT) process.stderr.write(`silo: ${text}\n`);
      if (lacked.length) process.exitCode = 1;
      for (const n of got) if (!JSON_OUT) emit(`Installed ${n}, which your organisation requires.`);
      const names = name ? [name] : had;
      if (!names.length && !got.length && !lacked.length) return emit('No plugins.', { updated: [] });
      const results = [];
      for (const n of names) {
        try {
          const review = await svc.check(n);
          if (review.same) {
            svc.cancel(review.token);
            results.push({ name: n, state: 'newest' });
            if (!JSON_OUT) emit(`${n}: the newest version is installed.`);
            continue;
          }
          const plugin = await agreeAndInstall(svc, review, 'Update', flags);
          results.push(plugin ? { name: n, state: 'updated', version: plugin.version, commit: plugin.commit, ...(plugin.kept ? { kept: plugin.kept } : {}), ...(plugin.local ? { local: plugin.local } : {}) } : { name: n, state: 'available', review });
          if (plugin && !JSON_OUT) emit(`Updated ${n}.`);
        } catch (err) {
          if (names.length === 1) throw err;
          results.push({ name: n, state: 'failed', error: err.message });
          if (!JSON_OUT) process.stderr.write(`silo: ${n}: ${err.message}\n`);
          process.exitCode = 1;
        }
      }
      return emit('', { updated: results, ...(got.length ? { installed: got } : {}), ...(lacked.length ? { lacks: lacked } : {}) });
    }
    if (sub === 'rollback') {
      only(1, 'one name');
      const plugin = await svc.rollback(name);
      return emit(`${name} is at ${[plugin.version, plugin.commit].filter(Boolean).join(' · ') || 'the version before'} again.${plugin.local ? ` Your own files stand over it (${plugin.local.dir}).` : ''}`, { name, version: plugin.version, commit: plugin.commit });
    }
    if (sub === 'agree') {
      if (!name) fail('plugin agree takes a name, then the settings you say yes to (see: silo plugin --help)', 2);
      const find = () => svc.list().find((p) => p.name === name);
      if (!find()) fail(`there is no plugin "${name}"`, 1);
      for (const key of args.slice(1)) await svc.agree(name, key, !flags.undo);
      const sets = find().sets.filter((s) => s.asks);
      return emit(sets.length ? sets.map((s) => setText(s, Math.max(...sets.map((x) => x.key.length)))).join('\n') : `${name} asks for no yes.`, { name, sets });
    }
    if (sub === 'set') {
      if (!name) fail('plugin set takes a name, then <key>=<value> (see: silo plugin --help)', 2);
      const find = () => svc.list().find((p) => p.name === name);
      if (!find()) fail(`there is no plugin "${name}"`, 1);
      const values = settingsFrom(flags, find().settings, args.slice(1));
      if (Object.keys(values).length) await svc.setOptions(name, values);
      const { settings } = find();
      return emit(settings.length ? settingLines(settings).map((l) => l.slice(2)).join('\n') : `${name} asks for no settings.`, { name, settings });
    }
    if (sub === 'enable' || sub === 'disable') {
      only(1, 'one name');
      await svc.setEnabled(name, sub === 'enable');
      return emit(`${name} is ${sub === 'enable' ? 'on' : 'off'}.`, { name, enabled: sub === 'enable' });
    }
    if (sub === 'remove') {
      only(1, 'one name');
      await svc.remove(name);
      return emit(`Removed ${name}. Its files are in ${path.dirname(aside())}; the app moves them to the Trash.`, { name, removed: true });
    }
  } finally {
    svc.close();
  }
  fail(`unknown command "plugin ${sub}" (see: silo plugin --help)`, 2);
}

// ---------- Records ----------

/** Runs a command that may change your settings, keys or plugins: what it changed goes into the audit log */
async function noted(command) {
  const { readRecords } = load('workspace/index.js');
  const { pluginChanges } = load('plugins/index.js');
  const { envChanges } = load('config/index.js');
  const was = { info: effective().info, plugins: readRecords() };
  const done = load('records/index.js').watchCommand({
    dataDir: path.dirname(configJsonFile()),
    app: appVersion(),
    config: () => effective().cfg,
    more: () => [...envChanges(was.info, effective().info), ...pluginChanges(was.plugins, readRecords())],
    tell: (problem) => process.stderr.write(`silo: ${problem}\n`),
  });
  try {
    return await command();
  } finally {
    done();
  }
}

/** The options a command does not take, and a moment one of them names */
function onlyFlags(cmd, words, flags, takes) {
  if (words.length) fail(`${cmd} takes no arguments (see: silo ${cmd} --help)`, 2);
  const extra = Object.keys(flags).filter((f) => !takes.has(f) && f !== 'json' && f !== 'space' && !(Array.isArray(flags[f]) && !flags[f].length));
  if (extra.length) fail(`${cmd} does not take --${extra[0]} (see: silo ${cmd} --help)`, 2);
}
function momentFlag(name, flags, end) {
  if (flags[name] === undefined) return undefined;
  const at = load('records/index.js').moment(flags[name], end);
  if (!at) fail(`--${name}: expected a day such as 2026-12-01, a time such as 2026-12-01T09:00, or how long ago, such as 7d; got "${flags[name]}"`, 2);
  return at;
}

function auditCmd(words, flags) {
  onlyFlags('audit', words, flags, AUDIT_FLAGS);
  const { auditCsv, auditLines, auditOn, auditText } = load('records/index.js');
  const { lines, broken } = auditLines(path.dirname(configJsonFile()), { from: momentFlag('from', flags), to: momentFlag('to', flags, true), session: flags.session });
  const none = `Nothing in the audit log${flags.from || flags.to || flags.session ? ' for that' : ''}.${auditOn(effective().cfg) ? '' : ' It is off ("audit": { "off": true } in your settings.json).'}`;
  // (the reader of a long log goes away: silo audit | head)
  process.stdout.on('error', () => process.exit(1));
  if (flags.csv && !JSON_OUT) process.stdout.write(`${auditCsv(lines)}\n`);
  else emit(lines.length ? auditText(lines) : none, { lines, broken });
  for (const b of broken) if (!JSON_OUT) process.stderr.write(`silo: ${b.file} line ${b.line}: ${b.why}\n`);
  if (broken.length) process.exitCode = 1;
}

const USAGE_BY = ['day', 'project', 'model', 'purpose'];

function usageCmd(words, flags) {
  onlyFlags('usage', words, flags, USAGE_FLAGS);
  const { addUsage, noUsage, readUsage, unreadUsage, usageBy, usageCsv, usageDir, usageSince } = load('records/index.js');
  const { formatUsd } = load('providers/index.js');
  const since = usageSince(flags.since ?? '30d');
  if (!since) fail(`--since: expected the last days, such as 30d, or a day such as 2026-12-01; got "${flags.since}"`, 2);
  const all = flags.csv || JSON_OUT;
  const by = flags.by === undefined ? (all ? USAGE_BY : ['project']) : flags.by.split(',').map((k) => k.trim()).filter(Boolean);
  const wrong = by.find((k) => !USAGE_BY.includes(k));
  if (wrong || !by.length) fail(`--by: expected ${USAGE_BY.join(', ')}, got "${wrong ?? ''}"`, 2);
  // (a project's label goes with it)
  const keys = USAGE_BY.filter((k) => by.includes(k)).flatMap((k) => (k === 'project' ? ['project', 'code'] : [k]));
  const dir = usageDir(path.dirname(configJsonFile()));
  const rows = readUsage(dir, since);
  // (the numbers are printed all the same, and are too small)
  const unread = unreadUsage(dir, since).map((n) => path.join(dir, n));
  if (unread.length) process.exitCode = 1;
  if (!JSON_OUT) for (const f of unread) process.stderr.write(`silo: ${f} cannot be read, so its calls are not in these numbers. Repair it, or move it away.\n`);
  const groups = usageBy(rows, keys);
  const total = noUsage();
  for (const r of rows) addUsage(total, r);
  if (flags.csv && !JSON_OUT) return void process.stdout.write(`${usageCsv(groups, keys)}\n`);
  const home = os.homedir();
  const folder = (p) => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
  const count = (n) => Math.round(n).toLocaleString('en-US');
  const cost = (g) => [g.calls > g.unpriced ? formatUsd(g.usd) : '', g.unpriced ? `${g.unpriced === g.calls ? 'no price' : `+ ${count(g.unpriced)} without a price`}` : ''].filter(Boolean).join(' ');
  const line = (g) => ({ ...g, ...(g.project === undefined ? {} : { project: folder(g.project) }) });
  const shown = [...groups.map(line), { ...total, [keys[0]]: 'all' }];
  emit(
    !groups.length
      ? `No model calls counted since ${since}.`
      : `Since ${since}\n\n${table(shown, [
          ...keys.filter((k) => k !== 'code' || groups.some((g) => g.code)).map((k) => ({ title: k === 'code' ? 'COST CODE' : k.toUpperCase(), get: (g) => g[k] ?? '' })),
          { title: 'CALLS', get: (g) => count(g.calls) },
          { title: 'INPUT', get: (g) => count(g.input) },
          { title: 'CACHED', get: (g) => count(g.cacheRead) },
          { title: 'CACHE WRITE', get: (g) => count(g.cacheWrite) },
          { title: 'OUTPUT', get: (g) => count(g.output) },
          { title: 'COST', get: cost },
        ])}`,
    { since, groups, total, ...(unread.length ? { unread } : {}) },
  );
}

// ---------- Main ----------

function scrubbed(message) {
  try {
    return require(path.join(DIST, 'platform/index.js')).scrub(message);
  } catch {
    return message; // nothing loaded: nothing to scrub
  }
}

// ---------- Spaces ----------

/**
 * Puts this command into the space asked for (--space, or SILO_SPACE), before anything reads a path. --space is taken out
 * of the flags here: every command takes it, and none has to know.
 */
function enterAsked(cmd, flags) {
  const { space } = flags;
  delete flags.space;
  const asked = space ?? (process.env.SILO_SPACE?.trim() || undefined);
  const { dropSettingsEnv, enterSpace } = load('platform/index.js');
  // What the settings of the Silo it was started from put into its environment may be another customer's key
  dropSettingsEnv();
  if (asked === undefined) return;
  try {
    enterSpace(asked);
  } catch (err) {
    // `silo space list` in a terminal whose space was removed
    if (/^spaces?$/.test(cmd) && space === undefined) delete process.env.SILO_SPACE;
    else fail(err.message, 2);
  }
}

/** The app: its own program when this command is inside it, the checkout's Electron otherwise */
function openSpaceWindow() {
  const root = path.join(__dirname, '..');
  const { openWindow } = load('spaces/index.js');
  const name = load('platform/index.js').currentSpace().name;
  if (path.basename(root) === 'app.asar') return openWindow(name, { exe: fs.realpathSync(process.execPath) });
  let exe;
  try {
    exe = require(path.join(root, 'node_modules', 'electron'));
  } catch {
    fail('the window needs the app, which is not here (in a checkout, run npm install)');
  }
  return openWindow(name, { exe, root });
}

function gitIdentity(text) {
  if (text === undefined) return undefined;
  const m = /^([^<>]+?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(text.trim());
  if (!m) fail(`--git: expected "Name <address>", got "${text}"`, 2);
  return { name: m[1], email: m[2] };
}

function contentsLines(c) {
  const { formatBytes } = load('tools/index.js');
  const some = (list) => (list.length ? list.join(', ') : 'none');
  const { git, useMine, name } = c.space;
  const days = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
  return [
    `folder          ${c.folder}  (${formatBytes(c.bytes)})`,
    ...(git ? [`commits as      ${[git.name, git.email && `<${git.email}>`].filter(Boolean).join(' ')}`] : []),
    ...(useMine.length ? [`reads yours     ${useMine.join(', ')}`] : []),
    `sessions        ${c.sessions}${c.runs ? `, and ${c.runs} of silo run and editors` : ''}`,
    `keys            ${some([...c.keys, ...(c.keysInFiles ? [`${c.keysInFiles} in its files`] : [])])}`,
    `sign-ins        ${some(c.signIns)}`,
    `settings        ${some(c.settings)}`,
    ...(c.files ? [`its own files   ${c.files} in ${path.join(c.folder, 'Silo')}`] : []),
    `records         ${c.auditDays || c.usageDays ? `audit log of ${days(c.auditDays)}, usage totals of ${c.usageDays}` : 'none'}`,
    ...(c.auditDays ? [`                to keep the log: silo --space ${name} audit --json > ${name}-audit.json`] : []),
  ];
}

/** One line in the user's own audit log, the one outside every space, whichever space this command was in */
function noteOutside(note) {
  const clean = load('platform/index.js').outsideSpaces();
  for (const k of Object.keys(process.env)) if (!(k in clean)) delete process.env[k];
  const { auditDir, AuditLog, auditOn } = load('records/index.js');
  const tell = (problem) => process.stderr.write(`silo: ${problem}\n`);
  try {
    const on = auditOn(effective().cfg);
    const log = new AuditLog({ dir: auditDir(path.dirname(configJsonFile())), app: appVersion(), source: 'silo', on: () => on, tell });
    log.note(note);
    log.close();
  } catch (err) {
    tell(`The audit log could not be written: ${err.message}`);
  }
}

/** Opens the receipt before anything is removed, so that a removal is never without the receipt that was asked for */
function openReceipt(file, folder) {
  const p = path.resolve(file);
  if (`${p}${path.sep}`.startsWith(`${folder}${path.sep}`)) fail('--receipt: that is inside the space, which goes to the Trash', 2);
  try {
    return { file: p, fd: fs.openSync(p, 'wx', 0o600) };
  } catch (err) {
    fail(err.code === 'EEXIST' ? `--receipt: ${p} is there already` : `--receipt: ${p} cannot be written (${err.message})`, 2);
  }
}

async function spaceRemove(name, flags) {
  if (!name) fail('space remove needs a name (see: silo space list)', 2);
  const { receiptText, removeProblem, removeSpace, spaceContents } = load('spaces/index.js');
  const space = load('platform/index.js').findSpace(name).name;
  const problem = removeProblem(space);
  if (problem) fail(problem);
  const contents = spaceContents(space);
  if (!JSON_OUT) process.stdout.write(`${[`The space "${space}" holds:`, '', ...contentsLines(contents).map((l) => `  ${l}`), '', 'Its keys and sign-ins are deleted; its folder goes to the Trash, with its audit log and usage totals.'].join('\n')}\n\n`);
  const canAsk = process.stdin.isTTY && process.stdout.isTTY && !JSON_OUT;
  if (!flags.yes && !(canAsk && (await askYesNo(`Remove ${space}?`)))) {
    if (!canAsk) fail('nothing was removed. Add --yes to remove it.');
    return;
  }
  const receipt = flags.receipt === undefined ? null : openReceipt(flags.receipt, contents.folder);
  let done;
  try {
    done = await removeSpace(space, contents);
  } catch (err) {
    if (receipt) fs.closeSync(receipt.fd);
    if (receipt) fs.rmSync(receipt.file, { force: true });
    throw err;
  }
  if (receipt) {
    fs.writeSync(receipt.fd, receiptText(done));
    fs.closeSync(receipt.fd);
  }
  // (what the space's own log said went with it)
  noteOutside({ event: 'space', target: space, change: 'removed', ...(receipt ? { value: load('records/index.js').hashOf(receiptText(done)) } : {}) });
  emit(`Removed "${space}". Its folder is in ${done.movedTo}.${receipt ? ` The receipt: ${receipt.file}` : ''}`, { removed: done, ...(receipt ? { receipt: receipt.file } : {}) });
}

function spaceCmd(sub, rest, flags) {
  const { createSpace, currentSpace, findSpace, listSpaces, SPACE_COLOURS, SPACE_SHARES, spaceFolder } = load('platform/index.js');
  if (rest.length > 1) fail(`space ${sub} takes one name`, 2);
  if (!sub || sub === 'list') {
    const all = listSpaces();
    const here = currentSpace()?.name;
    const wide = Math.max(0, ...all.map((s) => s.name.length));
    return emit(all.length ? all.map((s) => `${s.name === here ? '*' : ' '} ${s.name.padEnd(wide)}  ${s.colour}`).join('\n') : 'There are no spaces yet. Make one: silo space new <name>', { spaces: all, here: here ?? null });
  }
  if (sub === 'new') {
    const colour = flags.colour ?? flags.color ?? 'grey';
    if (!Object.hasOwn(SPACE_COLOURS, colour)) fail(`--colour: expected ${Object.keys(SPACE_COLOURS).join(', ')}, got "${colour}"`, 2);
    const useMine = flags.mine === undefined ? [] : flags.mine.split(',').map((x) => x.trim()).filter(Boolean);
    const wrong = useMine.find((x) => !SPACE_SHARES.includes(x));
    if (wrong) fail(`--mine: expected ${SPACE_SHARES.join(', ')}, with commas, got "${wrong}"`, 2);
    const made = createSpace({ name: rest[0] ?? '', colour, git: gitIdentity(flags.git), useMine });
    return emit(`Made the space "${made.name}" in ${spaceFolder(made.name)}\nOpen its window: silo --space ${made.name}`, { space: made, folder: spaceFolder(made.name) });
  }
  if (sub === 'show') {
    const name = rest[0] ?? currentSpace()?.name;
    if (!name) fail('space show needs a name (see: silo space list)', 2);
    const contents = load('spaces/index.js').spaceContents(findSpace(name).name);
    return emit([`${contents.space.name} (${contents.space.colour})`, ...contentsLines(contents)].join('\n'), contents);
  }
  if (sub === 'remove') return spaceRemove(rest[0], flags);
  fail(`unknown command "space ${sub}" (see: silo space --help)`, 2);
}

/** Subcommands of provider, config and plugin that change something */
const CHANGES = new Set(['add', 'remove', 'use', 'set', 'unset', 'install', 'agree', 'rollback', 'update', 'enable', 'disable']);

async function main(argv) {
  // (before they are parsed: what is wrong with them is said in the same way)
  STREAM = argv.includes('run') && argv.includes('--stream');
  const { pos, flags, models } = parseArgs(argv);
  JSON_OUT = Boolean(flags.json);
  const [cmd, sub, ...rest] = pos;
  if (flags.version) {
    return emit(appVersion(), { version: appVersion() });
  }
  if (flags.space !== undefined && !cmd && !flags.help) {
    enterAsked(cmd, flags);
    await openSpaceWindow();
    return emit('', { space: load('platform/index.js').currentSpace().name });
  }
  if (flags.help || !cmd || cmd === 'help') {
    const topic = cmd === 'help' ? [sub, rest[0]].filter(Boolean).join(' ') : [cmd, sub].filter(Boolean).join(' ');
    const text = helpFor(HELP[topic] ? topic : cmd && HELP[cmd] ? cmd : 'main');
    if (JSON_OUT) return emit('', { help: text });
    process.stdout.write(text + '\n');
    return;
  }
  enterAsked(cmd, flags);
  if (cmd === 'space' || cmd === 'spaces') return spaceCmd(sub, rest, flags);
  if (cmd === 'run') return runCmd(pos.slice(1), flags);
  if (cmd === 'acp') return acpCmd(pos.slice(1), flags);
  if (cmd === 'cases' || cmd === 'case') return casesCmd(pos.slice(1), flags, models);
  if (cmd === 'flow') return flowCmd(sub, rest, flags);
  if (cmd === 'provider') return CHANGES.has(sub) ? noted(() => providerCmd(sub, rest, flags)) : providerCmd(sub, rest, flags);
  if (cmd === 'config') return CHANGES.has(sub) ? noted(() => configCmd(sub, rest, flags)) : configCmd(sub, rest, flags);
  if (cmd === 'plugin' || cmd === 'plugins') return CHANGES.has(sub) ? noted(() => pluginCmd(sub, rest, flags)) : pluginCmd(sub, rest, flags);
  if (cmd === 'audit') return auditCmd(pos.slice(1), flags);
  if (cmd === 'usage') return usageCmd(pos.slice(1), flags);
  if (cmd === 'doctor') {
    if (sub) fail(`doctor takes no arguments`, 2);
    if (flags.policy && flags.reach) fail('--policy and --reach are two checks: give one of them', 2);
    return flags.policy ? doctorPolicy() : doctor(flags);
  }
  fail(`unknown command "${cmd}" (see: silo --help)`, 2);
}

main(process.argv.slice(2)).catch((err) => {
  const code = err instanceof CliError ? err.code : 1;
  const message = scrubbed(err instanceof Error ? err.message : String(err));
  if (STREAM) process.stdout.write(JSON.stringify({ type: 'end', ok: false, error: message }) + '\n');
  else if (JSON_OUT) process.stdout.write(JSON.stringify({ ok: false, error: message }, null, 2) + '\n');
  else process.stderr.write(`silo: ${message}\n`);
  process.exitCode = code;
});
