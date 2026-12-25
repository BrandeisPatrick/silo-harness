// Feature: commit from the Diff pane, and open a pull request. The user ticks files, reads or writes the message (the
// session's model suggests one) and commits (workspace/commit.ts); the branch is then pushed and gh opens its pull
// request, with the user's own sign-ins. Everything here follows a click: the agent has no part in it.

import os from 'node:os';
import type { PullRequestResult } from '../../shared/commit';
import { commitPrompt, writeCommitMessage } from '../agent';
import { loginPath } from '../mcp';
import { ghError, ghExec, type GhExec, parsePullRequestUrl } from '../outputs';
import { onMachine } from '../platform';
import { callSource, chargeSession } from '../providers';
import { GitError } from '../machines';
import { commitFiles, commitInfo, diffText, listChanges, pushBranch, recentSubjects, repositories } from '../workspace';
import type { App } from './app';

/** What the model reads of the changes, at most: about 6,000 tokens */
const MAX_CHANGES = 24_000;
const MAX_OUTPUT = 4000;

const failure = (err: unknown): { ok: false; error: string; output?: string } => {
  const error = err instanceof Error ? err.message : String(err);
  // The end of what was printed: a hook says there what is wrong
  const output = err instanceof GitError ? err.output.trim() : '';
  return { ok: false, error, ...(output && output !== error ? { output: output.length > MAX_OUTPUT ? `…${output.slice(-MAX_OUTPUT)}` : output } : {}) };
};

export function setupCommit(app: App, opts: { gh?: GhExec; path?: () => Promise<string> } = {}): void {
  const gh = opts.gh ?? ghExec(loginPath);
  const pathOf = opts.path ?? loginPath;
  const here = () => {
    const id = app.runtime.foregroundId();
    const session = app.store.get(id);
    return { id, session, cwd: session?.cwd ?? app.config().workingDirectory };
  };

  /** The repositories of the session on screen, that of its own folder first */
  const roots = () => {
    const { session, cwd } = here();
    return repositories(session ?? {}, cwd);
  };
  /** The one the window names, which must be the session's */
  const rootOf = async (root: string): Promise<string> => {
    const all = await roots();
    if (!all.includes(root)) throw new GitError('This session does not work in that repository any more.');
    return root;
  };

  app.rpc.handle('commit.info', async (root) => {
    const all = (await Promise.all((await roots()).map((r) => commitInfo(r)))).filter((i) => i !== null);
    const info = all.find((i) => i.root === root) ?? all.find((i) => i.files.length) ?? all.find((i) => i.ahead && i.github) ?? all[0];
    if (!info) return null;
    return { ...info, repositories: all.length > 1 ? all.map((i) => ({ root: i.root, files: i.files.length })) : [], suggests: app.config().autoTitles };
  });

  app.rpc.handle('commit.suggest', async (files, root) => {
    const { id, session } = here();
    const cwd = await rootOf(root);
    const [changes, subjects] = await Promise.all([diffText(cwd, files.map(String), MAX_CHANGES), recentSubjects(cwd)]);
    if (!changes) return '';
    const cfg = app.configFor(id);
    const sent = Date.now();
    return writeCommitMessage(cfg, commitPrompt({ title: session?.titleLocked ? session.title : '', subjects, changes }), (usage) => {
      if (session && app.store.get(id) === session) app.runtime.emit(id, chargeSession(session, callSource(cfg), usage, cfg, { for: 'commit', ms: Date.now() - sent }));
    });
  });

  // One at a time: a second click would commit into the first one's index
  let busy = false;
  const alone = async <T>(work: () => Promise<T>): Promise<T | { ok: false; error: string; output?: string }> => {
    if (busy) return { ok: false, error: 'Another commit is under way.' };
    busy = true;
    try {
      return await work();
    } catch (err) {
      return failure(err);
    } finally {
      busy = false;
    }
  };

  app.rpc.handle('commit.run', (req) =>
    alone(async () => {
      const { id, session, cwd } = here();
      const made = await commitFiles(await rootOf(req.root), req, { PATH: await pathOf() });
      if (session) app.runtime.emit(id, { type: 'changes_updated', count: (await listChanges(session, cwd)).length });
      return { ok: true as const, ...made };
    }),
  );

  app.rpc.handle('commit.pullRequest', (root) =>
    alone(async (): Promise<PullRequestResult> => {
      const pushed = await pushBranch(await rootOf(root), { PATH: await pathOf() });
      const at = { cwd: onMachine(pushed.top) ? os.homedir() : pushed.top };
      const of = pushed.repo ? ['--repo', pushed.repo] : [];
      const say = (err: unknown): PullRequestResult => ({ ok: false, error: `${pushed.branch} was pushed, but its pull request could not be opened: ${ghError(err)}.` });
      // A branch that has an open one gets the commits by the push alone
      const known = await gh(['pr', 'list', ...of, '--head', pushed.branch, '--state', 'open', '--json', 'url', '--limit', '1'], at).then((s) => (JSON.parse(s) as { url?: string }[])[0]?.url, () => undefined);
      if (known && parsePullRequestUrl(known)) return { ok: true, url: known, existed: true };
      try {
        const out = await gh(['pr', 'create', ...of, '--head', pushed.branch, '--base', pushed.main, '--title', pushed.title, '--body', pushed.body], at);
        const url = out.split(/\s+/).reverse().find((w) => parsePullRequestUrl(w));
        return url ? { ok: true, url, existed: false } : say(new Error('gh gave no address'));
      } catch (err) {
        return say(err);
      }
    }),
  );
}
