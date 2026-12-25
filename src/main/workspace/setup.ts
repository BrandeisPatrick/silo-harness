// What the project and your own folder bring to every session, for the Customize page: the instructions files with the
// prompt of your own, and the skills. They are read by the agent when it runs (agent/prompt.ts); nothing starts here.

import type { App } from '../app';
import { count, tally, whose } from '../parts';
import { loadInstructions } from './instructions';
import { loadSkills, skillsOn } from './skills';

export function setupWorkspace(app: App): void {
  /** The user's own file is named from the home folder (instructions.ts) */
  const mine = (f: { label: string }) => f.label.startsWith('~');
  app.parts.register({
    id: 'instructions',
    name: 'Instructions',
    what: 'What every session is told before your first message.',
    group: 'The agent',
    order: 2,
    opens: { settings: 'instructions' },
    now(cwd) {
      const files = loadInstructions(cwd);
      const extra = Boolean(app.configIn(cwd).systemPromptExtra);
      const text = [files.length ? (files.length < 3 ? files.map((f) => f.label).join(' and ') : count(files.length, 'file')) : '', extra ? 'a prompt of your own' : ''].filter(Boolean).join(', ');
      return {
        text: text || 'No files yet',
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
    what: 'Know-how the agent reads when a task needs it, and your own /commands.',
    group: 'What you can add',
    order: 3,
    opens: { settings: 'skills' },
    now: (cwd) => tally(skillsOn(loadSkills(cwd, app.appRoot), app.configIn(cwd).skillsOff), 'None'),
    project: (cwd) => ({ text: tally(loadSkills(cwd, app.appRoot).filter((s) => s.source === 'project'), '').text }),
  });
}
