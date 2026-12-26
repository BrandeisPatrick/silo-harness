// Reads a flow file (docs/flows.md): Markdown in, the steps and every mistake by its line out. Pure, and it never
// throws: a file with mistakes is still read as far as it goes, so that the window can draw it and name them all at
// once. Whoever starts a flow checks mayStart first.

import type { FlowAccess, FlowAsk, FlowInfo, FlowLimits, FlowProblem, FlowStep, FlowStepKind } from '../../shared/flows';
import { ACCOUNT } from '../config';
import { didYouMean, type FmValue, isRecord, parseFrontmatter } from '../platform';
import { meantSetting, slashWord } from './meant';

export { didYouMean };

const TOP_KEYS = ['name', 'description', 'limits', 'asks', 'copy', 'model'];
const STEP_KEYS = ['agent', 'person', 'run', 'gets', 'gives', 'each', 'may', 'if not approved', 'only if', 'model', 'other than'];
/** What a step may do, in the file's words */
const MAY: Record<string, FlowAccess> = { look: 'look', 'run commands': 'commands', 'change files': 'files', 'act outside': 'outside' };
/** Keys that say who does a step and what comes out of it: with ### steps under it, they belong there */
const OWN_KEYS = ['agent', 'person', 'run', 'each', 'gives', 'may'];
/** Keys that only mean something where a model does the step */
const AGENT_KEYS = ['gives', 'each', 'may', 'model', 'gets'];
/** Filled in without being asked for */
export const KNOWN_WORDS = ['today'];
const MAX_ENTRIES = 200;
const MAX_ROUNDS = 20;

/** True when nothing in the file keeps the flow from starting */
export function mayStart(flow: FlowInfo): boolean {
  return !flow.problems.some((p) => !p.warning);
}

/** Every step, a group's own right after it: the order of FlowRun.steps */
export function allSteps(steps: readonly FlowStep[]): FlowStep[] {
  return steps.flatMap((s) => [s, ...(s.steps ?? [])]);
}

interface Setting {
  text: string;
  line: number;
}

/** A heading with the lines under it, before anything is checked */
interface Part {
  name: string;
  line: number;
  set: Partial<Record<string, Setting>>;
  body: { text: string; line: number; code: boolean }[];
  /** Lines among the settings that have no colon and look like one */
  meant: { text: string; line: number; as: string }[];
  kids: Part[];
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const listed = (names: readonly string[]): string => names.join(', ');

/** "$4, 40 min" → { usd: 4, minutes: 40 }, and the parts that say nothing */
export function readLimits(text: string): { limits: FlowLimits; bad: string[] } {
  const limits: FlowLimits = {};
  const bad: string[] = [];
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const money = /^\$\s?(\d+(?:\.\d+)?)$/.exec(part);
    const time = /^(\d+(?:\.\d+)?) ?(m|min|mins|minutes?|h|hours?)$/i.exec(part);
    const tokens = /^(\d+(?:\.\d+)?) ?(k|m)? ?tokens$/i.exec(part);
    const [key, value]: [keyof FlowLimits | null, number] = money
      ? ['usd', Number(money[1])]
      : time
        ? ['minutes', Number(time[1]) * (/^h/i.test(time[2]) ? 60 : 1)]
        : tokens
          ? ['tokens', Math.round(Number(tokens[1]) * ({ k: 1e3, m: 1e6 }[tokens[2]?.toLowerCase() ?? ''] ?? 1))]
          : [null, 0];
    if (!key || !(value > 0) || limits[key] !== undefined) bad.push(part);
    else limits[key] = value;
  }
  return { limits, bad };
}

/** "list of a, b, c" or "one of a, b"; null for anything else */
function readShape(text: string): FlowStep['gives'] | null {
  const parts = (s: string, last: RegExp) => [...new Set(s.split(last).map((x) => x.trim()).filter(Boolean))];
  const list = /^(?:a )?list of (.+)$/i.exec(text);
  if (list) return { list: parts(list[1], /,(?: and )?| and /i) };
  const one = /^one of (.+)$/i.exec(text);
  const words = one ? parts(one[1], /,(?: or )?| or /i) : [];
  return words.length > 1 ? { oneOf: words } : null;
}

