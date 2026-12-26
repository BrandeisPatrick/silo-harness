// What the silo command prints of plugins: the installed ones, what a fetched one holds before it is installed, and
// what a check found (bin/silo.js asks the questions). First what runs, in full, then what needs a yes, then the rest.

import type { PluginEdit, PluginFacts, PluginFileChange, PluginInfo, PluginInstead, PluginPart, PluginReport, PluginReview, PluginSet, PluginSetting } from '../../shared/plugins';
import { isPermissionMode, modeWords } from '../permissions';
import { siloCommand, tilde } from '../platform';
import { type PluginCheck, findingText } from './check';
import type { BroughtFile, FromProject } from './from-project';
import { notSet } from './review';

const PART_WORDS: Record<PluginPart['kind'], [one: string, many: string]> = { hook: ['hook', 'hooks'], server: ['MCP server', 'MCP servers'], skill: ['skill', 'skills'], command: ['command', 'commands'], agent: ['agent', 'agents'], flow: ['flow', 'flows'], case: ['case', 'cases'], mod: ['mod', 'mods'] };
/** Of its INSTRUCTIONS.md on a first look; an update shows what changed in it */
const MAX_TOLD = 200;

/** In an update: what was not there, and what is another than it was */
const mark = (x: { isNew?: boolean; changed?: boolean }): string => (x.isNew ? `  [${x.changed ? 'changed' : 'new'}]` : '');
const several = (n: number, [one, many]: [string, string]): string[] => (n ? [`${n} ${n === 1 ? one : many}`] : []);

/** "2 skills, 1 hook, 4 settings, instructions" */
export function partsLine(p: Pick<PluginFacts, 'parts' | 'sets' | 'instructions'>): string {
  const kinds = Object.entries(PART_WORDS).flatMap(([kind, words]) => several(p.parts.filter((x) => x.kind === kind).length, words));
  return [...kinds, ...several(new Set(p.sets.map((s) => s.key)).size, ['setting', 'settings']), ...(p.instructions ? ['instructions'] : [])].join(', ') || 'nothing this app uses';
}

/** A plugin's settings, a line each: the key, what it is set to, what it is */
export function settingLines(settings: PluginSetting[], given: Record<string, unknown> = {}): string[] {
  const wide = Math.max(0, ...settings.map((s) => s.key.length));
  const shown = (s: PluginSetting) => {
    const value = given[s.key] || s.value;
    return (s.secret ? (given[s.key] ? '(given)' : s.set ? '(saved)' : '') : value === undefined ? '' : [value].flat().join(', ')) || (s.required ? '(needed)' : '(not set)');
  };
  const most = Math.min(30, Math.max(0, ...settings.map((s) => shown(s).length)));
  return settings.flatMap((s) => [`  ${s.key.padEnd(wide)}  ${shown(s).padEnd(most)}  ${s.title}${s.choices ? `: ${s.choices.join(', ')}` : ''}${s.secret ? ' (a secret)' : ''}${mark(s)}`, ...(s.says ? [`  ${' '.repeat(wide)}  ${s.says}`] : [])]);
}

const indent = (text: string, by: number): string => text.split('\n').join(`\n${' '.repeat(by)}`);

/** "Until you agree: Ask (you had agreed to Accept edits)" */
function untilText(key: string, { holds, had }: NonNullable<PluginSet['until']>): string {
  const word = (text: string): string => (/^(permissionMode|subagents\.mode)$/.test(key) && isPermissionMode(text) ? modeWords(text).name : text || 'not set');
  return `Until you agree: ${word(holds).split('\n').join(', ')} (${had.includes('\n') ? 'what you had agreed to ends with this version' : `you had agreed to ${word(had)}`})`;
}

/** One value its settings.json sets: "maxTurns  90  (now 40)", and why it needs a yes */
export function setText(s: PluginSet, wide = s.key.length): string {
  const by = wide + 4;
  const now = s.yours ? '(yours is used)' : s.before === undefined ? '' : `(now ${s.before ? s.before.split('\n').join(', ') : 'not set'})`;
  const many = s.after.includes('\n');
  return [`  ${s.key.padEnd(wide)}  ${indent(s.after, by)}${!many && now ? `  ${now}` : ''}${mark(s)}`, ...(many && now ? [now] : []), ...(s.until && !s.agreed ? [untilText(s.key, s.until)] : []), ...(s.asks ? [`${s.asks}${s.agreed ? ` (${s.by ? 'your organisation' : 'you'} said yes)` : ''}`] : [])].join(`\n${' '.repeat(by)}`);
}

