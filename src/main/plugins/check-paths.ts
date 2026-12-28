// Files of a plugin that are named by a path that does not lead to them, for the one who makes it (check.ts). In the
// project it was made in `python3 tools/totals.py` works; where the plugin is installed the command starts in another
// project, and that is found out at the end of a run, when somebody has signed. The same for the examples of a case.

import fs from 'node:fs';
import path from 'node:path';
import { below, parseCase } from '../cases';
import { hooksOfPlugin } from '../config';
import { isRecord, plain } from '../platform';
import { pathInside, type PluginPackage } from '../workspace';
import { leadTo } from './own-paths';

export interface Paths {
  dir: string;
  pkg: PluginPackage;
  say: (wrong: boolean, file: string, line: number | undefined, text: string) => void;
}

/** A line up to this long is given back whole, with the path put right */
const MAX_LINE = 200;

function read(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

const isFile = (at: string | null): boolean => !!at && fs.statSync(at, { throwIfNoEntry: false })?.isFile() === true;

export function checkPaths(o: Paths): void {
  /** … that is not found first from `beside`, the folder the text goes by itself */
  const own = (beside?: string) => (rel: string): string | null => (isFile(pathInside(o.dir, rel)) && !(beside && isFile(pathInside(beside, rel))) ? rel : null);
  const say = (file: string, line: number | undefined, files: string[], write: string): void =>
    o.say(false, file, line, `${files.map(plain).join(' and ')} ${files.length > 1 ? 'are files of the plugin, but these paths lead' : 'is a file of the plugin, but this path leads'} into the project of whoever installs it. Write: ${write}`);

  const { flows, agents, commands, skills } = o.pkg;
  for (const [file, beside] of [...[...flows, ...agents, ...commands].map((f) => [f.file, undefined] as const), ...skills.map((s) => [path.join(s.dir, 'SKILL.md'), s.dir] as const)]) {
    read(file).split('\n').forEach((line, i) => {
      const led = leadTo(line, own(beside));
      if (led.files.length) say(path.relative(o.dir, file), i + 1, led.files, line.length > MAX_LINE ? led.files.map((f) => `\${CLAUDE_PLUGIN_ROOT}/${f}`).join(', ') : plain(led.text.trim()));
    });
  }

  /** A text in a JSON file, as it is written there */
  const inJson = (from: string, text: string, bare = false): void => {
    const led = leadTo(text, own(), bare);
    const line = read(path.join(o.dir, from)).split('\n').findIndex((l) => l.includes(JSON.stringify(text)));
    if (led.files.length) say(from, line < 0 ? undefined : line + 1, led.files, plain(JSON.stringify(led.text)));
  };
  const hooks = hooksOfPlugin({ root: o.dir, pkg: o.pkg });
  hooks.forEach((b, i) => {
    // (one in the open format starts in the plugin's folder)
    for (const h of b.portable ? [] : b.groups.flatMap((g) => g.handlers)) if (h.type === 'command') for (const word of [h.command, ...(h.args ?? [])]) inJson(o.pkg.hooks[i].from, word, !!h.args);
  });
  // A server with no folder of its own starts in the project too
  const servers = ['.mcp.json', 'mcp.json', '.claude-plugin/plugin.json', 'plugin.json'];
  for (const { raw, portable } of o.pkg.servers) {
    if (portable || !isRecord(raw) || raw.cwd !== undefined) continue;
    for (const word of [raw.command, ...(Array.isArray(raw.args) ? raw.args : [])]) if (typeof word === 'string') inJson(servers.find((f) => read(path.join(o.dir, f)).includes(JSON.stringify(word))) ?? '', word, true);
  }
  for (const rule of rules(o.pkg.settings)) if (/^Bash\(/.test(rule)) inJson('settings.json', rule, true);

  for (const { file } of o.pkg.cases) casePaths(o, file);
}

/** The Bash rules of its settings: one for a script of its own has to name it as the flow does */
function rules(file: string | null): string[] {
  try {
    const raw: unknown = JSON.parse(read(file ?? ''));
    const lists = isRecord(raw) && isRecord(raw.permissions) ? raw.permissions : {};
    return ['allow', 'ask', 'deny'].flatMap((l) => (Array.isArray(lists[l]) ? lists[l] : [])).filter((r): r is string => typeof r === 'string');
  } catch {
    return [];
  }
}

/** "contracts/small", "week 12.xlsx": what is most likely a path, and no word with a stroke in it or a web address */
const isPath = (v: string): boolean => !/[\n:]|^\/|^~/.test(v) && (/\w\/[^\s]/.test(v) ? v.split('/').some((p) => /[a-z]{2}/i.test(p)) && !/\s\/|\/\s/.test(v) : /^\S(?:.*\S)?\.(?=\w*[a-z])\w{2,5}$/i.test(v));

/** What a case is asked of has to come with it: its files, and the folder or the file it gives a flow as an answer */
function casePaths(o: Paths, file: string): void {
  const text = read(file);
  const rel = path.relative(o.dir, file);
  const c = parseCase(text, { file, source: 'plugin' });
  if (c.problems.length) return;
  const dir = path.dirname(file);
  const lineOf = (what: string, key: string): number => {
    const lines = text.split('\n');
    const from = Math.max(0, lines.findIndex((l) => l.trimStart().toLowerCase().startsWith(`${key}:`)));
    const i = lines.findIndex((l, n) => n >= from && l.includes(what));
    return (i < 0 ? from : i) + 1;
  };
  const there = (name: string): boolean => !!below(dir, name) && fs.existsSync(below(dir, name)!);
  const where = path.relative(o.dir, dir) || '.';
  const move = (name: string): string => (pathInside(o.dir, name) && fs.existsSync(path.join(o.dir, name)) ? `The plugin has it in another place: put it at ${plain(path.join(where, name))}` : `Put it at ${plain(path.join(where, name))}`);
  for (const f of c.files) if (!there(f)) o.say(false, rel, lineOf(f, 'files'), `files: ${plain(f)} is not beside the case, so it is looked for in the project of whoever installs the plugin. ${move(f)}.`);
  const brought = (name: string): boolean => c.files.some((f) => there(f) && (f === name || f.startsWith(`${name}/`) || name.startsWith(`${f}/`)));
  for (const [name, said] of Object.entries(c.answers)) {
    if (!isPath(said)) continue;
    const at = path.normalize(said).replace(/\/$/, '');
    if (brought(at)) continue;
    const line = lineOf(said, 'answers');
    if (there(at)) o.say(false, rel, line, `answers: ${plain(said)} lies beside the case, but goes along only when "files" names it. Write: files: ${plain(at)}`);
    else o.say(false, rel, line, `answers: "${plain(name)}" is ${plain(said)}, which does not come with the case, so it is looked for in the project of whoever installs the plugin. ${move(at)}, and write: files: ${plain(at)}`);
  }
}
