// A skill's file from Settings → Skills: read, changed, and written anew (docs/skills.md). The text is saved as it was
// typed; its header has the name, which is also the folder's.

import fs from 'node:fs';
import path from 'node:path';
import type { PartTarget } from '../../shared/part-files';
import { configDir, onMachine, parseFrontmatter, readOnlyHere } from '../platform';
import { bringAlong, filesBeside } from './bring-in';
import { projectFolders } from './instructions';
import { saveOwn } from './own-file';
import { loadSkills, MAX_NAME, NAME_RE, parseCommand, parseSkill, readOwn, type Skill, skillSources } from './skills';

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function named(cwd: string, appRoot: string, name: string): Skill {
  const s = loadSkills(cwd, appRoot).find((x) => same(x.name, name));
  if (!s) throw new Error(`The skill ${name} is not there any more.`);
  return s;
}

export function openSkill(cwd: string, appRoot: string, name: string): string {
  const s = named(cwd, appRoot, name);
  const raw = readOwn(s.path);
  if (raw === null) throw new Error(`${s.path} cannot be read.`);
  return raw;
}

/** What keeps the text from being a skill at all; what is only odd is said on its row afterwards */
function whole(text: string, s: Skill): void {
  const fm = parseFrontmatter(text);
  if (fm.error) throw new Error(`Line ${fm.error.line} of the header cannot be read. Each line of it is "name: value".`);
  if (!s.body) throw new Error('Write its instructions under the header.');
  if (s.kind === 'skill' && !s.description) throw new Error('Write a description in the header: what it does and when to use it. The agent reads only that before it takes the skill.');
}

/** Where a new one goes: the project's nearest folder of skills, or yours */
function folderFor(cwd: string, appRoot: string, scope: 'user' | 'project'): string {
  if (scope === 'user') return path.join(configDir(), 'skills');
  const there = skillSources(cwd, appRoot).find((s) => s.source === 'project' && s.kind === 'skill' && fs.existsSync(s.dir));
  return there?.dir ?? path.join(projectFolders(cwd).root, '.silo-harness', 'skills');
}

/** Saves the text; throws, in words for the user, when it cannot. `brought`: the folder Import… read. The name it has. */
export async function saveSkill(cwd: string, appRoot: string, raw: string, to: PartTarget, brought?: string): Promise<string> {
  const text = `${raw.replace(/\r\n?/g, '\n').trim()}\n`;
  if ('edit' in to) {
    const s = named(cwd, appRoot, to.edit);
    if (s.source !== 'user' && s.source !== 'project') throw new Error(`${s.name} is not yours to change. Copy it.`);
    if (s.source === 'user' && readOnlyHere(s.path)) throw new Error(`${s.name} is yours in every space. Copy it, or change it outside this space.`);
    const now = s.kind === 'command' ? parseCommand(text, s.name.split(':'), s.path, s.source) : parseSkill(text, path.basename(s.dir), s.path, s.source);
    whole(text, now);
    if (now.name !== s.name) throw new Error(`Its name stays ${s.name}, as its folder's. For one with another name, copy it.`);
    await saveOwn(s.path, text, to.was, s.source === 'project' ? projectFolders(cwd).root : undefined);
    return s.name;
  }

  if (to.scope === 'project' && onMachine(cwd)) throw new Error('Skills of a project on another machine are not read. Save it for you instead.');
  const given = parseFrontmatter(text).data.name;
  const name = typeof given === 'string' || typeof given === 'number' ? String(given).trim() : '';
  if (!name) throw new Error('Give it a name in the header, as in "name: release-notes".');
  if (!NAME_RE.test(name) || name.length > MAX_NAME) throw new Error('The name is its folder’s, so it takes lower-case letters, digits and dashes only, as in release-notes.');
  whole(text, parseSkill(text, name, '', to.scope));
  const there = loadSkills(cwd, appRoot).find((s) => same(s.name, name));
  if (there?.source === to.scope) throw new Error(`There is a skill named ${name} already.`);
  if (there?.source === 'project') throw new Error(`This project has a skill named ${name}, which goes before yours. Choose another name.`);
  const dir = path.join(folderFor(cwd, appRoot, to.scope), name);
  if (fs.existsSync(dir)) throw new Error(`There is a folder ${name} already. Choose another name.`);
  // (too many of them, and nothing is written)
  const from = to.brought ? brought : to.like ? copied(named(cwd, appRoot, to.like)) : undefined;
  if (from) filesBeside(from);
  await saveOwn(path.join(dir, 'SKILL.md'), text, null, to.scope === 'project' ? projectFolders(cwd).root : undefined);
  if (from) bringAlong(from, dir);
  return name;
}

/** The folder of the one it is a copy of. A command is a file among others, which are not its own. */
const copied = (s: Skill): string | undefined => (s.kind === 'skill' ? s.dir : undefined);
