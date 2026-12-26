// What a command or a path of a plugin's stands for beyond its words: the files of the plugin it names. A yes to
// "sh ${CLAUDE_PLUGIN_ROOT}/setup.sh" is one to what setup.sh holds, so what is agreed to carries a mark of that file.
// A text that names the plugin's folder in a way that does not come down to whole files (a pattern, `cd`, a script that
// leads on to another) carries the mark of all of them: any other file in an update is another value then.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathInside } from './plugins';

/** A plugin's copy, and the hash of its files as they were installed */
export interface MarkedPlugin {
  root: string;
  name?: string;
  hash?: string;
  /** The user's own files that will lie over it (plugin-local.ts), while they do not yet */
  local?: string;
  /** Only the named file counts, not those it goes on to: for the rows of a review, which has the text of every changed file below them */
  alone?: boolean;
}

const FOLDER = '\\$(?:\\{(?:CLAUDE_)?PLUGIN_ROOT\\}|(?:CLAUDE_)?PLUGIN_ROOT\\b)';
/** What a shell takes for itself in a word, or reads as more than one file */
const OTHERS = '\\s"\'`\\\\$*?[\\]{};|&<>()!#';
/** A file of the plugin as one word of a line: in quotes with the folder, after quotes round the folder, or bare; a rule goes on with ":*" */
const WORDS = [`"${FOLDER}/([^"\`\\\\$]+)"`, `'${FOLDER}/([^']+)'`, `"${FOLDER}"/([^${OTHERS}]+)`, `(?<=^|[\\s(;|&])${FOLDER}/([^${OTHERS}:]+)`].map((w) => new RegExp(`${w}(?=$|[\\s);|&<>]|:\\*)`, 'g'));
const WHOLE = new RegExp(`^${FOLDER}/(.+)$`, 's');
/** A script that asks where it is goes on to files beside it */
const FINDS_ITSELF = /\$\{?0|BASH_SOURCE|dirname|__file__|import\.meta|PLUGIN_ROOT/;
const MAX_NAMES = 2000;
const MAX_READ = 256 * 1024;
const MAX_KNOWN = 200;

/** The names of the files in a folder, with their ending and without, but for `file` itself */
function namesBeside(root: string, file: string): Set<string> {
  const out = new Set<string>();
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name);
      if (e.name === '.git' || at === file || out.size >= MAX_NAMES) continue;
      if (e.isDirectory()) walk(at);
      else out.add(e.name).add(`/${e.name.replace(/(.)\..*$/, '$1')}`);
    }
  };
  walk(root);
  return out;
}

/** A name in a script, and what makes it one of a file when it has no ending: "./lib", `import lib` */
const NAMED = /(\/|\b(?:import|from|source|require)\b[\s('"]*)?([\w-]+(?:\.[\w-]+)*)/g;

/** Whether a script goes on to other files of the plugin. A long one is taken to: a server with all it needs beside it. */
function leadsOn(data: Buffer, root: string, file: string): boolean {
  if (data.length > MAX_READ) return true;
  const text = data.toString('latin1');
  if (FINDS_ITSELF.test(text)) return true;
  const names = namesBeside(root, file);
  return [...text.matchAll(NAMED)].some(([, before, name]) => names.has(name) || (!!before && names.has(`/${name}`)));
}

/** Read once as long as they are the same: the settings of every plugin are looked at with each change of one */
const read = new Map<string, { stamp: string; mark: string | null }>();

/** "setup.sh 5477f1c0a2b3"; null when it is no file of the plugin's, or leads on to others */
function fileMark(p: MarkedPlugin, rel: string): string | null {
  const own = pathInside(p.root, rel);
  const at = own && p.local && fs.existsSync(path.join(p.local, rel)) ? path.join(p.local, rel) : own;
  try {
    const st = at ? fs.statSync(at) : null;
    if (!at || !st?.isFile()) return null;
    const stamp = `${p.root}:${p.hash}:${p.alone}:${st.ino}:${st.size}:${st.mtimeMs}`;
    const known = read.get(at);
    if (known?.stamp === stamp) return known.mark;
    const data = fs.readFileSync(at);
    const mark = !p.alone && leadsOn(data, p.root, path.resolve(p.root, rel)) ? null : `${path.basename(rel)} ${createHash('sha256').update(data).digest('hex').slice(0, 12)}`;
    if (read.size > MAX_KNOWN) read.clear();
    read.set(at, { stamp, mark });
    return mark;
  } catch {
    return null;
  }
}

/** The mark of every file there is */
const all = (p: MarkedPlugin): string => `the plugin's files ${(p.hash ?? '').slice(0, 12)}`.trim();

/** Whether a text names the plugin's folder at all: by its variable, or by where it is on the disk */
const namesFolder = (text: string, p: MarkedPlugin): boolean => /PLUGIN_ROOT/.test(text) || (!!p.name && text.toLowerCase().includes(`plugins/${p.name.toLowerCase()}`));

/** The files of the plugin a text names by its folder, by their paths in it. `whole`: it is one path, or an option with one (--config=…). */
export function filesNamed(text: string, whole = false): string[] {
  const one = whole ? WHOLE.exec(text.replace(/^--?[\w-]+=/, ''))?.[1] : undefined;
  return one !== undefined ? [one] : WORDS.flatMap((w) => [...text.matchAll(w)].map((m) => m[1]));
}

/**
 * The marks of what a text names, joined; '' when it names nothing of the plugin's. `whole`: it is one path and no line
 * of a shell, so a space in it is part of the name.
 */
export function marksOf(text: string, p: MarkedPlugin, whole = false): string {
  if (!namesFolder(text, p)) return '';
  const path_ = whole ? WHOLE.exec(text)?.[1] : undefined;
  const one = path_ === undefined ? null : fileMark(p, path_);
  if (one) return one;
  const marks: (string | null)[] = [];
  let rest = text;
  for (const w of WORDS) rest = rest.replace(w, (_all, file: string) => (marks.push(fileMark(p, file)), ''));
  return marks.includes(null) || !marks.length || namesFolder(rest, p) ? all(p) : [...new Set(marks)].join(', ');
}

/**
 * … of a program that is started without a shell: its name, its arguments and its variables, each as it stands. `cwd`:
 * the folder it starts in; a name that is found there is a file too. `said`: the plugin asked for that folder, so
 * whatever the program is, it is there for what the folder holds ("npm start").
 */
export function marksOfWords(words: readonly string[], p: MarkedPlugin, cwd?: string, said = cwd !== undefined): string {
  const folder = new RegExp(FOLDER, 'g');
  const at = (text: string) => path.resolve(cwd === undefined ? '/' : cwd.replace(folder, () => p.root), text.replace(folder, () => p.root));
  const inside = (file: string) => file === p.root || file.startsWith(p.root + path.sep);
  const marks = words.flatMap((w) => {
    const file = at(w.replace(/^--?[\w-]+=/, ''));
    if (inside(file) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return [fileMark(p, path.relative(p.root, file)) ?? all(p)];
    return namesFolder(w, p) || w.includes(p.root) ? [all(p)] : [];
  });
  if (!marks.length && said && inside(at(''))) marks.push(all(p));
  return [...new Set(marks)].join(', ');
}
