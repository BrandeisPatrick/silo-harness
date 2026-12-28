// silo audit: the audit log for a person (docs/records.md), and the logs of removed spaces that are kept. bin/silo.js loads
// this file when the command is asked for, and hands it what the commands share.
'use strict';
const path = require('node:path');

/** What `silo audit` takes */
const AUDIT_FLAGS = new Set(['from', 'to', 'session', 'csv', 'removed']);

module.exports = ({ load, fail, emit, json, onlyFlags, configJsonFile, effective }) => {
  function momentFlag(name, flags, end) {
    if (flags[name] === undefined) return undefined;
    const at = load('records/index.js').moment(flags[name], end);
    if (!at) fail(`--${name}: expected a day such as 2026-12-01, a time such as 2026-12-01T09:00, or how long ago, such as 7d; got "${flags[name]}"`, 2);
    return at;
  }

  function auditCmd(words, flags) {
    onlyFlags('audit', words, flags, AUDIT_FLAGS);
    const { auditCsv, auditLines, auditOn, auditText, keptLog, keptLogs } = load('records/index.js');
    const dataDir = path.dirname(configJsonFile());
    const removed = keptLogs(dataDir);
    const kept = flags.removed === undefined ? undefined : keptLog(dataDir, flags.removed);
    if (flags.removed !== undefined && !kept) fail(`--removed: no log of a removed space "${flags.removed}" is kept here. ${removed.length ? `There is ${removed.map((k) => path.basename(k.folder)).join(', ')}.` : 'There is none.'}`, 2);
    const { lines, broken } = auditLines(dataDir, { kept: kept?.folder, from: momentFlag('from', flags), to: momentFlag('to', flags, true), session: flags.session });
    const none = `Nothing in the audit log${flags.from || flags.to || flags.session ? ' for that' : ''}.${auditOn(effective().cfg) ? '' : ' It is off ("audit": { "off": true } in your settings.json).'}`;
    // (the reader of a long log goes away: silo audit | head)
    process.stdout.on('error', () => process.exit(1));
    if (flags.csv && !json()) process.stdout.write(`${auditCsv(lines)}\n`);
    else emit(lines.length ? auditText(lines) : none, { lines, broken, ...(!kept && removed.length ? { removed } : {}) });
    // (beside the lines, not among them: they may go into a file)
    if (!kept && !json() && removed.length) process.stderr.write(`silo: also kept here, the logs of removed spaces: ${removed.map((k) => `${k.space} (${k.removed}, ${k.days} ${k.days === 1 ? 'day' : 'days'})`).join(', ')}. Read one: silo audit --removed ${removed.at(-1).space}\n`);
    for (const b of broken) if (!json()) process.stderr.write(`silo: ${b.file} line ${b.line}: ${b.why}\n`);
    if (broken.length) process.exitCode = 1;
  }

  return { auditCmd };
};

module.exports.HELP = `Usage: silo audit [options]

The audit log: each run, each tool call with what allowed or refused it, and each change of a setting, rule, key or
plugin. Oldest first, times where you are. It holds no prompts and no file contents.

  silo audit --from 2026-12-01 --to 2026-12-07
  silo audit --from 7d --csv > week.csv

  --from <when>     a day (2026-12-01), a time (2026-12-01T09:00) or how long ago (7d, 12h); without it, from the start
  --to <when>       up to then; a day counts to its end
  --session <id>    one session and those it started: its id, or the first characters of it
  --removed <space> the log of a space that was removed, where your organisation keeps the log on
  --csv             rows for a spreadsheet
  --json            the lines as they are

Each line carries the hash of the one before it. A line that does not fit is said on standard error, and the exit code
is 1. See https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/records.md`;
