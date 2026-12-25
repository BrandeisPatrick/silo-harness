// Feature: git worktrees for sessions. A session starts in a worktree from the welcome screen, with /worktree new, or
// as a sub-session (session_spawn with worktree: true, subagents/tools.ts). The session's folder is then the worktree
// (workspace/worktrees.ts makes it) and it is told so; rules, trust, hooks and MCP servers stay the project's
// (platform/worktree-path.ts). It gets copies of the ignored files .worktreeinclude names, and the project's setup
// command runs in it before the first message of the first session there. A deleted session's worktree goes only when nothing was done in it.

import fs from 'node:fs';
import path from 'node:path';
import type { CommandResult } from '../../shared/types';
import type { AppConfig } from '../../shared/types';
import type { WorktreeInfo, WorktreeStart } from '../../shared/worktrees';
import { worktreeSetupOf } from '../config';
import { agentEnv, envOf, projectFolder, tilde, worktreeOf } from '../platform';
import { runShell, truncateMiddle } from '../tools';
import { createWorktree, INCLUDE_FILE, inWorktree, listWorktrees, type NewWorktree, noteWorktree, removeUntouched, removeWorktree, whyNoWorktree, worktreeBranch, WorktreeError, worktreeNote } from '../workspace';
import type { App } from './app';
import type { WorktreeSetupService } from './services';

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
  const note = worktreeNote(w.root);
  const copied = note?.copies ? `, but for copies of ${listed(note.copied, note.copies)}` : '';
  const ran = note?.setup && typeof note.setup === 'object' ? `The project's setup command ran here when it was made: ${note.setup.ran}` : 'Install or build what you need.';
  return [
    '## Git worktree',
    `This session works in a git worktree of its own, ${w.root}${branch ? `, on the branch ${branch}` : ''}: a copy of the repository at ${w.home}, where the user or other sessions may be working at the same time. Read and change files here, not there.`,
    'It started from the last commit, so changes that were not committed there are not here, and neither are files git ignores (installed packages, .env, build output)' + `${copied}. ${ran}`,
    `Commit finished work on this branch: it reaches the project only when the branch is merged there${branch ? ` (git merge ${branch})` : ''}. Merge it only when asked to.`,
  ].join('\n');
}

/** ".env, config/dev.json and 12 more" */
function listed(files: string[], count = files.length, most = 5): string {
  const shown = files.slice(0, count > most + 1 ? most : most + 1);
  return `${shown.join(', ')}${count > shown.length ? ` and ${count - shown.length} more` : ''}`;
}

/** What a new worktree got besides the commit, for the user: " It has copies of .env. “npm ci” runs there first." */
export function worktreeExtras(cfg: AppConfig, w: Pick<NewWorktree, 'dir' | 'copied'>): string {
  const setup = worktreeSetupOf(cfg, w.dir);
  return `${w.copied.length ? ` It has copies of ${listed(w.copied)}.` : ''}${setup ? ` “${setup.command}” runs there first.` : ''}`;
}

/** Makes a worktree from the last commit of `from` */
export async function makeWorktree(app: App, from: string, title: string): Promise<NewWorktree> {
  const w = await createWorktree(from, title);
  if (worktreeSetupOf(app.config(), w.dir)) await noteWorktree(w.root, { setup: 'to run' });
  return w;
}

const SETUP_TIMEOUT = 15 * 60_000;

/** Runs the setup command of a new worktree, once: sessions that start there together wait for the same run. */
function setupService(app: App): WorktreeSetupService {
  const running = new Map<string, ReturnType<WorktreeSetupService['run']>>();
  const run: WorktreeSetupService['run'] = async (cwd, { signal, session, status }) => {
    const { root, home } = worktreeOf(cwd)!;
    // Looked up again: the note in the worktree says that one is to run, never which
    const command = worktreeSetupOf(app.config(), cwd)?.command;
    if (!command) {
      await noteWorktree(root, { setup: null });
      return { note: '' };
    }
    status(`Setting up the worktree: ${command}`);
    const from = Date.now();
    const r = await runShell(command, cwd, { timeout: SETUP_TIMEOUT, signal, from: envOf(app.configIn(cwd)), env: { ...agentEnv(session), SILO_PROJECT_DIR: home, CLAUDE_PROJECT_DIR: home } });
    const how = `“${command}”, ${typeof r.code === 'number' ? `exit code ${r.code}` : r.code}`;
    await noteWorktree(root, { setup: { ran: how } });
    if (r.code === 0) return { note: `The setup command of this new worktree ran before your first message: ${how}, ${Math.round((Date.now() - from) / 1000)} s.` };
    const said = truncateMiddle([r.stdout, r.stderr].map((s) => s.trim()).filter(Boolean).join('\n'), 6000);
    return {
      note: `The setup command of this new worktree did not succeed: ${how}. Look at what is missing before you rely on it.${said ? `\nIt printed:\n${said}` : ''}`,
      problem: signal?.aborted ? undefined : `The worktree's setup command did not succeed: ${how}. The agent was told.`,
    };
  };
  return {
    waits: (cwd) => {
      const w = worktreeOf(cwd);
      return !!w && (running.has(w.root) || worktreeNote(w.root)?.setup === 'to run');
    },
    run: (cwd, opts) => {
      const { root } = worktreeOf(cwd)!;
      const known = running.get(root);
      // Stop in a session that waits for another's run ends its wait, not the run
      if (known) return Promise.race([known, new Promise<{ note: string }>((done) => opts.signal?.addEventListener('abort', () => done({ note: '' }), { once: true }))]);
      const one = run(cwd, opts).finally(() => running.delete(root));
      running.set(root, one);
      return one;
    },
  };
}