function setLines(sets: PluginSet[]): string[] {
  if (!sets.length) return [];
  const wide = Math.min(32, Math.max(...sets.map((s) => s.key.length)));
  const [asks, plain] = [sets.filter((s) => s.asks), sets.filter((s) => !s.asks)];
  return [
    ...(asks.length ? ['', 'Of your settings it would change these, each with a yes of its own:', ...asks.map((s) => setText(s, wide))] : []),
    ...(plain.length ? ['', 'It sets these, under your own:', ...plain.map((s) => setText(s, wide))] : []),
  ];
}

const THEIRS: Record<PluginEdit['theirs'], string> = { same: 'the new version leaves it as it was', changed: 'the new version changes it too', gone: 'the new version no longer has it' };

/** A file of yours that an update meets, with both changes to it */
export function editText(m: PluginEdit): string {
  return [`  ${m.file}  ${m.kept ? 'yours stands over the plugin\'s; ' : ''}${THEIRS[m.theirs]}`, ...(m.yours ? ['your change:', ...m.yours.split('\n')] : []), ...(m.diff ? ['the new version\'s:', ...m.diff.split('\n')] : [])].join('\n      ');
}

/** … and one of an update that is done (PluginMoved) */
export function differenceText(m: PluginEdit, version: string): string {
  const its = m.theirs === 'gone' ? `${version || 'the new version'} no longer has it` : `${version || 'the new version'} changed it too`;
  const none = m.yours || m.diff ? [] : ['Not text, or too long to show.'];
  return [`${m.file}  yours stands over the plugin's; ${its}`, ...(m.yours ? ['your change:', ...m.yours.split('\n')] : []), ...(m.diff ? [`${version || 'the new version'}'s:`, ...m.diff.split('\n')] : []), ...none].join('\n    ');
}

const CHANGE = { changed: 'changed', new: 'new', gone: 'gone' };
const changeText = (c: PluginFileChange): string => [`  ${c.file}  ${CHANGE[c.kind]}${c.note ? ` (${c.note})` : ''}`, ...(c.decides ?? []).map((l) => `- ${l}`), ...(c.diff ? c.diff.split('\n') : [])].join('\n      ');

/** Whose key signed it, by the name its marketplace gives that key */
const signedText = ({ signed: s }: Pick<PluginFacts, 'signed'>): string => (!s ? 'not signed' : s.by ? `signed by ${s.by}` : `signed, with a key that nobody here names (${s.key.slice(-12)})`);

function factsText(r: PluginFacts & Partial<PluginReview>, given: Record<string, unknown> = {}): string {
  const wide = Math.min(44, Math.max(0, ...r.parts.map((p) => p.name.length)));
  const line = (p: PluginPart) => {
    const text = p.kind === 'hook' || p.kind === 'server' ? p.detail : p.detail.length > 90 ? `${p.detail.slice(0, 89)}…` : p.detail;
    return `  ${PART_WORDS[p.kind][0].padEnd(10)}  ${p.name.padEnd(wide)}  ${indent(text, wide + 16)}${p.reads?.length ? `  (reads ${p.reads.join(', ')})` : ''}${p.says ? `  ${p.says}` : ''}${mark(p)}${(p.with ?? []).map((x) => `\n      ${indent(x, 8)}`).join('')}`.trimEnd();
  };
  const runs = r.parts.filter((p) => p.kind === 'hook' || p.kind === 'server');
  const rest = r.parts.filter((p) => !runs.includes(p));
  // (in an update its text is among the files that changed)
  const told = r.changes ? [] : r.settings.reduce((text, s) => (given[s.key] && !s.secret ? text.split(notSet(s.title)).join(String(given[s.key])) : text), r.instructions ?? '').split('\n').filter((l, i) => l || i);
  return [
    [r.title, r.version].filter(Boolean).join(' '),
    [r.source, r.commit, signedText(r)].filter(Boolean).join(' · '),
    ...(r.description ? [r.description] : []),
    ...(r.replaces ? [placeText(r.replaces, r)] : []),
    ...(r.inWay ? ['', r.inWay] : []),
    ...(r.mine?.length ? ['', 'You changed these files of it:', ...r.mine.map(editText)] : []),
    ...(r.edited ? ['', r.edited] : []),
    ...(runs.length ? ['', 'Runs on this Mac as you, outside the sandbox:', ...runs.map(line)] : []),
    ...(rest.length ? ['', 'Adds:', ...rest.map(line)] : []),
    ...(r.parts.length || r.sets.length || r.instructions ? [] : ['', r.needs.length ? `Brings together ${r.needs.map((n) => n.name).join(', ')}.` : 'Holds nothing this app uses.']),
    ...setLines(r.sets),
    ...(told.length ? ['', 'Tells every session:', ...told.slice(0, MAX_TOLD).map((l) => `  ${l}`.trimEnd()), ...(told.length > MAX_TOLD ? [`  … and ${told.length - MAX_TOLD} more lines`] : [])] : []),
    ...(r.settings.length ? ['', 'Its settings:', ...settingLines(r.settings, given)] : []),
    ...(r.changes?.length ? ['', 'Its files that are not the same:', ...r.changes.map(changeText)] : []),
    ...(r.gone?.length ? ['', `No longer in it: ${r.gone.join(', ')}`] : []),
    ...(r.notes.length ? ['', `Not used here: ${r.notes.join('; ')}`] : []),
    ...(r.problems.length ? ['', ...r.problems.map((p) => `Problem: ${p}`)] : []),
  ].join('\n');
}

