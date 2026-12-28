// Feature: commit from the Diff pane, and open a pull request. The user ticks files, reads or writes the message (the
// session's model suggests one) and commits (workspace/commit.ts); the branch is then pushed and gh opens its pull
// request, with the user's own sign-ins. Everything here follows a click: the agent has no part in it.

import os from 'node:os';
import type { PullRequestResult } from '../../shared/commit';
import { commitPrompt, writeCommitMessage } from '../agent';
import { ghError, ghExec, type GhExec, parsePullRequestUrl } from '../outputs';
import { readRules } from '../permissions';
import { loginPath, onMachine } from '../platform';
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

export function setupCommit(app: App, opts: { gh?: GhExec } = {}): void {
  const gh = opts.gh ?? ghExec(loginPath);
  /** The session the window names, never the one on screen: that can be another project's by the time a hook has run */
  const at = (id: string) => {
    const session = app.store.get(String(id));
    if (!session) throw new GitError('That session is gone.');
    return { id: session.id, session, cwd: session.cwd ?? app.config().workingDirectory };
  };

  /** The repositories of a session, that of its own folder first */
  const roots = (id: string) => {
    const { session, cwd } = at(id);
    return repositories(session, cwd);
  };
  /** The one the window names, which must be the session's */
  const rootOf = async (id: string, root: string): Promise<string> => {
    const all = await roots(id);
    if (!all.includes(root)) throw new GitError('This session does not work in that repository any more.');
    return root;
  };

  app.rpc.handle('commit.info', async (id, root) => {
    const all = (await Promise.all((await roots(id)).map((r) => commitInfo(r)))).filter((i) => i !== null);
    const info = all.find((i) => i.root === root) ?? all.find((i) => i.files.length) ?? all.find((i) => i.ahead && i.github) ?? all[0];
    if (!info) return null;
    return { ...info, repositories: all.length > 1 ? all.map((i) => ({ root: i.root, files: i.files.length })) : [], suggests: app.config().autoTitles };
  });

  app.rpc.handle('commit.suggest', async (from, files, root) => {
    const { id, session } = at(from);
    const cwd = await rootOf(id, root);
    const cfg = app.configFor(id);
    const rules = readRules(cfg, cwd);
    const [changes, subjects] = await Promise.all([diffText(cwd, files.map(String), MAX_CHANGES, (file) => !!rules?.of(file)), recentSubjects(cwd)]);
    if (!changes) return '';
    const sent = Date.now();
    return writeCommitMessage(cfg, commitPrompt({ title: session.titleLocked ? session.title : '', subjects, changes }), (usage, on) => {
      if (app.store.get(id) === session) app.runtime.emit(id, chargeSession(session, callSource(on), usage, cfg, { for: 'commit', ms: Date.now() - sent }));
    });
  });

  // One at a time in a repository: a second click would commit into the first one's index
  const busy = new Set<string>();
  const alone = async <T>(root: string, work: () => Promise<T>): Promise<T | { ok: false; error: string; output?: string }> => {
    if (busy.has(root)) return { ok: false, error: 'Another commit is under way.' };
    busy.add(root);
    try {
      return await work();
    } catch (err) {
      return failure(err);
    } finally {
      busy.delete(root);
    }
  };

  app.rpc.handle('commit.run', (req) =>
    alone(req.root, async () => {
      const { id, session, cwd } = at(req.session);
      const made = await commitFiles(await rootOf(id, req.root), req);
      if (app.store.get(id) === session) app.runtime.emit(id, { type: 'changes_updated', count: (await listChanges(session, cwd)).length });
      return { ok: true as const, ...made };
    }),
  );

  app.rpc.handle('commit.pullRequest', (id, root) =>
    alone(root, async (): Promise<PullRequestResult> => {
      const pushed = await pushBranch(await rootOf(id, root));
      const from = { cwd: onMachine(pushed.top) ? os.homedir() : pushed.top };
      const of = pushed.repo ? ['--repo', pushed.repo] : [];
      const say = (err: unknown): PullRequestResult => ({ ok: false, error: `${pushed.branch} was pushed, but its pull request could not be opened: ${ghError(err)}.` });
      // A branch that has an open one gets the commits by the push alone
      const known = await gh(['pr', 'list', ...of, '--head', pushed.branch, '--state', 'open', '--json', 'url', '--limit', '1'], from).then((s) => (JSON.parse(s) as { url?: string }[])[0]?.url, () => undefined);
      if (known && parsePullRequestUrl(known)) return { ok: true, url: known, existed: true };
      try {
        const out = await gh(['pr', 'create', ...of, '--head', pushed.branch, '--base', pushed.main, '--title', pushed.title, '--body', pushed.body], from);
        const url = out.split(/\s+/).reverse().find((w) => parsePullRequestUrl(w));
        return url ? { ok: true, url, existed: false } : say(new Error('gh gave no address'));
      } catch (err) {
        return say(err);
      }
    }),
  );
}