/** Takes back a worktree nothing was done in, never anything else; does not throw. */
export async function dropUntouched(app: App, dir: string | undefined): Promise<void> {
  const w = worktreeOf(dir);
  if (!w) return;
  const inIt = inWorktree(w.root);
  if (app.store.all().some((s) => inIt(s.cwd))) return;
  await removeUntouched(w.root).catch((err: unknown) => console.warn('[worktrees] left in place:', w.root, message(err)));
}

export function setupWorktrees(app: App): void {
  const { runtime, store } = app;
  const here = () => app.config().workingDirectory;
  const stays = (n: number, home: string) => (n ? ` ${count(n, 'changed file')} not committed ${n === 1 ? 'stays' : 'stay'} in ${tilde(home)}.` : '');

  app.provide('worktree-setup', setupService(app));
  app.prompt.add('worktree', ({ cwd }) => worktreePrompt(cwd), { perSession: true });

  app.rpc.handle('worktrees.unavailable', () => {
    if (worktreeOf(here())) return 'This session is in a worktree already.';
    return whyNoWorktree(here()).catch(message);
  });

  let starting = false;
  app.rpc.handle('worktrees.start', async (session, text): Promise<WorktreeStart> => {
    const id = String(session);
    const s = store.get(id);
    if (!s) return { ok: false, error: 'That session is gone.' };
    const from = s.cwd ?? here();
    if (starting || worktreeOf(from) || runtime.isRunning(id) || s.messages.length) return { ok: false, error: 'Only a new session can move into a worktree.' };
    starting = true;
    try {
      const w = await makeWorktree(app, from, String(text ?? ''));
      // Deleted or moved to another folder while git worked: it stays as it is
      if (store.get(id) !== s || (s.cwd ?? here()) !== from) {
        await dropUntouched(app, w.root);
        return { ok: false, error: 'The session changed while its worktree was being made. Send again.' };
      }
      // The session on screen has the app's folder; another one gets its own
      if (runtime.foregroundId() === id) app.updateConfig({ workingDirectory: w.dir });
      else s.cwd = w.dir;
      return { ok: true, name: w.name, branch: w.branch, uncommitted: w.uncommitted, extras: worktreeExtras(app.config(), w) };
    } catch (err) {
      return { ok: false, error: message(err) };
    } finally {
      starting = false;
    }
  });

  async function list(): Promise<CommandResult> {
    const all = await listWorktrees(here());
    if (!all.length) return { notice: 'No worktrees in this project. /worktree new <task> starts a session in one.' };
    const rows = all.map((w) => {
      const inIt = inWorktree(w.root);
      const names = store.all().filter((s) => s.messages.length && inIt(s.cwd)).map((s) => `"${s.title}"`);
      return `- **${w.name}**${inIt(here()) ? ' (this session)' : ''}: ${w.branch ? `\`${w.branch}\`` : 'no branch'}, ${worktreeState(w)}${names.length ? ` · ${names.join(', ')}` : ''}`;
    });
    return { card: `**Worktrees**\n\n${rows.join('\n')}\n\nMerge one from the project's folder with \`git merge <branch>\`; \`/worktree remove <name>\` removes one that has nothing left to commit.` };
  }

  async function start(task: string): Promise<CommandResult> {
    if (!task) return { error: 'Usage: /worktree new <task>' };
    const w = await makeWorktree(app, here(), task);
    const from = store.get(runtime.foregroundId());
    const meta = runtime.create({ cwd: w.dir, origin: 'user', foreground: false, model: from?.model, mode: from?.mode });
    const sent = runtime.send(meta.id, task, [], { origin: 'user' });
    if (!sent.ok) {
      runtime.forget(meta.id);
      store.delete(meta.id); // its untouched worktree goes with it
      return { error: sent.error };
    }
    // Like /spawn it runs beside this one, so several can be started in a row
    return { notice: `Started "${store.get(meta.id)?.title ?? task}" in a new worktree, on ${w.branch}. It is in the sidebar.${worktreeExtras(app.config(), w)}${stays(w.uncommitted, projectFolder(here()))}` };
  }

  async function remove(name: string): Promise<CommandResult> {
    const own = worktreeOf(here());
    if (!name && !own) return { error: 'Usage: /worktree remove <name>' };
    const wanted = name || own!.name;
    const w = (await listWorktrees(here())).find((x) => x.name === wanted || x.branch === wanted);
    if (!w) return { error: `No worktree "${wanted}" in this project. /worktree lists them.` };
    const inIt = inWorktree(w.root);
    const mine = inIt(here());
    const inside = store.all().filter((s) => inIt(s.cwd));
    const busy = inside.find((s) => runtime.isRunning(s.id));
    if (busy) return { error: `"${busy.title}" is running in ${w.name}. Stop it first.` };
    const done = await removeWorktree(w);
    // Its sessions go on in the project
    for (const s of inside) {
      s.cwd = projectFolder(s.cwd!);
      store.save(s, false);
    }
    if (mine) app.updateConfig({ workingDirectory: projectFolder(here()) });
    const branch = done.branchDeleted ? ` and its branch ${done.branch}` : done.branch ? `. Its branch ${done.branch} stays${done.ahead ? `, with ${count(done.ahead, 'commit')} to merge` : ''}` : '';
    return { notice: `Removed the worktree ${w.name}${branch}.${done.ignored.length ? ` Files git ignores went with it: ${done.ignored.slice(0, 4).join(', ')}${done.ignored.length > 4 ? ', …' : ''}.` : ''}` };
  }

  /** /worktree setup: what a new worktree gets, or a new command for this project ('off': none) */
  function setup(args: string): CommandResult {
    const project = projectFolder(here());
    if (args && worktreeSetupOf(app.config(), project)?.from === 'managed') return { error: 'Your organisation sets the command that runs in a new worktree.' };
    if (args) {
      app.updateConfig((c) => {
        const all = { ...c.worktreeSetup };
        delete all[project];
        // '' only where a settings.json would otherwise name one
        if (args !== 'off') all[project] = args;
        else if (worktreeSetupOf({ ...c, worktreeSetup: all }, project)) all[project] = '';
        return { ...c, worktreeSetup: all };
      });
      return { notice: args === 'off' ? 'No command runs in a new worktree of this project.' : `“${args}” runs in each new worktree of this project, before the session starts there.` };
    }
    const now = worktreeSetupOf(app.config(), project);
    const from = { managed: ' (set by your organisation)', you: '', project: " (from the project's settings.json)", settings: ' (from your settings.json)', plugin: ` (from the plugin ${now?.plugin})` };
    let patterns: string[] = [];
    try {
      patterns = fs.readFileSync(path.join(worktreeOf(here())?.home ?? project, INCLUDE_FILE), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    } catch {
      /* none */
    }
    return {
      card: [
        '**A new worktree of this project**',
        `- **Runs first:** ${now ? `\`${now.command}\`${from[now.from]}` : 'nothing. `/worktree setup npm ci` sets a command, `/worktree setup off` takes it away.'}`,
        `- **Gets copies of:** ${patterns.length ? `${patterns.map((p) => `\`${p}\``).join(', ')} (\`${INCLUDE_FILE}\`)` : `no ignored files. Name them in \`${INCLUDE_FILE}\` at the repository's root, one per line, as in \`.gitignore\`: \`.env\``}`,
      ].join('\n'),
    };
  }

  app.commands.register({
    name: 'worktree',
    description: 'List git worktrees, start a session in one, or remove one',
    source: 'app',
    argsHint: '[new <task> | remove <name> | setup [command]]',
    run: async (args) => {
      const [, verb = '', rest = ''] = /^\s*(\S*)\s*([\s\S]*)$/.exec(args) ?? [];
      try {
        if (!verb || verb === 'list') return await list();
        if (verb === 'new') return await start(rest.trim());
        if (verb === 'remove') return await remove(rest.trim());
        if (verb === 'setup') return setup(rest.trim());
        return { error: 'Usage: /worktree, /worktree new <task>, /worktree remove <name> or /worktree setup [command]' };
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
