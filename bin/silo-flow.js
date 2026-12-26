// silo flow: the runs of flows there are, and the record of one or of all of them (docs/flows.md, "The record of a run").
// A flow is started with silo run --flow. bin/silo.js loads this file when the command is asked for, and hands it what the
// commands share.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SEE = '(see: silo flow --help)';

module.exports = ({ load, fail, emit, json, table, configJsonFile }) => {
  const dataDir = () => path.dirname(configJsonFile());

  /** Only these flags, and nothing else that was typed */
  function only(what, flags, takes) {
    const extra = Object.keys(flags).filter((f) => ![...takes, 'json', 'space'].includes(f) && !(Array.isArray(flags[f]) && !flags[f].length));
    if (extra.length) fail(`flow ${what} does not take --${extra[0]} ${SEE}`, 2);
  }

  /** Every run, the newest first: which flow, what it is about, how it stands and when it began */
  function list(args, flags) {
    only('list', flags, []);
    if (args.length) fail(`flow list takes no "${args.join(' ')}" ${SEE}`, 2);
    const { runsIn, stateLine } = load('flows/index.js');
    const { shownPath } = load('platform/index.js');
    const runs = runsIn(dataDir());
    const two = (n) => String(n).padStart(2, '0');
    const when = (t) => ((d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`)(new Date(t));
    const cols = [
      { title: 'RUN', get: (r) => r.id },
      { title: 'FLOW', get: (r) => r.name },
      ...(runs.some((r) => r.about) ? [{ title: 'ABOUT', get: (r) => r.about ?? '' }] : []),
      { title: 'BEGAN', get: (r) => when(r.startedAt) },
      { title: 'STATE', get: stateLine },
      { title: 'FOLDER', get: (r) => shownPath(r.cwd) },
    ];
    emit(runs.length ? table(runs, cols) : 'No flow has run here yet.', { runs });
  }

  /** The record of every run, a file for each: for a customer whose work has ended, before their space goes */
  function recordAll(args, flags) {
    only('record --all', flags, ['all']);
    if (args.length !== 1) fail('flow record --all takes a folder: silo flow record --all <folder>', 2);
    const folder = path.resolve(args[0]);
    if (fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() === false) fail(`${folder} is a file: give a folder`, 2);
    console.log = console.info = console.error;
    const { written, failed } = load('run.js').flowRecords({ dataDir: dataDir(), folder });
    if (!json()) for (const f of failed) process.stderr.write(`silo: the record of ${f.flow} (${f.run}) could not be written: ${f.error}\n`);
    if (failed.length) process.exitCode = 1;
    if (!written.length && failed.length) fail(`no record was written to ${folder}`);
    emit(written.length ? `Wrote ${written.length} ${written.length === 1 ? 'record' : 'records'} to ${folder}` : 'No flow has run here yet: there is nothing to write.', { folder, written, failed });
  }

  /** What is kept of a run, printed or written to a file */
  function record(args, flags) {
    if (flags.all) return recordAll(args, flags);
    only('record', flags, ['cwd']);
    const [run, file, more] = args;
    if (!run || more) fail('flow record takes a run and, if you like, a file: silo flow record <run|last> [<file>]', 2);
    const { flowRecord } = load('run.js');
    const asJson = file ? /\.json$/i.test(file) : json();
    // Standard output is the record's alone
    console.log = console.info = console.error;
    let text;
    try {
      text = flowRecord({ dataDir: dataDir(), cwd: path.resolve(flags.cwd ?? '.'), run, format: asJson ? 'json' : 'markdown' });
    } catch (err) {
      fail(err.message, err.usage ? 2 : 1);
    }
    if (!file) return emit(text, asJson ? { record: JSON.parse(text) } : {});
    try {
      fs.writeFileSync(file, text);
    } catch (err) {
      fail(`${file} could not be written (${err.code || err.message})`);
    }
    emit(`Written to ${file}`, { file: path.resolve(file) });
  }

  function flowCmd(sub, args, flags) {
    if (sub === 'list') return list(args, flags);
    if (sub === 'record') return record(args, flags);
    fail(`${sub ? `unknown command "flow ${sub}"` : 'flow needs a command: list or record'} (see: silo flow --help; a flow is started with silo run --flow <name>)`, 2);
  }

  return { flowCmd };
};

module.exports.HELP = `Usage: silo flow <list|record> ...

  silo flow list                        every run of a flow: which, what it is about, when it began, how it stands
  silo flow record <run> [<file>]       the record of one
  silo flow record --all <folder>       the record of every run, as Markdown, a file for each

The record of a run is there to keep or to hand over: the flow file as it was, each step with its model, agent, time
and cost, each round's problems, every signature with name, time, note and hash, what was refused, and what was done
outside this computer. It is printed as Markdown, or written to <file> (JSON when the name ends in .json).

  silo flow record last record.md
  silo flow record 20261225-195746-1a2b3c record.json
  silo --space acme flow record --all acme-flows

<run> is a run of "silo run --flow" or of the app, or "last" for this folder's newest.

  --cwd <folder>   the folder "last" is about
  --json           {"ok": true, "record": {...}}; of list {"runs": [...]}, of --all {"folder", "written", "failed"}

A name in it is that of the user account; who sat there is not checked, and the file is not sealed.`;
