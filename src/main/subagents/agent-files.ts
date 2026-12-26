// Settings → Agents: the list, a file read and saved, the models that are not there, and a session to try one in.

import type { App } from '../app';
import { agentInfo, loadAgents, openAgent, pickFile, readAgentText, readPicked, saveAgent } from '../workspace';
import { folderNamed } from '../platform';
import { missingModels, tryAgent } from './agents';

export function setupAgentFiles(app: App): void {
  const here = () => app.config().workingDirectory;
  const list = () => loadAgents(here()).map(agentInfo);
  app.rpc.handle('agents.list', list);
  app.rpc.handle('agents.open', (name) => openAgent(here(), String(name)));
  app.rpc.handle('agents.import', async () => {
    const file = await pickFile(app, 'An agent’s file');
    return file ? readAgentText(readPicked(file).raw, file) : null;
  });
  app.rpc.handle('agents.save', async (draft, to, folder) => {
    const { name } = await saveAgent(folderNamed(folder) ?? here(), draft, to);
    if ('edit' in to && to.edit !== name) renamed(app, to.edit, name);
    app.parts.changed();
    return { name, agents: list() };
  });
  app.rpc.handle('agents.missingModels', () => missingModels(app));

  // The sessions made to try one that nothing was said in yet. One that is left so is gone, and with it the worktree
  // that was made for it (app/worktrees.ts drops that).
  const untold = new Set<string>();
  app.rpc.handle('agents.try', async (name, folder) => {
    const id = await tryAgent(app, String(name), folderNamed(folder));
    untold.add(id);
    return id;
  });
  app.store.onMutation((s, op) => {
    if (op.kind === 'append') untold.delete(s.id);
  });
  app.runtime.onForeground((_id, prev) => {
    if (!untold.delete(prev)) return;
    app.runtime.forget(prev);
    app.store.delete(prev);
  });
}

/** What is kept by an agent's name goes on under its new one */
function renamed(app: App, from: string, to: string): void {
  const same = (n: string) => n.toLowerCase() === from.toLowerCase();
  const { agentsOff = [], agentModels = {} } = app.config();
  if (agentsOff.some(same)) app.updateConfig({ agentsOff: agentsOff.map((n) => (same(n) ? to : n)) });
  if (Object.keys(agentModels).some(same)) app.updateConfig({ agentModels: Object.fromEntries(Object.entries(agentModels).map(([k, v]) => [same(k) ? to : k, v])) });
}
