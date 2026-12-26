// Project instructions: the Markdown files the system prompt includes on every run. The INSTRUCTIONS.md of each plugin
// that is on (docs/plugins.md), the user-level files (Claude Code's, then one's own in ~/.silo-harness), then the project's files from the git root down to
// the session folder: AGENTS.md (the cross-tool name), CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md (Claude Code's
// names) and SILOHARNESS.md, with `@path` imports.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { leadsToSecret, type ReadRules } from '../permissions';
import { diskOf, MachineError } from '../machines';
import { configDir, configDirOverride, currentSpace, decodeText, onMachine, outerConfigDir, spaceFolder, textLike, textOf, tilde } from '../platform';
import { byNeeds, fillPluginText, type PluginParts, pluginsDir, pluginsOn, pluginText } from './plugins';

/**
 * The app's own names for the project file, new first (the app was Open Harness, OpenAgent, and OpenCoder before
 * that), then the cross-tool ones. The composer's "#" and Dreaming write to the first that exists in the session folder.
 */
export const INSTRUCTION_FILES = ['SILOHARNESS.md', 'OPENHARNESS.md', 'OPENAGENT.md', 'OPENCODER.md', 'AGENTS.md', 'CLAUDE.md'];
/** The app's own names: one file under successive names, so only the first that exists in a folder is read */
const OWN_NAMES = ['SILOHARNESS.md', 'OPENHARNESS.md', 'OPENAGENT.md', 'OPENCODER.md'];
/** Read in every folder, each one that exists, before the app's own file */
const SHARED_NAMES = ['AGENTS.md', 'CLAUDE.md', path.join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'];
/** The user-level file's names in the config folder, new first (OPENHARNESS.md is its name from before the rename) */
export const USER_INSTRUCTION_NAMES = ['SILOHARNESS.md', 'OPENHARNESS.md'];

/** What Claude Code reads for every project of yours */
export const claudeInstructionsFile = (home: string = os.homedir()): { path: string; label: string } => ({ path: path.join(home, '.claude', 'CLAUDE.md'), label: '~/.claude/CLAUDE.md' });

/** All instruction text together stays under this many characters; the outermost files are cut first. */
export const INSTRUCTIONS_BUDGET = 32 * 1024;
const MAX_IMPORT_DEPTH = 4;

/**
 * The user-level instructions file: <config>/SILOHARNESS.md, or <config>/OPENHARNESS.md when only that one is there.
 * Read on every call, so it follows the config folder (and a test's override).
 */
export function userInstructionsFile(dir: string = configDir()): { path: string; label: string } {
  const name = USER_INSTRUCTION_NAMES.find((n) => isFile(path.join(dir, n))) ?? USER_INSTRUCTION_NAMES[0];
  const file = path.join(dir, name);
  return { path: file, label: tilde(file) };
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * The git root above `cwd` (the nearest folder holding .git), or null. The walk never reaches the home folder
 * itself or anything above it, so it only looks at folders between the session folder and its repository.
 */
export function gitRoot(cwd: string, home: string = os.homedir()): string | null {
  let dir = path.resolve(cwd);
  const h = path.resolve(home);
  // Below home: stop before home (a dotfiles repo there is not this project). At home itself: home only.
  const underHome = inside(dir, h) && dir !== h;
  if (dir === h) return fs.existsSync(path.join(dir, '.git')) ? dir : null;
  for (;;) {
    if (underHome && dir === h) return null;
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** The folders to read, outermost first: the git root down to the session folder, or the session folder alone. */
export function projectFolders(cwd: string, home: string = os.homedir()): { root: string; dirs: string[] } {
  const start = path.resolve(cwd);
  const root = gitRoot(start, home);
  if (!root) return { root: start, dirs: [start] };
  const dirs: string[] = [];
  for (let d = start; ; d = path.dirname(d)) {
    dirs.unshift(d);
    if (d === root || path.dirname(d) === d) break;
  }
  return { root, dirs };
}

export interface InstructionFile {
  /** Absolute path */
  path: string;
  /** How the prompt names it: its path from the project root ("AGENTS.md", "packages/web/CLAUDE.md"), or "~/.silo-harness/SILOHARNESS.md" */
  label: string;
  text: string;
  truncated: boolean;
  /** Of one of the session's other folders: that folder */
  folder?: string;
  /** Of a plugin: its name. What it says is its author's word, not the user's */
  plugin?: string;
}

export interface InstructionOptions {
  /** The session's other folders: theirs are read too */
  folders?: readonly string[];
  /** The home folder (tests pass a temp one) */
  home?: string;
  /** The user-level config folder; configDir() by default */
  configDir?: string;
  /** The character budget for everything; INSTRUCTIONS_BUDGET by default */
  budget?: number;
  /** The rules for Read: a file they close is not imported (the instruction files themselves are not asked about) */
  closed?: ReadRules | null;
}

const SECRET_RE = /^(\.env.*|id_rsa.*|.*\.pem|.*\.key)$/i;
/** Other tools' rule files, the only dotfiles an import may name */
const RULE_DOTFILES = ['.cursorrules', '.windsurfrules', '.clinerules', '.goosehints'];

function realpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function readText(file: string): string | null {
  try {
    if (!fs.statSync(file).isFile()) return null;
    return decodeText(fs.readFileSync(file)).text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  } catch {
    return null;
  }
}

interface ImportCtx {
  home: string;
  /** Folders an import may come from */
  roots: string[];
  /** Real paths already in the prompt: importing one again is left as text */
  seen: Set<string>;
  closed?: ReadRules | null;
}

/** Replaces `@path` imports (outside code) with the file they name, recursively. Anything refused stays as written. */
function expandImports(text: string, file: string, ctx: ImportCtx, stack: string[]): string {
  if (stack.length > MAX_IMPORT_DEPTH) return text;
  let fence: string | null = null;
  return text
    .split('\n')
    .map((line) => {
      const f = /^\s*(```+|~~~+)/.exec(line);
      if (f) {
        if (!fence) fence = f[1][0];
        else if (f[1][0] === fence) fence = null;
        return line;
      }
      if (fence || !line.includes('@')) return line;
      // Odd segments between backticks are inline code
      return line
        .split('`')
        .map((seg, k) => (k % 2 ? seg : seg.replace(/(^|\s)@([^\s`]+)/g, (whole, pre: string, ref: string) => {
          const clean = ref.replace(/[.,;:!?)\]]+$/, '');
          const tail = ref.slice(clean.length);
          const got = importFile(clean, file, ctx, stack);
          return got === null ? whole : `${pre}${got}${tail}`;
        })))
        .join('`');
    })
    .join('\n');
}

function importFile(ref: string, from: string, ctx: ImportCtx, stack: string[]): string | null {
  if (!ref || /^[a-z][\w+.-]*:/i.test(ref)) return null;
  const abs = ref.startsWith('~/') ? path.join(ctx.home, ref.slice(2)) : path.resolve(path.dirname(from), ref);
  const base = path.basename(abs);
  const ext = path.extname(base).toLowerCase();
  if (ext && !['.md', '.markdown', '.txt'].includes(ext)) return null;
  if (SECRET_RE.test(base)) return null;
  // No dotfile without an extension (.npmrc, .netrc), nothing under .git, nothing the guard counts as a secret
  if (base.startsWith('.') && !RULE_DOTFILES.includes(base)) return null;
  if (abs.split(path.sep).includes('.git') || leadsToSecret(abs)) return null;
  if (!ctx.roots.some((r) => inside(abs, r))) return null;
  const real = realpath(abs);
  if (!ctx.roots.some((r) => inside(real, realpath(r)))) return null;
  if (ctx.closed?.of(abs, real)) return null;
  if (stack.includes(real) || ctx.seen.has(real)) return null;
  if (stack.length >= MAX_IMPORT_DEPTH + 1) return null;
  const text = readText(abs);
  if (text === null) return null;
  ctx.seen.add(real);
  return expandImports(text.trim(), abs, ctx, [...stack, real]);
}

/** The user-level files' places: one's own outside every space, the space's, and in a space one's own only when it says so */
function userPlaces(opts: InstructionOptions, home: string): { roots: string[]; files: { path: string; label: string }[][] } {
  // (a home or config folder that was given is all there is)
  const space = opts.home !== undefined || opts.configDir !== undefined ? null : currentSpace();
  const conf = opts.configDir ?? outerConfigDir(home);
  const mine = !space || space.useMine.includes('instructions');
  // (read where ~/.claude/skills are: a config folder set by hand stands in for all of yours)
  const claude = mine && opts.configDir === undefined && (opts.home !== undefined || !configDirOverride());
  return {
    roots: [...(mine ? [conf, ...['.silo-harness', '.open-harness', '.claude', '.agents'].map((d) => path.join(home, d))] : []), ...(space ? [spaceFolder(space.name)] : [])],
    files: [
      // (first, so that what you wrote for this app has the last word)
      ...(claude ? [[claudeInstructionsFile(home)]] : []),
      // One's own file, or the one from before the renames
      ...(mine ? [[userInstructionsFile(conf), { path: path.join(home, '.openagent', 'OPENAGENT.md'), label: '~/.openagent/OPENAGENT.md' }, { path: path.join(home, '.opencoder', 'OPENCODER.md'), label: '~/.opencoder/OPENCODER.md' }]] : []),
      ...(space ? [[userInstructionsFile(spaceFolder(space.name))]] : []),
    ],
  };
}

/** What a plugin tells every session: its INSTRUCTIONS.md, with what it imports from the plugin's own folder and its settings filled in; '' for none */
export function pluginInstructions(p: PluginParts, seen = new Set<string>()): string {
  const file = p.pkg.instructions;
  const raw = file && !leadsToSecret(file) ? readText(file) : null;
  if (!file || raw === null) return '';
  const real = realpath(file);
  seen.add(real);
  return fillPluginText(expandImports(raw.trim(), file, { home: os.homedir(), roots: [p.root], seen }, [real]).trim(), pluginText(p));
}

/**
 * The instruction files for a session in `cwd`: those of the plugins first (a base before what builds on it), then the
 * user-level files, then the project's from the outermost folder to the session folder (the nearest has the last word),
 * with those of the session's other folders before them. Duplicates (a symlink, a copy, a file already imported) are
 * read once. Everything shares one budget; when it is over, the plugins' are cut first, then the outermost files.
 */
export function loadInstructions(cwd: string, opts: InstructionOptions = {}): InstructionFile[] {
  const home = opts.home ?? os.homedir();
  const budget = opts.budget ?? INSTRUCTIONS_BUDGET;
  const { root, dirs } = projectFolders(cwd, home);
  const places = userPlaces(opts, home);
  const others = (opts.folders ?? []).map((folder) => ({ folder, ...projectFolders(folder, home) }));
  const ctx: ImportCtx = { home, roots: [root, ...others.map((o) => o.root), ...places.roots], seen: new Set(), closed: opts.closed };
  const seenText = new Set<string>();

  const take = (file: string, label: string): InstructionFile | null => {
    const real = realpath(file);
    // (an AGENTS.md in the repository that is a link to ~/.aws/credentials would go into every request)
    if (ctx.seen.has(real) || leadsToSecret(file)) return null;
    const raw = readText(file);
    if (raw === null) return null;
    ctx.seen.add(real);
    const text = expandImports(raw.trim(), file, ctx, [real]).trim();
    if (!text || seenText.has(text)) return null;
    seenText.add(text);
    return { path: file, label, text, truncated: false };
  };

  const plugins = byNeeds(pluginsOn(opts.configDir ? path.join(opts.configDir, 'plugins') : pluginsDir())).flatMap((p): InstructionFile[] => {
    const text = pluginInstructions(p, ctx.seen);
    if (!text || seenText.has(text)) return [];
    seenText.add(text);
    return [{ path: p.pkg.instructions!, label: `${p.name}/INSTRUCTIONS.md`, text, truncated: false, plugin: p.name }];
  });

  // Of each place the first file there is
  const user = places.files.flatMap((files) => {
    let found: InstructionFile | null = null;
    for (const f of files) found ??= take(f.path, f.label);
    return found ?? [];
  });

  const filesOf = (top: string, folders: string[], label: (rel: string) => string): InstructionFile[] =>
    folders.flatMap((dir) => {
      const own = OWN_NAMES.find((n) => isFile(path.join(dir, n)));
      return [...SHARED_NAMES, ...(own ? [own] : [])].flatMap((name) => take(path.join(dir, name), label(path.relative(top, path.join(dir, name)) || name)) ?? []);
    });
  const mine = onMachine(cwd) ? (there.get(cwd) ?? []).map((f) => ({ ...f })) : filesOf(root, dirs, (rel) => rel);
  const theirs = others.flatMap((o) => filesOf(o.root, o.dirs, (rel) => `${path.basename(o.root)}/${rel}`).map((f) => ({ ...f, folder: o.folder })));
  const project = [...theirs, ...mine];
  fitBudget([...plugins, ...project], user, budget);
  return [...plugins.filter((f) => f.text), ...user, ...project.filter((f) => f.text)];
}

/** The instruction files of folders on other machines, as the last run that started there read them */
const there = new Map<string, InstructionFile[]>();

/**
 * Reads the instruction files of a folder on another machine for loadInstructions, which cannot wait for them: from its
 * repository's root down, as here. An `@path` import in one stays as it is written (the agent can read the file).
 */
export function readInstructionsThere(cwd: string): Promise<void> {
  // (a connection that did not outlive the Mac's sleep shows only now: once more, on a new one)
  return readThere(cwd).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOTCONN') throw err;
    return readThere(cwd);
  });
}

async function readThere(cwd: string): Promise<void> {
  const { disk, at } = diskOf(cwd);
  const st = await disk.stat(at);
  if (st?.kind !== 'dir') throw new MachineError(`There is no folder ${at} on ${disk.host}.`);
  const home = await disk.home();
  const up: string[] = [];
  for (let d = at; d !== '/' && (d !== home || d === at); d = path.posix.dirname(d)) up.unshift(d);
  const git = await Promise.all(up.map((d) => disk.stat(path.posix.join(d, '.git'))));
  const root = git.map(Boolean).lastIndexOf(true);
  const dirs = root < 0 ? [at] : up.slice(root);
  const text = async (file: string): Promise<string | null> => ((await disk.stat(file))?.kind === 'file' && !leadsToSecret(file, '/', await disk.real(file)) ? decodeText(await disk.read(file, 256 * 1024)).text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim() : null);
  const found = await Promise.all(
    dirs.map(async (dir) => {
      const texts = await Promise.all([...SHARED_NAMES, ...OWN_NAMES].map(async (name) => ({ name, text: await text(path.posix.join(dir, name)) })));
      const own = texts.find((t) => t.text && OWN_NAMES.includes(t.name));
      return texts.filter((t) => t.text && (t === own || !OWN_NAMES.includes(t.name))).map((t) => ({ path: disk.full(path.posix.join(dir, t.name)), label: path.posix.relative(dirs[0], path.posix.join(dir, t.name)), text: t.text!, truncated: false }));
    }),
  );
  const seen = new Set<string>();
  there.set(cwd, found.flat().filter((f) => !seen.has(f.text) && seen.add(f.text)));
}

/** Cuts the files in the order given (the plugins', the outermost project files), then the user's, until the total fits; notes it in the text. */
function fitBudget(project: InstructionFile[], user: InstructionFile[], budget: number): void {
  const all = [...project, ...user];
  let over = all.reduce((n, f) => n + f.text.length, 0) - budget;
  if (over <= 0) return;
  const note = `\n[… cut to fit the ${Math.round(budget / 1024)} KiB instructions budget]`;
  const dropped: string[] = [];
  for (const f of all) {
    if (over <= 0) break;
    const keep = f.text.length - over - note.length;
    if (keep < 200) {
      over -= f.text.length;
      f.text = '';
      f.truncated = true;
      dropped.push(f.label);
    } else {
      f.text = f.text.slice(0, keep) + note;
      f.truncated = true;
      over = 0;
    }
  }
  const first = all.find((f) => f.text && !f.plugin) ?? all.find((f) => f.text);
  if (dropped.length && first) first.text = `[Left out to fit the ${Math.round(budget / 1024)} KiB instructions budget: ${dropped.join(', ')}]\n${first.text}`;
}

/**
 * Appends one bullet to the project's instructions file (the first existing of INSTRUCTION_FILES; SILOHARNESS.md is
 * created when none exists), for the composer's "#" shortcut. Returns the file and its label.
 */
export async function appendInstruction(cwd: string, text: string): Promise<{ path: string; label: string }> {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) throw new Error('Nothing to add.');
  const { disk, at } = diskOf(cwd);
  const kinds = await Promise.all(INSTRUCTION_FILES.map(async (name) => (await disk.stat(path.join(at, name)))?.kind));
  let label = INSTRUCTION_FILES.find((_, i) => kinds[i] === 'file');
  const file = path.join(at, label ?? INSTRUCTION_FILES[0]);
  const before = label ? await disk.read(file) : null;
  label ??= INSTRUCTION_FILES[0];
  const current = before ? textOf(before, label) : '# Project instructions\n\nNotes for the agent working in this project.\n';
  await disk.write(file, textLike(before, `${current}${current.endsWith('\n') ? '' : '\n'}- ${line}\n`, label));
  return { path: disk.full(file), label };
}

/** The system-prompt section for the files, or '' when there is none. */
export function instructionsPrompt(files: InstructionFile[]): string {
  if (!files.length) return '';
  const from = (f: InstructionFile) => (f.plugin ? `the plugin ${f.plugin} (follow them in every project)` : `${f.label} (follow them for ${f.folder ? `work in ${f.folder}` : `this ${f.label.startsWith('~') ? 'user' : 'project'}`})`);
  return files.map((f) => `\n\nInstructions from ${from(f)}:\n${f.text}`).join('');
}