/** What becomes of the one that is here */
function placeText(was: NonNullable<PluginReview['replaces']>, r: Pick<PluginReview, 'moves' | 'source'>): string {
  if (r.moves) return `This version is installed, from ${was.source}. Its updates would come from ${r.source} from now on. What you filled in and agreed to stays.`;
  const place = `Takes the place of ${[was.source, was.version, was.commit].filter(Boolean).join(' · ')}.`;
  return was.other ? `${place} It is from somewhere else, so it does not get what you filled in and agreed to there.` : `${place} What is new or changed is marked.`;
}

/** What a fetched plugin holds, and before it the plugins it brings. `given`: values for its settings that came with the command */
export function reviewText(r: PluginReview, given: Record<string, unknown> = {}): string {
  return [...r.brings.map((b) => `${factsText(b)}\n\n--- needed by ${r.name}:\n`), factsText(r, given)].join('\n');
}

/** "the flow claim (~/.silo-harness/flows/claim.md)" */
const named = (list: PluginInstead[]): string => list.map((i) => `the ${PART_WORDS[i.kind][0]} ${i.name} (${tilde(i.file)})`).join(', ');

/** Files of yours that have the name of a part of it, and which of the two that name stands for */
export function insteadText(p: Pick<PluginInfo, 'name' | 'instead'>): string[] {
  const [mine, behind] = [(p.instead ?? []).filter((i) => !i.behind), (p.instead ?? []).filter((i) => i.behind)];
  const say = (list: PluginInstead[], how: string): string[] => (list.length ? [`${how}: ${named(list)}`] : []);
  // (a case has no name with its plugin's in it)
  const its = mine.find((i) => i.kind !== 'case');
  return [
    ...say(mine, `Yours instead of its own${its ? ` (its own is ${p.name}:${its.name})` : ''}`),
    ...say(behind, `Its own goes before yours, as your organisation allows the plugin only as signed${behind.length ? ` (yours is ${behind[0].whose === 'user' ? 'yours' : 'project'}:${behind[0].name})` : ''}`),
  ];
}

/** What of the user's files is in use over a plugin's, or why it is not */
function yoursText(p: PluginReport): string[] {
  if (p.unused) return [`${AS_SIGNED}: ${p.unused.join(', ')}`, ...insteadText(p)];
  return [
    ...insteadText(p),
    ...(p.local ? [`Yours over its files: ${p.local.files.join(', ')} (${tilde(p.local.dir)})`] : []),
    ...movedText(p),
    ...(p.changed?.length ? [`Changed in its own folder${p.signed ? ', so no longer as it was signed' : ''}: ${p.changed.join(', ')}`] : []),
  ];
}
/** "1.1.0 changed these too: flows/claim.md", until the user has looked */
function movedText(p: PluginReport): string[] {
  const moved = (p.local?.moved ?? []).filter((m) => !m.seen);
  const versions = [...new Set(moved.map((m) => m.version))];
  return versions.map((v) => `${v || 'An update'} changed ${moved.length === 1 ? 'this one' : 'these'} too: ${moved.filter((m) => m.version === v).map((m) => m.file).join(', ')} (${siloCommand(`plugin diff ${p.name}`)})`);
}
const AS_SIGNED = 'Your organisation allows it only as it was signed, so what you changed in it is not used';

