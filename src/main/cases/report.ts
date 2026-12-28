// The page of `silo cases --report <file.html>`: one file that can be mailed, printed or kept with the work, for a person
// who has no Silo. Nothing in it comes from anywhere else and nothing in it runs; every text of a case, an answer or a
// model is only text. The colours are those of the app, light and dark. Pure.

import path from 'node:path';
import type { CaseColumn, CaseOutcome, CasesResult, CaseState, CaseTry } from '../../shared/cases';
import { dollars, duration } from './grade';
import { stateOf } from './results';
import { count, headline, hooksLine, judgeLine, switchedOff, tallyOf, WORDS } from './terminal';

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
:root{color-scheme:light dark;--page:#fff;--sunk:#f6f6f6;--text:#191919;--soft:#3d3d3d;--quiet:#666;--line:rgba(0,0,0,.1);--good:#3a7d1c;--part:#96600c;--bad:#b83230;--off:#666}
@media (prefers-color-scheme:dark){:root{--page:#181818;--sunk:#212121;--text:#f0f0f0;--soft:#c8c8c8;--quiet:#a1a1a1;--line:rgba(255,255,255,.1);--good:#7cc457;--part:#f0a33c;--bad:#ec6a68;--off:#a1a1a1}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--text);font:15px/22px -apple-system,BlinkMacSystemFont,"SF Pro Text",ui-sans-serif,system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:56px 24px 96px}
h1{font:400 32px/40px ui-serif,"New York",Georgia,serif;margin:0 0 6px}
h2{font-size:15px;line-height:22px;font-weight:600;margin:44px 0 8px}
p{margin:0}
.about{color:var(--quiet);font-size:13px;line-height:20px}
table{border-collapse:collapse;width:100%;margin-top:32px;font-variant-numeric:tabular-nums}
th{font-weight:400;font-size:13px;color:var(--quiet);text-align:right;padding:6px 0 6px 16px;white-space:nowrap}
td{text-align:right;padding:9px 0 9px 16px;border-top:1px solid var(--line);white-space:nowrap}
th:first-child,td:first-child{text-align:left;padding-left:0;white-space:normal;overflow-wrap:anywhere}
td.big{font-size:22px;line-height:26px}
.wide{overflow-x:auto}
ul{list-style:none;margin:0;padding:0}
.list>li{border-top:1px solid var(--line);padding:9px 0}
.case{border-top:1px solid var(--line)}
.case:last-of-type{border-bottom:1px solid var(--line)}
summary{display:flex;gap:16px;align-items:baseline;padding:11px 0;cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
summary:focus-visible{outline:2px solid var(--quiet);outline-offset:2px;border-radius:4px}
.name{flex:1;min-width:0;overflow-wrap:anywhere}
.name span{color:var(--quiet);font-size:13px}
.how{font-size:13px;white-space:nowrap}
.passed{color:var(--good)}.some{color:var(--part)}.failed{color:var(--bad)}.not-run{color:var(--off)}
.tries{padding:0 0 14px}
.try{padding-left:16px}
.try summary{padding:4px 0;font-size:13px;line-height:20px;justify-content:flex-start;gap:8px;flex-wrap:nowrap}
.try summary::before{content:"";flex:none;width:5px;height:5px;margin:0 3px 3px -14px;border:solid var(--quiet);border-width:0 1px 1px 0;transform:rotate(-45deg)}
.try[open] summary::before{transform:rotate(45deg)}
.try summary b{font-weight:600;white-space:nowrap}
.try summary span{color:var(--quiet);overflow-wrap:anywhere}
.try>:last-child{margin-bottom:14px}
.checks{margin:6px 0 0;font-size:14px;line-height:21px}
.checks li{display:grid;grid-template-columns:76px 1fr;gap:4px 10px;padding:2px 0;overflow-wrap:anywhere}
.checks .why{grid-column:2;color:var(--quiet)}
pre{margin:10px 0 0;padding:12px 14px;background:var(--sunk);border-radius:8px;font:13px/20px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto}
.note{color:var(--quiet);font-size:13px;line-height:20px;margin-top:6px;overflow-wrap:anywhere}
@media (max-width:560px){main{padding:32px 16px 64px}summary{flex-wrap:wrap;gap:2px 12px}.name{flex-basis:100%}.checks li{grid-template-columns:64px 1fr}}
@media print{pre{max-height:none}main{padding:0}}
`;

const className = (s: CaseState): string => s.replace(' ', '-');
const good = (o: CaseOutcome): number => o.tries.filter((t) => t.state === 'passed').length;
const how = (o: CaseOutcome): string => (stateOf(o) === 'some' ? `passed ${good(o)} of ${o.tries.length}` : WORDS[stateOf(o)]);

function tryPart(t: CaseTry, title: string, open: boolean): string {
  const facts = [t.state === 'passed' ? 'passed' : t.state === 'failed' ? 'failed' : 'did not run', t.seconds ? duration(t.seconds) : '', t.usd === undefined ? '' : dollars(t.usd)].filter(Boolean).join(', ');
  const words = (ok: boolean | null): string => (ok === null ? 'cannot tell' : ok ? 'holds' : 'does not');
  const checks = t.checks.map((c) => `<li><span class="${c.ok === null ? 'some' : c.ok ? 'passed' : 'failed'}">${words(c.ok)}</span><span>${esc(c.what)}</span>${c.why ? `<span class="why">${esc(c.why)}</span>` : ''}</li>`).join('');
  const notes = [
    // (of one that failed the check that does not hold says it)
    ...(t.why && (t.state === 'not run' || !t.checks.length) ? [t.why] : []),
    ...(t.ended ? [t.ended] : []),
    ...(t.off ?? []).map((x) => `Switched off, so it was not done: ${x.tool} ${x.what}`),
    ...(t.leftOut ?? []).map((x) => `This hook did not run: ${x}`),
    ...(t.stoodIn?.length ? [`Answered by a stand-in: ${t.stoodIn.join(', ')}`] : []),
    ...(t.notes ?? []),
  ];
  return `<details class="try"${open ? ' open' : ''}><summary><b>${esc(title)}</b><span>${esc(facts)}</span></summary>${checks ? `<ul class="checks">${checks}</ul>` : ''}${notes.map((n) => `<p class="note">${esc(n)}</p>`).join('')}${t.answer ? `<pre>${esc(t.answer)}</pre>` : ''}</details>`;
}

/** One case, with what each model did in it */
function casePart(name: string, outcomes: { column: CaseColumn; o: CaseOutcome }[]): string {
  const many = outcomes.length > 1;
  const { o } = outcomes[0];
  // (one that passed is closed: what it did not do is said on its row)
  const off = outcomes.reduce((n, { o: x }) => n + switchedOff(x).length, 0);
  const about = [o.runs, o.critical ? 'critical' : '', off ? `${count(off, 'call')} switched off` : ''].filter(Boolean).join(', ');
  const states = outcomes.map(({ column, o: x }) => `<span class="how ${className(stateOf(x))}">${esc(many ? `${column.name}: ${how(x)}` : how(x))}</span>`).join('');
  // Of each model the first try that did not pass is open: the others say much the same
  const tries = outcomes.flatMap(({ column, o: x }) => ((first) => x.tries.map((t, i) => tryPart(t, `${many ? `${column.name}, try` : 'Try'} ${i + 1}`, i === first || x.tries.length === 1)))(x.tries.findIndex((t) => t.state !== 'passed')));
  return `<details class="case"${outcomes.some(({ o: x }) => stateOf(x) !== 'passed') ? ' open' : ''}><summary><span class="name">${esc(name)}${about ? ` <span>${esc(about)}</span>` : ''}</span>${states}</summary><div class="tries">${tries.join('')}</div></details>`;
}

export function reportPage(r: CasesResult): string {
  const all = r.columns[0]?.outcomes.map((o) => o.case) ?? [];
  const cases = all.map((name) => ({ name, outcomes: r.columns.flatMap((column) => column.outcomes.filter((o) => o.case === name).map((o) => ({ column, o }))) }));
  const rank = (c: (typeof cases)[number]): number => Math.min(...c.outcomes.map(({ o }) => ['failed', 'some', 'not run', 'passed'].indexOf(stateOf(o))));
  cases.sort((a, b) => rank(a) - rank(b));
  const tallies = r.columns.map((column) => ({ column, t: tallyOf(column), tries: column.outcomes.flatMap((o) => o.tries) }));
  const single = tallies.length === 1 ? tallies[0].t : null;
  const title = !all.length ? 'No case ran' : single ? `${single.passed} of ${count(all.length, 'case')} passed every try` : `${count(all.length, 'case')} with ${count(r.columns.length, 'model')}`;
  const notRun = tallies.some(({ t }) => t.notRun);
  const critical = tallies.some(({ t }) => t.critical);
  const cost = (tries: CaseTry[]): string => ((ran) => (ran.length && ran.every((t) => t.usd !== undefined) ? dollars(ran.reduce((n, t) => n + t.usd! + (t.judgeUsd ?? 0), 0)) : 'not known'))(tries.filter((t) => t.tokens !== undefined));
  const rows = tallies.map(({ column, t, tries }) => `<tr><td>${esc(column.name)}</td><td class="big">${t.passed}</td><td>${t.some}</td><td>${t.failed}</td>${critical ? `<td>${t.critical}</td>` : ''}${notRun ? `<td>${t.notRun}</td>` : ''}<td>${cost(tries)}</td></tr>`).join('');
  const changes = r.against?.changes.map((c) => `<li>${esc(c.case)}${c.column ? ` (${esc(c.column)})` : ''}: ${c.was === undefined ? `new, ${WORDS[c.now]}` : c.was === c.now ? `${WORDS[c.now]}, as before` : `${WORDS[c.was]} before, now ${WORDS[c.now]}`}${c.edited ? '. The case itself was changed.' : ''}</li>`);
  const broken = r.broken.map((b) => `<li>${esc(b.case)}${b.problems.map((p) => `<p class="note">Line ${p.line}: ${esc(p.text)}</p>`).join('')}</li>`);
  const said = [hooksLine(r), judgeLine(r)].filter(Boolean);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Cases of ${esc(path.basename(r.project))}</title><style>${CSS}</style></head><body><main>
<h1>${esc(title)}</h1>
<p class="about">${esc([path.basename(r.project), new Date(r.at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', all.length ? headline(r) : '', duration(r.seconds), `Silo ${r.silo}`].filter(Boolean).join(' · '))}</p>
${r.stopped ? '<p class="about">It was stopped before all were run.</p>' : ''}
${all.length ? `<div class="wide"><table><thead><tr><th>Model</th><th>passed all tries</th><th>passed some</th><th>failed</th>${critical ? '<th>critical of these</th>' : ''}${notRun ? '<th>did not run</th>' : ''}<th>cost</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
${said.map((x) => `<p class="note">${esc(x)}</p>`).join('')}
${changes ? `<h2>Since ${esc(new Date(r.against!.at).toISOString().slice(0, 16).replace('T', ' '))}</h2>${changes.length ? `<ul class="list">${changes.join('')}</ul>` : '<p class="about">Every case stands as it did.</p>'}` : ''}
${broken.length ? `<h2>Files with mistakes, which did not run</h2><ul class="list">${broken.join('')}</ul>` : ''}
${cases.length ? `<h2>Cases</h2>${cases.map((c) => casePart(c.name, c.outcomes)).join('')}` : ''}
</main></body></html>
`;
}
