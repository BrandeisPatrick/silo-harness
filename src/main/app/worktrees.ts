// Feature: git worktrees for sessions. A session starts in a worktree from the welcome screen, with /worktree new, or
// as a sub-session (session_spawn with worktree: true, subagents/tools.ts). The session's folder is then the worktree
// (workspace/worktrees.ts makes it) and it is told so; rules, trust, hooks and MCP servers stay the project's
// (platform/worktree-path.ts). A deleted session's worktree goes only when nothing was done in it.

import type { CommandResult } from '../../shared/types';
import type { WorktreeInfo, WorktreeStart } from '../../shared/worktrees';
import { loginPath } from '../mcp';
import { projectFolder, tilde, worktreeOf } from '../platform';
import { createWorktree, listWorktrees, type NewWorktree, removeUntouched, removeWorktree, whyNoWorktree, worktreeBranch, WorktreeError } from '../workspace';
import type { App } from './app';

const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** "2 commits to merge, 1 file not committed", or "nothing to merge" */
export function worktreeState(w: Pick<WorktreeInfo, 'ahead' | 'uncommitted'>): string {
  const parts = [w.ahead ? `${count(w.ahead, 'commit')} to merge` : '', w.uncommitted ? `${count(w.uncommitted, 'file')} not committed` : ''].filter(Boolean);
  return parts.join(', ') || 'nothing to merge';
}

/** What the session is told about where it works ('' outside a worktree) */
export function worktreePrompt(cwd: string): string {
  const w = worktreeOf(cwd);
  if (!w) return '';
  const branch = worktreeBranch(w.root);
  return [
    '## Git worktree',
    `This session works in a git worktree of its own, ${w.root}${branch ? `, on the branch ${branch}` : ''}: a copy of the repository at ${w.home}, where the user or other sessions may be working at the same time. Read and change files here, not there.`,
    'It started from the last commit, so changes that were not committed there are not here, and neither are files git ignores (installed packages, .env, build output): install or build what you need.',
    `Commit finished work on this branch: it reaches the project only when the branch is merged there${branch ? ` (git merge ${branch})` : ''}. Merge it only when asked to.`,
  ].join('\n');
}

/** Makes a worktree from the last commit of `from`, with the PATH a login shell has */
export async function makeWorktree(from: string, title: string): Promise<NewWorktree> {
  return createWorktree(from, title, { PATH: await loginPath() });
}

/** Takes back a worktree nothing was done in, never anything else; does not throw. */
export async function dropUntouched(app: App, dir: string | undefined): Promise<void> {
  const w = worktreeOf(dir);
  if (!w || app.store.all().some((s) => worktreeOf(s.cwd)?.root === w.root)) return;
  await removeUntouched(w.root).catch((err: unknown) => console.warn('[worktrees] left in place:', w.root, message(err)));
}