/** The installed plugins, a line each, and under it what of yours stands above it, what waits and what is wrong */
export function listText(plugins: PluginReport[]): string {
  const from = (p: PluginInfo) => [p.source, p.commit].filter(Boolean).join(' · ');
  const wide = (of: (p: PluginInfo) => string) => Math.max(0, ...plugins.map((p) => of(p).length));
  return plugins
    .map((p) => {
      const waits = [...new Set(p.sets.filter((s) => s.asks && !s.agreed && !s.waits).map((s) => s.key))];
      const mine = [...new Set(p.sets.filter((s) => s.yours).map((s) => s.key))];
      return [
        `${p.name.padEnd(wide((x) => x.name))}  ${p.state === 'on' ? 'on ' : 'off'}  ${p.version.padEnd(wide((x) => x.version))}  ${from(p).padEnd(wide(from))}  ${partsLine(p)}`,
        ...(p.refused ? [`Off: ${p.refused}`] : []),
        ...yoursText(p),
        ...(mine.length ? [`Yours over its settings: ${mine.join(', ')}`] : []),
        ...(waits.length ? [`Not used until you say yes: ${waits.join(', ')} (${siloCommand(`plugin agree ${p.name}`)})`] : []),
        ...(p.before ? [`Kept beside it: ${[p.before.version, p.before.commit].filter(Boolean).join(' · ') || 'another version'} (${siloCommand(`plugin rollback ${p.name}`)})`] : []),
        ...p.problems.map((x) => `Problem: ${x}`),
      ].join('\n  ');
    })
    .join('\n');
}

/** What a check found, a line each, and what comes of it */
export function checkText(c: PluginCheck): string {
  const wrong = c.findings.filter((f) => f.wrong);
  const look = c.findings.filter((f) => !f.wrong);
  const end = !c.facts ? 'It would not install.' : wrong.length ? `It would install, but ${wrong.length === 1 ? 'one thing in it does' : `${wrong.length} things in it do`} not work as written.` : `${[c.name, c.version].filter(Boolean).join(' ')} would install: ${partsLine(c.facts)}.`;
  return [...wrong.map(findingText), ...(look.length ? [...(wrong.length ? [''] : []), 'Worth a look:', ...look.map((f) => `  ${findingText(f)}`)] : []), ...(c.findings.length ? [''] : []), end].join('\n');
}

/** So many files of one folder stand as one line */
const MANY = 8;

/** What a new plugin took of a project, a line each: its path in the plugin, and why it is there */
function tookLines(files: readonly BroughtFile[]): string[] {
  const folders = new Map<string, BroughtFile[]>();
  for (const f of files) {
    // (a case or a flow is a line of its own; what comes along with one may be a whole folder)
    const dir = /^(?:cases|skills)\/.+\//.test(f.file) && !f.file.endsWith('/SKILL.md') ? f.file.slice(0, f.file.lastIndexOf('/') + 1) : f.file;
    folders.set(dir, [...(folders.get(dir) ?? []), f]);
  }
  const rows = [...folders].flatMap(([dir, of]) => (of.length > MANY ? [[dir, `${of.length} files${of[0].why ? `, ${of[0].why}` : ''}`]] : of.map((f) => [f.file, [f.why, f.put ? `${f.put} ${f.put === 1 ? 'line' : 'lines'} put right` : ''].filter(Boolean).join(', ')])));
  const wide = Math.min(48, Math.max(...rows.map(([file]) => file.length)));
  return rows.map(([file, why]) => `  ${file.padEnd(wide)}  ${why}`.trimEnd());
}

/** … and what stayed there, with the reason, and what to look at before it is given away */
export function fromText(from: FromProject, project: string): string {
  return [
    ...tookLines(from.files),
    ...(from.left.length ? ['', `Left behind in ${tilde(project)}:`, ...from.left.map((l) => `  ${l.what}: ${l.why}.`)] : []),
    ...(from.look.length ? ['', 'Before you give it away:', ...from.look.map((l) => `  ${l}`)] : []),
  ].join('\n');
}