/** A plugin's own folders, which are filled in where it is installed (workspace/plugins.ts) */
const PLUGIN_FOLDER = /\$\{(?:CLAUDE_)?PLUGIN_(?:ROOT|DATA)\}/g;

/** The {words} of a text and their lines; one in a code block is an example, not a word to fill in */
function wordsIn(body: Part['body'], plugin: boolean): { word: string; line: number }[] {
  return body.filter((l) => !l.code).flatMap((l) => [...(plugin ? l.text.replace(PLUGIN_FOLDER, '') : l.text).matchAll(/\{([\w-]+)\}/g)].map((m) => ({ word: m[1], line: l.line })));
}

/** $ARGUMENTS and $1 are a slash command's: here they would go to the agent as they stand */
const slashWords = (body: Part['body']): { word: string; line: number }[] => body.flatMap((l) => (l.code ? [] : slashWord(l.text) ? [{ word: slashWord(l.text), line: l.line }] : []));
const asksFor = (word: string): string => `Nothing fills in ${word}: that is a slash command's. Ask for it under "asks" at the top, as in "  topic: What is it about?", and write {topic} here.`;

const HEADING = /^(##|###)[ \t]+(.+?)[ \t]*#*[ \t]*$/;

/** Cuts the text after the front matter at its ## and ### headings, each with the settings right under it */
function cut(lines: string[], from: number, bad: (line: number, text: string) => void): { background: Part['body']; parts: Part[] } {
  const background: Part['body'] = [];
  const parts: Part[] = [];
  const names = lines.flatMap((l) => HEADING.exec(l)?.[2] ?? []);
  let part: Part | null = null;
  let settings = false;
  let code = false;
  for (let i = from; i < lines.length; i++) {
    const text = lines[i];
    const line = i + 1;
    const fence = /^ {0,3}(```|~~~)/.test(text);
    if (fence) code = !code;
    const heading = code || fence ? null : HEADING.exec(text);
    if (heading) {
      const next: Part = { name: heading[2], line, set: {}, body: [], meant: [], kids: [] };
      if (heading[1] === '##') parts.push(next);
      else if (parts.length) parts[parts.length - 1].kids.push(next);
      else {
        bad(line, `"${next.name}" has no ## step above it. A ### heading is one of several steps that run side by side under a ## heading.`);
        parts.push(next);
      }
      part = next;
      settings = true;
      continue;
    }
    if (!part) {
      background.push({ text, line, code: code || fence });
      continue;
    }
    const set = settings ? /^[-*][ \t]+([A-Za-z][A-Za-z -]*?)[ \t]*:[ \t]*(.*?)[ \t]*$/.exec(text) : null;
    if (!set) {
      const dash = settings ? /^[-*][ \t]+([^:]+?)[ \t]*$/.exec(text)?.[1] : undefined;
      const as = dash && meantSetting(dash, names);
      // (the settings go on after it; any other line begins the text)
      if (as) part.meant.push({ text: dash, line, as });
      else if (text.trim()) settings = false;
      part.body.push({ text, line, code: code || fence });
      continue;
    }
    const key = set[1].toLowerCase().replace(/\s+/g, ' ');
    if (!STEP_KEYS.includes(key)) bad(line, `"${set[1]}" is not a setting of a step.${didYouMean(key, STEP_KEYS) || ` They are: ${listed(STEP_KEYS)}.`} (A list that belongs to the text goes under a first line of text.)`);
    else if (part.set[key]) bad(line, `"${key}" is there twice.`);
    else if (!set[2]) bad(line, `"${key}" says nothing. Fill it in, or take the line out.`);
    else part.set[key] = { text: set[2], line };
  }
  for (const p of parts.flatMap((x) => [x, ...x.kids])) {
    const words = p.body.filter((l) => l.text.trim()).length;
    // ("- run npm test" over a text is a part of it)
    for (const m of p.meant) if (!m.as.startsWith('run:') || words === p.meant.length) bad(m.line, `"${m.text}" looks like a setting and is none: a setting has a colon. Did you mean "${m.as}"? (A list that belongs to the text goes under a first line of text.)`);
  }
  return { background, parts };
}

