// The cases there are for a folder: the project's (.silo-harness/cases, the nearest folder first), the user's
// (~/.silo-harness/cases, in a space the space's) and the plugins', a plugin before the ones it builds on. The first of a name wins. What a case needs is beside
// it: files, stand-ins, a script.
//
// The script of a project's or a plugin's case is somebody else's program, and it runs without the agent's permission
// rules. Before it runs the first time, and after each change of it, the user is shown it and agrees
// (config.casesTrusted has the hash). A flow that a case runs is agreed to as flows are.

import fs from 'node:fs';
import path from 'node:path';
import type { CaseInfo } from '../../shared/cases';
import type { AppConfig } from '../../shared/types';
import { contentHash, trustKey } from '../config';
import { configDir, onMachine } from '../platform';
import { byNeeds, pluginsOn, projectFolders } from '../workspace';
import { below, fileOf, parseCase, scriptOf } from './parse';

/** Bigger than any case a person would write */
const MAX_BYTES = 200_000;
/** Files up to this size count by what is in them, bigger ones by size and time */
const MAX_HASHED = 20 * 1024 * 1024;

export interface CaseFile {
  info: CaseInfo;
  /** Of the case and all that is beside it for it: another hash, another case */
  hash: string;
  /** Of its script and how it is called: what the user agrees to. None: it runs none */
  script?: string;
}

/** Where a project's own cases go */
export const projectCases = (cwd: string): string => path.join(cwd, '.silo-harness', 'cases');
/** Where the user's own go */
export const userCases = (): string => path.join(configDir(), 'cases');

/** The folders with cases that are read for this one */
export function caseFolders(cwd: string): { dir: string; source: CaseInfo['source'] }[] {
  const user = userCases();
  const project = onMachine(cwd) ? [] : [...projectFolders(cwd).dirs].reverse().map(projectCases);
  // (a session in the home folder: that one is the user's)
  return [...project.filter((d) => d !== user).map((dir) => ({ dir, source: 'project' as const })), { dir: user, source: 'user' as const }];
}

const ownFiles = (cwd: string): { file: string; source: CaseInfo['source'] }[] =>
  caseFolders(cwd).flatMap(({ dir, source }) => {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((n) => /\.md$/i.test(n) && !n.startsWith('.') && !/^readme\.md$/i.test(n)).sort();
    } catch {
      /* no such folder */
    }
    return names.map((n) => ({ file: path.join(dir, n), source }));
  });

const nameOf = (file: string): string => path.basename(file).replace(/\.md$/i, '');

/** The project's and the user's own, by name */
export const ownCases = (cwd: string): { name: string; file: string; source: CaseInfo['source'] }[] => ownFiles(cwd).map((c) => ({ ...c, name: nameOf(c.file) }));

function filesOf(cwd: string): { file: string; source: CaseInfo['source'] }[] {
  return [...ownFiles(cwd), ...byNeeds(pluginsOn()).reverse().flatMap((p) => p.pkg.cases.map(({ file }) => ({ file, source: 'plugin' as const })))];
}

/** What a file or a folder is, in one value; it need not be read whole */
function printOf(at: string | null | undefined): string {
  const st = at ? fs.statSync(at, { throwIfNoEntry: false }) : undefined;
  if (!at || !st) return '';
  if (st.isDirectory()) return fs.readdirSync(at).sort().map((n) => `${n} ${printOf(path.join(at, n))}`).join('\n');
  return st.size <= MAX_HASHED ? contentHash(fs.readFileSync(at).toString('base64')) : `${st.size} ${st.mtimeMs}`;
}

/** One file as a case of this folder */
export function readCase(file: string, source: CaseInfo['source'], cwd: string): CaseFile | null {
  let raw: string;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    raw = st.size <= MAX_BYTES ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return null;
  }
  const info = parseCase(raw, { file, source, cwd });
  if (fs.statSync(file).size > MAX_BYTES) info.problems = [{ line: 1, text: 'The file is too large for a case. Put what belongs to it into a file beside it, and name that under "files".' }];
  const dir = path.dirname(file);
  const script = info.command && below(dir, scriptOf(info.command).file);
  const others = [...info.files.map((f) => fileOf(info, cwd, f)?.at), ...[...Object.values(info.standins), ...(info.schema ? [info.schema] : [])].map((f) => below(dir, f)), script];
  return {
    info,
    hash: contentHash([raw, ...others.map(printOf)].join('\0')),
    ...(script ? { script: contentHash([info.command, printOf(script)].join('\0')) } : {}),
  };
}

/** The cases of a folder, by name */
export function loadCases(cwd: string): CaseFile[] {
  const byName = new Map<string, CaseFile>();
  for (const { file, source } of filesOf(cwd)) {
    const key = nameOf(file).toLowerCase();
    const c = byName.has(key) ? null : readCase(file, source, cwd);
    if (c) byName.set(key, c);
  }
  return [...byName.values()].sort((a, b) => a.info.name.localeCompare(b.info.name));
}

/** Changes when a file of these folders does */
export function stampOfCases(cwd: string): string {
  return filesOf(cwd)
    .map(({ file }) => {
      const st = fs.statSync(file, { throwIfNoEntry: false });
      return `${file}:${st?.mtimeMs}:${st?.size}`;
    })
    .join('\n');
}

/**
 * A file for a new case of this name in the folder, whose names all differ. Throws an Error for a folder that is a link
 * to somewhere else: a project somebody else wrote must not say where the app writes.
 */
export function placeFor(dir: string, home: string, name: string): string {
  const root = fs.realpathSync(home);
  for (let d = dir; d.startsWith(home) && d !== home; d = path.dirname(d)) {
    if (fs.existsSync(d) && !fs.realpathSync(d).startsWith(root + path.sep)) throw new Error(`${d} is a link to a folder outside the project.`);
  }
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${name}${n > 1 ? `-${n}` : ''}.md`);
    if (!fs.existsSync(file) && !fs.lstatSync(file, { throwIfNoEntry: false })) return file;
  }
}

// ---------- What the user agreed to ----------

/** Where the answer is kept: by project, and for a plugin's case once for all of them */
const keyOf = (cwd: string, c: CaseFile): string => (c.info.source === 'plugin' ? 'plugins' : trustKey(cwd));

/** Whether its script may run. The user's own files need no question */
export function agreed(cfg: Pick<AppConfig, 'casesTrusted'>, cwd: string, c: CaseFile): boolean {
  return !c.script || c.info.source === 'user' || cfg.casesTrusted?.[keyOf(cwd, c)]?.[c.info.name] === c.script;
}

/** The settings with the user's yes to the scripts of these cases, as they are now */
export function withAgreed<C extends Pick<AppConfig, 'casesTrusted'>>(cfg: C, cwd: string, cases: readonly CaseFile[]): C {
  const casesTrusted = { ...cfg.casesTrusted };
  for (const c of cases) if (c.script && c.info.source !== 'user') casesTrusted[keyOf(cwd, c)] = { ...casesTrusted[keyOf(cwd, c)], [c.info.name]: c.script };
  return { ...cfg, casesTrusted };
}
