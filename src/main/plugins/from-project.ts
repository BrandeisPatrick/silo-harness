// A plugin made of what a project already has (silo plugin new <folder> --from <project>): its flows, agents, skills and
// commands, its cases with their files, the scripts that these run, its rules, hooks and settings. A path to a script is
// written so that it leads there from any project (own-paths.ts). The project stays as it is. What seems to hold a key
// or names a folder of this Mac does not go along, and what stays behind is said with its reason: whoever gives the
// plugin away has to know what is in it, and what it will miss.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileOf, ownCases, parseCase, scriptOf } from '../cases';
import { ownFlows } from '../flows';
import { isSecretPath } from '../permissions';
import { isBinary, isRecord, projectConfigDir, secretIn, tilde } from '../platform';
import { INSTRUCTION_FILES, loadAgents, ownSkills, PluginError, projectFolders } from '../workspace';
import { mapTexts, settingsFor } from './from-settings';
import { leadTo, SCRIPT } from './own-paths';

export interface BroughtFile {
  /** By its path in the plugin */
  file: string;
  /** Why it is there, for one that nobody would look for: "flows/week.md runs it" */
  why?: string;
  /** How many of its lines were put right */
  put?: number;
  mode: number;
  data: Buffer | string;
}
export interface LeftBehind {
  /** By its path in the project; a setting by its name */
  what: string;
  why: string;
}
export interface FromProject {
  files: BroughtFile[];
  left: LeftBehind[];
  /** What to look at before the plugin is given away */
  look: string[];
}

