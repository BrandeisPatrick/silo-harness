// silo run --flow <name> --each "contract=contracts/*.docx": what is said while a flow runs for each file or each line of
// a list, and what came of all of them (docs/flows.md, "One run for each"). bin/silo.js loads this file when it is asked
// for, and hands it what the commands share.
'use strict';
const path = require('node:path');

/** Failed goes before stopped, and stopped before waiting: a script looks at the worst of them */
function eachExit({ runs, notStarted }) {
  const any = (...states) => runs.some((r) => states.includes(r.state));
  if (any('failed') || notStarted.some((x) => x.error)) return 1;
  if (any('paused', 'stopped') || notStarted.length) return 3;
  return any('waiting', 'stuck') ? 4 : 0;
}

const WORDS = { waiting: 'waits for you', stuck: 'needs your decision', paused: 'paused', done: 'done', failed: 'failed', stopped: 'stopped', running: 'cut off' };
const LONG = 90;

/** The first of a text, on one line */
function oneLine(text = '') {
  const line = text.replace(/[#*`|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return line.length > LONG ? `${line.slice(0, LONG - 1)}…` : line;
}

module.exports = ({ load, table, seconds, some, refusedLines }) => {
  const money = (usd) => `$${usd.toFixed(usd < 0.01 ? 4 : 2)}`;
  /** What there is to say of one beside its state */
  const more = (r) => {
    if (r.waits) return r.waits.step;
    if (r.state === 'done') return [r.through ? r.through.join('; ') : '', oneLine(r.result)].filter(Boolean).join('  ');
    // (its name and its state stand before it)
    return oneLine((r.error ?? '').split('\n')[0].replace(/^"[^"]*" (?:ended in an error|stopped|paused)\. /, ''));
  };

  /** Two lines a run, on standard error: it began, and how it stands at the end. Its steps are in its record. */
  function eachProgress(say, note) {
    let of = 0;
    let over = 0;
    let told = false;
    const line = (word, about, rest) => note(`  ${word.padEnd(20)} ${about}${rest ? `  ${rest}` : ''}`);
    return (ev) => {
      if (ev.type === 'each') {
        of = ev.starts.length;
        note(`${some(of, 'run')}${of === 1 ? '' : ev.parallel === 1 ? ', one after another' : `, ${ev.parallel} at a time`}`);
      } else if (ev.type === 'start') {
        if (!told) {
          if (ev.instead) note(`${ev.flow}: ${ev.instead}`);
          note(`${ev.flow}, ${ev.model} (${ev.provider}), ${ev.mode} mode, ${ev.folder}`);
          if (ev.limits) note(`Each run stops at ${load('flows/index.js').limitsText(ev.limits)}`);
        }
        told = true;
        line('begins', ev.of.about, ev.run);
      } else if (ev.type === 'refused') line('refused', ev.of.about, `${ev.step ? `${ev.step}: ` : ''}${ev.action}`);
      else if (ev.type === 'notice') say(ev.text);
      else if (ev.type === 'end' && ev.of) {
        const cost = ev.spent.usd === undefined ? '' : `, ${money(ev.spent.usd)}`;
        line(WORDS[ev.state] ?? ev.state, ev.of.about, `${ev.waits ? `${ev.waits.step}  ` : ''}(${++over} of ${of}, ${seconds(Math.round(ev.spent.minutes * 60))}${cost})`);
      }
    };
  }

  const name = (answers) => Object.values(answers).filter(Boolean).join(', ');
  const rows = (r) => [
    ...r.runs.map((x) => ({ about: x.about ?? name(x.answers), state: WORDS[x.state] ?? x.state, run: x.run, more: more(x) })),
    ...r.notStarted.map((x) => ({ about: name(x.answers), state: 'not started', run: '', more: oneLine((x.error ?? '').split('\n')[0]) })),
  ];

  /** Standard output: a line for each run */
  function eachTable(r) {
    const cols = [
      { title: 'FOR', get: (x) => x.about },
      { title: 'STATE', get: (x) => x.state },
      { title: 'RUN', get: (x) => x.run },
      { title: '', get: (x) => x.more },
    ];
    return table(rows(r), cols).replace(/[ \t]+$/gm, '');
  }

  /** What there is to do now, for each kind once: the commands differ in the run's name alone */
  function eachSummary(r) {
    const { siloCommand } = load('platform/index.js');
    const count = new Map();
    for (const x of rows(r)) count.set(x.state, (count.get(x.state) ?? 0) + 1);
    const plural = (state, n) => (n === 1 ? state : state.replace(/^waits/, 'wait').replace(/^needs/, 'need'));
    const resume = siloCommand('run --resume <run>');
    const has = (...states) => r.runs.some((x) => states.includes(x.state));
    const spent = [some(r.spent.tokens, 'token'), ...(r.spent.usd === undefined ? [] : [money(r.spent.usd)])].join(', ');
    const lines = [`${some(r.runs.length + r.notStarted.length, 'run')}: ${[...count].map(([state, n]) => `${n} ${plural(state, n)}`).join(', ')}. ${spent}`];
    if (has('waiting', 'stuck')) lines.push(`Look at each one, by its name in the list: ${resume}`);
    if (has('waiting')) lines.push('… then sign it: the same with --approve, or with --send-back "what is wrong"');
    if (has('stuck')) lines.push('… or decide what could not be done: with --again, --send-back "what it needs to know", --approve to go on without it, or --end');
    if (has('paused', 'failed', 'running')) lines.push(`To go on with one that is paused or failed: ${resume}`);
    const record = r.runs.find((x) => x.record)?.record;
    if (record) lines.push(`Their records: ${path.dirname(record)}`);
    return [...lines, ...refusedLines(r.runs.flatMap((x) => x.refused))].join('\n');
  }

  return { eachExit, eachProgress, eachSummary, eachTable };
};
