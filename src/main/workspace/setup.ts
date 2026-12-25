// What the project and your own folder bring to every session: the instruction files (Settings → Instructions reads and
// saves them through here) with the prompt of your own, and the skills, both as parts of the Customize page. The agent
// reads them when it runs (agent/prompt.ts); nothing starts here.

import path from 'node:path';
import type { App } from '../app';
import { count, tally, whose } from '../parts';
import { instructionFiles, readInstructionFile, scopeOf, writeInstructionFile } from './instruction-files';
import { loadInstructions, userInstructionsFile } from './instructions';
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