const SCHEMA = 'https://brandeispatrick.github.io/silo-harness/settings.schema.json';
const MAX_FILES = 2000;
const MAX_BYTES = 100 * 1024 * 1024;
/** Never part of anything */
const SKIPPED = new Set(['.git', 'node_modules', '__pycache__', '.venv', '.DS_Store']);
/** A person's folder, or a disk. (Some names stand for anybody's, in an example.) */
const HOME = /(?<![\w.-])\/(?:Users|home|Volumes)\/(?!(?:me|you|user|username|yourname|name|runner)\b)[\w.-]+|\b[A-Za-z]:\\+Users\\+\w+/;
/** In these, a key's name with no quote after it is given a variable or a call: token = token_from_env() */
const CODE = /\.(?:[cm]?[jt]s|py|rb|pl|php)$/i;
const LITERAL = /\b(?:api[_-]?key|secret|token|password|passwd)\b["']?\s*[:=]\s*["']/i;
/** A program that is given a script, and the script */
const RUNS = /(?:^|[\s`"'(;&|])(?:python3?|node|sh|bash|zsh|ruby|perl|php|tsx|bun|deno run|uv run)\s+(?:-[\w-]+\s+)*("[^"]+"|'[^']+'|[^\s"'`;|&<>()]+)/g;

const isFile = (at: string): boolean => fs.statSync(at, { throwIfNoEntry: false })?.isFile() === true;
const isFolder = (at: string): boolean => fs.statSync(at, { throwIfNoEntry: false })?.isDirectory() === true;
const inside = (dir: string, at: string): boolean => at.startsWith(dir + path.sep);
const list = (words: string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words.join(''));

/** What of a project a plugin can bring. `project`: the folder a session is opened in. */
export function fromProject(project: string): FromProject {
  const here = path.resolve(project);
  if (!isFolder(here)) throw new PluginError(`There is no folder ${tilde(here)}.`);
  if (fs.realpathSync(here) === fs.realpathSync(os.homedir())) throw new PluginError(`${tilde(here)} is your home folder. Give the folder of a project.`);
  return new Taking(here).all();
}

/** A text that names files of the project. Its paths are put right once it is known which of them go along. */
interface Part {
  to: string;
  text: string;
  /** As it was in the project */
  was: string;
  /** A skill's folder, where it finds its own files */
  own?: string;
  /** What of a line is a command from end to end */
  command?: (line: string) => string | undefined;
  /** Its paths stay as they are: a case is asked in a copy of the project */
  asIs?: boolean;
}

class Taking {
  private readonly root: string;
  private readonly dirs: string[];
  private readonly out = new Map<string, BroughtFile>();
  /** Where a file of the project went, by its path on the disk */
  private readonly went = new Map<string, string>();
  private readonly left = new Map<string, string>();
  private readonly parts: Part[] = [];
  private readonly look: string[] = [];
  /** Files nobody could look into for a key or a path */
  private readonly blind: string[] = [];
  private bytes = 0;

  constructor(private readonly project: string) {
    ({ root: this.root, dirs: this.dirs } = projectFolders(project));
  }

  all(): FromProject {
    for (const f of ownFlows(this.project)) if (f.source === 'project') this.part(f.file, `flows/${path.basename(f.file)}`, { command: (line) => /^\s*[-*]\s+run\s*:\s*(.*)$/i.exec(line)?.[1] });
    // (all in one folder: an agent of a plugin has the name of the folder it lies in before its own)
    for (const a of loadAgents(this.project)) if (a.source === 'project') this.part(a.path, `agents/${path.basename(a.path)}`);
    this.skills();
    this.cases();
    const { settings, hooks } = this.settings();
    // The scripts first: a path is put right only when its file goes along
    for (const p of this.parts) for (const at of p.text.split('\n').flatMap((l) => this.runs(l, p))) this.script(at, p.to);
    for (const c of commandsIn(hooks)) for (const at of this.runs(c, { command: (l) => l })) this.script(at, 'a hook');
    for (const p of this.parts) this.write(p);
    if (hooks) this.json('hooks/hooks.json', { hooks: mapTexts(hooks, (t) => this.led(t).text) });
    if (Object.keys(settings).length) this.json('settings.json', { $schema: SCHEMA, ...mapTexts(settings, (t) => (/^Bash\(/.test(t) ? this.led(t, true).text : t)) as object });
    this.rest();
    if (!this.out.size) throw new PluginError([`${tilde(this.project)} has nothing for a plugin to bring: no flows, agents, skills, commands or cases, and no settings of its own (they are in .silo-harness).`, ...[...this.left].map(([what, why]) => `  ${what}: ${why}.`)].join('\n'));
    const cases = [...this.out.keys()].filter((f) => f.startsWith('cases/') && !/^cases\/[^/]+\.md$/.test(f));
    if (cases.length) this.look.push(`The cases bring ${cases.length} ${cases.length === 1 ? 'file' : 'files'} of the project. See that ${cases.length === 1 ? 'it' : 'they'} may be given away.`);
    if (this.blind.length) this.look.push(`Nobody could look into ${list(this.blind.length > 5 ? [...this.blind.slice(0, 4), `${this.blind.length - 4} more`] : this.blind)} for keys and private paths.`);
    return { files: [...this.out.values()].sort((a, b) => a.file.localeCompare(b.file)), left: [...this.left].map(([what, why]) => ({ what, why })), look: this.look };
  }

  // ---------- Its parts ----------

  private skills(): void {
    for (const s of ownSkills(this.project)) {
      if (s.source !== 'project') continue;
      if (s.kind === 'command') {
        const from = this.dirs.map((d) => path.join(d, '.claude', 'commands')).find((d) => inside(d, s.path)) ?? path.dirname(s.path);
        this.part(s.path, `commands/${path.relative(from, s.path)}`);
        continue;
      }
      const to = `skills/${path.basename(s.dir)}`;
      if (this.part(s.path, `${to}/SKILL.md`, { own: s.dir })) for (const f of this.below(s.dir)) if (f !== s.path) this.take(f, `${to}/${path.relative(s.dir, f)}`);
    }
  }

  /** A case with what it is asked of: its files, and the file or folder of the project that it gives a flow as an answer */
  private cases(): void {
    for (const { file, name, source } of ownCases(this.project)) {
      if (source !== 'project') continue;
      const text = this.clean(fs.readFileSync(file, 'utf8'));
      const c = parseCase(text, { file, source, cwd: this.project });
      const files = [...c.files];
      for (const said of Object.values(c.answers)) {
        const rel = path.normalize(said).replace(/\/$/, '');
        if (/[\n*?{}]|^\.\.?(?:\/|$)/.test(rel) || path.isAbsolute(rel) || !fileOf({ file }, this.project, rel)) continue;
        if (!files.some((f) => f === rel || inside(f, rel) || inside(rel, f))) files.push(rel);
      }
      if (!this.part(file, `cases/${path.basename(file)}`, { asIs: true }, files.length > c.files.length ? withFiles(text, files) : text)) continue;
      const beside = [...Object.values(c.standins), c.schema, c.command && scriptOf(c.command).file].filter((x): x is string => !!x);
      for (const rel of [...files, ...beside]) {
        const found = fileOf({ file }, this.project, rel);
        if (!found) continue;
        const from = found.beside ? path.dirname(file) : this.project;
        for (const f of isFile(found.at) ? [found.at] : this.below(found.at)) {
          const to = this.take(f, `cases/${path.relative(from, f)}`, `the case ${name}`);
          if (to && SCRIPT.test(f) && beside.includes(rel)) this.along(f, to);
        }
      }
    }
  }

  /** Of its settings.json what a plugin may set, and its hooks */
  private settings(): { settings: Record<string, unknown>; hooks?: unknown } {
    const file = [...this.dirs].reverse().map((d) => path.join(projectConfigDir(d), 'settings.json')).find((f) => isFile(f));
    if (!file) return { settings: {} };
    const rel = this.rel(file);
    let raw: unknown;
    try {
      raw = JSON.parse(this.clean(fs.readFileSync(file, 'utf8')));
    } catch {
      /* said below */
    }
    if (!isRecord(raw)) return this.leave(rel, 'it is not valid JSON'), { settings: {} };
    const mine = (v: unknown): string | null => this.mine(JSON.stringify(v) ?? '')?.what ?? null;
    const settings = settingsFor(raw, mine, (key, why) => this.leave(`${rel}, ${key}`, why));
    if (!isRecord(raw.hooks)) return { settings };
    const why = mine(raw.hooks);
    if (why) this.leave(`${rel}, hooks`, why);
    return why ? { settings } : { settings, hooks: raw.hooks };
  }

  /** What else is there, and no plugin has */
  private rest(): void {
    for (const d of this.dirs) {
      for (const f of [...INSTRUCTION_FILES, path.join('.claude', 'CLAUDE.md')]) if (isFile(path.join(d, f))) this.leave(this.rel(path.join(d, f)), 'it is about this project. What every session with the plugin is to be told goes into INSTRUCTIONS.md');
      if (isFile(path.join(d, '.mcp.json'))) this.leave(this.rel(path.join(d, '.mcp.json')), 'a server\'s entry may hold a key. Copy those the plugin needs into a .mcp.json of its own, and let it ask for the key ("userConfig")');
      const config = projectConfigDir(d);
      for (const name of isFolder(config) ? fs.readdirSync(config).sort() : []) {
        const at = path.join(config, name);
        if (SKIPPED.has(name) || ['flows', 'agents', 'skills', 'cases', 'settings.json'].includes(name) || [...this.went.keys()].some((f) => f === at || inside(at, f))) continue;
        this.leave(this.rel(at), 'nothing that goes along names it');
      }
      const cases = path.join(config, 'cases');
      for (const name of isFolder(cases) ? fs.readdirSync(cases).sort() : []) {
        const at = path.join(cases, name);
        if (!SKIPPED.has(name) && !/\.md$/i.test(name) && ![...this.went.keys()].some((f) => f === at || inside(at, f))) this.leave(this.rel(at), 'no case names it');
      }
    }
  }

  // ---------- Files ----------

  private rel(at: string): string {
    return path.relative(inside(this.project, at) ? this.project : this.root, at) || '.';
  }

  private leave(what: string, why: string): void {
    if (!this.left.has(what)) this.left.set(what, why);
  }

  /** Every file below a folder, without what is never part of anything. Links are followed by `take`, or not. */
  private below(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((e) => (SKIPPED.has(e.name) ? [] : e.isDirectory() ? this.below(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  }

  /** Paths of the project without the project's own place on this Mac */
  private clean(text: string): string {
    const names = [...new Set([this.project, fs.realpathSync(this.project), tilde(this.project)])].sort((a, b) => b.length - a.length);
    return names.reduce((t, name) => t.replace(new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/|(?![\\w.-]))`, 'g'), (_all, on: string) => (on ? '' : '.')), text);
  }

  /** What in a text may not leave this Mac, and where; null: nothing that anybody could see */
  private mine(text: string, code = false): { line: number; what: string } | null {
    for (const [i, l] of text.split('\n').entries()) {
      const key = secretIn(l);
      if (key && !(code && /a key, token or password/.test(key) && !LITERAL.test(l))) return { line: i + 1, what: `it seems to hold ${key}` };
      if (HOME.test(l) || l.includes(`${os.homedir()}/`) || l.includes(this.project)) return { line: i + 1, what: 'it names a folder of this Mac' };
    }
    return null;
  }

  /** Why a file may not go along, whatever is in it, or null */
  private closed(at: string, to: string): string | null {
    let real = '';
    try {
      real = fs.realpathSync(at);
    } catch {
      return 'the link leads nowhere';
    }
    if (!inside(fs.realpathSync(this.root), real)) return 'it is a link that leads out of the project';
    if (!isFile(real)) return 'it is a link to a folder';
    if (isSecretPath(path.relative(this.root, at), this.root)) return 'a file of this name holds keys';
    if (this.out.has(to)) return `another file has its place, ${to}`;
    const big = this.out.size >= MAX_FILES || this.bytes + fs.statSync(at).size > MAX_BYTES;
    return big ? `the plugin would be too big: more than ${MAX_FILES.toLocaleString('en-US')} files or ${MAX_BYTES / 1024 / 1024} MB` : null;
  }

  private add(at: string, to: string, data: Buffer | string, why?: string): void {
    this.bytes += data.length;
    this.went.set(at, to);
    this.out.set(to, { file: to, mode: fs.statSync(at).mode & 0o111 ? 0o755 : 0o644, data, ...(why ? { why } : {}) });
  }

  private json(to: string, v: unknown): void {
    this.out.set(to, { file: to, mode: 0o644, data: `${JSON.stringify(v, null, 2)}\n` });
  }

  /** A file as it is. Gives its path in the plugin, or null when it stays behind. */
  private take(at: string, to: string, why?: string): string | null {
    const there = this.went.get(at);
    if (there) return there;
    let no = this.closed(at, to);
    const data = no ? Buffer.alloc(0) : fs.readFileSync(at);
    const binary = isBinary(data);
    const mine = binary ? null : this.mine(data.toString('utf8'), CODE.test(at));
    if (mine) no = `${mine.what} (line ${mine.line})`;
    if (no) return this.leave(this.rel(at), no), null;
    if (binary) this.blind.push(to);
    this.add(at, to, data, why);
    return to;
  }

  /** A text whose paths are put right */
  private part(at: string, to: string, more: Partial<Part> = {}, now?: string): boolean {
    if (this.went.has(at)) return false;
    const was = fs.readFileSync(at, 'utf8');
    const text = now ?? this.clean(was);
    const mine = this.mine(text);
    const no = this.closed(at, to) ?? (mine && `${mine.what} (line ${mine.line})`);
    if (no) return this.leave(this.rel(at), no), false;
    this.add(at, to, text);
    this.parts.push({ to, text, was, ...more });
    return true;
  }

  // ---------- Scripts, and the paths to them ----------

  /** The scripts of the project that a line runs */
  private runs(line: string, p: Pick<Part, 'command' | 'own'>): string[] {
    const command = p.command?.(line);
    const said = command !== undefined ? this.named(command) : [...line.matchAll(RUNS)].flatMap((m) => this.named(m[1])).concat([...line.matchAll(/`(\.?[\w-]*\/[\w./-]+)/g)].flatMap((m) => this.named(m[1])).filter((f) => fs.statSync(f).mode & 0o111));
    return said.filter((f) => (SCRIPT.test(f) || fs.statSync(f).mode & 0o111) && !(p.own && inside(p.own, f)));
  }

  /** The files of the project a line names */
  private named(line: string): string[] {
    const found: string[] = [];
    leadTo(line, (rel) => (isFile(path.join(this.project, rel)) && inside(this.project, path.join(this.project, rel)) && found.push(path.join(this.project, rel)), null));
    return found;
  }

  /** A script, at the same place in the plugin as in the project (one in .silo-harness without that), and the files it uses */
  private script(at: string, who: string): void {
    if (this.went.has(at)) return;
    const from = [projectConfigDir(this.project), path.join(this.project, '.claude')].find((d) => inside(d, at)) ?? this.project;
    const rel = path.relative(from, at);
    const to = this.take(at, this.out.has(rel) ? path.join('scripts', rel) : rel, `${who} runs it`);
    if (to) return this.along(at, to);
    const why = this.left.get(this.rel(at));
    if (why && !this.needs.has(at) && !why.includes(who)) this.left.set(this.rel(at), `${why}, and ${who} runs it`);
  }

  /** The files beside a script that it takes in: import common, require("./rates"), . ./lib.sh, open("rates.json") */
  private along(at: string, to: string): void {
    const text = fs.readFileSync(at, 'utf8');
    const dir = path.dirname(at);
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const other = path.join(dir, e.name);
      if (other === at || SKIPPED.has(e.name) || this.went.has(other)) continue;
      const [name, stem] = [e.name, e.name.replace(/\.\w+$/, '')].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const ways = [
        ...(e.isDirectory() ? [`["'](?:\\./)?${name}/`] : [`(?:^|[\\s/"'(])${name}(?=$|[\\s"';),])`]),
        ...(e.isDirectory() || CODE.test(e.name) ? [`^\\s*(?:from|import)\\s[^#\\n]*\\b${stem}\\b`, `["']\\./${stem}(?:/[^"']*)?["']`] : []),
      ];
      if (!new RegExp(ways.join('|'), 'm').test(text)) continue;
      for (const f of e.isDirectory() ? this.below(other) : [other]) {
        const its = this.take(f, path.join(path.dirname(to), path.relative(dir, f)), `${to} uses it`);
        if (its && SCRIPT.test(f)) this.along(f, its);
      }
    }
    // (it starts in the project, where the file that came along is not)
    for (const f of new Set(text.split('\n').flatMap((l) => this.named(l)))) {
      if (f === at) continue;
      if (this.went.has(f)) this.look.push(`${to} opens ${this.rel(f)} by its path in the project. In the plugin that file is beside it: let the script start from its own folder.`);
      else this.needed(f, to);
    }
  }

  private readonly needs = new Map<string, Set<string>>();
  /** A file that stays the project's, and who names it */
  private needed(at: string, who: string): void {
    const by = this.needs.get(at) ?? new Set();
    this.needs.set(at, by.add(who));
    const names = [...by];
    this.left.set(this.rel(at), `${list(names)} ${names.length > 1 ? 'name' : 'names'} it, and will find it only in a project that has it. If it is the same for everybody, put it into the plugin`);
  }

  private led(line: string, bare = false, own?: string): ReturnType<typeof leadTo> {
    return leadTo(line, (rel) => (own && isFile(path.join(own, rel)) ? null : (this.went.get(path.join(this.project, rel)) ?? null)), bare);
  }

  private write(p: Part): void {
    const was = new Set(p.was.split('\n'));
    const lines = p.text.split('\n').map((line) => {
      for (const f of this.named(line)) if (!this.went.has(f) && !(p.own && inside(p.own, f)) && (this.needs.has(f) || !this.left.has(this.rel(f)))) this.needed(f, p.to);
      return p.asIs ? line : this.led(line, false, p.own).text;
    });
    const put = lines.filter((l) => !was.has(l)).length;
    Object.assign(this.out.get(p.to)!, { data: lines.join('\n'), ...(put ? { put } : {}) });
  }
}

/** The command lines of a hooks block */
function commandsIn(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(commandsIn);
  if (!isRecord(v)) return [];
  const args = Array.isArray(v.args) ? v.args.filter((a): a is string => typeof a === 'string') : [];
  return [...(typeof v.command === 'string' ? [v.command, ...args] : []), ...Object.values(v).flatMap(commandsIn)];
}

/** A case's text with these files under `files` */
export function withFiles(text: string, files: string[]): string {
  const lines = text.split('\n');
  const end = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
  const at = lines.findIndex((l, i) => i > 0 && i < end && /^files\s*:/i.test(l));
  const words = files.map((f) => (/^[\w./][\w ./-]*$/.test(f) ? f : JSON.stringify(f)));
  const line = `files: ${words.length === 1 ? words[0] : `[${words.join(', ')}]`}`;
  if (at < 0) return [...lines.slice(0, 1), line, ...lines.slice(1)].join('\n');
  let next = at + 1;
  while (next < end && /^\s+\S|^-\s/.test(lines[next])) next++;
  return [...lines.slice(0, at), line, ...lines.slice(next)].join('\n');
}
