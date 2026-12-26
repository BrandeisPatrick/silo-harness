import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../../shared/types';
import { policy } from '../config';
import { deniedPorts, outputLines, profileFor, realish, sandboxHostNow, sandboxSettings } from '../permissions';
import { envOf, sitesOf, tempDir } from '../platform';
import { runShell, type SandboxPlan } from '../tools';
import { siteFilter } from '../web';
import type { Session } from '../sessions';
import type { AgentOptions } from './agent';

export interface SandboxHostSession {
  session: Session;
  sandboxOff: Set<string>;
  sandboxBaselines: Map<string, Promise<string[]>>;
  readonly opts: AgentOptions;
  autoNotice(kind: string, message: string): void;
}

/**
 * Where a sandboxed install keeps what it downloads: the package managers' own caches are in the home folder, which
 * the sandbox may not write. One folder per project in the temp folder, so that a project's scripts do not write what
 * another project's install reads.
 */
function cacheEnv(project: string): Record<string, string> {
  const dir = path.join(realish(tempDir('cache')), createHash('sha256').update(realish(project)).digest('hex').slice(0, 16));
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return {};
  }
  const at = (name: string) => path.join(dir, name);
  return { npm_config_cache: at('npm'), YARN_CACHE_FOLDER: at('yarn'), YARN_GLOBAL_FOLDER: at('yarn-global'), BUN_INSTALL_CACHE_DIR: at('bun'), PIP_CACHE_DIR: at('pip'), UV_CACHE_DIR: at('uv') };
}

/** How an allowed bash call runs in the sandbox (tools/shell.ts), or null when its profile cannot be built. */
export async function sandboxPlan(host: SandboxHostSession, cfg: AppConfig, readOnly: boolean): Promise<SandboxPlan | null> {
  const probed = sandboxHostNow();
  if (!probed) return null;
  let live: number | null = null;
  try {
    live = host.opts.app?.service<{ status(): { port: number | null } }>('remote')?.status().port ?? null;
  } catch {
    live = null;
  }
  const cwd = cfg.workingDirectory;
  const session = host.session;
  const settings = sandboxSettings(cfg.sandbox);
  // The websites the user listed, through the filter's one port. Plan mode's reads keep no network at all
  const sites = readOnly ? [] : sitesOf(settings.allowSites);
  const filter = sites.length
    ? await siteFilter().catch((err: unknown) => {
        console.warn('[sandbox] the website filter did not start, so sandboxed commands have no network:', err instanceof Error ? err.message : String(err));
        return null;
      })
    : null;
  // (where an organisation asks for the sandbox, only it opens more: not a temp folder of the person's choice)
  const temp = probed.named && !policy.why('sandbox') ? [...probed.temp, probed.named] : probed.temp;
  const profile = profileFor({ cwd, folders: cfg.folders, settings, temp, readOnly, deniedPorts: deniedPorts(cfg, [cfg.remote?.port, live]), sitesPort: filter?.port });
  if (!profile) return null;
  const key = `${session.id}\u0000${profile.text}\u0000${JSON.stringify(profile.params)}`;
  return {
    profile,
    readOnly,
    ...(filter
      ? {
          pass: () => {
            const p = filter.pass(sites, envOf(cfg));
            return { ...p, env: { ...cacheEnv(cwd), ...p.env } };
          },
        }
      : {}),
    baseline: () => {
      let b = host.sandboxBaselines.get(key);
      if (!b) {
        b = runShell('true', cwd, { timeout: 15_000, sandbox: profile }).then((r) => outputLines(r.stdout, r.stderr));
        host.sandboxBaselines.set(key, b);
      }
      return b;
    },
    broken: () => {
      host.sandboxOff.add(session.id);
      console.warn('[sandbox] sandbox-exec refused the profile: commands in this session are checked as without the sandbox');
      if (host.session.id === session.id) host.autoNotice('sandbox', 'The shell sandbox does not work here: commands are checked as without it.');
    },
  };
}