const textOf = (body: Part['body']): string => body.map((l) => l.text).join('\n').trim();

/** "(a number, such as 1042)" shows what an answer looks like; it is none */
const EXAMPLE = /\b(?:such as|for example|for instance|e\.\s?g\b|example:)|^(?:like|eg)\s/i;

/** The front matter: name, description, limits, asks, copy, model */
function readTop(data: Record<string, FmValue>, lineOf: (key: string, under?: string) => number, bad: (line: number, text: string, warning?: boolean) => void, file: string): Pick<FlowInfo, 'name' | 'description' | 'limits' | 'copy' | 'asks' | 'model'> {
  const own = (file.split('/').pop() ?? '').replace(/\.md$/i, '');
  const str = (k: string) => (typeof data[k] === 'string' || typeof data[k] === 'number' ? String(data[k]).trim() : '');
  for (const k of Object.keys(data)) if (!TOP_KEYS.includes(k)) bad(lineOf(k), `"${k}" is not a setting of a flow.${didYouMean(k, TOP_KEYS) || ` They are: ${listed(TOP_KEYS)}.`}`);
  const name = str('name') || own;
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u.test(name)) bad(lineOf('name'), `name: "${name}" does not do. One word of letters, digits and dashes, such as "weekly-report".`);
  if (!str('description')) bad(lineOf('description'), 'The flow has no description. One line says what it is for, wherever it is listed.', true);

  const { limits, bad: odd } = readLimits(str('limits'));
  for (const part of odd) bad(lineOf('limits'), `limits: "${part}" does not do. Write money ($5), time (45 min, 2 h) or tokens (500k tokens), each once.`);
  if ('limits' in data && !str('limits')) bad(lineOf('limits'), 'limits: write money ($5), time (45 min, 2 h) or tokens (500k tokens).');

  const copy = data.copy === true || same(str('copy'), 'yes');
  if ('copy' in data && !copy && data.copy !== false && !same(str('copy'), 'no')) bad(lineOf('copy'), 'copy: write yes or no. With yes the whole run works in a copy of the project (a git worktree).');
  const model = str('model');
  if (model && !/^[^\s:]+:\S+$/.test(model)) bad(lineOf('model'), `model: write the provider and the model, such as "ollama:qwen3". "${model}" names no provider.`);

  const asks: FlowAsk[] = [];
  if (data.asks !== undefined && !isRecord(data.asks)) bad(lineOf('asks'), 'asks: write one line for each thing to ask, indented under it, such as "  week: Which week? (the last full week)".');
  else
    for (const [key, value] of Object.entries(isRecord(data.asks) ? data.asks : {})) {
      const line = lineOf(key, 'asks');
      const said = value === null || Array.isArray(value) || typeof value === 'object' ? '' : String(value).trim();
      const m = /^(.*?)\s*(?:\(([^()]+)\))?$/s.exec(said);
      if (!/^[\w-]+$/.test(key)) bad(line, `asks: "${key}" does not do as a name. Use letters, digits and dashes: the text says {${key.replace(/[^\w-]+/g, '-')}} where the answer goes.`);
      else if (KNOWN_WORDS.includes(key)) bad(line, `asks: {${key}} is filled in by the app. Take another name.`);
      else if (!m?.[1]) bad(line, `asks: "${key}" has no question.`);
      const inside = m?.[2]?.trim();
      asks.push({ name: key, question: m?.[1] || key, ...(inside ? { [EXAMPLE.test(inside) ? 'example' : 'default']: inside } : {}) });
    }
  return { name, description: str('description'), limits, copy, asks, ...(model ? { model } : {}) };
}

/** Where a step stands: which ## heading it is (or is under) */
interface Place {
  at: number;
  part: Part;
}

