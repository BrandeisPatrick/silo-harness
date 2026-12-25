// Runs the GitHub CLI, for the cards (pull-requests.ts, failed-checks.ts) and for opening a pull request (app/commit.ts).

import { execFile } from 'node:child_process';
import { proxyEnv } from '../../platform';
import type { GhExec } from './pull-requests';

/** gh's output is a few KB; anything near this is not a pull request's JSON */
const MAX_OUTPUT = 4 * 1024 * 1024;
/** A job's whole log can be long, and its end is what matters */
const MAX_LOG = 64 * 1024 * 1024;

/**
 * Runs the GitHub CLI: `gh` on the user's login PATH (`loginPath`, mcp/config.ts) (an app opened from the Dock has only the system's), or the
 * command SILO_HARNESS_GH names (the live tests point it at a fake). Never prompts, never colours, never updates.
 */
export function ghExec(loginPath: () => Promise<string>): GhExec {
  return async (args, opts = {}) => {
    const command = process.env.SILO_HARNESS_GH || 'gh';
    const env = { ...process.env, ...(await proxyEnv('https://api.github.com/')), PATH: await loginPath(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', CLICOLOR: '0' };
    return new Promise<string>((resolve, reject) => {
      execFile(command, args, { env, timeout: opts.log || opts.cwd ? 60_000 : 15_000, maxBuffer: opts.log ? MAX_LOG : MAX_OUTPUT, windowsHide: true, cwd: opts.cwd }, (err, stdout, stderr) => {
        if (err) reject(Object.assign(err, { stderr: String(stderr ?? '') }));
        else resolve(String(stdout ?? ''));
      });
    });
  };
}