export function setupWorktrees(app: App): void {
  const { runtime, store } = app;
  const here = () => app.config().workingDirectory;
  const stays = (n: number, home: string) => (n ? ` ${count(n, 'changed file')} not committed ${n === 1 ? 'stays' : 'stay'} in ${tilde(home)}.` : '');

  app.prompt.add('worktree', ({ cwd }) => worktreePrompt(cwd), { perSession: true });

  app.rpc.handle('worktrees.unavailable', () => {
    if (worktreeOf(here())) return 'This session is in a worktree already.';
    return whyNoWorktree(here()).catch(message);
  });

  let starting = false;
  app.rpc.handle('worktrees.start', async (text): Promise<WorktreeStart> => {
    const id = runtime.foregroundId();
    const from = here();
    if (starting || worktreeOf(from) || runtime.isRunning(id) || store.get(id)?.messages.length) return { ok: false, error: 'Only a new session can move into a worktree.' };
    starting = true;
    try {
      const w = await makeWorktree(from, String(text ?? ''));
      // The user went on to another session or folder while git worked: that one stays where it is
      if (runtime.foregroundId() !== id || here() !== from) {
        await dropUntouched(app, w.root);
        return { ok: false, error: 'The session changed while its worktree was being made. Send again.' };
      }
      app.updateConfig({ workingDirectory: w.dir });
      return { ok: true, name: w.name, branch: w.branch, uncommitted: w.uncommitted };
    } catch (err) {
      return { ok: false, error: message(err) };
    } finally {
      starting = false;
    }
  });

  async function list(): Promise<CommandResult> {
    const all = await listWorktrees(here());
    if (!all.length) return { notice: 'No worktrees in this project. /worktree new <task> starts a session in one.' };
    const mine = worktreeOf(here())?.root;
    const rows = all.map((w) => {
      const names = store.all().filter((s) => s.messages.length && worktreeOf(s.cwd)?.root === w.root).map((s) => `"${s.title}"`);
      return `- **${w.name}**${w.root === mine ? ' (this session)' : ''}: ${w.branch ? `\`${w.branch}\`` : 'no branch'}, ${worktreeState(w)}${names.length ? ` · ${names.join(', ')}` : ''}`;
    });
    return { card: `**Worktrees**\n\n${rows.join('\n')}\n\nMerge one from the project's folder with \`git merge <branch>\`; \`/worktree remove <name>\` removes one that has nothing left to commit.` };
  }

  async function start(task: string): Promise<CommandResult> {
    if (!task) return { error: 'Usage: /worktree new <task>' };
    const w = await makeWorktree(here(), task);
    const meta = runtime.create({ cwd: w.dir, origin: 'user', foreground: false, model: store.get(runtime.foregroundId())?.model });
    const sent = runtime.send(meta.id, task, [], { origin: 'user' });
    if (!sent.ok) {
      runtime.forget(meta.id);
      store.delete(meta.id); // its untouched worktree goes with it
      return { error: sent.error };
    }
    // Like /spawn it runs beside this one, so several can be started in a row
    return { notice: `Started "${store.get(meta.id)?.title ?? task}" in a new worktree, on ${w.branch}. It is in the sidebar.${stays(w.uncommitted, projectFolder(here()))}` };
  }

  async function remove(name: string): Promise<CommandResult> {
    const own = worktreeOf(here());
    if (!name && !own) return { error: 'Usage: /worktree remove <name>' };
    const wanted = name || own!.name;
    const w = (await listWorktrees(here())).find((x) => x.name === wanted || x.branch === wanted);
    if (!w) return { error: `No worktree "${wanted}" in this project. /worktree lists them.` };
    const inside = store.all().filter((s) => worktreeOf(s.cwd)?.root === w.root);
    const busy = inside.find((s) => runtime.isRunning(s.id));
    if (busy) return { error: `"${busy.title}" is running in ${w.name}. Stop it first.` };
    const done = await removeWorktree(w);
    // Its sessions go on in the project
    for (const s of inside) {
      s.cwd = projectFolder(s.cwd!);
      store.save(s, false);
    }
    if (own?.root === w.root) app.updateConfig({ workingDirectory: projectFolder(here()) });
    const branch = done.branchDeleted ? ` and its branch ${done.branch}` : done.branch ? `. Its branch ${done.branch} stays${done.ahead ? `, with ${count(done.ahead, 'commit')} to merge` : ''}` : '';
    return { notice: `Removed the worktree ${w.name}${branch}.${done.ignored.length ? ` Files git ignores went with it: ${done.ignored.slice(0, 4).join(', ')}${done.ignored.length > 4 ? ', …' : ''}.` : ''}` };
  }

  app.commands.register({
    name: 'worktree',
    description: 'List git worktrees, start a session in one, or remove one',
    source: 'app',
    argsHint: '[new <task> | remove <name>]',
    run: async (args) => {
      const [, verb = '', rest = ''] = /^\s*(\S*)\s*([\s\S]*)$/.exec(args) ?? [];
      try {
        if (!verb || verb === 'list') return await list();
        if (verb === 'new') return await start(rest.trim());
        if (verb === 'remove') return await remove(rest.trim());
        return { error: 'Usage: /worktree, /worktree new <task> or /worktree remove <name>' };
      } catch (err) {
        if (err instanceof WorktreeError) return { error: err.message };
        throw err;
      }
    },
  });

  // (the mutation fires before the session is gone from the store)
  store.onMutation((s, op) => {
    if (op.kind === 'delete' && worktreeOf(s.cwd)) setImmediate(() => void dropUntouched(app, s.cwd));
  });
}