/** Checks the steps against each other and turns them into what the runner and the window read */
class Steps {
  private places = new Map<string, Place>();
  private names: string[] = [];
  /** A person has signed before the step that is looked at */
  private signed = false;

  constructor(
    private parts: Part[],
    private asks: string[],
    private bad: (line: number, text: string, warning?: boolean) => void,
    private plugin = false,
  ) {
    parts.forEach((p, at) => {
      for (const part of [p, ...p.kids]) {
        const key = part.name.toLowerCase();
        const first = this.places.get(key);
        if (first) bad(part.line, `Two steps are called "${part.name}" (the other is in line ${first.part.line}). Give one another name.`);
        else this.places.set(key, { at, part });
        this.names.push(part.name);
      }
    });
  }

  read(): FlowStep[] {
    return this.parts.map((p, at) => {
      const step = this.step(p, at, null);
      if (p.set.person) this.signed = true;
      return step;
    });
  }

  /** A step named in a setting: it must be there, and have run by then */
  private before(name: string, at: number, line: number, what: string): Part | null {
    const hit = this.places.get(name.trim().toLowerCase());
    if (!hit) {
      this.bad(line, `${what}: there is no step "${name.trim()}".${didYouMean(name, this.names)}`);
      return null;
    }
    if (hit.at < at) return hit.part;
    this.bad(line, `${what}: "${hit.part.name}" ${hit.at === at ? 'runs at the same time as this step' : 'has not run yet when this step starts'}. Name a step above it.`);
    return null;
  }

  private step(p: Part, at: number, group: Part | null): FlowStep {
    const { bad } = this;
    const v = (k: string) => p.set[k]?.text;
    const line = (k: string) => p.set[k]?.line ?? p.line;
    if (p.kids.length) for (const k of OWN_KEYS) if (p.set[k]) bad(line(k), `"${k}" goes under the ### steps of "${p.name}", not above them.`);
    const who = ['agent', 'person', 'run'].filter((k) => p.set[k]);
    if (who.length > 1 && !p.kids.length) bad(p.line, `"${p.name}" has ${who.join(' and ')}: one of them does a step.`);
    const kind: FlowStepKind = p.kids.length ? 'group' : who.includes('person') ? 'person' : who.includes('run') ? 'command' : 'agent';
    const brief = textOf(p.body);
    if (kind === 'agent' && !brief) bad(p.line, `"${p.name}" does not say what to do. Write it under the heading.`);

    if (kind === 'person' || kind === 'command') {
      const has = AGENT_KEYS.filter((k) => p.set[k] && !(kind === 'person' && k === 'gets') && !(kind === 'command' && k === 'may'));
      for (const k of has) bad(line(k), `"${k}" does nothing here: ${kind === 'person' ? 'a person' : 'a command'} does "${p.name}", not an agent.`);
    }
    if (group && kind === 'person') bad(line('person'), `"${p.name}" is signed by a person, who cannot do it side by side with others. Make it a ## step of its own.`);

    const step: FlowStep = { name: p.name, line: p.line, kind, brief, may: kind === 'command' ? this.commandMay(p) : this.may(p, group) };
    if (kind === 'agent' && v('agent')) step.agent = v('agent');
    if (kind === 'person') Object.assign(step, this.signs(p, at));
    else if (p.set['other than']) bad(line('other than'), `"other than" goes with "person": it says who may not sign "${p.name}".`);
    if (kind === 'command') step.command = v('run');
    const model = v('model') ?? group?.set.model?.text;
    if (kind === 'agent' && model) step.model = model;
    if (p.set.model && !/^[^\s:]+:\S+$/.test(v('model')!)) bad(line('model'), `model: write the provider and the model, such as "ollama:qwen3". "${v('model')}" names no provider.`);

    const from = p.set.gets ?? group?.set.gets;
    const gets = (from?.text ?? '')
      .split(',')
      .filter((n) => n.trim())
      .map((n) => (p.set.gets ? this.before(n, at, line('gets'), 'gets')?.name : (this.places.get(n.trim().toLowerCase())?.part.name)))
      .filter((n): n is string => !!n);
    if (gets.length && kind !== 'command') step.gets = [...new Set(gets)];

    if (kind === 'agent' && v('gives')) {
      const gives = readShape(v('gives')!);
      if (gives) step.gives = gives;
      else bad(line('gives'), 'gives: write "list of a, b, c" or "one of a, b, c". Without it, the step gives its text.');
    }
    const each = kind === 'agent' ? this.each(p, at) : undefined;
    if (each) step.each = each;
    const onlyIf = this.onlyIf(p, at);
    if (onlyIf) step.onlyIf = onlyIf;
    const back = this.back(p, at, kind, group);
    if (back) step.back = back;

    this.words(p, step);
    if (p.kids.length) step.steps = p.kids.map((k) => this.step(k, at, p));
    return step;
  }

