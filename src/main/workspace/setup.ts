// What the project and your own folder bring to every session, for the Customize page: the instructions files with the
// prompt of your own, and the skills. They are read by the agent when it runs (agent/prompt.ts); nothing starts here.

import path from 'node:path';
import type { App } from '../app';
import { count, tally, whose } from '../parts';
import { loadInstructions, userInstructionsFile } from './instructions';
import { loadSkills, skillsOn } from './skills';

export function setupWorkspace(app: App): void {
  const mine = (f: { path: string }) => f.path === userInstructionsFile().path;
  const named = (f: { path: string; label: string }) => (mine(f) ? path.basename(f.path) : f.label);
  app.parts.register({
    id: 'instructions',
    name: 'Instructions',
    what: 'What every session is told first.',
    group: 'The agent',
    order: 2,
    opens: { settings: 'instructions' },
    now(cwd) {
      const files = loadInstructions(cwd);
      const extra = Boolean(app.configIn(cwd).systemPromptExtra);
      const text = [files.length ? (files.length < 3 ? files.map(named).join(' and ') : count(files.length, 'file')) : '', extra ? 'a prompt of your own' : ''].filter(Boolean).join(', ');
      return {
        text: text || 'None yet',
        from: [...(files.some((f) => !mine(f)) ? ['project' as const] : []), ...(files.some(mine) ? ['user' as const] : []), ...(extra ? whose(app, cwd, 'systemPromptExtra') : [])],
      };
    },
    project(cwd) {
      const files = loadInstructions(cwd).filter((f) => !mine(f));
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
    now: (cwd) => tally(skillsOn(loadSkills(cwd, app.appRoot), app.configIn(cwd).skillsOff), 'skill'),
    project: (cwd) => ({ text: tally(loadSkills(cwd, app.appRoot).filter((s) => s.source === 'project'), 'skill', '').text }),
  });
}
