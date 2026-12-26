// silo space: makes, lists, shows and removes spaces (docs/spaces.md), and what each cost in a month. bin/silo.js loads this
// file when the command is asked for, and hands it what the commands share.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const NO_SPACES = 'There are no spaces yet. Make one: silo space new <name>';

module.exports = ({ load, fail, emit, json, askYesNo, appVersion, configJsonFile, effective, table, count, SUMS, tellUnread }) => {
  function gitIdentity(text) {
    if (text === undefined) return undefined;
    const m = /^([^<>]+?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(text.trim());
    if (!m) fail(`--git: expected "Name <address>", got "${text}"`, 2);
    return { name: m[1], email: m[2] };
  }

  function contentsLines(c, movesTo) {
    const { formatBytes } = load('tools/index.js');
    const { shownPath } = load('platform/index.js');
    const some = (list) => (list.length ? list.join(', ') : 'none');
    const { flowRunsText } = load('spaces/index.js');
    const { git, useMine, name } = c.space;
    const days = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
    return [
      `folder          ${c.folder}  (${formatBytes(c.bytes)})`,
      ...(git ? [`commits as      ${[git.name, git.email && `<${git.email}>`].filter(Boolean).join(' ')}`] : []),
      ...(useMine.length ? [`reads yours     ${useMine.join(', ')}`] : []),
      `sessions        ${c.sessions}${c.runs ? `, and ${c.runs} of silo run and editors` : ''}`,
      ...(c.flowRuns.runs ? [`flows           ${flowRunsText(c.flowRuns)}`, `                to keep their records: silo --space ${name} flow record --all ${name}-flows`] : []),
      `keys            ${some([...c.keys, ...c.keysInFiles.map((k) => `${k} (in its files)`), ...c.filesUnread.map((f) => `those in ${f}, which cannot be read`)])}`,
      `sign-ins        ${some(c.signIns)}`,
      `settings        ${some(c.settings)}`,
      ...(c.files ? [`its own files   ${c.files} in ${path.join(c.folder, 'Silo')}`] : []),
      ...(c.worksIn.length ? [`works in        ${c.worksIn.map(shownPath).join('\n                ')}`] : []),
      `records         ${c.auditDays || c.usageDays ? `audit log of ${days(c.auditDays)}, usage totals of ${c.usageDays}` : 'none'}`,
      ...(c.auditDays && !movesTo ? [`                to keep the log: silo --space ${name} audit --json > ${name}-audit.json`] : []),
      ...(c.auditDays && movesTo ? [`                your organisation keeps the log: it moves to ${movesTo}`] : []),
      ...(c.gone ? [`deleted already ${[...c.gone.keys, ...c.gone.signIns].join(', ')} (a removal on ${c.gone.at.slice(0, 10)} that was not finished)`] : []),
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
      // (one that a removal left empty when it was cut off is written now)
      const left = fs.lstatSync(p, { throwIfNoEntry: false });
      return { file: p, fd: fs.openSync(p, left?.isFile() && !left.size ? 'r+' : 'wx', 0o600) };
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
    const contents = spaceContents(space, load('flows/index.js').countRuns);
    // An organisation keeps the audit log on: it does not go with its space
    const { auditDir, keepLog, KEPT, LOG_KEPT } = load('records/index.js');
    const { outerDataDir, spaceDataDir } = load('platform/index.js');
    const keeps = load('config/index.js').keepsLog() && contents.auditDays ? path.join(auditDir(outerDataDir()), KEPT) : null;
    if (!json()) process.stdout.write(`${[`The space "${space}" holds:`, '', ...contentsLines(contents, keeps).map((l) => `  ${l}`), '', `Its keys and sign-ins are deleted${contents.filesUnread.length ? `, but for keys in ${contents.filesUnread.join(' and ')}, which cannot be read` : ''}; its folder goes to the Trash, with its ${[...(keeps ? [] : ['audit log']), 'usage totals', ...(contents.flowRuns.runs ? ['runs of flows'] : [])].join(', ').replace(/, ([^,]+)$/, ' and $1')}.${keeps ? ' Its audit log stays.' : ''}`].join('\n')}\n\n`);
    const canAsk = process.stdin.isTTY && process.stdout.isTTY && !json();
    if (!flags.yes && !(canAsk && (await askYesNo(`Remove ${space}?`)))) {
      if (!canAsk) fail('nothing was removed. Add --yes to remove it.');
      return;
    }
    const receipt = flags.receipt === undefined ? null : openReceipt(flags.receipt, contents.folder);
    let done;
    try {
      done = await removeSpace(space, contents, (before) => {
        const log = keeps && keepLog(space, spaceDataDir(space), outerDataDir(), before);
        if (log) noteOutside({ event: 'space', target: space, change: LOG_KEPT, folder: path.basename(log.movedTo), value: log.lastLine, count: { days: log.days } });
        return log;
      });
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
    emit(`Removed "${space}". Its folder is in ${done.movedTo}.${done.auditLog ? ` Its audit log is in ${done.auditLog.movedTo}, since your organisation keeps it.` : ''}${receipt ? ` The receipt: ${receipt.file}` : ''}`, { removed: done, ...(receipt ? { receipt: receipt.file } : {}) });
  }

  /** What each space came to in a month, for a person who bills their customers */
  function spaceCost(name, flags) {
    const { findSpace, listSpaces, spaceDataDir } = load('platform/index.js');
    const { addUsage, monthCost, monthOf, noUsage } = load('records/index.js');
    const month = monthOf(flags.month);
    if (!month) fail(`--month: expected a month such as 2026-12, got "${flags.month}"`, 2);
    const names = name === undefined ? listSpaces().map((s) => s.name) : [findSpace(name).name];
    const costs = names.map((n) => ({ name: n, ...monthCost(spaceDataDir(n), month) }));
    tellUnread(costs.flatMap((c) => c.unread));
    const total = { ...noUsage(), runs: null };
    for (const c of costs) {
      addUsage(total, c);
      if (c.runs !== null) total.runs = (total.runs ?? 0) + c.runs;
    }
    const spaces = costs.map(({ unread, ...c }) => ({ ...c, ...(unread.length ? { unread } : {}) }));
    const shown = [...costs, ...(costs.length > 1 ? [{ name: 'all', ...total }] : [])];
    // (no audit log of that month: how many runs there were is not known)
    const runs = (c) => (c.runs === null ? '–' : count(c.runs));
    emit(names.length ? `${month}\n\n${table(shown, [{ title: 'SPACE', get: (c) => c.name }, { title: 'RUNS', get: runs }, ...SUMS])}` : NO_SPACES, { month, spaces, total });
  }

  function spaceCmd(sub, rest, flags) {
    const { createSpace, currentSpace, findSpace, listSpaces, SPACE_COLOURS, SPACE_SHARES, spaceFolder } = load('platform/index.js');
    if (rest.length > 1) fail(`space ${sub} takes one name`, 2);
    if (flags.month !== undefined && sub !== 'cost') fail(`space ${sub ?? 'list'} does not take --month (see: silo space --help)`, 2);
    if (!sub || sub === 'list') {
      const { pluginsOf } = load('spaces/index.js');
      const all = listSpaces().map((s) => ({ ...s, plugins: pluginsOf(s.name) }));
      const here = currentSpace()?.name;
      const wide = (of) => Math.max(0, ...all.map((s) => of(s).length));
      const kits = (s) => s.plugins.map((p) => `${[p.name, p.version].filter(Boolean).join(' ')}${p.on ? '' : ' (off)'}`).join(', ');
      return emit(all.length ? all.map((s) => `${s.name === here ? '*' : ' '} ${s.name.padEnd(wide((x) => x.name))}  ${s.colour.padEnd(wide((x) => x.colour))}  ${kits(s)}`.trimEnd()).join('\n') : NO_SPACES, { spaces: all, here: here ?? null });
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
      const contents = load('spaces/index.js').spaceContents(findSpace(name).name, load('flows/index.js').countRuns);
      return emit([`${contents.space.name} (${contents.space.colour})`, ...contentsLines(contents)].join('\n'), contents);
    }
    if (sub === 'cost') return spaceCost(rest[0], flags);
    if (sub === 'remove') return spaceRemove(rest[0], flags);
    fail(`unknown command "space ${sub}" (see: silo space --help)`, 2);
  }

  return { spaceCmd };
};

module.exports.HELP = `Usage: silo space <new|list|show|cost|remove> ...

A space is a closed place for one customer: its own window, sessions, memory, keys, sign-ins, approvals and settings, in a
folder of its own. Nothing of yours is read in it unless you say so.

  silo space new <name> [--colour <colour>] [--git "<name> <address>"] [--mine <what>]
  silo space list
  silo space show [<name>]
  silo space cost [<name>] [--month 2026-12]
  silo space remove <name> [--receipt <file>] [--yes]

  --colour <colour>   the dot beside its name: COLOURS
  --git "Ada <ada@acme.example>"
                      whose name commits made in the space carry (default: what git is set to)
  --mine <what>       which of your own it also reads, with commas: SHARES
  --month <month>     what the spaces came to in that month (default: this one): dollars, tokens and runs, to bill by
  --receipt <file>    write down what was removed, and when, as JSON
  --yes               remove without asking

  silo --space <name>             opens its window
  silo --space <name> run "..."   any command, in the space (SILO_SPACE=<name> does the same)

remove shows what goes, asks, deletes the space's keys and sign-ins, and puts its folder in the Trash. A space whose
window is open is not removed. Where your organisation keeps the audit log on, the space's log stays, beside yours.
See https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/spaces.md`;