  /** "finance director (mriedel, jdoe)": what they sign as, and the accounts that may */
  private signs(p: Part, at: number): Pick<FlowStep, 'person' | 'signers' | 'otherThan'> {
    const { text, line } = p.set.person!;
    const m = /^(.*?)\s*\(([^()]*)\)$/.exec(text);
    const names = m ? [...new Set(m[2].split(',').map((n) => n.trim()).filter(Boolean))] : [];
    const accounts = names.length > 0 && names.every((n) => ACCOUNT.test(n));
    if (!accounts && /[(（]/.test(text)) this.bad(line, 'person: nobody is held to what stands in brackets here. Only names of accounts count there, such as "finance director (mriedel, jdoe)".', true);
    const others = (p.set['other than']?.text ?? '')
      .split(',')
      .filter((n) => n.trim())
      .map((n) => this.before(n, at, p.set['other than']!.line, 'other than'))
      .filter((x): x is Part => x !== null);
    for (const x of others) if (!x.set.person) this.bad(p.set['other than']!.line, `other than: nobody signs "${x.name}". Name an earlier step with "person:".`);
    return { person: accounts ? m![1] || names.join(', ') : text, ...(accounts ? { signers: names } : {}), ...(others.length ? { otherThan: [...new Set(others.map((x) => x.name))] } : {}) };
  }

  private may(p: Part, group: Part | null): FlowAccess {
    const said = p.set.may;
    if (!said) return 'look';
    const may = MAY[said.text.toLowerCase().replace(/\s+/g, ' ')];
    if (!may) {
      this.bad(said.line, `may: "${said.text}" does not do.${didYouMean(said.text, Object.keys(MAY)) || ` Write one of: ${listed(Object.keys(MAY))}.`}`);
      return 'look';
    }
    if (group && (may === 'files' || may === 'outside')) this.bad(said.line, `"${p.name}" runs side by side with others, so it can only look or run commands: two at once would write over each other. Make it a ## step of its own.`);
    if (may === 'outside') this.unsigned(p);
    return may;
  }

  /** Of a command the file can only say that it acts outside, which nobody can tell from the command: the cards and the record say it then */
  private commandMay(p: Part): FlowAccess {
    const said = p.set.may;
    if (!said) return 'commands';
    if (MAY[said.text.toLowerCase().replace(/\s+/g, ' ')] === 'outside') {
      this.unsigned(p);
      return 'outside';
    }
    this.bad(said.line, `may: a command is not held back by it.${didYouMean(said.text, ['act outside']) || ' Write "act outside" when it sends or pushes something, or take the line out.'}`);
    return 'commands';
  }

  private unsigned(p: Part): void {
    if (!this.signed) this.bad(p.set.may!.line, `"${p.name}" acts outside, and no person signs before it.`, true);
  }

  private each(p: Part, at: number): FlowStep['each'] {
    const said = p.set.each;
    if (!said) return undefined;
    const m = /^\{?([\w-]+)\}? in (.+?)(?:,? at most (\d+))?$/i.exec(said.text);
    if (!m) {
      this.bad(said.line, 'each: write "ticket in Sort, at most 30".');
      return undefined;
    }
    const max = Number(m[3] ?? 0);
    if (!m[3]) this.bad(said.line, `each: say how many at most, such as "${said.text}, at most 30".`);
    else if (max < 1 || max > MAX_ENTRIES) this.bad(said.line, `each: "at most ${m[3]}" does not do. 1 to ${MAX_ENTRIES}.`);
    if (this.asks.includes(m[1]) || KNOWN_WORDS.includes(m[1])) this.bad(said.line, `each: {${m[1]}} already stands for something else. Take another word.`);
    const from = this.before(m[2], at, said.line, 'each');
    if (!from) return undefined;
    // An `each` step gives a list too: one result for each entry it had
    const lists = (from.kids.length ? from.kids : [from]).every((x) => x.set.each || /^(a )?list of/i.test(x.set.gives?.text ?? ''));
    if (!lists) this.bad(said.line, `each: "${from.name}" gives no list. Give it a line such as "- gives: list of id, title".`);
    return { word: m[1], in: from.name, max };
  }

  private onlyIf(p: Part, at: number): FlowStep['onlyIf'] {
    const said = p.set['only if'];
    if (!said) return undefined;
    const m = /^(.+) is (.+)$/i.exec(said.text);
    if (!m) {
      this.bad(said.line, 'only if: write "Sort is refund".');
      return undefined;
    }
    const from = this.before(m[1], at, said.line, 'only if');
    if (!from) return undefined;
    const shape = readShape(from.set.gives?.text ?? '');
    const words = shape && 'oneOf' in shape && !from.set.each ? shape.oneOf : [];
    const word = words.find((w) => same(w, m[2]));
    if (!words.length) this.bad(said.line, `only if: "${from.name}" does not give one word. Give it a line such as "- gives: one of ${m[2].trim()}, other".`);
    else if (!word) this.bad(said.line, `only if: "${from.name}" never gives "${m[2].trim()}".${didYouMean(m[2], words) || ` It gives one of: ${listed(words)}.`}`);
    return { step: from.name, is: word ?? m[2].trim() };
  }

  private back(p: Part, at: number, kind: FlowStepKind, group: Part | null): FlowStep['back'] {
    const said = p.set['if not approved'];
    if (!said) return undefined;
    if (group) {
      this.bad(said.line, `"if not approved" goes under the ## heading "${group.name}": what runs side by side is judged together.`);
      return undefined;
    }
    const m = /^back to (.+?)(?:,? at most (\d+)(?: times?)?)?$/i.exec(said.text);
    if (!m) {
      this.bad(said.line, 'if not approved: write "back to Write, at most 3 times".');
      return undefined;
    }
    const max = m[2] ? Number(m[2]) : undefined;
    const to = this.before(m[1], at, said.line, 'if not approved');
    if (max === undefined && kind !== 'person') this.bad(said.line, `if not approved: say how often, such as "back to ${m[1]}, at most 3 times". Without a number it could go on for ever.`);
    if (max !== undefined && (max < 1 || max > MAX_ROUNDS)) this.bad(said.line, `if not approved: "at most ${m[2]}" does not do. 1 to ${MAX_ROUNDS}.`);
    if (!to) return undefined;
    if (to.kids.length) this.bad(said.line, `if not approved: "${to.name}" is several steps side by side. Name one step that does the work again.`);
    else if (to.set.person || to.set.run) this.bad(said.line, `if not approved: ${to.set.person ? 'a person' : 'a command'} does "${to.name}". Name a step whose agent can put things right.`);
    return { to: to.name, ...(max === undefined ? {} : { max }) };
  }

  /** Every {word} of a step's text stands for something */
  private words(p: Part, step: FlowStep): void {
    for (const { line, word } of slashWords(p.body)) this.bad(line, asksFor(word));
    const known = [...this.asks, ...KNOWN_WORDS, ...(step.each ? [step.each.word] : [])];
    for (const { word, line } of wordsIn(p.body, this.plugin)) if (!known.includes(word)) this.bad(line, `Nothing fills in {${word}}.${didYouMean(word, known)} Ask for it under "asks" at the top, or write it without the braces.`);
    // A command runs as it is written: an answer put into it could be a command of its own
    const slash = step.command && slashWord(step.command, true);
    if (slash) this.bad(p.set.run!.line, `run: ${slash} is empty here: a flow has no such words. Let an agent run the command, with what it needs under "asks" at the top.`);
    if (step.command) for (const [all, word] of step.command.matchAll(/\{([\w-]+)\}/g)) if (this.asks.includes(word)) this.bad(p.set.run!.line, `run: ${all} is not filled in here, because a command runs as it is written. Let an agent run it: "- may: run commands" and the command in the text.`);
  }
}

export interface FlowSource {
  /** The file's path */
  file: string;
  source: FlowInfo['source'];
  /** The agents there are, by name; without it, the names are not checked */
  agents?: readonly string[];
  /** What is wrong with "<provider>:<model>", or null; without it, models are not checked */
  model?(spec: string): { text: string; warning?: true } | null;
}

/** Reads one flow file. Problems come by line; one that is not a warning keeps the flow from starting. */
export function parseFlow(raw: string, from: FlowSource): FlowInfo {
  const problems: FlowProblem[] = [];
  const bad = (line: number, text: string, warning = false) => void problems.push({ line: Math.max(1, line), text, ...(warning ? { warning } : {}) });
  const lines = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const fm = parseFrontmatter(raw);
  const end = fm.present ? lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(l)) : -1;
  if (fm.error) bad(fm.error.line, `The part between the --- lines cannot be read: ${fm.error.message}.`);
  const keyAt = (key: string, after: number, indented: boolean) => lines.findIndex((l, i) => i > after && i < end && /^(\s*)([\w.-]+)[ \t]*:/.exec(l)?.[2] === key && /^\s/.test(l) === indented);
  const lineOf = (key: string, under?: string): number => (under ? keyAt(key, keyAt(under, 0, false), true) : keyAt(key, 0, false)) + 1;
  // (with a top part that cannot be read, what is missing in it says nothing)
  const top = readTop(fm.data, lineOf, (line, text, warning) => (fm.error && warning ? undefined : bad(line, text, warning)), from.file);
  const { background, parts } = cut(lines, fm.present ? (end < 0 ? 1 : end + 1) : 0, bad);
  const asked = top.asks.map((a) => a.name);
  for (const { word, line } of wordsIn(background, from.source === 'plugin')) if (!asked.includes(word) && !KNOWN_WORDS.includes(word)) bad(line, `Nothing fills in {${word}}.${didYouMean(word, [...asked, ...KNOWN_WORDS])} Ask for it under "asks" at the top, or write it without the braces.`);
  for (const { word, line } of slashWords(background)) bad(line, asksFor(word));
  const steps = new Steps(parts, asked, bad, from.source === 'plugin').read();
  if (!steps.length) bad(lines.length, 'The flow has no steps. A step is a "## " heading with a text under it that says what to do.');
  if (from.agents) {
    for (const p of parts.flatMap((x) => [x, ...x.kids])) {
      const name = p.set.agent?.text;
      if (name && !from.agents.some((a) => same(a, name))) bad(p.set.agent!.line, `agent: there is no agent "${name}".${didYouMean(name, from.agents)} Make one (.silo-harness/agents/${name}.md), or take the line out: then a plain agent does it.`);
    }
  }
  if (from.model) {
    const named = [...(top.model ? [{ text: top.model, line: lineOf('model') }] : []), ...parts.flatMap((x) => [x, ...x.kids]).flatMap((p) => p.set.model ?? [])];
    for (const { text, line } of named) {
      // (one that names no provider was said above)
      const wrong = /^[^\s:]+:\S+$/.test(text) && from.model(text);
      if (wrong) bad(line, `model: ${wrong.text}`, wrong.warning);
    }
  }
  return { ...top, file: from.file, source: from.source, background: textOf(background), steps, problems: problems.sort((a, b) => a.line - b.line) };
}
