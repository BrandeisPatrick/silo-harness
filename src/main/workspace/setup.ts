// What the project and your own folder bring to every session: the instruction files (Settings → Instructions reads and
// saves them through here) with the prompt of your own, and the skills, both as parts of the Customize page. The agent
// reads them when it runs (agent/prompt.ts); nothing starts here.

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { App } from '../app';
import { count, tally, whose } from '../parts';
import { folderNamed } from '../platform';
import { pickFile, readPicked } from './bring-in';
import { instructionFiles, readInstructionFile, scopeOf, writeInstructionFile } from './instruction-files';
import { loadInstructions, userInstructionsFile } from './instructions';
import { openSkill, saveSkill } from './skill-edit';
import { loadSkills, skillsOn } from './skills';

export function setupWorkspace(app: App): void {
  const mine = (f: { path: string }) => f.path === userInstructionsFile().path;
  const named = (f: { path: string; label: string }) => (mine(f) ? path.basename(f.path) : f.label);
  // The files of the session on screen: its folder, and its other ones
  const here = () => app.configFor(app.runtime.foregroundId());
  const list = () => instructionFiles(here().workingDirectory, here().folders);
  app.rpc.handle('instructions.list', list);
  app.rpc.handle('instructions.read', (file) => readInstructionFile(here().workingDirectory, here().folders, String(file)));
  app.rpc.handle('instructions.write', async (file, text, was) => {
    await writeInstructionFile(here().workingDirectory, here().folders, String(file), String(text ?? ''), String(was ?? ''));
    app.parts.changed();
    return list();
  });
  // ---------- Settings → Skills: a skill's file ----------

  /** The folders of the skills Import… read. The window says which one goes along, never where it is. */
  const brought = new Map<string, string>();
  app.rpc.handle('skills.open', (name, folder) => openSkill(folderNamed(folder) ?? here().workingDirectory, app.appRoot, String(name)));
  app.rpc.handle('skills.import', async () => {
    const file = await pickFile(app, 'A skill’s folder, or its SKILL.md', true);
    if (!file) return null;
    const { raw, files, dir } = readPicked(file, true);
    if (!dir) return { raw, files };
    const id = randomUUID();
    brought.set(id, dir);
    return { raw, files, id };
  });
  app.rpc.handle('skills.save', async (raw, to, folder) => {
    const id = 'scope' in to ? to.brought : undefined;
    if (id && !brought.has(id)) throw new Error('The files that came along with it are not at hand any more, since Silo was closed. Copy your text, then import it again.');
    const name = await saveSkill(folderNamed(folder) ?? here().workingDirectory, app.appRoot, String(raw ?? ''), to, id && brought.get(id));
    if (id) brought.delete(id);
    app.parts.changed();
    return name;
  });

  app.parts.register({
    id: 'instructions',
    name: 'Instructions',
    what: 'What every session is told first.',
    group: 'The agent',
    order: 2,
    opens: { settings: 'instructions' },
    held: { keys: ['prompt'] },
    now(cwd) {
      const files = loadInstructions(cwd);
      const extra = Boolean(app.configIn(cwd).systemPromptExtra);
      const text = [files.length ? (files.length < 3 ? files.map(named).join(' and ') : count(files.length, 'file')) : '', extra ? 'a prompt of your own' : ''].filter(Boolean).join(', ');
      return {
        text: text || 'None yet',
        from: [...(['project', 'user', 'plugin'] as const).filter((s) => files.some((f) => scopeOf(f) === s)), ...(extra ? whose(app, cwd, 'systemPromptExtra') : [])],
      };
    },
    project(cwd) {
      const files = loadInstructions(cwd).filter((f) => scopeOf(f) === 'project');
      return { text: files.length < 3 ? files.map((f) => f.label).join(' and ') : count(files.length, 'file') };
    },
  });
  app.parts.register({
    id: 'skills',
    name: 'Skills and commands',
    what: 'Know-how for certain tasks, and your /commands.',
    group: 'What you can add',
    order: 3,
    opens: { settings: 'skills' },
    held: { keys: ['skillsOff'] },
    now: (cwd) => tally(skillsOn(loadSkills(cwd, app.appRoot), app.configIn(cwd).skillsOff), 'skill'),
    project: (cwd) => ({ text: tally(loadSkills(cwd, app.appRoot).filter((s) => s.source === 'project'), 'skill', '').text }),
  });
}
